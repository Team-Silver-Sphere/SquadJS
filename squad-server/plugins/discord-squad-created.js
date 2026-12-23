import DiscordBasePlugin from './discord-base-plugin.js';

export default class DiscordSquadCreated extends DiscordBasePlugin {
  static get description() {
    return 'The <code>SquadCreated</code> plugin will log Squad Creation events to a Discord channel.';
  }

  static get defaultEnabled() {
    return false;
  }

  static get optionsSpecification() {
    return {
      ...DiscordBasePlugin.optionsSpecification,
      channelID: {
        required: true,
        description: 'The ID of the channel to log Squad Creation events to.',
        default: '',
        example: '667741905228136459'
      },
      color: {
        required: false,
        description: 'The color of the embed.',
        default: 16761867
      },
      useEmbed: {
        required: false,
        description: `Send message as Embed`,
        default: true
      }
    };
  }

  constructor(server, options, connectors) {
    super(server, options, connectors);

    this.onSquadCreated = this.catchErrors(this.onSquadCreated);
  }

  async mount() {
    this.server.on('SQUAD_CREATED', this.onSquadCreated);
  }

  async unmount() {
    this.server.removeListener('SQUAD_CREATED', this.onSquadCreated);
  }

  async onSquadCreated(info) {
    // The player is null when they are not in the player list.
    const playerName = info.player?.name || info.playerName || 'Unknown';

    if (this.options.useEmbed) {
      await this.sendDiscordMessage({
        embed: {
          title: `Squad Created`,
          color: this.options.color,
          fields: [
            {
              name: 'Player',
              value: playerName,
              inline: true
            },
            {
              name: 'Team',
              value: info.teamName,
              inline: true
            },
            {
              name: 'Squad Number & Squad Name',
              value: `${info.squadID} : ${info.squadName}`
            }
          ],
          timestamp: info.time.toISOString()
        }
      });
    } else {
      // Player and squad names are written by players, so they must not mention anyone.
      await this.sendDiscordMessage({
        content: ` \`\`\`Player: ${playerName}\n created Squad ${info.squadID} : ${info.squadName}\n on ${info.teamName}\`\`\` `,
        allowedMentions: { parse: [] }
      });
    }
  }
}
