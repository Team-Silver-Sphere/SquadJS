// Plugins that answer commands posted in Discord. Any member can post them, so nothing that goes
// wrong while answering may leave the listener: discord.js turns it into an "error" event.
import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import DiscordPlaceholder from '../../../squad-server/plugins/discord-placeholder.js';
import DiscordServerStatus from '../../../squad-server/plugins/discord-server-status.js';
import DiscordSubsystemRestarter from '../../../squad-server/plugins/discord-subsystem-restarter.js';

import {
  CHANNEL_ID,
  discordMessage,
  fakeChannel,
  fakeDiscordClient,
  fakeServer,
  mountPlugin,
  settle
} from '../../helpers/plugins.js';

const ROLE = '300000000000000001';

let server;
let client;
let channel;

beforeEach(() => {
  server = fakeServer({
    a2sPlayerCount: 40,
    publicQueue: 0,
    reserveQueue: 0,
    publicSlots: 98,
    reserveSlots: 2,
    currentLayer: { name: 'Narva AAS v1', layerid: 'Narva_AAS_v1' }
  });
  channel = fakeChannel();
  client = fakeDiscordClient(channel);
});

async function post(content, properties = {}) {
  const message = discordMessage(content, { channel, ...properties });
  client.emit('messageCreate', message);
  await settle();
  return message;
}

describe('DiscordPlaceholder', () => {
  beforeEach(async () => {
    await mountPlugin(
      DiscordPlaceholder,
      server,
      { discordClient: 'discord', channelID: CHANNEL_ID },
      { discord: client }
    );
  });

  test('posts a placeholder', async () => {
    await post('!placeholder');
    assert.deepEqual(channel.sent, ['Placeholder.']);
  });

  test('survives a channel it cannot write in', async () => {
    channel.error = new Error('Missing Permissions');
    await post('!placeholder');
  });
});

describe('DiscordSubsystemRestarter', () => {
  let restarted;

  beforeEach(async () => {
    restarted = [];
    server.restartRCON = async () => restarted.push('rcon');
    server.restartLogParser = async () => restarted.push('logparser');
    await mountPlugin(
      DiscordSubsystemRestarter,
      server,
      { discordClient: 'discord', role: ROLE },
      { discord: client }
    );
  });

  for (const [subsystem, name] of [
    ['rcon', 'RCON'],
    ['logparser', 'LogParser']
  ]) {
    test(`restarts ${subsystem} for a member with the role`, async () => {
      const message = await post(`!squadjs restartsubsystem ${subsystem}`, { roles: [ROLE] });
      assert.deepEqual(restarted, [subsystem]);
      assert.deepEqual(message.replies, [`restarted the SquadJS ${name} subsystem.`]);
    });

    test(`refuses to restart ${subsystem} without the role`, async () => {
      const message = await post(`!squadjs restartsubsystem ${subsystem}`);
      assert.deepEqual(restarted, []);
      assert.deepEqual(message.replies, ['you do not have permission to do that.']);
    });

    test(`refuses to restart ${subsystem} in a direct message, which has no member`, async () => {
      const message = await post(`!squadjs restartsubsystem ${subsystem}`, { member: null });
      assert.deepEqual(restarted, []);
      assert.deepEqual(message.replies, ['you do not have permission to do that.']);
    });

    test(`survives a channel it cannot answer the ${subsystem} command in`, async () => {
      channel.error = new Error('Missing Permissions');
      await post(`!squadjs restartsubsystem ${subsystem}`);
      await post(`!squadjs restartsubsystem ${subsystem}`, { roles: [ROLE] });
    });

    test(`says so when restarting ${subsystem} fails`, async () => {
      server.restartRCON = server.restartLogParser = async () => {
        throw new Error('no such file');
      };
      const message = await post(`!squadjs restartsubsystem ${subsystem}`, { roles: [ROLE] });
      assert.equal(message.replies.length, 1);
      assert.match(message.replies[0], new RegExp(`failed to restart the SquadJS ${name}`));
    });
  }
});

describe('DiscordServerStatus', () => {
  let plugin;
  let subscribed;

  async function mount(t, options = {}) {
    subscribed = [];
    const messageStore = {
      define: () => ({ sync: async () => {}, findAll: async () => subscribed })
    };
    plugin = await mountPlugin(
      DiscordServerStatus,
      server,
      { discordClient: 'discord', messageStore: 'sqlite', ...options },
      { discord: client, sqlite: messageStore }
    );
    t.after(() => plugin.unmount());
  }

  test('posts the server status', async (t) => {
    await mount(t);
    await post('!status');
    const [embed] = channel.sent[0].embeds;
    assert.equal(embed.fields[0].value, '40 / 98 (+2)');
    assert.equal(embed.fields[1].value, '```Narva AAS v1```');
    assert.match(embed.image.url, /Narva_AAS_v1\.jpg$/);
  });

  test('survives a channel it cannot write in', async (t) => {
    await mount(t);
    channel.error = new Error('Missing Permissions');
    await post('!status');
    await post('!status subscribe');
  });

  test('posts the status without a current layer while RCON is down', async (t) => {
    await mount(t);
    server.currentLayer = null;
    server.rconError = new Error('Not connected.');
    await post('!status');
    const [embed] = channel.sent[0].embeds;
    assert.equal(embed.fields[1].value, '```Unknown```');
    // Discord rejects an image without a URL.
    assert.equal(embed.image, undefined);
  });

  test('survives failing updates', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    await mount(t, { updateInterval: 1000 });
    // The bot is not logged in, so client.user is missing, and the database fails.
    plugin.SubscribedMessage.findAll = async () => {
      throw new Error('SQLITE_BUSY');
    };
    t.mock.timers.tick(1000);
    await settle();
  });
});
