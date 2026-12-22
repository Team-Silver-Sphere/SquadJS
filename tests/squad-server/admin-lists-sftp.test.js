import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';

import ssh2 from 'ssh2';

import Logger from 'core/logger';
import fetchAdminLists from '../../squad-server/utils/admin-lists.js';
import { STEAM_1 } from '../fixtures/ids.js';

const { Server, utils } = ssh2;
const { OPEN_MODE, STATUS_CODE } = utils.sftp;
const PASSWORD = 'p@ss:w/rd#%x';
const CONTENT = Buffer.from(`Group=Admin:kick,ban\nAdmin=${STEAM_1}:Admin // Test\n`);

// 'ok' serves the file, 'refuse' rejects the SFTP request, 'ignore' never answers a read.
let mode;
let server;
let port;
const connections = new Set();
const logged = [];
const { verbose } = Logger;

before(async () => {
  Logger.verbose = (module, level, message) => logged.push(message);
  const { private: hostKey } = utils.generateKeyPairSync('ed25519');
  server = new Server({ hostKeys: [hostKey] }, (client) => {
    connections.add(client);
    client.on('error', () => {});
    client.on('close', () => connections.delete(client));
    client.on('authentication', (context) =>
      context.method === 'password' && context.username === 'user' && context.password === PASSWORD
        ? context.accept()
        : context.reject(['password'])
    );
    client.on('session', (accept) => {
      accept().on('sftp', (acceptSFTP, rejectSFTP) => {
        if (mode === 'refuse') return rejectSFTP();
        const sftp = acceptSFTP();
        const attributes = {
          mode: 0o100644,
          uid: 0,
          gid: 0,
          size: CONTENT.length,
          atime: 0,
          mtime: 0
        };
        sftp.on('OPEN', (id, name, flags) =>
          name === '/Squad Game/Admins.cfg' && flags & OPEN_MODE.READ
            ? sftp.handle(id, Buffer.from('h'))
            : sftp.status(id, STATUS_CODE.NO_SUCH_FILE)
        );
        sftp.on('FSTAT', (id) => sftp.attrs(id, attributes));
        sftp.on('STAT', (id) => sftp.attrs(id, attributes));
        sftp.on('LSTAT', (id) => sftp.attrs(id, attributes));
        sftp.on('READ', (id, handle, offset, length) => {
          if (mode === 'ignore') return;
          if (offset >= CONTENT.length) sftp.status(id, STATUS_CODE.EOF);
          else sftp.data(id, CONTENT.subarray(offset, offset + length));
        });
        sftp.on('CLOSE', (id) => sftp.status(id, STATUS_CODE.OK));
      });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  port = server.address().port;
});
after(() => {
  Logger.verbose = verbose;
  server.close();
});
afterEach(async () => {
  for (let i = 0; i < 100 && connections.size > 0; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(connections.size, 0, 'the connection was not closed');
  assert.ok(!logged.some((message) => message.includes(PASSWORD)), 'the password was logged');
  assert.ok(!logged.some((message) => message.includes(encodeURIComponent(PASSWORD))));
  logged.length = 0;
});

const list = (password, path, listPort = port) => [
  {
    type: 'sftp',
    source: `sftp://user:${encodeURIComponent(password)}@127.0.0.1:${listPort}${path}`
  }
];

describe('SFTP admin lists', () => {
  test('a wrong password loads no admins', async () => {
    mode = 'ok';
    assert.deepEqual(await fetchAdminLists(list('wrong', '/Squad%20Game/Admins.cfg')), {});
    assert.ok(logged.some((message) => message.startsWith('Error fetching sftp admin list')));
  });

  test('a missing file loads no admins', async () => {
    mode = 'ok';
    assert.deepEqual(await fetchAdminLists(list(PASSWORD, '/missing.cfg')), {});
  });

  test('a server that refuses SFTP loads no admins', async () => {
    mode = 'refuse';
    assert.deepEqual(await fetchAdminLists(list(PASSWORD, '/Squad%20Game/Admins.cfg')), {});
  });

  test('stops when the server does not answer in time', { timeout: 5000 }, async () => {
    mode = 'ignore';
    assert.deepEqual(await fetchAdminLists(list(PASSWORD, '/Squad%20Game/Admins.cfg'), 300), {});
    assert.ok(logged.some((message) => message.includes('No complete response within 300 ms')));
  });

  test(
    'stops when the host accepts the connection and stays silent',
    { timeout: 5000 },
    async () => {
      const sockets = [];
      const silent = net.createServer((socket) => {
        socket.on('error', () => {});
        sockets.push(socket);
      });
      silent.listen(0, '127.0.0.1');
      await once(silent, 'listening');
      const { port: silentPort } = silent.address();
      assert.deepEqual(await fetchAdminLists(list(PASSWORD, '/Admins.cfg', silentPort), 300), {});
      for (const socket of sockets) socket.destroy();
      silent.close();
    }
  );

  test('loads a list with special characters in the password and the path', async () => {
    mode = 'ok';
    const admins = await fetchAdminLists(list(PASSWORD, '/Squad%20Game/Admins.cfg'));
    assert.deepEqual(admins, { [STEAM_1]: { kick: true, ban: true } });
  });

  test('hides the password in an address with a missing colon', async () => {
    const source = `sftp//user:${encodeURIComponent(PASSWORD)}@127.0.0.1/Admins.cfg`;
    assert.deepEqual(await fetchAdminLists([{ type: 'sftp', source }]), {});
    assert.ok(logged.some((message) => message.includes('sftp//user:***@127.0.0.1')));
  });
});
