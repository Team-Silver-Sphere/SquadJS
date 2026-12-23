// Plugins that log in-game events to Discord. SquadServer sets info.player, info.victim or
// info.attacker to null when the player is not in the player list.
import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import DiscordAdminCamLogs from '../../../squad-server/plugins/discord-admin-cam-logs.js';
import DiscordAdminRequest from '../../../squad-server/plugins/discord-admin-request.js';
import DiscordChat from '../../../squad-server/plugins/discord-chat.js';
import DiscordDebug from '../../../squad-server/plugins/discord-debug.js';
import DiscordFOBHABExplosionDamage from '../../../squad-server/plugins/discord-fob-hab-explosion-damage.js';
import DiscordKillFeed from '../../../squad-server/plugins/discord-killfeed.js';
import DiscordSquadCreated from '../../../squad-server/plugins/discord-squad-created.js';
import DiscordTeamkill from '../../../squad-server/plugins/discord-teamkill.js';

import { embedFields, fakeServer, mountDiscordPlugin, settle } from '../../helpers/plugins.js';
import { EOS_1, EOS_2, EOS_3, STEAM_1, STEAM_2 } from '../../fixtures/ids.js';

const time = new Date('2026-01-01T12:00:00Z');
const steamLink = (steamID) => `[${steamID}](https://steamcommunity.com/profiles/${steamID})`;

const player = { name: 'Player One', eosID: EOS_1, steamID: STEAM_1, teamID: 1, squadID: 3 };
const victim = { name: 'Player Two', eosID: EOS_2, steamID: STEAM_2, teamID: 1, squadID: null };
const epicPlayer = { name: 'Player Three', eosID: EOS_3, teamID: 2, squadID: null };

let server;

beforeEach(() => {
  server = fakeServer();
});

async function emit(event, info) {
  server.emit(event, { time, ...info });
  await settle();
}

describe('DiscordChat', () => {
  const chat = { chat: 'ChatAll', name: 'Player One', eosID: EOS_1, steamID: STEAM_1 };

  test('logs a message', async () => {
    const { channel } = await mountDiscordPlugin(DiscordChat, server);
    await emit('CHAT_MESSAGE', { ...chat, message: 'hello', player });
    assert.deepEqual(embedFields(channel.sent[0]), {
      Player: 'Player One',
      SteamID: steamLink(STEAM_1),
      EosID: EOS_1,
      'Team & Squad': 'Team: 1, Squad: 3',
      Message: 'hello'
    });
  });

  test('logs a message of a player that is not in the player list', async () => {
    const { channel } = await mountDiscordPlugin(DiscordChat, server);
    await emit('CHAT_MESSAGE', { ...chat, message: 'hello', player: null });
    assert.deepEqual(embedFields(channel.sent[0]), {
      Player: 'Player One',
      SteamID: steamLink(STEAM_1),
      EosID: EOS_1,
      'Team & Squad': 'Team: Unknown, Squad: Unknown',
      Message: 'hello'
    });
  });

  test('logs a message of a player without a team or squad', async () => {
    const { channel } = await mountDiscordPlugin(DiscordChat, server);
    const unassigned = { ...player, teamID: null, squadID: null };
    await emit('CHAT_MESSAGE', { ...chat, message: 'hello', player: unassigned });
    assert.equal(embedFields(channel.sent[0])['Team & Squad'], 'Team: Unknown, Squad: Unassigned');
  });
});

test('DiscordAdminCamLogs logs an admin that is not in the player list', async () => {
  const { channel } = await mountDiscordPlugin(DiscordAdminCamLogs, server);
  const info = { name: 'Player One', eosID: EOS_1, steamID: STEAM_1, player: null };
  await emit('POSSESSED_ADMIN_CAMERA', info);
  await emit('UNPOSSESSED_ADMIN_CAMERA', { ...info, duration: 120000 });
  const admin = {
    "Admin's Name": 'Player One',
    "Admin's SteamID": steamLink(STEAM_1),
    "Admin's EosID": EOS_1
  };
  assert.deepEqual(channel.sent.map(embedFields), [
    admin,
    { ...admin, 'Time in Admin Camera': '2 mins' }
  ]);
});

for (const [Plugin, event] of [
  [DiscordTeamkill, 'TEAMKILL'],
  [DiscordKillFeed, 'PLAYER_WOUNDED']
])
  describe(Plugin.name, () => {
    test('logs the attacker and the victim', async () => {
      const { channel } = await mountDiscordPlugin(Plugin, server);
      await emit(event, { attacker: player, victim, weapon: 'BP_AK74' });
      const fields = embedFields(channel.sent[0]);
      assert.equal(fields["Attacker's SteamID"], steamLink(STEAM_1));
      assert.equal(fields["Victim's Name"], 'Player Two');
      assert.equal(fields["Victim's SteamID"], steamLink(STEAM_2));
      assert.equal(fields["Victim's EosID"], EOS_2);
    });

    test('logs a victim that is not in the player list', async () => {
      const { channel } = await mountDiscordPlugin(Plugin, server);
      await emit(event, { attacker: player, victim: null, weapon: 'BP_AK74' });
      const fields = embedFields(channel.sent[0]);
      assert.equal(fields["Attacker's Name"], 'Player One');
      assert.equal(fields["Victim's Name"], 'Unknown');
      assert.equal(fields["Victim's SteamID"], 'Unknown');
      assert.equal(fields["Victim's EosID"], 'Unknown');
    });

    test('logs players without a Steam ID', async () => {
      const { channel } = await mountDiscordPlugin(Plugin, server);
      await emit(event, { attacker: epicPlayer, victim: epicPlayer, weapon: 'BP_AK74' });
      const fields = embedFields(channel.sent[0]);
      assert.equal(fields["Attacker's SteamID"], 'Unknown');
      assert.equal(fields["Victim's SteamID"], 'Unknown');
    });
  });

test('DiscordFOBHABExplosionDamage logs a player without a Steam ID', async () => {
  const { channel } = await mountDiscordPlugin(DiscordFOBHABExplosionDamage, server);
  await emit('DEPLOYABLE_DAMAGED', {
    deployable: 'BP_FOBRadio_RUS',
    weapon: 'BP_Deployable_TNT_Explosive',
    player: epicPlayer
  });
  assert.equal(embedFields(channel.sent[0])["Player's SteamID"], 'Unknown');
});

describe('DiscordSquadCreated', () => {
  const squad = { squadID: '4', squadName: 'INF', teamName: '75th Logistics Battalion' };

  test('logs a squad', async () => {
    const { channel } = await mountDiscordPlugin(DiscordSquadCreated, server);
    await emit('SQUAD_CREATED', { ...squad, player: { ...player, squadID: '4' } });
    assert.deepEqual(embedFields(channel.sent[0]), {
      Player: 'Player One',
      Team: '75th Logistics Battalion',
      'Squad Number & Squad Name': '4 : INF'
    });
  });

  test('logs a squad of a player that is not in the player list', async () => {
    const { channel } = await mountDiscordPlugin(DiscordSquadCreated, server);
    await emit('SQUAD_CREATED', { ...squad, player: null });
    await emit('SQUAD_CREATED', { ...squad, player: null, playerName: 'Player One' });
    const [without, withName] = channel.sent.map(embedFields);
    assert.equal(without.Player, 'Unknown');
    assert.equal(without['Squad Number & Squad Name'], '4 : INF');
    assert.equal(withName.Player, 'Player One');
  });

  test('logs a squad as text', async () => {
    const { channel } = await mountDiscordPlugin(DiscordSquadCreated, server, { useEmbed: false });
    await emit('SQUAD_CREATED', { ...squad, player: null });
    assert.match(channel.sent[0].content, /Player: Unknown\n created Squad 4 : INF/);
  });
});

describe('DiscordDebug', () => {
  const block = /^```([^]*)```$/;

  test('splits a long event over several messages', async () => {
    const { channel } = await mountDiscordPlugin(DiscordDebug, server, { events: ['NEW_GAME'] });
    // With the extra "a", a cut after a fixed number of characters is in the middle of an emoji.
    for (const name of ['😀'.repeat(2500), `a${'😀'.repeat(2500)}`]) {
      channel.sent = [];
      await emit('NEW_GAME', { layer: { name } });
      assert.ok(
        channel.sent.every(({ content }) => content.length <= 2000 && content.isWellFormed())
      );
      const json = channel.sent.map(({ content }) => content.match(block)[1]).join('');
      assert.equal(JSON.parse(json).layer.name, name);
    }
  });

  test('survives an event it cannot turn into JSON', async () => {
    const { channel } = await mountDiscordPlugin(DiscordDebug, server, { events: ['NEW_GAME'] });
    const info = {};
    info.self = info;
    await emit('NEW_GAME', info);
    assert.equal(channel.sent.length, 0);
  });

  test('stops after unmount', async () => {
    const { plugin, channel } = await mountDiscordPlugin(DiscordDebug, server, {
      events: ['NEW_GAME', 'TEAMKILL']
    });
    await plugin.unmount();
    await emit('NEW_GAME', {});
    await emit('TEAMKILL', {});
    assert.equal(channel.sent.length, 0);
  });
});

describe('DiscordAdminRequest', () => {
  const request = {
    chat: 'ChatAll',
    message: 'help',
    name: 'Player One',
    eosID: EOS_1,
    steamID: STEAM_1,
    player
  };

  test('posts the request and answers the player', async () => {
    const { channel } = await mountDiscordPlugin(DiscordAdminRequest, server);
    await emit('CHAT_COMMAND:admin', request);
    assert.equal(channel.sent[0].embeds[0].title, 'Player One has requested admin support!');
    assert.equal(embedFields(channel.sent[0])['Team & Squad'], 'Team: 1, Squad: 3');
    assert.equal(embedFields(channel.sent[0])['Admins Online'], '0');
    assert.deepEqual(
      server.calls.map(([command, eosID]) => [command, eosID]),
      [['warn', EOS_1]]
    );
  });

  test('posts the request of a player that is not in the player list', async () => {
    const { channel } = await mountDiscordPlugin(DiscordAdminRequest, server);
    await emit('CHAT_COMMAND:admin', { ...request, player: null });
    assert.equal(channel.sent[0].embeds[0].title, 'Player One has requested admin support!');
    const fields = embedFields(channel.sent[0]);
    assert.equal(fields.SteamID, steamLink(STEAM_1));
    assert.equal(fields["Player's EosID"], EOS_1);
    assert.equal(fields['Team & Squad'], 'Team: Unknown, Squad: Unknown');
    assert.equal(server.calls[0][1], EOS_1);
  });

  test('asks for a message, also when the player is not in the player list', async () => {
    const { channel } = await mountDiscordPlugin(DiscordAdminRequest, server);
    await emit('CHAT_COMMAND:admin', { ...request, message: '', player: null });
    assert.equal(channel.sent.length, 0);
    assert.equal(server.calls[0][1], EOS_1);
  });

  test('posts the request while RCON is down', async () => {
    server.rconError = new Error('Not connected.');
    server.players = [player, victim];
    server.getAdminsWithPermission = () => [EOS_1, EOS_2];
    const { channel } = await mountDiscordPlugin(DiscordAdminRequest, server, {
      warnInGameAdmins: true
    });
    await emit('CHAT_COMMAND:admin', request);
    assert.equal(embedFields(channel.sent[0])['Admins Online'], '2');
    assert.deepEqual(
      server.calls.map(([, eosID]) => eosID),
      [EOS_1, EOS_2, EOS_1]
    );
    assert.equal(server.calls[1][2], '[Player One] - help');
  });

  test('warns admins on one line, also when the player name holds line breaks', async () => {
    server.players = [player];
    server.getAdminsWithPermission = () => [EOS_1];
    await mountDiscordPlugin(DiscordAdminRequest, server, { warnInGameAdmins: true });
    const name = 'One\nAdminX\u2028y';
    await emit('CHAT_COMMAND:admin', { ...request, name, player: { ...player, name } });
    assert.equal(server.calls[0][2], '[One AdminX y] - help');
  });

  test('answers the player when the Discord message fails', async () => {
    const { channel } = await mountDiscordPlugin(DiscordAdminRequest, server);
    channel.error = new Error('Missing Permissions');
    await emit('CHAT_COMMAND:admin', request);
    assert.equal(server.calls.length, 1);
  });

  for (const [name, options, content] of [
    ['nobody', {}, undefined],
    ['@here', { pingHere: true }, '@here - Admin Requested in Test Server'],
    ['roles', { pingGroups: ['1', '2'] }, 'Admin Requested in Test Server - <@&1> <@&2>'],
    [
      '@here and roles',
      { pingHere: true, pingGroups: ['1'] },
      '@here - Admin Requested in Test Server - <@&1>'
    ]
  ])
    test(`pings ${name}`, async () => {
      const { plugin, channel } = await mountDiscordPlugin(DiscordAdminRequest, server, options);
      plugin.lastPing = 0;
      await emit('CHAT_COMMAND:admin', request);
      assert.equal(channel.sent[0].content, content);
    });

  test('waits pingDelay before pinging @here again', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000000 });
    const { channel } = await mountDiscordPlugin(DiscordAdminRequest, server, { pingHere: true });
    for (const wait of [1, 1000, 60 * 1000]) {
      t.mock.timers.tick(wait);
      await emit('CHAT_COMMAND:admin', request);
    }
    assert.deepEqual(
      channel.sent.map((message) => 'content' in message),
      [true, false, true]
    );
  });

  test('listens for a command configured in upper case until unmount', async () => {
    const { plugin, channel } = await mountDiscordPlugin(DiscordAdminRequest, server, {
      command: 'Admin'
    });
    // SquadServer emits commands in lower case.
    await emit('CHAT_COMMAND:admin', request);
    assert.equal(channel.sent.length, 1);
    await plugin.unmount();
    await emit('CHAT_COMMAND:admin', request);
    assert.equal(channel.sent.length, 1);
  });
});
