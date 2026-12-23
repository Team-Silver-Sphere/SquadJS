import { after, afterEach, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';

import Logger from 'core/logger';
import fetchAdminLists from '../../squad-server/utils/admin-lists.js';
import FakeFTPServer, { OTHER_ADDRESS, canUseOtherAddress } from '../helpers/fake-ftp-server.js';
import { STEAM_1 } from '../fixtures/ids.js';

const PASSWORD = 'pa ss%w';
const FILES = {
  '/Squad Game/Admins.cfg': `Group=Admin:kick,ban\nAdmin=${STEAM_1}:Admin // Test\n`
};

const logged = [];
const { verbose } = Logger;
let server;

before(() => {
  Logger.verbose = (module, level, message) => logged.push(message);
});
after(() => {
  Logger.verbose = verbose;
});
afterEach(async () => {
  await server.close();
  assert.ok(!logged.some((message) => message.includes(encodeURI(PASSWORD))));
  logged.length = 0;
});

async function fetchList(options, password = PASSWORD) {
  server = new FakeFTPServer({ user: 'user', password: PASSWORD, files: FILES, ...options });
  await server.listen();
  const login = `user:${encodeURI(password)}`;
  const source = `ftp://${login}@127.0.0.1:${server.port}/Squad Game/Admins.cfg`;
  return await fetchAdminLists([{ type: 'ftp', source }]);
}

describe('FTP admin lists', () => {
  const admins = { [STEAM_1]: { kick: true, ban: true } };

  test('loads a list', async () => {
    assert.deepEqual(await fetchList(), admins);
  });

  test('loads a list from a server without EPSV', async () => {
    assert.deepEqual(await fetchList({ supportsEPSV: false }), admins);
  });

  test('loads a list from a server that announces another address', async (t) => {
    if (!(await canUseOtherAddress())) return t.skip(`needs the address ${OTHER_ADDRESS}`);
    const options = { supportsEPSV: false, dataAddress: OTHER_ADDRESS };
    assert.deepEqual(await fetchList(options), admins);
  });

  test('a wrong password loads no admins', async () => {
    assert.deepEqual(await fetchList({}, 'wrong'), {});
    assert.ok(logged.some((message) => message.includes('530 Login incorrect')));
  });
});
