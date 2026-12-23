import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import { Layers } from '../../squad-server/layers/index.js';

import { EOS_1, STEAM_1 } from '../fixtures/ids.js';
import { lines } from '../fixtures/log-lines.js';
import { tick, waitFor } from '../helpers/fake-rcon-server.js';
import { silenceLogger } from '../helpers/quiet-logger.js';
import { createSquadServer, recordEvents } from '../helpers/squad-server.js';

silenceLogger('RCON', 'SquadRcon', 'SquadServer', 'LogParser', 'SquadLogParser', 'Layers');
Layers.pulled = true; // the layer list is not downloaded in tests

const playerLine = (name, eosID, steamID, squadID) =>
  `ID: 1 | Online IDs: EOS: ${eosID} steam: ${steamID} | Name: ${name} | Team ID: 1 | Squad ID: ${squadID} | Is Leader: False | Role: USA_Rifleman_01`;
// The name in the list has a clan tag, the name in the log (the suffix) does not.
const ONE = playerLine('[TAG] TestPlayerOne', EOS_1, STEAM_1, 'N/A');

let server;
let responses;
beforeEach(async (t) => {
  responses = { ListPlayers: '', ListSquads: '' };
  server = createSquadServer(t, { responses });
  await server.logParser.setupRules();
  await server.connectRCON();
});

const parse = async (...logLines) => {
  for (const line of logLines) await server.logParser.processLine(line);
};

describe('players in the log', () => {
  const damagedBy = async () => {
    const events = recordEvents(server, 'DEPLOYABLE_DAMAGED');
    await parse(lines.deployableDamaged);
    await tick();
    return events[0].data.player;
  };

  test('a player who joins is found by suffix and controller', async () => {
    // The player is not in the list yet when the join is logged.
    const events = recordEvents(server, 'PLAYER_CONNECTED');
    await parse(lines.playerConnected, lines.playerJoinSucceeded);
    await waitFor(() => events.length === 1);
    assert.equal(events[0].data.player, null);

    responses.ListPlayers = ONE;
    await server.updatePlayerList();

    assert.equal((await damagedBy()).eosID, EOS_1);
    assert.equal(
      (await server.getPlayerByController('BP_PlayerController_C_2146458266')).eosID,
      EOS_1
    );
  });

  test('the controller of a later damage line replaces the one of the join line', async () => {
    responses.ListPlayers = ONE;
    await parse(lines.playerConnected, lines.playerDamaged);
    await server.updatePlayerList();
    assert.equal(server.players[0].playercontroller, 'BP_PlayerController_C_2147481608');
  });

  for (const key of ['playerPossess', 'playerUnPossess']) {
    test(`a player who was online before the start is found by suffix after ${key}`, async () => {
      responses.ListPlayers = ONE;
      await server.updatePlayerList();
      assert.equal(await damagedBy(), null);

      await parse(lines[key]);
      await tick();
      assert.equal((await damagedBy()).eosID, EOS_1);

      await server.updatePlayerList();
      assert.equal((await damagedBy()).eosID, EOS_1);
    });

    test(`a damage line directly after ${key} finds the player`, async () => {
      responses.ListPlayers = ONE;
      await server.updatePlayerList();
      const events = recordEvents(server, 'DEPLOYABLE_DAMAGED');

      // Read together: the queue does not wait for the event handlers between lines.
      const { queue } = server.logParser;
      queue.push([lines[key], lines.deployableDamaged, lines.deployableDamaged]);
      await queue.drain();
      await waitFor(() => events.length === 2);

      assert.deepEqual(
        events.map(({ data }) => data.player?.eosID),
        [EOS_1, EOS_1]
      );
    });
  }

  test('suffix and controller are kept when the log parser is restarted', async () => {
    responses.ListPlayers = ONE;
    await parse(lines.playerConnected, lines.playerJoinSucceeded);
    await server.updatePlayerList();
    await server.restartLogParser();
    await server.updatePlayerList();

    assert.equal(server.players[0].suffix, 'TestPlayerOne');
    assert.equal(server.players[0].playercontroller, 'BP_PlayerController_C_2146458266');
  });
});

describe('SQUAD_CREATED', () => {
  const squadCreated = () =>
    server.rcon.processChatPacket({
      body: `[TAG] TestPlayerOne (Online IDs: EOS: ${EOS_1} steam: ${STEAM_1}) has created Squad 3 (Squad Name: MORTARS) on 75th Logistics Battalion`
    });
  let events;
  beforeEach(() => {
    events = recordEvents(server, 'SQUAD_CREATED', 'PLAYER_SQUAD_CHANGE');
  });
  const names = () => events.map((event) => event.name);

  test('is emitted without a player when the player is not in the list', async () => {
    squadCreated();
    await waitFor(() => events.length === 1);
    assert.equal(events[0].data.player, null);
    assert.equal(events[0].data.squadID, '3');
    assert.equal(events[0].data.squadName, 'MORTARS');
  });

  test('does not cause a second PLAYER_SQUAD_CHANGE', async () => {
    responses.ListPlayers = ONE;
    await server.updatePlayerList();

    responses.ListPlayers = ONE.replace('Squad ID: N/A', 'Squad ID: 3');
    squadCreated();
    await waitFor(() => events.length === 2);
    assert.equal(events[1].data.player.squadID, 3);
    await server.updatePlayerList();

    assert.deepEqual(names(), ['PLAYER_SQUAD_CHANGE', 'SQUAD_CREATED']);
    assert.equal(events[0].data.oldSquadID, null);
    assert.equal(events[0].data.newSquadID, 3);
  });

  test('reports the squad change when the list does not contain the squad yet', async () => {
    responses.ListPlayers = ONE;
    squadCreated();
    await waitFor(() => events.length === 2);
    responses.ListPlayers = ONE.replace('Squad ID: N/A', 'Squad ID: 3');
    await server.updatePlayerList();

    assert.deepEqual(names(), ['PLAYER_SQUAD_CHANGE', 'SQUAD_CREATED']);
    assert.equal(events[0].data.oldSquadID, null);
    assert.equal(events[0].data.newSquadID, 3);
  });
});

describe('NEW_GAME', () => {
  test('does not wait for the admin lists', async () => {
    let finishAdmins;
    server.updateAdmins = () => new Promise((resolve) => (finishAdmins = resolve));
    const events = recordEvents(server, 'NEW_GAME', 'TICK_RATE');

    await parse(lines.newGame);
    await tick();
    await parse(lines.serverTickRate);

    assert.deepEqual(
      events.map((event) => event.name),
      ['NEW_GAME', 'TICK_RATE']
    );
    assert.equal(typeof finishAdmins, 'function'); // the lists are still updated
    finishAdmins();
  });
});

describe('admin permissions', () => {
  test('getAdminPermsByAnyID merges the entries for the Steam ID and the EOS ID', () => {
    server.players = [{ steamID: STEAM_1, eosID: EOS_1 }];
    server.admins = { [STEAM_1]: { kick: true }, [EOS_1]: { ban: true } };

    assert.deepEqual(server.getAdminPermsByAnyID(EOS_1), { kick: true, ban: true });
    assert.deepEqual(server.getAdminPermsByAnyID(STEAM_1), { kick: true, ban: true });
    assert.deepEqual(server.admins, { [STEAM_1]: { kick: true }, [EOS_1]: { ban: true } });

    server.admins = {};
    assert.equal(server.getAdminPermsByAnyID(STEAM_1), undefined);
  });

  test('getAdminsWithPermission leaves out an admin without the requested ID', () => {
    server.players = [{ eosID: EOS_1 }];
    server.admins = { [EOS_1]: { kick: true } };

    assert.deepEqual(server.getAdminsWithPermission('kick'), []);
    assert.deepEqual(server.getAdminsWithPermission('kick', 'eosID'), [EOS_1]);
  });
});
