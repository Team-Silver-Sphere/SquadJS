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
let reader;
let received;
beforeEach(async () => {
  logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'squadjs-tail-'));
  file = path.join(logDir, 'SquadGame.log');
  fs.writeFileSync(file, 'written before the start\n');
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
  for (let i = 0; i < 100 && openedFiles.some(isOpen); i++) await delay(10);
  const leftOpen = openedFiles.splice(0).filter(isOpen);
  fs.rmSync(logDir, { recursive: true, force: true });
  assert.equal(leftOpen.length, 0, 'a log file was left open');
});
// A reader that was not stopped would keep the test process running.
after(() => setTimeout(() => process.exit(1), 5000).unref());

async function waitForLines(count) {
  for (let i = 0; i < 300 && received.length < count; i++) await delay(10);
  return received;
}

describe('TailLogReader', () => {
  test('reads only lines written after the start', async () => {
    fs.appendFileSync(file, 'one\r\ntwo\n');
    assert.deepEqual(await waitForLines(2), ['one', 'two']);
  });

  test('follows the log when the game moves it to a backup and starts a new one', async () => {
    fs.appendFileSync(file, 'one\n');
    await waitForLines(1);

    fs.appendFileSync(file, 'last line of the old log\n');
    fs.renameSync(file, path.join(logDir, 'SquadGame-backup.log'));
    fs.writeFileSync(file, 'new\n');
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
    const stat = mock.method(fs.promises, 'stat', async () => {
      throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
    });
    await delay(100);
    fs.renameSync(file, path.join(logDir, 'SquadGame-backup.log'));
    const lines = Array.from({ length: 50 }, (_, i) => `new line ${i}`);
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
    stat.mock.restore();
    assert.deepEqual(await waitForLines(52), ['one', 'unfinished', ...lines]);
  });

  test('reads a truncated log from its start', async () => {
    fs.appendFileSync(file, 'one\n');
    await waitForLines(1);
    fs.writeFileSync(file, 'new\n');
    assert.deepEqual(await waitForLines(2), ['one', 'new']);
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
      if (i % 3 === 0) {
        fs.renameSync(file, path.join(logDir, 'SquadGame-backup.log'));
        fs.writeFileSync(file, data);
      }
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
