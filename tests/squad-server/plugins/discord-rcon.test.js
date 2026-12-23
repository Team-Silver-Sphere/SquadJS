import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import { beforeEach, describe, test } from 'node:test';

import DiscordRcon from '../../../squad-server/plugins/discord-rcon.js';

import { silenceLogger } from '../../helpers/quiet-logger.js';
import { tick } from '../../helpers/fake-rcon-server.js';

silenceLogger('DiscordRcon');

let discordClient;
let commands;
let sent;
let replies;
let respond;
let unhandled;

beforeEach(() => {
  commands = [];
  sent = [];
  replies = [];
  unhandled = [];
  respond = () => 'OK';
});

async function mountPlugin(options = {}) {
  discordClient = new EventEmitter();
  const server = {
    rcon: {
      execute: async (command) => {
        commands.push(command);
        return respond();
      }
    }
  };
  const plugin = new DiscordRcon(
    server,
    { discordClient: 'discord', channelID: '1', ...options },
    { discord: discordClient }
  );
  await plugin.mount();
}

// Sends a message the way discord.js does: nothing handles the promise the listener returns.
async function say(content, message = {}) {
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  try {
    discordClient.emit('messageCreate', {
      content,
      author: { bot: false, username: 'admin' },
      member: { displayName: 'Admin', roles: { cache: new Map([['admin-role', {}]]) } },
      channel: {
        id: '1',
        send: async (data) => sent.push(typeof data === 'string' ? { content: data } : data)
      },
      reply: async (text) => replies.push(text),
      ...message
    });
    await tick();
    await tick();
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
  assert.deepEqual(unhandled, []);
}

describe('messages', () => {
  test('run a command and show its response in a code block', async () => {
    await mountPlugin();
    await say('ListPlayers');
    assert.deepEqual(commands, ['ListPlayers']);
    assert.deepEqual(sent, [{ content: '```\nOK```', allowedMentions: { parse: [] } }]);
  });

  test('without text (images, pins) are ignored', async () => {
    await mountPlugin();
    await say('');
    await mountPlugin({ permissions: { 'admin-role': ['AdminBroadcast'] } });
    await say('');
    await say(' ');
    assert.deepEqual([commands, sent, replies], [[], [], []]);
  });

  test('show an error when RCON is down', async () => {
    await mountPlugin();
    respond = () => Promise.reject(new Error('Not connected.'));
    await say('ListPlayers');
    assert.match(sent[0].content, /Not connected\./);
  });

  test('do not end the process when Discord refuses the response', async () => {
    await mountPlugin();
    await say('ListPlayers', {
      channel: { id: '1', send: () => Promise.reject(new Error('Missing Permissions')) }
    });
    assert.deepEqual(commands, ['ListPlayers']);
  });

  test('prepend the admin name to broadcasts as it is', async () => {
    await mountPlugin({ prependAdminNameInBroadcast: true });
    const member = { displayName: "$& $' $1" };
    await say('AdminBroadcast hi', { member });
    await say(' adminbroadcast hi', { member });
    assert.deepEqual(commands, Array(2).fill("AdminBroadcast $& $' $1: hi"));
  });
});

describe('permissions', () => {
  const permissions = { 'admin-role': ['AdminBroadcast'], 'other-role': ['AdminBan'] };

  test('allow only the commands of the roles of the admin', async () => {
    await mountPlugin({ permissions });
    await say('adminbroadcast hi');
    assert.deepEqual(commands, ['adminbroadcast hi']);

    await say('AdminBan x 0 y');
    await say('AdminBroadcast hi', { member: null });
    assert.equal(commands.length, 1);
    assert.equal(replies.length, 2);
  });

  test('refuse a message with several lines, which could hold a command that is not allowed', async () => {
    await mountPlugin({ permissions });
    for (const separator of ['\n', '\r', '\r\n', '\u2028'])
      await say(`AdminBroadcast hi${separator}AdminBan x 0 y`);
    assert.deepEqual(commands, []);
    assert.equal(replies.length, 4);
  });

  test('the prepended admin name can not add a line', async () => {
    await mountPlugin({ permissions, prependAdminNameInBroadcast: true });
    const roles = { cache: new Map([['admin-role', {}]]) };
    for (const separator of ['\n', '\r\n', '\u2028'])
      await say('AdminBroadcast hi', { member: { displayName: `x${separator}AdminBan y`, roles } });
    assert.deepEqual(commands, Array(3).fill('AdminBroadcast x AdminBan y: hi'));
  });

  test('without permissions a message can have several lines', async () => {
    await mountPlugin();
    await say('AdminBroadcast hi\nall');
    assert.deepEqual(commands, ['AdminBroadcast hi\nall']);
  });
});

describe('responses', () => {
  const contents = () =>
    sent.map(({ content }) => {
      assert.ok(content.length <= 2000, `${content.length} characters`);
      return content.match(/^```\n([^]*)```$/)[1];
    });

  test('are split at line breaks, at 2000 characters', async () => {
    await mountPlugin();
    for (const [lengths, expected] of [
      [[1993], 1],
      [[1994], 2],
      [[990, 1002], 1],
      [[990, 1003], 2],
      [[30, 1994, 30], 3],
      [[5000, 3], 3]
    ]) {
      sent = [];
      const response = lengths.map((length) => 'x'.repeat(length)).join('\n');
      respond = () => response;
      await say('ListPlayers');
      assert.equal(contents().join('').replace(/\n/g, ''), response.replace(/\n/g, ''));
      assert.equal(sent.length, expected, `lengths ${lengths}`);
    }
  });

  test('are not split inside an emoji', async () => {
    await mountPlugin();
    respond = () => '🎖'.repeat(1500);
    await say('ListPlayers');
    assert.equal(contents().join(''), respond());
    for (const content of contents()) assert.ok(content.isWellFormed());
  });

  test('cannot close the code block or mention people', async () => {
    await mountPlugin();
    respond = () => 'Name: ``` @everyone <@123> `````';
    await say('ListPlayers');
    assert.ok(!contents()[0].includes('``'));
    assert.deepEqual(sent[0].allowedMentions, { parse: [] });
  });
});
