import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import { captureLogger } from '../helpers/capture-logger.js';
import { createLogParser, parseLines } from '../helpers/log-parser.js';
import { lines, expectedEvent } from '../fixtures/log-lines.js';
import { EOS_1, EOS_2, EOS_3, STEAM_1, STEAM_2, IP_1 } from '../fixtures/ids.js';

let parser;
beforeEach(async () => {
  parser = await createLogParser();
});

const only = (events) => {
  assert.equal(events.length, 1, `expected one event, got ${events.map((e) => e.name)}`);
  return events[0].data;
};

describe('rules', () => {
  test('loads every rule file in squad-server/log-parser (all files but index.js)', () => {
    assert.equal(parser.getRules().length, 20);
  });

  test('each fixture line is matched by exactly one rule', () => {
    const all = { ...lines };
    for (const [key, line] of Object.entries(all)) {
      const matching = parser.getRules().filter((rule) => rule.regex.test(line));
      const expected = key === 'joinBeaconClosed' ? 0 : 1;
      assert.equal(matching.length, expected, `${key} is matched by ${matching.length} rules`);
    }
  });

  test('every rule has at least one fixture line', () => {
    const fixtures = Object.values(lines);
    for (const rule of parser.getRules()) {
      assert.ok(
        fixtures.some((line) => rule.regex.test(line)),
        `no fixture line matches ${rule.regex}`
      );
    }
  });

  for (const [key, eventName] of Object.entries(expectedEvent)) {
    test(`${key} emits ${eventName ?? 'nothing'}`, async () => {
      const events = await parseLines(parser, lines[key]);
      assert.deepEqual(
        events.map((e) => e.name),
        eventName ? [eventName] : []
      );
    });
  }

  test('lines that match no rule are ignored', async () => {
    const events = await parseLines(
      parser,
      '[2026.10.01-12.00.00:000][100]LogTemp: Warning: something unrelated',
      'not a log line at all'
    );
    assert.deepEqual(events, []);
  });
});

test('an error in a rule is logged and does not stop the parser', async (t) => {
  const logged = captureLogger(t);
  parser._rules.unshift({
    regex: /^\[([0-9.:-]+)]\[([ 0-9]*)]LogCustom: /,
    onMatch: () => {
      throw new Error('broken rule');
    }
  });
  const line = '[2026.10.01-12.00.00:000][100]LogCustom: hello';
  const events = await parseLines(parser, line, lines.serverTickRate);

  assert.deepEqual(
    events.map((e) => e.name),
    ['TICK_RATE']
  );
  assert.equal(logged.length, 1);
  assert.match(logged[0], /LogCustom: .*broken rule/);
});

describe('common fields', () => {
  test('parses the timestamp as UTC and the chain ID as a number', async () => {
    const data = only(
      await parseLines(
        parser,
        '[2025.07.19-23.59.58:999][ 87]LogSquad: USQGameState: Server Tick Rate: 50.00'
      )
    );
    assert.ok(data.time instanceof Date);
    assert.equal(data.time.toISOString(), '2025-07-19T23:59:58.999Z');
    assert.equal(data.chainID, 87);
    assert.equal(
      data.raw,
      '[2025.07.19-23.59.58:999][ 87]LogSquad: USQGameState: Server Tick Rate: 50.00'
    );
  });

  test('parses morning and noon hours correctly', async () => {
    const events = await parseLines(
      parser,
      '[2025.07.19-00.05.00:000][1]LogSquad: USQGameState: Server Tick Rate: 50.00',
      '[2025.07.19-12.05.00:000][2]LogSquad: USQGameState: Server Tick Rate: 50.00'
    );
    assert.deepEqual(
      events.map((e) => e.data.time.toISOString()),
      ['2025-07-19T00:05:00.000Z', '2025-07-19T12:05:00.000Z']
    );
  });
});

describe('simple events', () => {
  test('ADMIN_BROADCAST', async () => {
    const data = only(await parseLines(parser, lines.adminBroadcast));
    assert.equal(data.message, 'Server restart in 5 minutes');
    assert.equal(data.from, 'RCON');
  });

  test('CAPTURE_ZONE_CAPTURED keeps punctuation in the zone name', async () => {
    const data = only(await parseLines(parser, lines.captureZoneCaptured));
    assert.equal(data.flagName, "Shu' Aiba");
    assert.equal(data.teamID, '1');
  });

  test('CAPTURE_ZONE_NEUTRALIZED', async () => {
    const data = only(await parseLines(parser, lines.captureZoneNeutralized));
    assert.equal(data.flagName, '03-Village');
    assert.equal(data.teamID, '2');
    assert.equal(data.previousOwnerTeamID, '1');
  });

  test('DEPLOYABLE_DAMAGED', async () => {
    const data = only(await parseLines(parser, lines.deployableDamaged));
    assert.equal(data.deployable, 'GE_RGF_Hab');
    assert.equal(data.damage, 200);
    assert.equal(data.weapon, 'BP_Deployable_IED');
    assert.equal(data.playerSuffix, 'TestPlayerOne');
    assert.equal(data.damageType, 'BP_Fragmentation_DamageType');
    assert.equal(data.healthRemaining, '500.00');
  });

  test('DEPLOYABLE_SPAWNED parses the location and the player IDs', async () => {
    const data = only(await parseLines(parser, lines.deployableSpawned));
    assert.equal(data.deployable, 'BP_FOBRadio_Woodland_C_2147');
    assert.equal(data.deployableClassname, 'BP_FOBRadio_Woodland');
    assert.equal(data.teamID, '1');
    assert.deepEqual(data.location, { x: 1250.5, y: -300.25, z: 42 });
    assert.equal(data.playerName, 'TestPlayerOne');
    assert.equal(data.playerID, '42');
    assert.equal(data.playerEOSID, EOS_1);
    assert.equal(data.playerSteamID, STEAM_1);
  });

  test('MAP_MARKER_PLACED parses the location and the player IDs', async () => {
    const data = only(await parseLines(parser, lines.mapMarkerPlaced));
    assert.equal(data.chainID, 64);
    assert.equal(data.playerName, 'TestPlayerOne');
    assert.equal(data.playerTeamID, '1');
    assert.equal(data.markerTeamID, '1');
    assert.equal(data.markerType, 'BP_MapMarker_Option_Marksman');
    assert.deepEqual(data.location, { x: -109220, y: -25138, z: 667 });
    assert.equal(data.playerEOSID, EOS_1);
    assert.equal(data.playerSteamID, STEAM_1);
  });

  test('TICK_RATE', async () => {
    const data = only(await parseLines(parser, lines.serverTickRate));
    assert.equal(data.tickRate, 49.87);
  });

  test('PLAYER_REVIVED', async () => {
    const data = only(await parseLines(parser, lines.playerRevived));
    assert.equal(data.reviverName, 'TestPlayerOne');
    assert.equal(data.reviverEOSID, EOS_1);
    assert.equal(data.reviverSteamID, STEAM_1);
    assert.equal(data.victimName, 'TestVictim');
    assert.equal(data.victimEOSID, EOS_2);
    assert.equal(data.victimSteamID, STEAM_2);
  });
});

describe('NEW_GAME', () => {
  test('a standard layer', async () => {
    const data = only(await parseLines(parser, lines.newGame));
    assert.equal(data.dlc, 'Game');
    assert.equal(data.mapClassname, 'Narva');
    assert.equal(data.layerClassname, 'Narva_AAS_v1');
  });

  test('a mod layer', async () => {
    const data = only(await parseLines(parser, lines.newGameMod));
    assert.equal(data.dlc, 'TitanLeagueMod_44th');
    assert.equal(data.mapClassname, 'Anvil');
    assert.equal(data.layerClassname, 'TL_Anvilv1');
  });

  test('a map plugin uses the plugin folder as the map (#480)', async () => {
    const data = only(await parseLines(parser, lines.newGameMapPlugin));
    assert.equal(data.dlc, 'Harju');
    assert.equal(data.mapClassname, 'Harju');
    assert.equal(data.layerClassname, 'Harju_AAS_v3');
  });

  test('a map plugin with another layer folder uses the plugin folder too', async () => {
    const data = only(await parseLines(parser, lines.newGameMapPluginLayers));
    assert.equal(data.dlc, 'OskilRiver');
    assert.equal(data.mapClassname, 'OskilRiver');
    assert.equal(data.layerClassname, 'OskilRiver_Skirmish_v1');
  });

  test('clears session data and players who disconnected', async () => {
    await parseLines(parser, lines.playerConnected, lines.playerDisconnected, lines.playerWounded);
    assert.ok(parser.eventStore.players[EOS_1]);
    assert.ok(Object.keys(parser.eventStore.session).length > 0);

    await parseLines(parser, lines.newGame);

    assert.equal(parser.eventStore.players[EOS_1], undefined);
    assert.equal(parser.eventStore.disconnected[EOS_1], undefined);
    assert.deepEqual(parser.eventStore.session, {});
    assert.deepEqual(parser.eventStore.wounds, {});
  });

  test('keeps players who are still connected', async () => {
    await parseLines(parser, lines.playerConnected, lines.newGame);
    assert.ok(parser.eventStore.players[EOS_1]);
  });
});

describe('end of round', () => {
  test('ROUND_ENDED reports the winner and loser from the ticket lines', async () => {
    const events = await parseLines(
      parser,
      lines.roundTicketsWon,
      lines.roundTicketsLost,
      lines.roundWinner,
      lines.roundEnded
    );
    const data = only(events);
    assert.equal(data.winner.team, '1');
    assert.equal(data.winner.subfaction, '1st Battalion, 5th Marines');
    assert.equal(data.winner.faction, 'United States Marine Corps');
    assert.equal(data.winner.action, 'won');
    assert.equal(data.winner.tickets, '250');
    assert.equal(data.winner.layer, 'Narva AAS v1');
    assert.equal(data.winner.level, 'Narva');
    assert.equal(data.loser.team, '2');
    assert.equal(data.loser.action, 'lost');
    assert.equal(data.loser.tickets, '0');
  });

  test('ROUND_ENDED after a draw has no winner or loser', async () => {
    const data = only(await parseLines(parser, lines.roundDraw, lines.roundEnded));
    assert.equal(data.winner, null);
    assert.equal(data.loser, null);
  });

  test('ROUND_ENDED clears the winner and loser for the next round', async () => {
    await parseLines(parser, lines.roundTicketsWon, lines.roundTicketsLost, lines.roundEnded);
    const data = only(await parseLines(parser, lines.roundEnded));
    assert.equal(data.winner, null);
    assert.equal(data.loser, null);
  });

  test('NEW_GAME carries the winner from DetermineMatchWinner', async () => {
    const events = await parseLines(parser, lines.roundWinner, lines.roundEnded, lines.newGame);
    const newGame = events.find((e) => e.name === 'NEW_GAME').data;
    assert.equal(newGame.winner, 'Local Militia Group');
    assert.equal(newGame.layer, 'Kamdesh Highlands');
  });

  test('NEW_GAME uses the win after a draw line', async () => {
    const events = await parseLines(parser, lines.roundDraw, lines.roundWinner, lines.newGame);
    assert.equal(events.find((e) => e.name === 'NEW_GAME').data.winner, 'Local Militia Group');
  });

  test('NEW_GAME has no winner when a draw line follows a win, e.g. an admin ended the match (#437)', async () => {
    const events = await parseLines(parser, lines.roundWinner, lines.roundDraw, lines.newGame);
    assert.equal(events.find((e) => e.name === 'NEW_GAME').data.winner, null);
  });

  test('NEW_GAME uses the second winner when two win lines differ (#437)', async () => {
    const secondWinner = lines.roundWinner.replace('Local Militia Group', 'Russian Ground Forces');
    const events = await parseLines(parser, lines.roundWinner, secondWinner, lines.newGame);
    assert.equal(events.find((e) => e.name === 'NEW_GAME').data.winner, 'Russian Ground Forces');
  });

  test('NEW_GAME winner is null after a draw', async () => {
    const events = await parseLines(parser, lines.roundDraw, lines.newGame);
    const newGame = events.find((e) => e.name === 'NEW_GAME').data;
    assert.equal(newGame.winner, null);
    assert.equal(newGame.layer, 'Kamdesh Highlands');
  });

  test('NEW_GAME takes the winner from the ticket line on Invasion rounds (#439)', async () => {
    // Invasion rounds have no DetermineMatchWinner line.
    const events = await parseLines(parser, lines.roundTicketsWon, lines.roundEnded, lines.newGame);
    const newGame = events.find((e) => e.name === 'NEW_GAME').data;
    assert.equal(newGame.winner, '1st Battalion, 5th Marines');
    assert.equal(newGame.layer, 'Narva');
  });

  test('NEW_GAME prefers DetermineMatchWinner over the ticket line (#439)', async () => {
    const events = await parseLines(
      parser,
      lines.roundWinner,
      lines.roundTicketsWon,
      lines.newGame
    );
    assert.equal(events.find((e) => e.name === 'NEW_GAME').data.winner, 'Local Militia Group');
  });

  test('the winner does not carry over to the round after', async () => {
    await parseLines(parser, lines.roundWinner, lines.newGame);
    const events = await parseLines(parser, lines.newGame);
    assert.equal(events[0].data.winner, undefined);
  });
});

describe('players joining and leaving', () => {
  test('PLAYER_CONNECTED parses the controller, IP and IDs', async () => {
    const data = only(await parseLines(parser, lines.playerConnected));
    assert.equal(data.playercontroller, 'BP_PlayerController_C_2146458266');
    assert.equal(data.ip, IP_1);
    assert.equal(data.eosID, EOS_1);
    assert.equal(data.steamID, STEAM_1);
    assert.equal(data.chainID, 672);
    assert.deepEqual(parser.eventStore.players[EOS_1], {
      playercontroller: 'BP_PlayerController_C_2146458266',
      ip: IP_1,
      eosID: EOS_1,
      steamID: STEAM_1
    });
  });

  test('PLAYER_CONNECTED accepts renamed controller classes', async () => {
    const data = only(await parseLines(parser, lines.playerConnectedModController));
    assert.equal(data.playercontroller, 'SD_BP_PlayerController_C_2146627067');
  });

  test('JOIN_SUCCEEDED adds the player suffix to the connecting player', async () => {
    const events = await parseLines(parser, lines.playerConnected, lines.playerJoinSucceeded);
    const join = events[1];
    assert.equal(join.name, 'JOIN_SUCCEEDED');
    assert.equal(join.data.playerSuffix, 'TestPlayerOne');
    assert.equal(join.data.eosID, EOS_1);
    assert.equal(join.data.steamID, STEAM_1);
    assert.equal(join.data.ip, IP_1);
    assert.equal(parser.eventStore.players[EOS_1].playerSuffix, 'TestPlayerOne');
    assert.equal(parser.eventStore.joinRequests[672], undefined);
  });

  test('JOIN_SUCCEEDED without an earlier PLAYER_CONNECTED line', async () => {
    const events = await parseLines(parser, lines.playerJoinSucceeded);
    assert.equal(events.length, 1);
    assert.equal(events[0].data.playerSuffix, 'TestPlayerOne');
  });

  test('PLAYER_DISCONNECTED marks the player as disconnected', async () => {
    const data = only(await parseLines(parser, lines.playerDisconnected));
    assert.equal(data.ip, IP_1);
    assert.equal(data.playerController, 'BP_PlayerController_C_2146458266');
    assert.equal(data.eosID, EOS_1);
    assert.equal(parser.eventStore.disconnected[EOS_1], true);
  });

  test('a player who reconnects is no longer marked as disconnected', async () => {
    await parseLines(
      parser,
      lines.playerConnected,
      lines.playerDisconnected,
      lines.playerConnected
    );
    assert.equal(parser.eventStore.disconnected[EOS_1], undefined);
  });
});

describe('damage, wounds and deaths', () => {
  // Changes a line to one without a known attacker or weapon. These emit nothing.
  const unknownHits = {
    'with INVALID IDs': (line) => line.replace(`EOS: ${EOS_1} steam: ${STEAM_1}`, 'INVALID'),
    'without a weapon': (line) => line.replace(/caused by .*/, 'caused by nullptr'),
    'without an attacker': (line) => line.replace(/from .*/, 'from nullptr caused by nullptr')
  };

  test('PLAYER_DAMAGED parses the attacker and remembers its controller', async () => {
    const data = only(await parseLines(parser, lines.playerDamaged));
    assert.equal(data.victimName, 'TestVictim');
    assert.equal(data.damage, 31.5);
    assert.equal(data.attackerName, 'TestPlayerOne');
    assert.equal(data.attackerController, 'BP_PlayerController_C_2147481608');
    assert.equal(data.attackerEOSID, EOS_1);
    assert.equal(data.attackerSteamID, STEAM_1);
    assert.equal(data.weapon, 'BP_Soldier_RU_Rifleman');
    assert.equal(parser.eventStore.players[EOS_1].controller, 'BP_PlayerController_C_2147481608');
  });

  test('PLAYER_WOUNDED includes the earlier damage line', async () => {
    const events = await parseLines(parser, lines.playerDamaged, lines.playerWounded);
    const wounded = events[1].data;
    assert.equal(events[1].name, 'PLAYER_WOUNDED');
    assert.equal(wounded.victimName, 'TestVictim');
    assert.equal(wounded.damage, 300);
    assert.equal(wounded.attackerName, 'TestPlayerOne');
    assert.equal(wounded.attackerPlayerController, 'BP_PlayerController_C_2147481608');
    assert.equal(wounded.attackerEOSID, EOS_1);
    assert.equal(wounded.weapon, 'BP_Soldier_RU_Rifleman');
  });

  test('PLAYER_DIED includes the wound data and the time of the wound', async () => {
    const events = await parseLines(parser, lines.playerWounded, lines.playerDied);
    const died = events[1].data;
    assert.equal(events[1].name, 'PLAYER_DIED');
    assert.equal(died.victimName, 'TestVictim');
    assert.equal(died.attackerEOSID, EOS_1);
    assert.equal(died.attackerSteamID, STEAM_1);
    assert.equal(died.woundTime.toISOString(), '2024-08-03T15:19:09.101Z');
    assert.equal(died.time.toISOString(), '2024-08-03T15:19:14.524Z');
  });

  test('PLAYER_DIED without a wound since the last death or revive has the time of death', async () => {
    const laterDeath = lines.playerDied.replace('15.19.14:524', '15.30.00:000');
    for (const earlier of [
      [],
      [lines.playerDamaged],
      [lines.playerWounded, lines.playerDied],
      [lines.playerWounded, lines.playerRevived],
      ...Object.values(unknownHits).map((change) => [lines.playerWounded, change(lines.playerDied)])
    ]) {
      const events = await parseLines(parser, ...earlier, laterDeath);
      const died = events.pop().data;
      assert.equal(died.woundTime.toISOString(), '2024-08-03T15:30:00.000Z');
    }
  });

  test("PLAYER_REVIVED includes the victim's wound, not the last wound of the reviver", async () => {
    const reviverWounded = lines.playerWounded
      .replace('TestVictim', 'TestPlayerOne')
      .replace(EOS_1, EOS_3)
      .replace('BP_Soldier_RU_Rifleman', 'BP_M67Frag')
      .replace('15.19.09:101', '15.10.00:000');
    const events = await parseLines(
      parser,
      reviverWounded,
      lines.playerWounded,
      lines.playerRevived
    );
    const revived = events[2].data;
    assert.equal(revived.reviverName, 'TestPlayerOne');
    assert.equal(revived.victimName, 'TestVictim');
    assert.equal(revived.attackerEOSID, EOS_1);
    assert.equal(revived.weapon, 'BP_Soldier_RU_Rifleman');
    assert.equal(revived.woundTime.toISOString(), '2024-08-03T15:19:09.101Z');
    assert.equal(revived.time.toISOString(), '2026-10-01T12:00:00.000Z');
  });

  test('damage after the wound does not replace the wound', async () => {
    const laterDamage = lines.playerDamaged
      .replace(EOS_1, EOS_3)
      .replace('BP_Soldier_RU_Rifleman', 'BP_M67Frag')
      .replace('15.19.09:100', '15.19.12:000');
    for (const last of [lines.playerDied, lines.playerRevived]) {
      const events = await parseLines(parser, lines.playerWounded, laterDamage, last);
      const { data } = events[2];
      assert.equal(data.woundTime.toISOString(), '2024-08-03T15:19:09.101Z');
      assert.equal(data.attackerEOSID, EOS_1);
      assert.equal(data.weapon, 'BP_Soldier_RU_Rifleman');
    }
  });

  test('PLAYER_REVIVED includes the last damage of the victim when the wound line was not read', async () => {
    const reviverDamaged = lines.playerDamaged
      .replace('TestVictim', 'TestPlayerOne')
      .replace(EOS_1, EOS_3)
      .replace('BP_Soldier_RU_Rifleman', 'BP_M67Frag');
    const events = await parseLines(
      parser,
      lines.playerDamaged,
      reviverDamaged,
      lines.playerRevived,
      reviverDamaged,
      lines.playerRevived
    );
    const revives = events.filter((event) => event.name === 'PLAYER_REVIVED');
    assert.equal(revives[0].data.attackerEOSID, EOS_1);
    assert.equal(revives[0].data.weapon, 'BP_Soldier_RU_Rifleman');
    assert.equal(revives[0].data.woundTime, undefined);
    // The first revive ended that, and the damage of the reviver is not the one of the victim.
    assert.equal(revives[1].data.attackerEOSID, undefined);
  });

  test('a wound after a death or revive has nothing of the damage before', async () => {
    const laterWound = lines.playerWounded.replace(EOS_1, EOS_3).replace('15.19.09', '15.30.00');
    for (const last of [lines.playerDied, lines.playerRevived]) {
      const events = await parseLines(parser, lines.playerDamaged, last, laterWound);
      const wounded = events.pop().data;
      assert.equal(wounded.attackerEOSID, EOS_3);
      assert.equal(wounded.attackerName, undefined);
    }
  });

  for (const [name, change] of Object.entries(unknownHits)) {
    for (const key of ['playerDamaged', 'playerWounded', 'playerDied'])
      test(`${key} ${name} is ignored`, async () => {
        const line = change(lines[key]);
        assert.notEqual(line, lines[key]);
        assert.deepEqual(await parseLines(parser, line), []);
      });

    test(`a wound ${name} replaces the hits before it`, async () => {
      const wound = change(lines.playerWounded).replace('15.19.09:101', '15.19.12:000');
      for (const last of [lines.playerDied, lines.playerRevived])
        for (const earlier of [lines.playerDamaged, lines.playerWounded]) {
          const { data } = (await parseLines(parser, earlier, wound, last)).pop();
          assert.equal(data.woundTime.toISOString(), '2024-08-03T15:19:12.000Z');
          assert.equal(data.attackerName, undefined);
          if (last === lines.playerDied) continue; // has its own attacker and weapon
          assert.equal(data.attackerEOSID, undefined);
          assert.equal(data.weapon, undefined);
          assert.equal(data.damage, undefined);
        }
    });
  }
});

describe('possession', () => {
  test('PLAYER_POSSESS', async () => {
    const data = only(await parseLines(parser, lines.playerPossess));
    assert.equal(data.playerSuffix, 'TestPlayerOne');
    assert.equal(data.possessClassname, 'BP_Soldier_USA_Rifleman');
    assert.equal(data.playerEOSID, EOS_1);
    assert.equal(data.playerSteamID, STEAM_1);
  });

  test('PLAYER_UNPOSSESS', async () => {
    const events = await parseLines(parser, lines.playerPossess, lines.playerUnPossess);
    const data = events[1].data;
    assert.equal(events[1].name, 'PLAYER_UNPOSSESS');
    assert.equal(data.playerSuffix, 'TestPlayerOne');
    assert.equal(data.playerEOSID, EOS_1);
    assert.deepEqual(parser.eventStore.session, {});
  });

  test('PLAYER_UNPOSSESS sets switchPossess after a possess in the same chain', async () => {
    const events = await parseLines(parser, lines.playerPossess, lines.playerUnPossess);
    assert.equal(events[1].data.switchPossess, true);
  });

  test('PLAYER_UNPOSSESS does not set switchPossess in another chain', async () => {
    const later = lines.playerUnPossess.replace('[200]', '[201]');
    const events = await parseLines(parser, lines.playerPossess, later, lines.playerUnPossess);
    assert.equal(events[1].data.switchPossess, false);
    assert.equal(events[2].data.switchPossess, false); // the possess line was already used
  });

  test('possessing keeps the damage data of a player whose name is the suffix', async () => {
    const damaged = lines.playerDamaged.replace('TestVictim', 'TestPlayerOne');
    const wounded = lines.playerWounded.replace('TestVictim', 'TestPlayerOne');
    const events = await parseLines(
      parser,
      damaged,
      lines.playerPossess,
      lines.playerUnPossess,
      wounded
    );
    assert.equal(events[3].data.attackerName, 'TestPlayerOne');
  });

  for (const key of ['playerPossess', 'playerUnPossess']) {
    test(`${key} stores the suffix of a player who was online before the start`, async () => {
      await parseLines(parser, lines[key]);
      assert.equal(parser.eventStore.players[EOS_1].playerSuffix, 'TestPlayerOne');

      // The entry is removed like the entry of a player who joined later.
      await parseLines(parser, lines.playerDisconnected, lines.newGame);
      assert.deepEqual(parser.eventStore.players, {});
      assert.deepEqual(parser.eventStore.disconnected, {});
    });
  }

  test('PLAYER_UNPOSSESS with INVALID IDs is ignored', async () => {
    const line = lines.playerUnPossess.replace(`EOS: ${EOS_1} steam: ${STEAM_1}`, 'INVALID');
    assert.deepEqual(await parseLines(parser, line), []);
  });
});

describe('known problems', () => {
  // Real TakeDamage lines posted in PR #409 (a server running the GE mod), names and IDs replaced.
  for (const [label, line] of [
    [
      'damage type without _C',
      '[2025.07.19-16.46.53:928][470]LogSquadTrace: [DedicatedServer]TakeDamage(): GE_RGF_Hab_C_2145023677: 200.00 damage attempt by causer BP_Deployable_IED_C_2144631956 instigator TestPlayerOne with damage type SQDamageType_Thermite health remaining 500.00'
    ],
    [
      '"damage taken by" with Online IDs',
      `[2025.07.19-16.47.18:333][518]LogSquadTrace: [DedicatedServer]TakeDamage(): GE_INS_Hab_C_2146655971: 1.15 damage taken by causer BP_M67Frag_C_2146602925 instigator TestPlayerOne (Online IDs: EOS: ${EOS_1} steam: ${STEAM_1}) health remaining 286.70`
    ]
  ]) {
    test(
      `DEPLOYABLE_DAMAGED from a real line: ${label}`,
      {
        todo: 'the rule needs a damage type ending in _C and the "damage attempt by" wording, so these lines match no rule'
      },
      async () => {
        const events = await parseLines(parser, line);
        assert.deepEqual(
          events.map((e) => e.name),
          ['DEPLOYABLE_DAMAGED']
        );
      }
    );
  }
});
