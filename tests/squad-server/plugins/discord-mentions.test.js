import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import { test } from 'node:test';

import DiscordDebug from '../../../squad-server/plugins/discord-debug.js';
import DiscordSquadCreated from '../../../squad-server/plugins/discord-squad-created.js';

// Player and squad names can close the code block of a message, so mentions must be off.
for (const [Plugin, options] of [
  [DiscordDebug, { events: ['SQUAD_CREATED'] }],
  [DiscordSquadCreated, { useEmbed: false }]
])
  test(`${Plugin.name} does not mention people named in player text`, async () => {
    const sent = [];
    const server = new EventEmitter();
    const channel = { send: async (message) => sent.push(message) };
    const discord = { channels: { fetch: async () => channel } };
    const plugin = new Plugin(
      server,
      { discordClient: 'discord', channelID: '1', ...options },
      { discord }
    );
    await plugin.prepareToMount();
    await plugin.mount();
    server.emit('SQUAD_CREATED', {
      player: { name: 'Player One', squadID: 1 },
      squadID: 1,
      squadName: '``` @everyone',
      teamName: 'Team'
    });
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(sent.length, 1);
    assert.match(sent[0].content, /@everyone/);
    assert.deepEqual(sent[0].allowedMentions, { parse: [] });
  });

test('DiscordDebug does not mention anyone in any part of a long event', async () => {
  const sent = [];
  const server = new EventEmitter();
  const channel = { send: async (message) => sent.push(message) };
  const discord = { channels: { fetch: async () => channel } };
  const plugin = new DiscordDebug(
    server,
    { discordClient: 'discord', channelID: '1', events: ['CHAT_MESSAGE'] },
    { discord }
  );
  await plugin.prepareToMount();
  await plugin.mount();
  server.emit('CHAT_MESSAGE', { message: '``` @everyone '.repeat(300) });
  await new Promise((resolve) => setImmediate(resolve));

  assert.ok(sent.length > 1);
  for (const message of sent) assert.deepEqual(message.allowedMentions, { parse: [] });
});
