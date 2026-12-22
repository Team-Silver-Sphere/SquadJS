import EventEmitter from 'node:events';
import { setImmediate as nextTurn } from 'node:timers/promises';

import Logger from 'core/logger';

import { silenceLogger } from './quiet-logger.js';

export const CHANNEL_ID = '100000000000000001';

// A SquadServer without RCON or a log file: an EventEmitter with the state plugins read. `calls`
// lists the RCON commands. Set `rconError` to make every command reject, as when RCON is down.
export function fakeServer(properties = {}) {
  const server = new EventEmitter();
  server.calls = [];
  server.rconError = null;
  server.rcon = {};
  for (const command of ['warn', 'broadcast', 'kick', 'setFogOfWar', 'getCurrentMap'])
    server.rcon[command] = (...args) => {
      server.calls.push([command, ...args]);
      const promise = server.rconError ? Promise.reject(server.rconError) : Promise.resolve('');
      // Same as Rcon.execute(): a command nobody waits for does not end the process.
      promise.catch(() => {});
      return promise;
    };
  return Object.assign(
    server,
    {
      id: 1,
      serverName: 'Test Server',
      players: [],
      layerHistory: [],
      getAdminsWithPermission: () => [],
      updatePlayerList: async () => {}
    },
    properties
  );
}

// A Discord channel that records what is sent. Set `error` to make every send reject, as when the
// bot is not allowed to write in the channel.
export function fakeChannel() {
  return {
    id: CHANNEL_ID,
    sent: [],
    error: null,
    async send(message) {
      if (this.error) throw this.error;
      this.sent.push(message);
      return { id: '200000000000000001', channel: this };
    }
  };
}

// Like a discord.js Client: a rejected listener is emitted as an "error" event, which throws when
// nobody listens for it.
export function fakeDiscordClient(channel = fakeChannel()) {
  const client = new EventEmitter({ captureRejections: true });
  client.channels = { fetch: async () => channel };
  return client;
}

// A Discord message somebody posted. `replies` records the replies.
export function discordMessage(content, { channel = fakeChannel(), roles = [], ...rest } = {}) {
  const replies = [];
  return {
    content,
    channel,
    replies,
    author: { bot: false },
    member: { roles: { cache: new Map(roles.map((role) => [role, {}])) } },
    async reply(text) {
      if (channel.error) throw channel.error;
      replies.push(text);
    },
    ...rest
  };
}

export async function mountPlugin(Plugin, server, options = {}, connectors = {}) {
  silenceLogger(Plugin.name);
  const plugin = new Plugin(server, options, connectors);
  await plugin.prepareToMount();
  await plugin.mount();
  return plugin;
}

// Mounts a plugin that logs to a Discord channel, and returns the plugin and that channel.
export async function mountDiscordPlugin(Plugin, server, options = {}) {
  const channel = fakeChannel();
  const plugin = await mountPlugin(
    Plugin,
    server,
    { discordClient: 'discord', channelID: CHANNEL_ID, ...options },
    { discord: fakeDiscordClient(channel) }
  );
  return { plugin, channel };
}

// The fields of a sent embed as { name: value }.
export function embedFields(message) {
  return Object.fromEntries(message.embeds[0].fields.map(({ name, value }) => [name, value]));
}

// Lets pending promises settle. node:test reports a rejection without a handler as a failure of the
// test that is running, so a test that waits here fails when a plugin would have ended the process.
export async function settle() {
  for (let i = 0; i < 3; i++) await nextTurn();
}

// Records what is logged at level 1 while the test runs.
export function recordLogs(t) {
  const logs = [];
  t.mock.method(Logger, 'verbose', (module, level, message, ...extras) => {
    if (level === 1) logs.push({ module, message, extras });
  });
  return logs;
}
