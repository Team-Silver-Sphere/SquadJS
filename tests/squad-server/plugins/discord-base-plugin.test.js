import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import { EmbedBuilder } from 'discord.js';

import DiscordBasePlugin, {
  steamProfileLink
} from '../../../squad-server/plugins/discord-base-plugin.js';
import { COPYRIGHT_MESSAGE } from '../../../squad-server/utils/constants.js';

import { fakeServer, mountDiscordPlugin, recordLogs } from '../../helpers/plugins.js';
import { STEAM_1 } from '../../fixtures/ids.js';

class ExampleDiscordPlugin extends DiscordBasePlugin {}

let plugin;
let channel;

beforeEach(async () => {
  ({ plugin, channel } = await mountDiscordPlugin(ExampleDiscordPlugin, fakeServer()));
});

async function sendEmbed(embed) {
  await plugin.sendDiscordMessage({ embed });
  return channel.sent.at(-1).embeds[0];
}

const embedLength = ({ title = '', description = '', footer, author, fields = [] }) =>
  title.length +
  description.length +
  footer.text.length +
  (author?.name.length ?? 0) +
  fields.reduce((total, { name, value }) => total + name.length + value.length, 0);

describe('sendDiscordMessage', () => {
  test('logs a failed send instead of throwing', async (t) => {
    const logs = recordLogs(t);
    channel.error = new Error('Missing Permissions');
    await plugin.sendDiscordMessage('hello');
    assert.deepEqual(logs[0].extras, [channel.error]);
  });

  test('logs a message it cannot prepare instead of throwing', async (t) => {
    const logs = recordLogs(t);
    await plugin.sendDiscordMessage({ embed: null });
    assert.equal(logs.length, 1);
  });

  test('sends text and messages without an embed unchanged', async () => {
    const message = { content: 'hello', files: [] };
    await plugin.sendDiscordMessage('hello');
    await plugin.sendDiscordMessage(message);
    assert.equal(channel.sent[0], 'hello');
    assert.equal(channel.sent[1], message);
  });

  test('cuts content at 2000 characters', async () => {
    await plugin.sendDiscordMessage('a'.repeat(2000));
    await plugin.sendDiscordMessage('a'.repeat(2001));
    await plugin.sendDiscordMessage({ content: 'a'.repeat(2001), files: [] });
    assert.equal(channel.sent[0], 'a'.repeat(2000));
    assert.equal(channel.sent[1], `${'a'.repeat(1999)}…`);
    assert.deepEqual(channel.sent[2], { content: `${'a'.repeat(1999)}…`, files: [] });
  });

  test('does not cut an emoji in half', async () => {
    await plugin.sendDiscordMessage(`${'a'.repeat(1998)}😀😀`);
    assert.equal(channel.sent[0], `${'a'.repeat(1998)}…`);
  });

  test('sends an embed with the default footer and keeps a custom one', async () => {
    assert.deepEqual((await sendEmbed({ title: 'a' })).footer, { text: COPYRIGHT_MESSAGE });
    assert.deepEqual((await sendEmbed({ footer: { text: 'b' } })).footer, { text: 'b' });
  });

  test('sends the content next to the embed', async () => {
    await plugin.sendDiscordMessage({ content: 'ping', embed: { title: 'a' } });
    assert.equal(channel.sent[0].content, 'ping');
    assert.equal(channel.sent[0].embeds[0].title, 'a');
  });

  test('accepts an EmbedBuilder', async () => {
    const embed = await sendEmbed(new EmbedBuilder().setTitle('a').setColor('#ffc40b'));
    assert.equal(embed.title, 'a');
    assert.equal(embed.color, 0xffc40b);
    assert.deepEqual(embed.footer, { text: COPYRIGHT_MESSAGE });
  });

  for (const [color, expected] of [
    ['#ffc40b', 0xffc40b],
    ['ffc40b', 0xffc40b],
    ['0xffc40b', 0xffc40b],
    [16761867, 16761867],
    [0, 0],
    ['no color', undefined],
    ['#ffc40bff', undefined],
    [undefined, undefined]
  ])
    test(`color ${JSON.stringify(color)}`, async () => {
      assert.equal((await sendEmbed({ color })).color, expected);
    });

  test('replaces empty field values, which Discord rejects', async () => {
    const { fields } = await sendEmbed({
      fields: [
        { name: 'missing', value: undefined, inline: true },
        { name: 'null', value: null },
        { name: 'blank', value: ' ' },
        { name: '', value: 0 }
      ]
    });
    assert.deepEqual(fields, [
      { name: 'missing', value: 'Unknown', inline: true },
      { name: 'null', value: 'Unknown' },
      { name: 'blank', value: '\u200b' },
      { name: '\u200b', value: '0' }
    ]);
  });

  test('cuts every part of an embed at its limit', async () => {
    const long = 'a'.repeat(5000);
    const embed = await sendEmbed({
      title: long,
      author: { name: long, url: 'https://example.com' },
      fields: [{ name: long, value: long }]
    });
    assert.equal(embed.title.length, 256);
    assert.equal(embed.author.name.length, 256);
    assert.equal(embed.author.url, 'https://example.com');
    assert.equal(embed.fields[0].name.length, 256);
    assert.equal(embed.fields[0].value.length, 1024);
    assert.equal((await sendEmbed({ description: long })).description.length, 4096);
  });

  test('sends at most 25 fields and 6000 characters', async () => {
    const small = Array.from({ length: 30 }, (_, i) => ({ name: `${i}`, value: 'a' }));
    assert.equal((await sendEmbed({ fields: small })).fields.length, 25);

    const large = small.map(({ name }) => ({ name, value: 'a'.repeat(1024) }));
    const embed = await sendEmbed({ description: 'a'.repeat(4096), fields: large });
    assert.equal(embedLength(embed), 6000);
    assert.equal(embed.footer.text, COPYRIGHT_MESSAGE);
    assert.ok(embed.fields.every(({ name, value }) => name && value));
  });

  test('drops the fields when the other parts already use up the 6000 characters', async () => {
    const long = 'a'.repeat(5000);
    const embed = await sendEmbed({
      footer: { text: long },
      author: { name: long },
      title: long,
      description: long,
      fields: [{ name: 'a', value: 'b' }]
    });
    assert.equal(embedLength(embed), 6000);
    assert.deepEqual(embed.fields, []);
  });

  test('does not change the embed of the caller', async () => {
    const embed = { color: '#ffc40b', fields: [{ name: 'a', value: null }] };
    await sendEmbed(embed);
    assert.deepEqual(embed, { color: '#ffc40b', fields: [{ name: 'a', value: null }] });
  });
});

test('steamProfileLink', () => {
  assert.equal(
    steamProfileLink(STEAM_1),
    `[${STEAM_1}](https://steamcommunity.com/profiles/${STEAM_1})`
  );
  // Epic Games Store players have no Steam ID.
  assert.equal(steamProfileLink(undefined), 'Unknown');
});
