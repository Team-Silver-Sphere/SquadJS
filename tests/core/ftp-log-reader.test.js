import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';

import FTPLogReader from '../../core/log-parser/log-readers/ftp.js';
import FakeFTPServer, { OTHER_ADDRESS, canUseOtherAddress } from '../helpers/fake-ftp-server.js';

const LOG = '/SquadGame/Saved/Logs/SquadGame.log';

// ftp-tail writes what it downloads to a file in the current directory.
const startDirectory = process.cwd();
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'squadjs-ftp-'));
before(() => process.chdir(directory));
after(() => {
  process.chdir(startDirectory);
  fs.rmSync(directory, { recursive: true });
});

async function readLog({ log = LOG, ...options } = {}) {
  const server = new FakeFTPServer({
    user: 'user',
    password: 'password',
    files: { [log]: 'first\r\nsecond\r\n' },
    ...options
  });
  await server.listen();

  const lines = [];
  const reader = new FTPLogReader(
    (line) => {
      lines.push(line);
      if (line === 'second') server.files[log] += 'third\r\n';
    },
    {
      ftp: {
        host: '127.0.0.1',
        port: server.port,
        user: 'user',
        password: 'password',
        encoding: options.encoding
      },
      fetchInterval: 5,
      logDir: path.dirname(log),
      filename: path.basename(log)
    }
  );

  try {
    await reader.watch();
    for (let i = 0; i < 300 && !lines.includes('third'); i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    await reader.unwatch();
  } finally {
    await server.close();
  }
  return lines;
}

describe('FTP log reader', () => {
  test('emits the lines of the log and the lines added later', async () => {
    assert.deepEqual(await readLog(), ['first', 'second', 'third']);
  });

  test('reads from a server that announces another address', async (t) => {
    if (!(await canUseOtherAddress())) return t.skip(`needs the address ${OTHER_ADDRESS}`);
    const options = { supportsEPSV: false, dataAddress: OTHER_ADDRESS };
    assert.deepEqual(await readLog(options), ['first', 'second', 'third']);
  });

  test('uses the encoding of the config', async () => {
    const options = { log: '/Überwachung/SquadGame.log', encoding: 'latin1' };
    assert.deepEqual(await readLog(options), ['first', 'second', 'third']);
  });

  test('uses the timeout of the config', { timeout: 5000 }, async (t) => {
    const server = net.createServer(); // accepts connections, but never answers
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());

    const ftp = { host: '127.0.0.1', port: server.address().port, timeout: 100 };
    const reader = new FTPLogReader(() => {}, { ftp, logDir: '/', filename: 'SquadGame.log' });
    await assert.rejects(reader.watch(), /Timeout/);
  });
});
