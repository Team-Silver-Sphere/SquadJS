import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import SquadRcon from '../../squad-server/rcon.js';

import { silenceLogger } from '../helpers/quiet-logger.js';
import {
  chat,
  listPlayers106,
  listPlayersPre106,
  listSquads106
} from '../fixtures/rcon-responses.js';
import { EOS_1, EOS_2, EOS_3, STEAM_1, STEAM_2, STEAM_3 } from '../fixtures/ids.js';

silenceLogger('RCON', 'SquadRcon');

let rcon;
let sent;

// SquadRcon with execute() replaced: it records the command and answers from `responses`.
function useResponses(responses) {
  rcon.execute = async (command) => {
    sent.push(command);
    return responses[command];
  };
}

beforeEach(() => {
  rcon = new SquadRcon({ host: 'squad.invalid', port: 21114, password: 'secret' });
  sent = [];
  useResponses({});
});

// Feeds a chat packet body and returns the events it emitted.
function chatEvents(body) {
  const events = [];
  const emit = rcon.emit;
  rcon.emit = (name, data) => {
    events.push({ name, data });
    return emit.call(rcon, name, data);
  };
  try {
    rcon.processChatPacket({ body });
  } finally {
    rcon.emit = emit;
  }
  return events;
}

describe('chat packets', () => {
  for (const [key, channel] of [
    ['all', 'ChatAll'],
    ['team', 'ChatTeam'],
    ['squad', 'ChatSquad'],
    ['admin', 'ChatAdmin']
  ]) {
    test(`CHAT_MESSAGE from ${channel}`, () => {
      const [event] = chatEvents(chat[key]);
      assert.equal(event.name, 'CHAT_MESSAGE');
      assert.equal(event.data.chat, channel);
      assert.equal(event.data.name, '[TAG] Player One');
      assert.equal(event.data.eosID, EOS_1);
      assert.equal(event.data.steamID, STEAM_1);
      assert.equal(event.data.raw, chat[key]);
      assert.ok(event.data.time instanceof Date);
    });
  }

  test('CHAT_MESSAGE keeps " : " inside the message', () => {
    const [event] = chatEvents(chat.all);
    assert.equal(event.data.message, '!admin help : now');
  });

  test('POSSESSED_ADMIN_CAMERA', () => {
    const [event] = chatEvents(chat.possessedAdminCam);
    assert.equal(event.name, 'POSSESSED_ADMIN_CAMERA');
    assert.equal(event.data.name, '[TAG] Player One');
    assert.equal(event.data.eosID, EOS_1);
    assert.equal(event.data.steamID, STEAM_1);
  });

  test('UNPOSSESSED_ADMIN_CAMERA', () => {
    const [event] = chatEvents(chat.unpossessedAdminCam);
    assert.equal(event.name, 'UNPOSSESSED_ADMIN_CAMERA');
    assert.equal(event.data.name, '[TAG] Player One');
    assert.equal(event.data.eosID, EOS_1);
  });

  test('PLAYER_WARNED', () => {
    const [event] = chatEvents(chat.warn);
    assert.equal(event.name, 'PLAYER_WARNED');
    assert.equal(event.data.name, 'Player Two');
    assert.equal(event.data.reason, 'Please stop teamkilling');
  });

  test('PLAYER_KICKED', () => {
    const [event] = chatEvents(chat.kick);
    assert.equal(event.name, 'PLAYER_KICKED');
    assert.equal(event.data.playerID, '1');
    assert.equal(event.data.name, 'Player Two');
    assert.equal(event.data.eosID, EOS_2);
    assert.equal(event.data.steamID, STEAM_2);
  });

  test('SQUAD_CREATED', () => {
    const [event] = chatEvents(chat.squadCreated);
    assert.equal(event.name, 'SQUAD_CREATED');
    assert.equal(event.data.playerName, 'Player Two');
    assert.equal(event.data.squadID, '3');
    assert.equal(event.data.squadName, 'MORTARS');
    assert.equal(event.data.teamName, '75th Logistics Battalion');
    assert.equal(event.data.playerEOSID, EOS_2);
    assert.equal(event.data.playerSteamID, STEAM_2);
  });

  test('PLAYER_BANNED', () => {
    const [event] = chatEvents(chat.ban);
    assert.equal(event.name, 'PLAYER_BANNED');
    assert.equal(event.data.playerID, '1');
    assert.equal(event.data.name, 'Player Two');
    assert.equal(event.data.interval, '1d');
    assert.equal(event.data.eosID, EOS_2);
  });

  test('each packet emits exactly one event', () => {
    for (const [key, body] of Object.entries(chat)) {
      assert.equal(chatEvents(body).length, 1, `${key} emitted ${chatEvents(body).length} events`);
    }
  });

  test('an unknown packet emits nothing', () => {
    assert.deepEqual(chatEvents('Something Squad might say one day'), []);
  });
});

describe('getListPlayers', () => {
  test('parses the Squad 10.6 format (#455)', async () => {
    useResponses({ ListPlayers: listPlayers106 });
    const players = await rcon.getListPlayers();

    assert.deepEqual(sent, ['ListPlayers']);
    assert.equal(players.length, 3);
    // The player objects are regex match groups, which have no prototype.
    assert.deepEqual(
      { ...players[0] },
      {
        playerID: 0,
        name: '[TAG] Player One',
        teamID: 1,
        squadID: 1,
        isLeader: true,
        role: 'BAF_SL_02',
        eosID: EOS_1,
        steamID: STEAM_1
      }
    );
  });

  test('turns N/A team and squad IDs into null', async () => {
    useResponses({ ListPlayers: listPlayers106 });
    const [, second, third] = await rcon.getListPlayers();

    assert.equal(second.squadID, null);
    assert.equal(second.teamID, 2);
    assert.equal(second.role, 'RGF_Rifleman_01');
    assert.equal(third.teamID, null);
    assert.equal(third.squadID, null);
  });

  test('handles players with only an EOS ID and a " | " in their name', async () => {
    useResponses({ ListPlayers: listPlayers106 });
    const third = (await rcon.getListPlayers())[2];
    assert.equal(third.name, 'Console | Player');
    assert.equal(third.eosID, EOS_3);
    assert.equal(third.steamID, undefined);
  });

  test('skips recently disconnected players', async () => {
    useResponses({ ListPlayers: listPlayers106 });
    const players = await rcon.getListPlayers();
    assert.ok(!players.some((p) => p.name === 'Gone Player'));
  });

  test('still parses the format before Squad 10.6', async () => {
    useResponses({ ListPlayers: listPlayersPre106 });
    const players = await rcon.getListPlayers();

    assert.equal(players.length, 2);
    assert.equal(players[0].role, 'USA_SL_01');
    assert.equal(players[0].isLeader, true);
    assert.equal(players[1].name, 'Player | Two');
    assert.equal(players[1].squadID, null);
  });

  test('returns an empty list for an empty response', async () => {
    useResponses({ ListPlayers: '' });
    assert.deepEqual(await rcon.getListPlayers(), []);
  });
});

describe('getSquads', () => {
  test('parses squads with their team and the tickets on Squad 10.6 (#444)', async () => {
    useResponses({ ListSquads: listSquads106 });
    const [squads, tickets] = await rcon.getSquads();

    assert.deepEqual(sent, ['ListSquads']);
    assert.deepEqual(tickets, [287, 245]);
    assert.equal(squads.length, 3);
    assert.deepEqual(squads[0], {
      squadID: 1,
      squadName: 'ARMOR',
      size: '2',
      locked: 'True',
      creatorName: '[TAG] Player One',
      teamID: 1,
      teamName: '148th Artillery Brigade',
      creatorEOSID: EOS_1,
      creatorSteamID: STEAM_1
    });
    assert.equal(squads[1].creatorEOSID, EOS_3);
    assert.equal(squads[1].creatorSteamID, STEAM_3);
    assert.equal(squads[2].teamID, 2);
    assert.equal(squads[2].teamName, '75th Logistics Battalion');
    assert.equal(squads[2].creatorEOSID, EOS_2);
  });

  test('returns empty squads and zero tickets for an empty response (#444)', async () => {
    useResponses({ ListSquads: '' });
    assert.deepEqual(await rcon.getSquads(), [[], [0, 0]]);
  });
});

describe('maps', () => {
  test('getCurrentMap', async () => {
    useResponses({
      ShowCurrentMap: 'Current level is Narva, layer is Narva_AAS_v1, factions USMC RGF'
    });
    assert.deepEqual(await rcon.getCurrentMap(), { level: 'Narva', layer: 'Narva_AAS_v1' });
  });

  test('getNextMap', async () => {
    useResponses({ ShowNextMap: 'Next level is Gorodok, layer is Gorodok_RAAS_v1, factions' });
    assert.deepEqual(await rcon.getNextMap(), {
      level: 'Gorodok',
      layer: 'Gorodok_RAAS_v1',
      toBeVoted: false
    });
  });

  test('getNextMap when the next layer is voted on', async () => {
    useResponses({ ShowNextMap: 'Next level is , layer is To be voted' });
    assert.deepEqual(await rcon.getNextMap(), { level: null, layer: null, toBeVoted: true });
  });

  test('getNextMap with an unexpected response', async () => {
    useResponses({ ShowNextMap: 'No next map set' });
    assert.deepEqual(await rcon.getNextMap(), { level: null, layer: null, toBeVoted: false });
  });
});

describe('admin commands', () => {
  test('a failed admin command without a catch handler causes no unhandled rejection (#460)', async () => {
    // A fresh client with the real execute(): it isn't connected, so every command fails.
    const offline = new SquadRcon({ host: 'squad.invalid', port: 21114, password: 'secret' });
    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    try {
      offline.broadcast('hello');
      offline.setFogOfWar(0);
      offline.warn(EOS_1, 'hello');
      offline.ban(EOS_1, '1d', 'hello');
      offline.switchTeam(EOS_1);
      offline.kick(EOS_1, 'hello');
      offline.forceTeamChange(EOS_1);
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    assert.deepEqual(unhandled, []);
  });

  test('send the expected RCON commands', async () => {
    await rcon.broadcast('Server restart in 5 minutes');
    await rcon.setFogOfWar(0);
    await rcon.warn(EOS_1, 'Please follow the rules');
    await rcon.ban(STEAM_2, '1d', 'Teamkilling');
    await rcon.switchTeam(EOS_1);

    assert.deepEqual(sent, [
      'AdminBroadcast Server restart in 5 minutes',
      'AdminSetFogOfWar 0',
      `AdminWarn "${EOS_1}" Please follow the rules`,
      `AdminBan "${STEAM_2}" 1d Teamkilling`,
      `AdminForceTeamChange "${EOS_1}"`
    ]);
  });
});

describe('known problems', () => {
  test(
    'getCurrentMap with an unexpected response',
    { todo: 'throws a TypeError (match is null); getNextMap handles this case' },
    async () => {
      useResponses({ ShowCurrentMap: 'Something else' });
      await rcon.getCurrentMap();
    }
  );

  test(
    'getSquads sets the team on the format before Squad 10.6',
    {
      todo: 'team lines without " - Tickets: N" are no longer matched since #452, so teamID and teamName are undefined'
    },
    async () => {
      useResponses({
        ListSquads: [
          '----- Active Squads -----',
          'Team ID: 1 (148th Artillery Brigade)',
          `ID: 1 | Name: ARMOR | Size: 2 | Locked: True | Creator Name: Player One | Creator Online IDs: EOS: ${EOS_1} steam: ${STEAM_1}`
        ].join('\n')
      });
      const [squads] = await rcon.getSquads();
      assert.equal(squads[0].teamID, 1);
      assert.equal(squads[0].teamName, '148th Artillery Brigade');
    }
  );
});
