import BasePlugin from './base-plugin.js';

import { COPYRIGHT_MESSAGE } from '../utils/constants.js';

// Limits of the Discord API, in characters.
const CONTENT_LIMIT = 2000;
const EMBED_LIMITS = {
  total: 6000,
  title: 256,
  description: 4096,
  author: 256,
  footer: 2048,
  fields: 25,
  fieldName: 256,
  fieldValue: 1024
};

export default class DiscordBasePlugin extends BasePlugin {
  static get optionsSpecification() {
    return {
      discordClient: {
        required: true,
        description: 'Discord connector name.',
        connector: 'discord',
        default: 'discord'
      }
    };
  }

  async prepareToMount() {
    try {
      this.channel = await this.options.discordClient.channels.fetch(this.options.channelID);
    } catch (error) {
      this.channel = null;
      this.verbose(
        1,
        `Could not fetch Discord channel with channelID "${this.options.channelID}". Error: ${error.message}`
      );
      this.verbose(2, `${error.stack}`);
    }
  }

  async sendDiscordMessage(message) {
    if (!this.channel) {
      this.verbose(1, `Could not send Discord Message. Channel not initialized.`);
      return;
    }

    try {
      if (typeof message === 'string') message = truncate(message, CONTENT_LIMIT);
      else if (message.content?.length > CONTENT_LIMIT)
        message = { ...message, content: truncate(message.content, CONTENT_LIMIT) };

      if (typeof message === 'object' && 'embed' in message)
        message = { ...message, embeds: [prepareEmbed(message.embed)] };

      await this.channel.send(message);
    } catch (err) {
      this.verbose(1, 'Could not send Discord Message:', err);
    }
  }
}

/** Markdown link to a Steam profile. Players from the Epic Games Store have no Steam ID. */
export function steamProfileLink(steamID) {
  return steamID ? `[${steamID}](https://steamcommunity.com/profiles/${steamID})` : 'Unknown';
}

/** Team and squad of a player, or of an event whose player is not in the player list. */
export function teamAndSquad({ teamID, squadID }) {
  const squad = squadID === undefined ? 'Unknown' : squadID || 'Unassigned';
  return `Team: ${teamID || 'Unknown'}, Squad: ${squad}`;
}

function truncate(text, limit) {
  if (text.length <= limit) return text;
  if (limit <= 0) return '';
  // The replace removes the first half of a character (for example an emoji) that was cut in two.
  return `${text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

// Discord rejects the whole message when an embed breaks a limit, has an empty field or has an invalid color.
function prepareEmbed(embed) {
  // An EmbedBuilder does not have its data as own properties.
  embed = typeof embed.toJSON === 'function' ? embed.toJSON() : { ...embed };

  if (typeof embed.color === 'string') embed.color = parseInt(embed.color.replace(/^#/, ''), 16);
  if (!Number.isInteger(embed.color) || embed.color < 0 || embed.color > 0xffffff)
    delete embed.color;

  let remaining = EMBED_LIMITS.total;
  const fit = (text, limit) => {
    text = truncate(String(text), Math.min(limit, remaining));
    remaining -= text.length;
    return text;
  };

  embed.footer = embed.footer || { text: COPYRIGHT_MESSAGE };
  if (embed.footer.text)
    embed.footer = { ...embed.footer, text: fit(embed.footer.text, EMBED_LIMITS.footer) };
  if (embed.author?.name)
    embed.author = { ...embed.author, name: fit(embed.author.name, EMBED_LIMITS.author) };
  if (embed.title) embed.title = fit(embed.title, EMBED_LIMITS.title);
  if (embed.description) embed.description = fit(embed.description, EMBED_LIMITS.description);

  if (embed.fields) {
    const fields = [];
    for (const field of embed.fields.slice(0, EMBED_LIMITS.fields)) {
      const name = fit(fieldText(field.name), EMBED_LIMITS.fieldName);
      if (remaining === 0) break;
      fields.push({ ...field, name, value: fit(fieldText(field.value), EMBED_LIMITS.fieldValue) });
      if (remaining === 0) break;
    }
    embed.fields = fields;
  }

  return embed;
}

function fieldText(value) {
  if (value === undefined || value === null) return 'Unknown';
  // A zero width space shows as an empty field.
  return String(value).trim() === '' ? '\u200b' : value;
}
