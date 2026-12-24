import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import CBLInfo from '../../../squad-server/plugins/cbl-info.js';

import {
  embedFields,
  fakeServer,
  mountDiscordPlugin,
  recordLogs,
  settle
} from '../../helpers/plugins.js';
import { EOS_1, STEAM_1 } from '../../fixtures/ids.js';

const player = { name: 'Player One', eosID: EOS_1, steamID: STEAM_1 };
const steamUser = {
  id: STEAM_1,
  name: 'Player One',
  avatarFull: 'https://example.com/avatar.jpg',
  reputationPoints: 8,
  riskRating: 3.5,
  reputationRank: 42,
  activeBans: { edges: [{ node: { id: '1' } }, { node: { id: '2' } }] },
  expiredBans: { edges: [{ node: { id: '3' } }] }
};

let server;

beforeEach(() => {
  server = fakeServer();
});

// Answers the requests to the Community Ban List and returns them.
function fakeCBL(t, body, status = 200) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url: String(url), ...JSON.parse(options.body) });
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json; charset=utf-8' }
    });
  });
  return requests;
}

async function connect(info = { player }) {
  server.emit('PLAYER_CONNECTED', { time: new Date('2026-01-01T12:00:00Z'), ...info });
  // The response is read in several steps.
  for (let i = 0; i < 5; i++) await settle();
}

describe('CBLInfo', () => {
  test('posts a player with a reputation of at least the threshold', async (t) => {
    const requests = fakeCBL(t, { data: { steamUser } });
    const { channel } = await mountDiscordPlugin(CBLInfo, server, { threshold: 6 });
    await connect();

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://communitybanlist.com/graphql');
    assert.deepEqual(requests[0].variables, { id: STEAM_1 });
    assert.match(requests[0].query, /steamUser\(id: \$id\)/);
    assert.equal(channel.sent.length, 1);
    const fields = embedFields(channel.sent[0]);
    assert.equal(fields['Reputation Points'], '8 (0 from this month)');
    assert.equal(fields['Active Bans'], '2');
    assert.equal(fields['Expired Bans'], '1');
  });

  test('looks up a player without a Steam ID by EOS ID', async (t) => {
    const requests = fakeCBL(t, { data: { steamUser: null } });
    const { channel } = await mountDiscordPlugin(CBLInfo, server, { threshold: 6 });
    await connect({ player: { name: 'Player One', eosID: EOS_1 } });
    assert.deepEqual(requests[0].variables, { id: EOS_1 });
    assert.equal(channel.sent.length, 0);
  });

  test('does not post a player below the threshold', async (t) => {
    const requests = fakeCBL(t, { data: { steamUser: { ...steamUser, reputationPoints: 5 } } });
    const { channel } = await mountDiscordPlugin(CBLInfo, server, { threshold: 6 });
    const logs = recordLogs(t);
    await connect();
    assert.equal(requests.length, 1);
    assert.equal(channel.sent.length, 0);
    assert.deepEqual(logs, []);
  });

  for (const [name, body, status, error] of [
    ['an HTTP error', { message: 'down' }, 503, /503/],
    ['a GraphQL error', { errors: [{ message: 'bad query' }] }, 200, /bad query/],
    ['an answer without data', { message: 'maintenance' }, 200, /without data: .*maintenance/]
  ])
    test(`logs ${name}`, async (t) => {
      fakeCBL(t, body, status);
      const { channel } = await mountDiscordPlugin(CBLInfo, server, { threshold: 6 });
      const logs = recordLogs(t);
      await connect();
      assert.equal(channel.sent.length, 0);
      assert.equal(logs.length, 1);
      assert.match(logs[0].message, /Failed to fetch Community Ban List data/);
      assert.match(logs[0].extras[0].message, error);
    });
});
