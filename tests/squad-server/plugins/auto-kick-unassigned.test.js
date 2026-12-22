import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import AutoKickUnassigned from '../../../squad-server/plugins/auto-kick-unassigned.js';

import { fakeServer, mountPlugin, settle } from '../../helpers/plugins.js';
import { EOS_1 } from '../../fixtures/ids.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

let server;
let player;

beforeEach(() => {
  player = { name: 'Player One', eosID: EOS_1, teamID: 1, squadID: null };
  server = fakeServer({ players: [player] });
});

async function mount(t, options = {}) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] });
  return mountPlugin(AutoKickUnassigned, server, { playerThreshold: -1, ...options });
}

// Steps of one second, so that the promises between two timers settle.
async function wait(t, ms) {
  for (let passed = 0; passed < ms; passed += SECOND) {
    t.mock.timers.tick(SECOND);
    await settle();
  }
}

const calls = (command) => server.calls.filter(([name]) => name === command);
const warnings = () => calls('warn').map(([, , message]) => message.match(/(\d\d:\d\d)$/)[1]);

describe('options', () => {
  test('uses the defaults for missing options', async (t) => {
    await mount(t);
    // Players are tracked after one minute.
    await wait(t, MINUTE);
    await wait(t, 359 * SECOND);
    assert.deepEqual(calls('kick'), []);
    assert.equal(calls('warn').length, 11);
    await wait(t, SECOND);
    assert.deepEqual(calls('kick'), [['kick', EOS_1, 'Unassigned - automatically removed']]);
  });

  test('uses the configured times', async (t) => {
    await mount(t, { unassignedTimer: 40, frequencyOfWarnings: 10 });
    await wait(t, MINUTE);
    await wait(t, 39 * SECOND);
    assert.deepEqual(warnings(), ['00:30', '00:20', '00:10']);
    assert.deepEqual(calls('kick'), []);
    await wait(t, SECOND);
    assert.equal(calls('kick').length, 1);
  });
});

test('frequencyOfWarnings 0 sends only the final warnings', async (t) => {
  await mount(t, { unassignedTimer: 40, frequencyOfWarnings: 0, finalWarnings: [5] });
  await wait(t, MINUTE);
  await wait(t, 40 * SECOND);
  assert.deepEqual(warnings(), ['00:05']);
  assert.equal(calls('kick').length, 1);
});

test('final warnings do not change the countdown of the regular warnings', async (t) => {
  await mount(t, { unassignedTimer: 100, frequencyOfWarnings: 30, finalWarnings: [80, 45, 5] });
  const kicked = [];
  server.on('PLAYER_AUTO_KICKED', (info) => kicked.push(info));
  await wait(t, MINUTE);
  await wait(t, 100 * SECOND);
  assert.deepEqual(warnings(), ['01:20', '01:10', '00:45', '00:40', '00:10', '00:05']);
  assert.equal(kicked[0].warnings, 6);
});

describe('PLAYER_SQUAD_CHANGE', () => {
  const squadChange = (oldSquadID, newSquadID) =>
    server.emit('PLAYER_SQUAD_CHANGE', {
      player: { ...player, squadID: newSquadID },
      oldSquadID,
      newSquadID
    });

  test('stops tracking a player that joined a squad', async (t) => {
    const plugin = await mount(t);
    await wait(t, MINUTE);
    assert.deepEqual(Object.keys(plugin.trackedPlayers), [EOS_1]);
    squadChange(null, 2);
    assert.deepEqual(plugin.trackedPlayers, {});
  });

  test('keeps tracking a player without a squad and ignores untracked players', async (t) => {
    const plugin = await mount(t);
    squadChange(null, 2);
    await wait(t, MINUTE);
    squadChange(2, null);
    assert.deepEqual(Object.keys(plugin.trackedPlayers), [EOS_1]);
  });
});

test('does not kick a player that joined a squad and is tracked again during the last check', async (t) => {
  const plugin = await mount(t, { unassignedTimer: 90 });
  await wait(t, MINUTE);
  await wait(t, 89 * SECOND);
  // The kick timer refreshes the player list. Before it is done, the player joins and leaves a squad.
  server.updatePlayerList = async () => {
    server.updatePlayerList = async () => {};
    plugin.untrackPlayer(EOS_1);
    await plugin.updateTrackingList();
  };
  await wait(t, SECOND);
  assert.deepEqual(Object.keys(plugin.trackedPlayers), [EOS_1]);
  assert.deepEqual(calls('kick'), []);
});

describe('NEW_GAME', () => {
  test('does not track players during the grace period', async (t) => {
    const plugin = await mount(t, { roundStartDelay: 150 });
    server.emit('NEW_GAME', {});
    await wait(t, 2 * MINUTE);
    assert.deepEqual(plugin.trackedPlayers, {});
    await wait(t, MINUTE);
    assert.deepEqual(Object.keys(plugin.trackedPlayers), [EOS_1]);
  });

  test('a second new game starts the grace period again', async (t) => {
    const plugin = await mount(t, { roundStartDelay: 150 });
    server.emit('NEW_GAME', {});
    await wait(t, 2 * MINUTE);
    server.emit('NEW_GAME', {});
    await wait(t, 2 * MINUTE);
    assert.deepEqual(plugin.trackedPlayers, {});
    await wait(t, MINUTE);
    assert.deepEqual(Object.keys(plugin.trackedPlayers), [EOS_1]);
  });
});

test('does not track players when a new game starts during an update', async (t) => {
  const plugin = await mount(t);
  let finish;
  server.updatePlayerList = () => new Promise((resolve) => (finish = resolve));
  await wait(t, MINUTE);
  server.emit('NEW_GAME', {});
  finish();
  await settle();
  assert.deepEqual(plugin.trackedPlayers, {});
});

describe('unmount', () => {
  test('stops the warnings and the kick', async (t) => {
    const plugin = await mount(t);
    await wait(t, MINUTE);
    await plugin.unmount();
    await wait(t, 10 * MINUTE);
    assert.deepEqual(server.calls, []);
  });

  test('stops an update that is waiting for the player list', async (t) => {
    const plugin = await mount(t);
    let finish;
    server.updatePlayerList = () => new Promise((resolve) => (finish = resolve));
    await wait(t, MINUTE);
    await plugin.unmount();
    finish();
    await settle();
    assert.deepEqual(plugin.trackedPlayers, {});
  });

  test('during the grace period does not block tracking after a remount', async (t) => {
    const plugin = await mount(t);
    server.emit('NEW_GAME', {});
    await plugin.unmount();
    await plugin.mount();
    await wait(t, MINUTE);
    assert.deepEqual(Object.keys(plugin.trackedPlayers), [EOS_1]);
  });
});

test('survives a failing tracking list update, and does not kick', async (t) => {
  await mount(t);
  await wait(t, MINUTE);
  server.getAdminsWithPermission = () => {
    throw new Error('no admins');
  };
  await wait(t, 7 * MINUTE);
  assert.deepEqual(calls('kick'), []);
});
