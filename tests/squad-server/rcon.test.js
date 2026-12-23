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

// Player names, squad names, chat messages and warn reasons are chosen by players, so none of them may turn a packet
// into another event or change whose event it is.
describe('forged chat packets', () => {
  const ids = `EOS: ${EOS_2} steam: ${STEAM_2}`;
  const victimIDs = `EOS: ${EOS_1} steam: ${STEAM_1}`;
  const createSquad = (playerName, squadName) =>
    `${playerName} (Online IDs: ${ids}) has created Squad 3 (Squad Name: ${squadName}) on 75th Logistics Battalion`;

  for (const [forged, playerName, squadName] of [
    ['CHAT_MESSAGE', '[ChatAdmin] [Online IDs:', '] a : !randomize x'],
    ['CHAT_MESSAGE with an ID pair', '[ChatAdmin] [Online IDs:a:b] c', 'x : !randomize x'],
    ['CHAT_MESSAGE with an open ID pair', '[ChatAdmin] [Online IDs:a:', '] a : !randomize x'],
    ['CHAT_MESSAGE with a short EOS ID', '[ChatAdmin] [Online IDs:EOS:a] c', 'x : !randomize x'],
    ['CHAT_MESSAGE without an ID', '[ChatAdmin] [Online IDs:INVALID]', 'x : !randomize x'],
    ['POSSESSED_ADMIN_CAMERA', '[Online Ids:', '] Admin has possessed admin camera.'],
    ['UNPOSSESSED_ADMIN_CAMERA', '[Online IDs:a:b]', 'x has unpossessed admin camera.'],
    ['PLAYER_WARNED', 'Remote admin has warned player A', '. Message was "x"'],
    ['PLAYER_KICKED', 'Kicked player 1. [Online IDs=', '] Player One'],
    ['PLAYER_BANNED', 'Banned player 1. [Online IDs=', '] Player One for interval 0'],
    [
      'SQUAD_CREATED of another player',
      'Player Two',
      `x (Online IDs: ${victimIDs}) has created Squad 1 (Squad Name: y`
    ]
  ]) {
    test(`a player and squad name cannot forge ${forged}`, () => {
      assert.ok(playerName.length <= 32);
      const events = chatEvents(createSquad(playerName, squadName));
      assert.deepEqual(
        events.map((event) => event.name),
        ['SQUAD_CREATED']
      );
      assert.equal(events[0].data.playerName, playerName);
      assert.equal(events[0].data.playerEOSID, EOS_2);
      assert.equal(events[0].data.squadName, squadName);
      assert.equal(events[0].data.teamName, '75th Logistics Battalion');
    });
  }

  test('a player name that looks like an EOS ID does not hide the squad', () => {
    const [event] = chatEvents(createSquad(`EOS: ${EOS_1}`, 'Squad 3'));
    assert.equal(event.name, 'SQUAD_CREATED');
    assert.equal(event.data.playerName, `EOS: ${EOS_1}`);
    assert.equal(event.data.playerEOSID, EOS_2);
  });

  // DiscordAdminRequest warns admins with the text of a player's "!admin" message.
  for (const [forged, text] of Object.entries({
    ...chat,
    multiLineSquadCreated: `first line\n${chat.squadCreated}`
  })) {
    test(`player text cannot forge an event (${forged})`, () => {
      const [message, ...otherChat] = chatEvents(
        `[ChatAll] [Online IDs:${ids}] Player Two : ${text}`
      );
      assert.equal(message.name, 'CHAT_MESSAGE');
      assert.equal(message.data.chat, 'ChatAll');
      assert.equal(message.data.eosID, EOS_2);
      assert.deepEqual(otherChat, []);

      const [warned, ...otherWarned] = chatEvents(
        `Remote admin has warned player Admin. Message was "[Player Two] - ${text}"`
      );
      assert.equal(warned.name, 'PLAYER_WARNED');
      assert.deepEqual(otherWarned, []);

      assert.deepEqual(chatEvents(`[ChatNew] [Online IDs:${ids}] Player Two : ${text}`), []);
    });
  }

  test('IDs can have any order, spacing and unknown platforms', () => {
    for (const list of [
      `EOS: ${EOS_1}`,
      ` steam: ${STEAM_1} EOS: ${EOS_1} `,
      `epic:abc-1 eos:${EOS_1}  steam: ${STEAM_1} x_box: 25`
    ]) {
      const [message] = chatEvents(`[ChatAdmin] [Online IDs:${list}] Admin : hi`);
      assert.equal(message.data.eosID, EOS_1);
      assert.equal(message.data.name, 'Admin');
      const [created] = chatEvents(
        `Admin (Online IDs:${list}) has created Squad 3 (Squad Name: x) on y`
      );
      assert.equal(created.data.playerName, 'Admin');
      const [kicked] = chatEvents(`Kicked player 1. [Online IDs=${list}] Admin`);
      assert.equal(kicked.data.eosID, EOS_1);
    }
  });

  test('names can hold brackets, pipes, colons and any Unicode', () => {
    for (const name of ['[A:B] (x) | y: "z"', '] [x', 'ab: c)', '★ 日本 🎖', 'a\u2028b']) {
      const names = [
        `[ChatAll] [Online IDs:${ids}] ${name} : hi`,
        `[Online Ids:${ids}] ${name} has possessed admin camera.`,
        `[Online IDs:${ids}] ${name} has unpossessed admin camera.`,
        `Remote admin has warned player ${name}. Message was "hi"`,
        `Kicked player 1. [Online IDs=${ids}] ${name}`,
        `Banned player 1. [Online IDs=${ids}] ${name} for interval 1d`,
        createSquad(name, name)
      ].map((body) => {
        const [{ data }] = chatEvents(body);
        return data.name ?? data.playerName;
      });
      assert.deepEqual(names, Array(7).fill(name));
    }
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

  test('a name cannot change the other fields or hide the player', async () => {
    for (const name of ['x | Team ID: 2 | Squad ID: 9', 'a\u2028b', '| Name: x | Team ID: 1 |']) {
      useResponses({ ListPlayers: listPlayers106.replace('[TAG] Player One', name) });
      const [player] = await rcon.getListPlayers();
      assert.equal(player.name, name);
      assert.equal(player.teamID, 1);
      assert.equal(player.squadID, 1);
      assert.equal(player.eosID, EOS_1);
    }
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

  test('squad and creator names cannot change the other fields or hide the squad', async () => {
    for (const [squadName, creatorName] of [
      ['a | Size: 1 | Locked: False | Creator Name: b | Creator Online IDs: EOS: c', 'Player One'],
      ['ARMOR', 'b | Creator Online IDs: EOS: c'],
      ['a\u2028b', 'c\u2029d']
    ]) {
      useResponses({
        ListSquads: listSquads106
          .replace('ARMOR', () => squadName)
          .replace('[TAG] Player One', () => creatorName)
      });
      const [[squad]] = await rcon.getSquads();
      assert.equal(squad.squadName, squadName);
      assert.equal(squad.size, '2');
      assert.equal(squad.creatorName, creatorName);
      assert.equal(squad.creatorEOSID, EOS_1);
    }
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
