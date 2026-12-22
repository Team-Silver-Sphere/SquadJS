import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import { afterEach, beforeEach, describe, test } from 'node:test';

import Sequelize from 'sequelize';

import DBLog from '../../../squad-server/plugins/db-log.js';
import { EOS_1, EOS_2, IP_1, STEAM_1, STEAM_2 } from '../../fixtures/ids.js';
import { silenceLogger } from '../../helpers/quiet-logger.js';

silenceLogger('DBLog');

let database;
let server;
beforeEach(() => {
  database = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  server = Object.assign(new EventEmitter(), { id: 1, serverName: 'Test server' });
});
afterEach(() => database.close());

// Creates the plugin on the in-memory database, the way the factory and index.js do.
async function startPlugin() {
  const plugin = new DBLog(server, { database: 'sqlite' }, { sqlite: database });
  await plugin.prepareToMount();
  await plugin.mount();
  return plugin;
}

const time = new Date('2026-10-01T12:00:00Z');
const player1 = { eosID: EOS_1, steamID: STEAM_1, name: 'TestPlayerOne', teamID: 1, squadID: 1 };
const player2 = { eosID: EOS_2, steamID: STEAM_2, name: 'TestVictim', teamID: 2, squadID: 1 };
const newGame = { time, dlc: 'Game', mapClassname: 'Narva', layerClassname: 'Narva_AAS_v1' };
const events = {
  TICK_RATE: { time, tickRate: 50 },
  UPDATED_A2S_INFORMATION: { a2sPlayerCount: 1, publicQueue: 0, reserveQueue: 0 },
  NEW_GAME: newGame,
  PLAYER_CONNECTED: { player: player1, ip: IP_1 },
  PLAYER_WOUNDED: { time, attacker: player1, victim: player2 },
  PLAYER_DIED: { time, attacker: player1, victim: player2 },
  PLAYER_REVIVED: { time, attacker: player1, victim: player2, reviver: player2 }
};

// Calls the listeners of an event and waits for them, which emit() does not do.
const send = (event, data = events[event]) =>
  Promise.all(server.listeners(event).map((listener) => listener(data)));

describe('unmount', () => {
  test('removes every listener', async () => {
    const plugin = await startPlugin();
    assert.equal(server.eventNames().length, 7);
    await plugin.unmount();
    assert.deepEqual(server.eventNames(), []);
  });
});

describe('errors', () => {
  for (const event of Object.keys(events))
    test(`${event} does not reject when the database fails`, async (t) => {
      const plugin = await startPlugin();
      const verbose = t.mock.method(plugin, 'verbose', () => {});
      const query = t.mock.method(database, 'query', async () => {
        throw new Error('server has gone away');
      });
      await send(event);
      assert.equal(verbose.mock.callCount(), 1);
      assert.match(verbose.mock.calls[0].arguments[1], /server has gone away/);

      query.mock.restore();
      await send(event);
      assert.equal(verbose.mock.callCount(), 1);
    });

  test('events are not logged to the previous match when saving a new match fails', async (t) => {
    const plugin = await startPlugin();
    await send('NEW_GAME');
    const create = t.mock.method(plugin.models.Match, 'create', async () => {
      throw new Error('server has gone away');
    });
    await send('NEW_GAME');
    create.mock.restore();
    await send('TICK_RATE');
    assert.equal((await plugin.models.TickRate.findOne()).match, null);
  });

  test('PLAYER_CONNECTED without a player saves nothing', async (t) => {
    const plugin = await startPlugin();
    const verbose = t.mock.method(plugin, 'verbose', () => {});
    await send('PLAYER_CONNECTED', { player: null, ip: IP_1 });
    assert.equal(await plugin.models.Player.count(), 0);
    assert.equal(verbose.mock.callCount(), 0);
  });
});

describe('players', () => {
  let plugin;
  beforeEach(async () => {
    plugin = await startPlugin();
    plugin.verbose = (level, message) => assert.fail(message);
  });

  const connect = (player, ip = IP_1) => send('PLAYER_CONNECTED', { player, ip });
  const wound = (attacker) => send('PLAYER_WOUNDED', { time, attacker });
  const players = () =>
    plugin.models.Player.findAll({
      attributes: ['eosID', 'steamID', 'lastName', 'lastIP'],
      order: ['id'],
      raw: true
    });
  const withoutSteamID = { ...player1, steamID: undefined };
  const row = { eosID: EOS_1, steamID: STEAM_1, lastName: player1.name, lastIP: IP_1 };

  test('a new name updates the row and keeps the IP', async () => {
    await connect(player1);
    await wound({ ...player1, name: 'NewName' });
    assert.deepEqual(await players(), [{ ...row, lastName: 'NewName' }]);
  });

  test('a player saved with only an EOS ID gets their Steam ID', async () => {
    await connect(withoutSteamID);
    await wound(player1);
    assert.deepEqual(await players(), [row]);
    assert.equal((await plugin.models.Wound.findOne()).attacker, STEAM_1);
  });

  test('a player saved with only a Steam ID gets their EOS ID', async () => {
    await plugin.models.Player.create({ steamID: STEAM_1 });
    await connect(player1);
    assert.deepEqual(await players(), [row]);
  });

  test('a row for each ID of the same player becomes one row', async () => {
    await plugin.models.Player.create({ steamID: STEAM_1 });
    await connect(withoutSteamID);
    await wound(player1);
    assert.deepEqual(await players(), [row]);
  });

  test('a player seen without a Steam ID keeps the saved one', async () => {
    await connect(player1);
    await connect(withoutSteamID);
    assert.deepEqual(await players(), [row]);
  });

  test('an EOS ID that moves to another Steam ID leaves the old wounds alone', async () => {
    await connect(player1);
    await wound(player1);
    await connect({ ...player1, steamID: STEAM_2 });
    assert.deepEqual(await players(), [
      { ...row, eosID: null },
      { ...row, steamID: STEAM_2 }
    ]);
    assert.equal((await plugin.models.Wound.findOne()).attacker, STEAM_1);
  });

  test('events with the same new players at the same time are all saved', async () => {
    await connect(withoutSteamID);
    await Promise.all(Array.from({ length: 20 }, () => send('PLAYER_WOUNDED')));
    assert.equal(await plugin.models.Player.count(), 2);
    assert.equal(await plugin.models.Wound.count(), 20);
  });
});
