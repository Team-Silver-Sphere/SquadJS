import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Client as FTPClient } from 'basic-ftp';

import fetchAdminLists from '../../squad-server/utils/admin-lists.js';

import { STEAM_1 } from '../fixtures/ids.js';
import { captureLogger } from '../helpers/capture-logger.js';
import { fakeHTTP } from '../helpers/fake-http.js';

const LIST = `Group=Admin:kick,ban\nAdmin=${STEAM_1}:Admin // someone\n`;
const PERMS = { [STEAM_1]: { kick: true, ban: true } };

describe('remote admin lists', () => {
  test('a JSON answer with status 200 is an error and the last list is used', async (t) => {
    const logged = captureLogger(t);
    let data = '{"error":"not found"}';
    fakeHTTP(t, () => ({ data }));
    const lists = [{ type: 'remote', source: 'https://lists.invalid/json' }];

    assert.deepEqual(await fetchAdminLists(lists), {});
    assert.ok(logged.some((message) => /Error fetching remote admin list/.test(message)));

    data = LIST;
    assert.deepEqual(await fetchAdminLists(lists), PERMS);
    data = '[]';
    assert.deepEqual(await fetchAdminLists(lists), PERMS);
  });
});

describe('FTP admin lists', () => {
  // Fetches the list and returns how the FTP client was used, and what was logged.
  async function fetchFTP(t, source, error) {
    const logged = captureLogger(t);
    const used = {};
    t.mock.method(FTPClient.prototype, 'access', async (options) => {
      if (error) throw error;
      Object.assign(used, options);
    });
    t.mock.method(FTPClient.prototype, 'downloadTo', async (stream, remotePath) => {
      used.path = remotePath;
      stream.write(LIST);
    });
    const admins = await fetchAdminLists([{ type: 'ftp', source }]);
    return { admins, used, logged: logged.join('\n') };
  }

  for (const [label, source, password] of [
    ['a plain password', 'ftp://user:secret@host.invalid:2121/a/admins.cfg', 'secret'],
    [
      'percent-encoded',
      'ftp://user:p%40s%3As%2Fw%25d%23@host.invalid:2121/a/admins.cfg',
      'p@s:s/w%d#'
    ],
    ['raw @ and :', 'ftp://user:p@s:s@host.invalid:2121/a/admins.cfg', 'p@s:s'],
    ['raw /, # and ?', 'ftp://user:p/s#s?@host.invalid:2121/a/admins.cfg', 'p/s#s?'],
    ['a raw %', 'ftp://user:100%x@host.invalid:2121/a/admins.cfg', '100%x']
  ]) {
    test(`password: ${label}`, async (t) => {
      const { admins, used, logged } = await fetchFTP(t, source);
      assert.deepEqual(used, {
        host: 'host.invalid',
        port: '2121',
        user: 'user',
        password,
        path: '/a/admins.cfg'
      });
      assert.deepEqual(admins, PERMS);
      assert.ok(!logged.includes(password), logged);
    });
  }

  test('an @ in the path does not end the host part', async (t) => {
    const { used } = await fetchFTP(t, 'ftp://user:secret@host.invalid/a@b/admins.cfg');
    assert.equal(used.host, 'host.invalid');
    assert.equal(used.port, 21);
    assert.equal(used.path, '/a@b/admins.cfg');
  });

  test('no part of the password is logged when the fetch fails', async (t) => {
    const source = 'ftp://user:one@two/three#four@host.invalid/failing.cfg';
    const { admins, logged } = await fetchFTP(t, source, new Error(`cannot open ${source}`));
    assert.deepEqual(admins, {});
    assert.match(logged, /user:\*\*\*@host\.invalid\/failing\.cfg/);
    assert.doesNotMatch(logged, /one|two|three|four/);
  });

  test('a user name with a raw @', async (t) => {
    const { admins, used } = await fetchFTP(t, 'ftp://me@example.com:secret@host.invalid/list.cfg');
    assert.equal(used.host, 'host.invalid');
    assert.equal(used.user, 'me@example.com');
    assert.equal(used.password, 'secret');
    assert.deepEqual(admins, PERMS);
  });

  for (const [source, shown] of [
    ['ftp://me@example.com:S3cret@host/f1.cfg', 'ftp://me@example.com:***@host/f1.cfg'],
    ['ftp://dom/user:S3cret@host/f2.cfg', 'ftp://dom/user:***@host/f2.cfg'],
    ['sftp://me@example.com:S3cret@host/f3.cfg', 'sftp://me@example.com:***@host/f3.cfg'],
    ['FTP://me@example.com:S3cret@host/f4.cfg', 'FTP://me@example.com:***@host/f4.cfg'],
    // Mistyped addresses
    ['ftp:/user:S3cret@host/f5.cfg', 'ftp:/user:***@host/f5.cfg'],
    ['ftp:user:S3cret@host/f6.cfg', 'ftp:user:***@host/f6.cfg'],
    ['ftp//user:S3cret@host/f7.cfg', 'ftp//user:***@host/f7.cfg'],
    ['me@example.com:S3cret@host/f8.cfg', 'me@example.com:***@host/f8.cfg']
  ]) {
    test(`a failed fetch logs no password: ${source}`, async (t) => {
      const { logged } = await fetchFTP(t, source, new Error(`cannot open ${source}`));
      assert.ok(logged.includes(`Error fetching ftp admin list: ${shown}: `), logged);
      assert.ok(!logged.includes('S3cret'), logged);
    });
  }
});
