import { after, afterEach, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import Logger from 'core/logger';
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
  fs.writeFileSync(file, 'written before the start\n'.repeat(50)); // more than HEAD_SIZE
  received = [];
  reader = new TailLogReader((line) => received.push(line), {
    logDir,
    filename: 'SquadGame.log',
    pollInterval: 10
  });
  reader.slowPollInterval = 40;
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

// Another program moves the log to a backup file, and the game starts a new one.
function moveLog(newLog) {
  fs.renameSync(file, backup);
  fs.writeFileSync(file, newLog);
}
// A new log that is longer than the old one.
const newLines = Array.from({ length: 200 }, (_, i) => `new line ${i}`);
const longLog = `${newLines.join('\n')}\n`;

// For tests that need the open file of the log. On Windows the reader closes it after every check.
const testOpenLog = process.platform === 'win32' ? test.skip : test;

const fail =
  (syscall, code = 'EIO') =>
  async () => {
    throw Object.assign(new Error(`${code}: ${syscall}`), { code, syscall });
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

  testOpenLog('follows the log when it is moved to a backup and a new one starts', async () => {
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

    const stat = mock.method(fs.promises, 'stat', fail('stat'), { times: 1 });
    await waitFor(() => stat.mock.callCount() > 0);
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
    // The last line has no line break, and even its last character is incomplete.
    fs.appendFileSync(file, Buffer.from('one\nunfinished 王').subarray(0, -1));
    await waitForLines(1);
    await delay(50);
    const stat = mock.method(fs.promises, 'stat', fail('stat'));
    await delay(100);
    moveLog(longLog);
    stat.mock.restore();
    assert.deepEqual(await waitForLines(202), ['one', 'unfinished \ufffd', ...newLines]);
  });

  test('reads a new log that has the size of the old one', async () => {
    await delay(50); // until the reader knows the size
    const { size } = fs.statSync(file);
    moveLog('new\n'.padStart(size, 'x'));
    assert.deepEqual(await waitForLines(1), ['new'.padStart(size - 1, 'x')]);
  });

  test('reads a truncated log from its start', async () => {
    fs.appendFileSync(file, 'one\n');
    await waitForLines(1);
    fs.writeFileSync(file, 'new\n');
    assert.deepEqual(await waitForLines(2), ['one', 'new']);
  });

  test('reads a new log that has the size of the old one after the log was empty', async () => {
    fs.appendFileSync(file, 'one\n');
    await waitForLines(1);
    const { size } = fs.statSync(file);
    fs.truncateSync(file, 0);
    await delay(50); // until the reader has seen the empty log
    fs.writeFileSync(file, 'new\n'.padStart(size, 'x'));
    assert.deepEqual(await waitForLines(2), ['one', 'new'.padStart(size - 1, 'x')]);
  });

  test('reads a truncated log that is already longer than before', async () => {
    fs.writeFileSync(file, longLog);
    assert.deepEqual(await waitForLines(200), newLines);
  });

  test('continues with the same log when a tool copies it again', async () => {
    moveLog('one\n');
    await waitForLines(1);
    // rsync replaces the file, cp empties it first and then writes it part by part.
    moveLog('one\ntwo\n');
    await waitForLines(2);
    for (const part of ['', 'one\n', 'one\ntwo\nthree\n']) {
      await delay(50);
      fs.writeFileSync(file, part);
    }
    await waitForLines(3);
    await delay(50);
    assert.deepEqual(received, ['one', 'two', 'three']);
  });

  // Windows tools copy a file this way.
  test('waits for the lines when a tool sets the size of its copy first', async () => {
    const copy = `${fs.readFileSync(file)}one\ntwo\n`;
    fs.truncateSync(file, 0);
    const empty = fs.statSync(file, { bigint: true });
    mock.method(fs.promises, 'stat', async () => empty, { times: 1 });
    fs.truncateSync(file, copy.length);
    for (const length of [500, copy.length - 4, copy.length]) {
      await delay(50);
      fs.writeFileSync(file, copy.slice(0, length), { flag: 'r+' });
    }
    assert.deepEqual(await waitForLines(2), ['one', 'two']);
  });

  for (const end of ['', '\0\0\0\0'])
    test(`does not read a log again that lost its end in a crash${
      end && ' to NUL bytes'
    }`, async () => {
      fs.appendFileSync(file, 'one\ntwo\n');
      await waitForLines(2);
      const stat = mock.method(fs.promises, 'stat', fail('stat'));
      await delay(50);
      fs.truncateSync(file, fs.statSync(file).size - 4);
      fs.appendFileSync(file, end);
      stat.mock.restore();
      await delay(100);
      moveLog('new\n');
      assert.deepEqual(await waitForLines(3), ['one', 'two', 'new']);
    });

  testOpenLog('reads the end of the old log when it was moved while stat failed', async () => {
    fs.appendFileSync(file, 'one\n');
    await waitForLines(1);
    const stat = mock.method(fs.promises, 'stat', fail('stat'));
    await delay(50);
    fs.appendFileSync(file, 'last line of the old log\n');
    moveLog('new\n');
    await delay(50);
    stat.mock.restore();
    assert.deepEqual(await waitForLines(3), ['one', 'last line of the old log', 'new']);
  });

  testOpenLog('reads the end of the old log when it is moved just after an error', async () => {
    const { open } = fs.promises;
    mock.method(fs.promises, 'open', async (...args) => {
      await delay(50);
      return open(...args);
    });
    mock.method(fs.promises, 'stat', fail('stat'), { times: 1 });
    await delay(60);
    fs.appendFileSync(file, 'last line of the old log\n');
    moveLog('new\n');
    assert.deepEqual(await waitForLines(2), ['last line of the old log', 'new']);
  });

  testOpenLog('reads the old log on as long as the new one is empty', async () => {
    moveLog('');
    await delay(50);
    fs.appendFileSync(backup, 'last line of the old log\n');
    await waitForLines(1);
    fs.appendFileSync(file, 'new\n');
    assert.deepEqual(await waitForLines(2), ['last line of the old log', 'new']);
  });

  testOpenLog('reads the end of the old log when a read failed', async () => {
    const failOnce = () => mock.method(openedFiles.at(-1), 'read', fail('read'), { times: 1 });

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

  // Windows does not rename a file over one that is open.
  test('does not keep the log open on Windows', async (t) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    t.after(() => Object.defineProperty(process, 'platform', platform));
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    reader.slowPollInterval = 60000; // only SMB mounts are checked less often
    const copies = ['one\n', 'one\ntwo\n'];
    for (const [i, copy] of copies.entries()) {
      await waitFor(() => !openedFiles.some(isOpen));
      assert.ok(!openedFiles.some(isOpen));
      fs.writeFileSync(backup, copy);
      fs.renameSync(backup, file);
      await waitForLines(i + 1);
    }
    assert.deepEqual(received, ['one', 'two']);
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

  testOpenLog('follows a new log that has the inode number of the old one', async () => {
    keepInode();
    fs.appendFileSync(file, 'one\n');
    await waitForLines(1);
    fs.appendFileSync(file, 'last line of the old log\n');
    moveLog('new\n');
    await waitForLines(3);
    await delay(50);
    assert.deepEqual(received, ['one', 'last line of the old log', 'new']);
  });

  testOpenLog('follows such a log when it is already longer than the old one', async () => {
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

  test('does not read the log again when an old size comes from a cache', async () => {
    const cached = fs.statSync(file, { bigint: true });
    fs.appendFileSync(file, 'one\n');
    await waitForLines(1);
    changeStats(() => cached);
    await delay(50);
    mock.restoreAll();
    fs.appendFileSync(file, 'two\n');
    await waitForLines(2);
    await delay(50);
    assert.deepEqual(received, ['one', 'two']);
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

  testOpenLog('reads the end of the old log when stat shows the move later', async () => {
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
    mock.method(openedFiles.at(-1), 'read', fail('read'));
    fs.appendFileSync(file, 'two\n');
    await waitForLines(2);
    mock.method(openedFiles.at(-1), 'read', fail('read'));
    moveLog(longLog);
    assert.deepEqual(await waitForLines(202), ['one', 'two', ...newLines]);
  });

  // As long as a file is open on these mounts, its path leads to it, even when the log was moved,
  // and it has NUL bytes instead of new lines. SMB clients close a file later than the reader, and
  // most of them also hide the new size until then.
  for (const [name, type, closeDelay, hidesSize, realPath] of [
    ['9p', 0xef53, 0, false],
    ['SMB 1', 0xff534d42, 20, true],
    ['SMB 3', 0xfe534d42, 20, true],
    ['SMB 3 without a cache for sizes', 0xfe534d42, 20, false],
    ['SMB on Windows', 0, 20, true, '\\\\server\\logs\\SquadGame.log']
  ])
    test(`follows the log on a mount with ${name}`, async () => {
      await reader.unwatch();
      await waitFor(() => !openedFiles.some(isOpen));

      let log;
      let closeTime = 0;
      const look = () => {
        const stats = fs.statSync(file, { bigint: true });
        if (!openedFiles.some(isOpen) && Date.now() >= closeTime + closeDelay)
          log = { stats, content: fs.readFileSync(file) };
        const content = Buffer.alloc(Number(stats.size));
        log.content.copy(content);
        return { stats: hidesSize ? log.stats : { ...stats, ino: log.stats.ino }, content };
      };
      let lateLine = '';
      const { open } = fs.promises;
      mock.method(fs.promises, 'statfs', async () => ({ type }));
      // The log can be missing for a moment at the first call.
      mock.method(fs.promises, 'statfs', fail('statfs', 'ENOENT'), { times: 1 });
      mock.method(fs.promises, 'realpath', async () => realPath ?? file);
      mock.method(fs.promises, 'stat', async () => look().stats);
      mock.method(fs.promises, 'open', async (...args) => {
        look();
        const handle = await open(...args);
        fs.appendFileSync(file, lateLine);
        lateLine = '';
        const { close } = handle;
        handle.close = async () => {
          await close.call(handle);
          closeTime = Date.now();
        };
        handle.stat = async () => look().stats;
        handle.read = async (buffer, offset, length, position) => {
          const bytes = look().content.subarray(position, position + length);
          return { buffer, bytesRead: bytes.copy(buffer, offset) };
        };
        return handle;
      });

      await reader.watch();
      await delay(20); // the first check still uses the file that watch() opened
      fs.appendFileSync(file, 'one\n');
      await waitForLines(1);
      lateLine = 'three\n'; // written just after the log was opened
      fs.appendFileSync(file, 'two\n');
      await waitForLines(3);
      moveLog('new\n');
      await waitForLines(4);
      moveLog(longLog);
      assert.deepEqual(await waitForLines(204), ['one', 'two', 'three', 'new', ...newLines]);
    });

  test('works on a system without statfs', async () => {
    mock.method(fs.promises, 'statfs', fail('statfs', 'ENOSYS'));
    await reader.watch();
    fs.appendFileSync(file, 'one\n');
    assert.deepEqual(await waitForLines(1), ['one']);
  });

  test('skips NUL bytes in the log', async () => {
    fs.appendFileSync(file, 'one\n\0\0\0two\n');
    assert.deepEqual(await waitForLines(2), ['one', 'two']);
    // When a tool empties the log, the game continues at its old position.
    fs.truncateSync(file, 0);
    fs.truncateSync(file, 200000);
    fs.appendFileSync(file, 'three\n');
    assert.deepEqual(await waitForLines(3), ['one', 'two', 'three']);
  });

  testOpenLog('reads a line once that is written just after a tool emptied the log', async () => {
    fs.appendFileSync(file, 'one\n');
    await waitForLines(1);
    await delay(50);
    const { size } = fs.statSync(file);
    const [handle] = openedFiles;
    const { read } = handle;
    const readBeforeLine = async (...args) => {
      const result = await read.apply(handle, args);
      fs.truncateSync(file, size); // the game continues at its old position
      fs.appendFileSync(file, 'two\n');
      return result;
    };
    mock.method(handle, 'read', readBeforeLine, { times: 1 });
    fs.truncateSync(file, 0);
    await waitForLines(2);
    fs.appendFileSync(file, 'three\n');
    await waitForLines(3);
    await delay(50);
    assert.deepEqual(received, ['one', 'two', 'three']);
  });

  test('does not open or read the log while nothing changes', async () => {
    moveLog(longLog);
    await waitForLines(200);
    fs.truncateSync(file, 2000); // also when the size does not fit what was read
    await delay(50);
    const open = mock.method(fs.promises, 'open');
    const read = mock.method(openedFiles.at(-1), 'read');
    await delay(100);
    assert.equal(open.mock.callCount() + read.mock.callCount(), 0);
  });

  test('leaves no file open when the log cannot be read at the start', async () => {
    const { open } = fs.promises;
    for (const method of ['stat', 'read']) {
      const openBroken = async (...args) => {
        const handle = await open(...args);
        mock.method(handle, method, fail(method));
        return handle;
      };
      mock.method(fs.promises, 'open', openBroken, { times: 1 });
      await assert.rejects(reader.watch(), { syscall: method });
    }
    await waitFor(() => !openedFiles.some(isOpen));
    assert.ok(!openedFiles.some(isOpen));
  });

  test('logs an error once, and tries again less often until it is gone', async () => {
    const log = mock.method(Logger, 'verbose', () => {});
    for (const count of [1, 2]) {
      const stat = mock.method(fs.promises, 'stat', fail('stat'));
      await delay(200);
      assert.ok(stat.mock.callCount() > 1 && stat.mock.callCount() < 8, 'every 40 ms, not 10 ms');
      assert.equal(log.mock.callCount(), count);
      stat.mock.restore();
      await delay(100);
    }
    // While the log is replaced it can be missing, or locked on Windows. That is not an error.
    for (const code of ['ENOENT', 'EBUSY']) {
      const stat = mock.method(fs.promises, 'stat', fail('stat', code));
      await delay(200);
      assert.ok(stat.mock.callCount() > 8);
      assert.equal(log.mock.callCount(), 2);
      stat.mock.restore();
    }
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

  test('does nothing more after unwatch() during a read', async () => {
    const [handle] = openedFiles;
    const { read } = handle;
    const slowRead = mock.method(handle, 'read', async (...args) => {
      const result = await read.apply(handle, args);
      await delay(30);
      return result;
    });
    fs.appendFileSync(file, longLog.repeat(100)); // too long for one read
    // The first read is for the first bytes of the log.
    await waitFor(() => slowRead.mock.callCount() === 2);
    await reader.unwatch();
    await waitFor(() => !isOpen(handle));
    await delay(20); // enough time to open the log again by mistake
    assert.deepEqual(received, []);
    assert.equal(slowRead.mock.callCount(), 2);
    assert.equal(openedFiles.length, 1);
  });

  test('closes the log soon after unwatch(), also with a long poll interval', async () => {
    reader.pollInterval = 60000;
    const { stat } = fs.promises;
    mock.method(fs.promises, 'stat', async (...args) => {
      await delay(30);
      return stat(...args);
    });
    // During a check, and while the reader waits for the next one.
    for (const wait of [10, 60]) {
      await reader.watch();
      await delay(wait);
      await reader.unwatch();
      await waitFor(() => !openedFiles.some(isOpen));
      assert.ok(!openedFiles.some(isOpen));
    }
  });

  test('survives a file that cannot be closed properly', async () => {
    const [handle] = openedFiles;
    const { close } = handle;
    mock.method(handle, 'close', async () => {
      await close.call(handle);
      await fail('close')();
    });
    const log = mock.method(Logger, 'verbose', () => {});
    await reader.unwatch();
    await waitFor(() => !isOpen(handle));
    await delay(20); // an unhandled rejection fails the test
    assert.equal(log.mock.callCount(), 0);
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
