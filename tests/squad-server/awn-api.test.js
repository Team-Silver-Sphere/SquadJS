import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import AwnAPI from '../../squad-server/utils/awn-api.js';

import { captureLogger } from '../helpers/capture-logger.js';
import { fakeHTTP } from '../helpers/fake-http.js';

const OPTIONS = { orgID: '1', creds: { username: 'user', password: 'secret' } };

describe('AwnAPI', () => {
  test('a network error is returned like an error response', async (t) => {
    const logged = captureLogger(t);
    fakeHTTP(t, () => {
      throw new Error('connect ECONNREFUSED');
    });
    const awn = new AwnAPI(OPTIONS);

    await awn.auth(OPTIONS);
    assert.equal(awn.xAuthToken, null);
    assert.deepEqual(await awn.addAdmin('list', '1'), {
      status: null,
      statusText: 'connect ECONNREFUSED',
      error: 'connect ECONNREFUSED',
      success: false
    });
    assert.ok(logged.includes('ERROR: connect ECONNREFUSED'));
  });

  test('an error response keeps its status and error', async (t) => {
    captureLogger(t);
    fakeHTTP(t, () => ({ status: 404, data: { error: 'no such list' } }));
    const ret = await new AwnAPI(OPTIONS).getAdminList('list');
    assert.equal(ret.status, 404);
    assert.equal(ret.error, 'no such list');
    assert.equal(ret.success, false);
  });

  test('the password and the access token are sent but not logged', async (t) => {
    const logged = captureLogger(t, 4);
    let sent;
    fakeHTTP(t, (config) => {
      sent = config.data;
      return { data: { valid: true, accessToken: 'abc123' } };
    });
    const awn = new AwnAPI(OPTIONS);
    await awn.auth(OPTIONS);

    assert.equal(JSON.parse(sent).password, 'secret');
    assert.equal(awn.xAuthToken, 'abc123');
    assert.match(logged.join('\n'), /"username":"user"/);
    assert.doesNotMatch(logged.join('\n'), /secret|abc123/);
  });
});
