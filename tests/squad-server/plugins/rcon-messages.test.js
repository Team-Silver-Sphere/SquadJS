// Plugins that send RCON commands on a timer or for a chat command. A command rejects while the
// Squad server is down.
import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import ChatCommands from '../../../squad-server/plugins/chat-commands.js';
import FogOfWar from '../../../squad-server/plugins/fog-of-war.js';
import IntervalledBroadcasts from '../../../squad-server/plugins/intervalled-broadcasts.js';
import SeedingMode from '../../../squad-server/plugins/seeding-mode.js';

import { fakeServer, mountPlugin, settle } from '../../helpers/plugins.js';
import { EOS_1 } from '../../fixtures/ids.js';

let server;

beforeEach(() => {
  server = fakeServer({ a2sPlayerCount: 10 });
});

const mockTimers = (t) => t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });

describe('SeedingMode', () => {
  const options = { interval: 1000, seedingMessage: 'seeding', liveMessage: 'live' };

  test('broadcasts by player count', async (t) => {
    mockTimers(t);
    await mountPlugin(SeedingMode, server, options);
    for (const playerCount of [0, 49, 51, 52]) {
      server.a2sPlayerCount = playerCount;
      t.mock.timers.tick(1000);
    }
    assert.deepEqual(server.calls, [
      ['broadcast', 'seeding'],
      ['broadcast', 'live']
    ]);
  });

  test('survives broadcasts while RCON is down', async (t) => {
    mockTimers(t);
    await mountPlugin(SeedingMode, server, options);
    server.rconError = new Error('Not connected.');
    t.mock.timers.tick(1000);
    server.a2sPlayerCount = 51;
    t.mock.timers.tick(1000);
    await settle();
    assert.equal(server.calls.length, 2);
  });

  test('waits waitTimeOnNewGame seconds after a new game', async (t) => {
    mockTimers(t);
    await mountPlugin(SeedingMode, server, { ...options, waitTimeOnNewGame: 5 });
    server.emit('NEW_GAME', {});
    t.mock.timers.tick(4999);
    assert.equal(server.calls.length, 0);
    t.mock.timers.tick(1001);
    assert.equal(server.calls.length, 1);
  });

  test('waits the whole time after the last of two new games', async (t) => {
    mockTimers(t);
    await mountPlugin(SeedingMode, server, { ...options, waitTimeOnNewGame: 5 });
    server.emit('NEW_GAME', {});
    t.mock.timers.tick(3500);
    server.emit('NEW_GAME', {});
    t.mock.timers.tick(4999);
    assert.equal(server.calls.length, 0);
    t.mock.timers.tick(1001);
    assert.equal(server.calls.length, 1);
  });

  test('broadcasts again after it was unmounted during the wait', async (t) => {
    mockTimers(t);
    const plugin = await mountPlugin(SeedingMode, server, options);
    server.emit('NEW_GAME', {});
    await plugin.unmount();
    t.mock.timers.tick(1000);
    assert.equal(server.calls.length, 0);
    await plugin.mount();
    t.mock.timers.tick(1000);
    assert.equal(server.calls.length, 1);
  });
});

describe('IntervalledBroadcasts', () => {
  test('sends the broadcasts in turn', async (t) => {
    mockTimers(t);
    await mountPlugin(IntervalledBroadcasts, server, { broadcasts: ['a', 'b'], interval: 1000 });
    for (let i = 0; i < 3; i++) {
      t.mock.timers.tick(1000);
      await settle();
    }
    assert.deepEqual(
      server.calls.map(([, message]) => message),
      ['a', 'b', 'a']
    );
  });

  test('sends nothing without broadcasts', async (t) => {
    mockTimers(t);
    await mountPlugin(IntervalledBroadcasts, server, { broadcasts: [], interval: 1000 });
    t.mock.timers.tick(1000);
    await settle();
    assert.deepEqual(server.calls, []);
  });

  test('survives broadcasts while RCON is down', async (t) => {
    mockTimers(t);
    await mountPlugin(IntervalledBroadcasts, server, { broadcasts: ['a'], interval: 1000 });
    server.rconError = new Error('Not connected.');
    t.mock.timers.tick(1000);
    await settle();
    assert.equal(server.calls.length, 1);
  });
});

describe('ChatCommands', () => {
  const info = { chat: 'ChatAll', name: 'Player One', eosID: EOS_1, message: '' };
  const player = { name: 'Player One', eosID: EOS_1 };

  const mount = (...commands) => mountPlugin(ChatCommands, server, { commands });

  async function send(command, data = {}) {
    server.emit(`CHAT_COMMAND:${command}`, { ...info, player, ...data });
    await settle();
  }

  test('warns the player or broadcasts', async () => {
    await mount(
      { command: ['Discord', 'dc'], type: 'warn', response: 'link', ignoreChats: [] },
      { command: 'rules', type: 'broadcast', response: 'be nice', ignoreChats: ['ChatAll'] }
    );
    await send('discord');
    await send('dc');
    await send('rules');
    await send('rules', { chat: 'ChatAdmin' });
    assert.deepEqual(server.calls, [
      ['warn', EOS_1, 'link'],
      ['warn', EOS_1, 'link'],
      ['broadcast', 'be nice']
    ]);
  });

  test('works for a command without ignoreChats', async () => {
    await mount({ command: 'rules', type: 'warn', response: 'be nice' });
    await send('rules');
    assert.deepEqual(server.calls, [['warn', EOS_1, 'be nice']]);
  });

  test('warns a player that is not in the player list', async () => {
    await mount({ command: 'rules', type: 'warn', response: 'be nice', ignoreChats: [] });
    await send('rules', { player: null });
    assert.deepEqual(server.calls, [['warn', EOS_1, 'be nice']]);
  });

  test('survives commands while RCON is down', async () => {
    server.rconError = new Error('Not connected.');
    await mount(
      { command: 'a', type: 'warn', response: 'a', ignoreChats: [] },
      { command: 'b', type: 'broadcast', response: 'b', ignoreChats: [] }
    );
    await send('a');
    await send('b');
    assert.equal(server.calls.length, 2);
  });

  test('stops after unmount and answers once after a remount', async () => {
    const plugin = await mount({ command: ['a', 'b'], type: 'broadcast', response: 'a' });
    await plugin.unmount();
    await send('a');
    await send('b');
    assert.equal(server.calls.length, 0);
    await plugin.mount();
    await send('a');
    assert.equal(server.calls.length, 1);
  });
});

describe('FogOfWar', () => {
  test('sets the mode once after two new games', async (t) => {
    mockTimers(t);
    await mountPlugin(FogOfWar, server, { mode: 2, delay: 1000 });
    server.emit('NEW_GAME', {});
    t.mock.timers.tick(500);
    server.emit('NEW_GAME', {});
    t.mock.timers.tick(999);
    assert.deepEqual(server.calls, []);
    t.mock.timers.tick(1);
    assert.deepEqual(server.calls, [['setFogOfWar', 2]]);
  });

  test('does not set the mode after unmount', async (t) => {
    mockTimers(t);
    const plugin = await mountPlugin(FogOfWar, server, { delay: 1000 });
    server.emit('NEW_GAME', {});
    await plugin.unmount();
    t.mock.timers.tick(1000);
    assert.deepEqual(server.calls, []);
  });
});
