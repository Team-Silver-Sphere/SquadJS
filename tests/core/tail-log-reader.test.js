import { after, afterEach, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import TailLogReader from '../../core/log-parser/log-readers/tail.js';
import { silenceLogger } from '../helpers/quiet-logger.js';

silenceLogger('LogParser');

// Every log file that was opened. The references keep garbage collection from closing a file that
// was left open, because Node.js 24 only warns about that.
const openedFiles = [];
const { open } = fs.promises;
fs.promises.open = async (...args) => {
  const handle = await open(...args);
  openedFiles.push(handle);
  return handle;
};
const isOpen = (handle) => handle.fd !== -1;

let logDir;
let file;
let backup;
let reader;
let received;
beforeEach(async () => {
  logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'squadjs-tail-'));
  file = path.join(logDir, 'SquadGame.log');
  backup = path.join(logDir, 'SquadGame-backup.log');
  fs.writeFileSync(file, 'written before the start\n'.repeat(50)); // more than LAST_BYTES_SIZE
  received = [];
  reader = new TailLogReader((line) => received.push(line), {
    logDir,
    filename: 'SquadGame.log',
    pollInterval: 10
  });
  reader.errorRetryDelay = 20;
  await reader.watch();
});
afterEach(async () => {
  mock.restoreAll();
  await reader.unwatch();
  await waitFor(() => !openedFiles.some(isOpen));
  const leftOpen = openedFiles.splice(0).filter(isOpen);
  fs.rmSync(logDir, { recursive: true, force: true });
  assert.equal(leftOpen.length, 0, 'a log file was left open');
});
// A reader that was not stopped would keep the test process running.
after(() => setTimeout(() => process.exit(1), 5000).unref());

async function waitFor(condition) {
  for (let i = 0; i < 300 && !condition(); i++) await delay(10);
}
async function waitForLines(count) {
  await waitFor(() => received.length >= count);
  return received;
}

// The game moves the log to a backup file and starts a new one.
function moveLog(newLog) {
  fs.renameSync(file, backup);
  fs.writeFileSync(file, newLog);
}
// A new log that is longer than the old one.
const newLines = Array.from({ length: 200 }, (_, i) => `new line ${i}`);
const longLog = `${newLines.join('\n')}\n`;

const fail = (code) => async () => {
  throw Object.assign(new Error(`${code}: test`), { code });
};

describe('TailLogReader', () => {
  test('reads only lines written after the start', async () => {
    fs.appendFileSync(file, 'one\r\ntwo\n');
    assert.deepEqual(await waitForLines(2), ['one', 'two']);
  });

  test('starts with an empty log', async () => {
    fs.writeFileSync(file, '');
    await reader.watch();
    fs.appendFileSync(file, 'one\n');
    assert.deepEqual(await waitForLines(1), ['one']);
  });

  test('follows the log when the game moves it to a backup and starts a new one', async () => {
    fs.appendFileSync(file, 'one\n');
    await waitForLines(1);

    fs.appendFileSync(file, 'last line of the old log\n');
    moveLog('new\n');
    await waitForLines(3);
    fs.appendFileSync(file, 'newer\n');

    assert.deepEqual(await waitForLines(4), ['one', 'last line of the old log', 'new', 'newer']);
  });

  test('continues from the same position after a check fails', async () => {
    fs.appendFileSync(file, 'one\nhalf a ');
    await waitForLines(1);
    await delay(50);

    const stat = fs.promises.stat;
    const mocked = mock.method(fs.promises, 'stat', async (...args) => {
      if (mocked.mock.callCount() === 0)
        throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      return stat(...args);
    });
    for (let i = 0; i < 200 && mocked.mock.callCount() === 0; i++) await delay(5);
    fs.appendFileSync(file, 'line\ntwo\n');

    assert.deepEqual(await waitForLines(3), ['one', 'half a line', 'two']);
    await delay(100);
    assert.equal(received.length, 3);
  });

  test('keeps waiting while the log is missing', async () => {
    fs.rmSync(file);
    await delay(300);
    fs.writeFileSync(file, 'back\n');
    assert.deepEqual(await waitForLines(1), ['back']);
  });

  test('splits only at line breaks, also inside multibyte characters', async () => {
    const line = 'name \u2028 with \u2029 and \r and 王有胜';
    const bytes = Buffer.from(`${line}\r\n`);
    fs.appendFileSync(file, bytes.subarray(0, bytes.length - 4));
    await delay(50);
    fs.appendFileSync(file, bytes.subarray(bytes.length - 4));
    assert.deepEqual(await waitForLines(1), [line]);
  });

  test('a failing listener does not lose the other lines', async () => {
    reader.reader.on('line', (line) => {
      if (line === 'one') throw new Error('listener failed');
    });
    fs.appendFileSync(file, 'one\ntwo\n');
    assert.deepEqual(await waitForLines(2), ['one', 'two']);
  });

  // Makes the log folder unreadable until the returned function is called. Root can always read.
  const canBreakAccess = process.platform !== 'win32' && process.getuid() !== 0;
  function breakAccess() {
    fs.chmodSync(logDir, 0);
    return () => fs.chmodSync(logDir, 0o700);
  }

  test('does not read the log again after an outage', { skip: !canBreakAccess }, async () => {
    fs.appendFileSync(file, 'one\n');
    await waitForLines(1);
    const repair = breakAccess();
    await delay(200);
    repair();
    fs.appendFileSync(file, 'two\n');
    assert.deepEqual(await waitForLines(2), ['one', 'two']);
    await delay(100);
    assert.equal(received.length, 2);
  });

  test('reads a new log from its start when it was replaced during an outage', async () => {
    fs.appendFileSync(file, 'one\nunfinished');
    await waitForLines(1);
    await delay(50);
    const stat = mock.method(fs.promises, 'stat', fail('EIO'));
    await delay(100);
    moveLog(longLog);
    stat.mock.restore();
    assert.deepEqual(await waitForLines(202), ['one', 'unfinished', ...newLines]);
  });

  test('reads a truncated log from its start', async () => {
    fs.appendFileSync(file, 'one\n');
    await waitForLines(1);
    fs.writeFileSync(file, 'new\n');
    assert.deepEqual(await waitForLines(2), ['one', 'new']);
  });

  test('reads a new log from its start when it begins like the old one', async () => {
    fs.appendFileSync(file, 'one\n');
    await waitForLines(1);
    const oldLog = fs.readFileSync(file, 'utf8');
    moveLog(`${oldLog}two\n`);
    assert.deepEqual(await waitForLines(53), ['one', ...oldLog.split('\n', 51), 'two']);
  });

  test('reads the end of the old log when it was moved while stat failed', async () => {
    fs.appendFileSync(file, 'one\n');
    await waitForLines(1);
    const stat = mock.method(fs.promises, 'stat', fail('EIO'));
    await delay(50);
    fs.appendFileSync(file, 'last line of the old log\n');
    moveLog('new\n');
    await delay(50);
    stat.mock.restore();
    assert.deepEqual(await waitForLines(3), ['one', 'last line of the old log', 'new']);
  });

  test('reads the end of the old log when a read failed', async () => {
    reader.errorRetryDelay = 100;
    const failOnce = () => mock.method(openedFiles.at(-1), 'read', fail('EIO'), { times: 1 });

    const read = failOnce();
    fs.appendFileSync(file, 'one\n');
    await waitFor(() => read.mock.callCount() > 0);
    fs.appendFileSync(file, 'two\n');
    moveLog('three\n');
    await waitForLines(3);

    failOnce();
    fs.appendFileSync(file, 'four\n');
    moveLog('five\n');
    assert.deepEqual(await waitForLines(5), ['one', 'two', 'three', 'four', 'five']);
  });

  test('closes the log on EPERM, so that Windows can finish deleting it', async () => {
    const stat = mock.method(fs.promises, 'stat', fail('EPERM'));
    await waitFor(() => !openedFiles.some(isOpen));
    assert.ok(!openedFiles.some(isOpen));
    fs.appendFileSync(file, 'one\n');
    stat.mock.restore();
    assert.deepEqual(await waitForLines(1), ['one']);
  });

  // Changes what stat reports, for the path and for files that are opened from now on.
  function changeStats(change) {
    const { stat, open } = fs.promises;
    mock.method(fs.promises, 'stat', async (...args) => change(await stat(...args)));
    mock.method(fs.promises, 'open', async (...args) => {
      const handle = await open(...args);
      const { stat } = handle;
      handle.stat = async (...options) => change(await stat.apply(handle, options));
      // On sshfs the files share a cache, so the old file has the content of the new one now.
      for (const old of openedFiles.slice(0, -1)) old.read = (...params) => handle.read(...params);
      return handle;
    });
  }
  // sshfs gives every file at the same path the same inode number.
  function keepInode() {
    const { ino } = fs.statSync(file, { bigint: true });
    changeStats((stats) => Object.assign(stats, { ino }));
  }

  test('follows a new log that has the inode number of the old one', async () => {
    keepInode();
    fs.appendFileSync(file, 'one\n');
    await waitForLines(1);
    fs.appendFileSync(file, 'last line of the old log\n');
    moveLog('new\n');
    await waitForLines(3);
    await delay(50);
    assert.deepEqual(received, ['one', 'last line of the old log', 'new']);
  });

  test('follows such a log when it is already longer than the old one', async () => {
    let stats = fs.statSync(file, { bigint: true });
    const { ino } = stats;
    changeStats(() => stats);
    await delay(50);
    // sshfs can return NUL bytes after the end of the old log.
    fs.appendFileSync(file, 'last line of the old log\n\0\0\0');
    moveLog(longLog);
    stats = Object.assign(fs.statSync(file, { bigint: true }), { ino });
    await waitForLines(201);
    assert.deepEqual(received, ['last line of the old log', ...newLines]);
  });

  test('reads no further than the size that stat reported', async () => {
    let cached = fs.statSync(file, { bigint: true });
    changeStats(() => cached);
    await delay(50);
    fs.appendFileSync(file, 'one\n');
    cached = fs.statSync(file, { bigint: true });
    fs.appendFileSync(file, 'two\n');
    await waitForLines(1);
    await delay(50);
    assert.deepEqual(received, ['one']);

    // Only a log that was moved is read to its real end.
    moveLog('three\n');
    cached = fs.statSync(file, { bigint: true });
    fs.appendFileSync(file, 'four\n');
    await waitForLines(3);
    await delay(50);
    assert.deepEqual(received, ['one', 'two', 'three']);
    cached = fs.statSync(file, { bigint: true });
    assert.deepEqual(await waitForLines(4), ['one', 'two', 'three', 'four']);
  });

  test('does not read the log again when an old size comes from a cache', async () => {
    fs.appendFileSync(file, 'one\n');
    await waitForLines(1);
    const cached = fs.statSync(file, { bigint: true });
    // A log that is missing is read to its real end, so further than the cached size.
    fs.renameSync(file, backup);
    fs.appendFileSync(backup, 'two\n');
    await waitForLines(2);
    changeStats(() => cached);
    fs.renameSync(backup, file);
    await delay(100);
    assert.deepEqual(received, ['one', 'two']);
    mock.restoreAll();
    fs.appendFileSync(file, 'three\n');
    assert.deepEqual(await waitForLines(3), ['one', 'two', 'three']);
  });

  for (const isMoved of [false, true])
    test(`reads a ${isMoved ? 'new' : 'truncated'} log that outgrew its cached size`, async () => {
      const stats = fs.statSync(file, { bigint: true });
      changeStats(() => stats);
      await delay(50);
      if (isMoved) fs.renameSync(file, backup);
      fs.writeFileSync(file, longLog);
      // The size is from right after the change, but the log is already longer than the old one.
      stats.size = 3n;
      await delay(50);
      stats.size = BigInt(longLog.length);
      await waitForLines(200);
      await delay(50);
      assert.deepEqual(received, newLines);
    });

  test('reads the end of the old log when stat shows the move later', async () => {
    fs.appendFileSync(file, 'one\n');
    await waitForLines(1);
    const cached = fs.statSync(file, { bigint: true });
    const stat = mock.method(fs.promises, 'stat', async () => cached);
    await delay(50);
    fs.appendFileSync(file, 'last line of the old log\n');
    moveLog('new\n');
    await delay(50);
    stat.mock.restore();
    assert.deepEqual(await waitForLines(3), ['one', 'last line of the old log', 'new']);
  });

  test('opens the log again when the open file became unusable', async () => {
    keepInode();
    fs.appendFileSync(file, 'one\n');
    await waitForLines(1);
    // As on sshfs after a reconnect.
    mock.method(openedFiles.at(-1), 'read', fail('EIO'));
    fs.appendFileSync(file, 'two\n');
    await waitForLines(2);
    mock.method(openedFiles.at(-1), 'read', fail('EIO'));
    moveLog(longLog);
    assert.deepEqual(await waitForLines(202), ['one', 'two', ...newLines]);
  });

  // Windows cannot overwrite the backup while the reader still has it open.
  test('stops cleanly at any moment', { skip: process.platform === 'win32' }, async () => {
    const { stat, open } = fs.promises;
    mock.method(fs.promises, 'stat', async (...args) => {
      const stats = await stat(...args);
      await delay(5);
      return stats;
    });
    mock.method(fs.promises, 'open', async (...args) => {
      const handle = await open(...args);
      await delay(5);
      return handle;
    });
    const data = `${'x'.repeat(200)}\n`.repeat(5000);
    for (let i = 0; i < 60; i++) {
      fs.appendFileSync(file, data);
      if (i % 3 === 0) moveLog(data);
      await delay(i % 30); // long enough to also stop while a new log is opened
      const stopped = reader.unwatch();
      fs.appendFileSync(file, data);
      await stopped;
      await reader.watch();
    }
    await reader.unwatch();

    received.length = 0;
    fs.appendFileSync(file, 'after unwatch\n');
    await delay(100);
    assert.deepEqual(received, []);
  });

  // Every call of open() takes the next one of these times.
  function slowOpen(...delays) {
    const { open } = fs.promises;
    mock.method(fs.promises, 'open', async (...args) => {
      const handle = await open(...args);
      await delay(delays.shift());
      return handle;
    });
  }

  test('a second watch() call stops the first one', async () => {
    // The first file is open after the second one, and then before it.
    slowOpen(30, 5, 5, 30);
    for (let i = 0; i < 2; i++) {
      received.length = 0;
      await Promise.all([reader.watch(), reader.watch()]);
      fs.appendFileSync(file, 'one\n');
      await waitForLines(1);
      await delay(50);
      assert.deepEqual(received, ['one']);
    }
  });

  test('unwatch() also stops a reader that is still opening the log', async () => {
    slowOpen(30, 30);
    for (const wait of [0, 10]) {
      const started = reader.watch();
      if (wait) await delay(wait);
      await reader.unwatch();
      await started;
      fs.appendFileSync(file, 'after unwatch\n');
      await delay(50);
      assert.deepEqual(received, []);
    }
  });

  test('accepts the poll interval as a string and has a default', () => {
    const interval = (pollInterval) =>
      new TailLogReader(() => {}, { logDir, filename: 'SquadGame.log', pollInterval }).pollInterval;
    assert.equal(interval('50'), 50);
    // setTimeout() would wait only 1 ms for most of these.
    for (const invalid of [undefined, null, '', 'fast', NaN, 0, -5, '-5', Infinity, 2 ** 31])
      assert.equal(interval(invalid), 100, `${invalid}`);
  });
});
