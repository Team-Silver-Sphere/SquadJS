import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import TailLogReader from '../../core/log-parser/log-readers/tail.js';
import { silenceLogger } from '../helpers/quiet-logger.js';

silenceLogger('LogParser');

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
  reader.restartDelay = 20;
  await reader.watch();
});
afterEach(async () => {
  mock.restoreAll();
  await reader.unwatch();
  fs.rmSync(logDir, { recursive: true, force: true });
});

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

  test('stops cleanly while a check is running and data is unread', async () => {
    const stat = fs.promises.stat;
    mock.method(fs.promises, 'stat', async (...args) => {
      await delay(5);
      return stat(...args);
    });
    for (let i = 0; i < 40; i++) {
      fs.appendFileSync(file, `${'x'.repeat(200)}\n`.repeat(1000));
      await delay(i % 12);
      await reader.unwatch();
      await reader.watch();
    }
    await reader.unwatch();
    await delay(100);
    received.length = 0;
    fs.appendFileSync(file, 'after unwatch\n');
    await delay(100);
    assert.deepEqual(received, []);
  });

  test('accepts the poll interval as a string and has a default', () => {
    const options = { logDir, filename: 'SquadGame.log' };
    assert.equal(new TailLogReader(() => {}, { ...options, pollInterval: '50' }).pollInterval, 50);
    assert.equal(new TailLogReader(() => {}, options).pollInterval, 100);
  });
});
