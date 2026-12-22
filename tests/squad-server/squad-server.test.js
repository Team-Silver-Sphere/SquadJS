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
