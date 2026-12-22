import { afterEach, beforeEach, describe, test } from 'node:test';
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
  await reader.watch();
});
afterEach(async () => {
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
});
