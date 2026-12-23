import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { once } from 'node:events';

import Logger from 'core/logger';
import fetchAdminLists from '../../squad-server/utils/admin-lists.js';
import { STEAM_1 } from '../fixtures/ids.js';

const PASSWORD = 'p@ss:w/rd#%x';
const LOGIN = `Basic ${Buffer.from(`user:${PASSWORD}`).toString('base64')}`;
const CONTENT = `Group=Admin:kick,ban\nAdmin=${STEAM_1}:Admin // Test\n`;
const admins = { [STEAM_1]: { kick: true, ban: true } };

const logged = [];
const { verbose } = Logger;
let server;
let respond;

before(async () => {
  Logger.verbose = (module, level, message) => logged.push(message);
  server = http.createServer((request, response) => respond(request, response));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
});
after(() => {
  Logger.verbose = verbose;
  server.close();
  server.closeAllConnections();
});
afterEach(() => {
  assert.ok(!logged.some((message) => message.includes(PASSWORD)), 'the password was logged');
  assert.ok(!logged.some((message) => message.includes(encodeURIComponent(PASSWORD))));
  logged.length = 0;
});

const source = (path) =>
  `http://user:${encodeURIComponent(PASSWORD)}@127.0.0.1:${server.address().port}${path}`;
const fetchList = (path, timeout) =>
  fetchAdminLists([{ type: 'remote', source: source(path) }], timeout);

describe('remote admin lists', () => {
  test('logs in with the user and password of the address', async () => {
    respond = (request, response) => {
      response.statusCode = request.headers.authorization === LOGIN ? 200 : 401;
      response.end(CONTENT);
    };
    assert.deepEqual(await fetchList('/login.cfg'), admins);
  });

  // Servers pick one of the encodings that the request offers.
  test('reads a compressed list', async () => {
    const encoders = { br: zlib.brotliCompressSync, gzip: zlib.gzipSync };
    for (const [encoding, compress] of Object.entries(encoders)) {
      let offered;
      respond = (request, response) => {
        offered = request.headers['accept-encoding'] ?? '';
        response.setHeader('content-encoding', encoding);
        response.end(compress(CONTENT));
      };
      assert.deepEqual(await fetchList(`/${encoding}.cfg`), admins);
      assert.ok(offered.includes(encoding), `${encoding} is not offered`);
    }
  });

  test('an error response loads no admins', async () => {
    respond = (request, response) => {
      response.statusCode = 404;
      response.end('Not found');
    };
    assert.deepEqual(await fetchList('/missing.cfg'), {});
    assert.ok(logged.some((message) => message.endsWith('Request failed with status code 404')));
  });

  test('an invalid address loads no admins', async () => {
    const list = { type: 'remote', source: source('/').replace(/:\d+\//, ':99999/') };
    assert.deepEqual(await fetchAdminLists([list]), {});
    assert.ok(logged.some((message) => message.startsWith('Error fetching remote admin list')));
  });

  test('stops when the server does not answer in time', { timeout: 5000 }, async () => {
    respond = () => {};
    assert.deepEqual(await fetchList('/slow.cfg', 300), {});
  });

  test('stops when the list does not arrive in time', { timeout: 5000 }, async () => {
    respond = (request, response) => response.write(CONTENT);
    assert.deepEqual(await fetchList('/stalled.cfg', 300), {});
  });
});
