import DiscordBasePlugin, { steamProfileLink } from './discord-base-plugin.js';

export default class DiscordAdminCamLogs extends DiscordBasePlugin {
  static get description() {
    return 'The <code>DiscordAdminCamLogs</code> plugin will log in game admin camera usage to a Discord channel.';
  }

  static get defaultEnabled() {
    return false;
  }

  static get optionsSpecification() {
    return {
      ...DiscordBasePlugin.optionsSpecification,
      channelID: {
        required: true,
        description: 'The ID of the channel to log admin camera usage to.',
        default: '',
        example: '667741905228136459'
      },
      color: {
        required: false,
        description: 'The color of the embed.',
        default: 16761867
      }
    };
  }

  constructor(server, options, connectors) {
    super(server, options, connectors);

    this.adminsInCam = {};

    this.onEntry = this.catchErrors(this.onEntry);
    this.onExit = this.catchErrors(this.onExit);
  }

  async mount() {
    this.server.on('POSSESSED_ADMIN_CAMERA', this.onEntry);
    this.server.on('UNPOSSESSED_ADMIN_CAMERA', this.onExit);
  }

  async unmount() {
    this.server.removeListener('POSSESSED_ADMIN_CAMERA', this.onEntry);
    this.server.removeListener('UNPOSSESSED_ADMIN_CAMERA', this.onExit);
  }

  async onEntry(info) {
    // The player is null when they are not in the player list. The event has the same name and ID fields.
    const player = info.player || info;

    await this.sendDiscordMessage({
      embed: {
        title: `Admin Entered Admin Camera`,
        color: this.options.color,
        fields: [
          {
            name: "Admin's Name",
            value: player.name,
            inline: true
          },
          {
            name: "Admin's SteamID",
            value: steamProfileLink(player.steamID),
            inline: true
          },
          {
            name: "Admin's EosID",
            value: player.eosID,
            inline: true
          }
        ],
        timestamp: info.time.toISOString()
      }
    });
  }

  async onExit(info) {
    const player = info.player || info;

    await this.sendDiscordMessage({
      embed: {
        title: `Admin Left Admin Camera`,
        color: this.options.color,
        fields: [
          {
            name: "Admin's Name",
            value: player.name,
            inline: true
          },
          {
            name: "Admin's SteamID",
            value: steamProfileLink(player.steamID),
            inline: true
          },
          {
            name: "Admin's EosID",
            value: player.eosID,
            inline: true
          },
          {
            name: 'Time in Admin Camera',
            value: `${Math.round(info.duration / 60000)} mins`
          }
        ],
        timestamp: info.time.toISOString()
      }
    });
  }
}
