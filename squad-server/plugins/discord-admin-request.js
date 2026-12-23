import DiscordBasePlugin, { steamProfileLink, teamAndSquad } from './discord-base-plugin.js';

export default class DiscordAdminRequest extends DiscordBasePlugin {
  static get description() {
    return (
      'The <code>DiscordAdminRequest</code> plugin will ping admins in a Discord channel when a player requests ' +
      'an admin via the <code>!admin</code> command in in-game chat.'
    );
  }

  static get defaultEnabled() {
    return true;
  }

  static get optionsSpecification() {
    return {
      ...DiscordBasePlugin.optionsSpecification,
      channelID: {
        required: true,
        description: 'The ID of the channel to log admin broadcasts to.',
        default: '',
        example: '667741905228136459'
      },
      ignoreChats: {
        required: false,
        description: 'A list of chat names to ignore.',
        default: [],
        example: ['ChatSquad']
      },
      ignorePhrases: {
        required: false,
        description: 'A list of phrases to ignore.',
        default: [],
        example: ['switch']
      },
      command: {
        required: false,
        description: 'The command that calls an admin.',
        default: 'admin'
      },
      pingGroups: {
        required: false,
        description: 'A list of Discord role IDs to ping.',
        default: [],
        example: ['500455137626554379']
      },
      pingHere: {
        required: false,
        description:
          'Ping @here. Great if Admin Requests are posted to a Squad Admin ONLY channel, allows pinging only Online Admins.',
        default: false
      },
      pingDelay: {
        required: false,
        description: 'Cooldown for pings in milliseconds.',
        default: 60 * 1000
      },
      color: {
        required: false,
        description: 'The color of the embed.',
        default: 16761867
      },
      warnInGameAdmins: {
        required: false,
        description:
          'Should in-game admins be warned after a players uses the command and should we tell how much admins are active in-game right now.',
        default: false
      },
      showInGameAdmins: {
        required: false,
        description: 'Should players know how much in-game admins there are active/online?',
        default: true
      }
    };
  }

  constructor(server, options, connectors) {
    super(server, options, connectors);

    // SquadServer emits commands in lower case.
    this.commandEvent = `CHAT_COMMAND:${String(this.options.command).toLowerCase()}`;

    this.lastPing = Date.now() - this.options.pingDelay;

    this.onChatCommand = this.catchErrors(this.onChatCommand);
    // When this warning fails, the request must still reach Discord.
    // Player names and messages can hold line breaks, which must not reach the RCON command.
    this.warnAdmin = this.catchErrors((eosID, message) =>
      this.server.rcon.warn(eosID, message.replace(/[\r\n\v\f\u0085\u2028\u2029]+/g, ' '))
    );
  }

  async mount() {
    this.server.on(this.commandEvent, this.onChatCommand);
  }

  async unmount() {
    this.server.removeListener(this.commandEvent, this.onChatCommand);
  }

  async onChatCommand(info) {
    if (this.options.ignoreChats.includes(info.chat)) return;

    for (const ignorePhrase of this.options.ignorePhrases) {
      if (info.message.includes(ignorePhrase)) return;
    }

    // The player is null when they are not in the player list. The event has the same name and ID fields.
    const player = info.player || info;

    if (info.message.length === 0) {
      await this.server.rcon.warn(
        player.eosID,
        `Please specify what you would like help with when requesting an admin.`
      );
      return;
    }

    const admins = this.server.getAdminsWithPermission('canseeadminchat', 'eosID');
    let amountAdmins = 0;
    for (const admin of this.server.players) {
      if (!admins.includes(admin.eosID)) continue;
      amountAdmins++;
      if (this.options.warnInGameAdmins)
        await this.warnAdmin(admin.eosID, `[${player.name}] - ${info.message}`);
    }

    const message = {
      embed: {
        title: `${player.name} has requested admin support!`,
        color: this.options.color,
        fields: [
          {
            name: 'Player',
            value: player.name,
            inline: true
          },
          {
            name: 'SteamID',
            value: steamProfileLink(player.steamID),
            inline: true
          },
          {
            name: "Player's EosID",
            value: player.eosID,
            inline: true
          },
          {
            name: 'Team & Squad',
            value: teamAndSquad(player)
          },
          {
            name: 'Message',
            value: info.message
          },
          {
            name: 'Admins Online',
            value: amountAdmins
          }
        ],
        timestamp: info.time.toISOString()
      }
    };

    const { pingHere, pingGroups, pingDelay } = this.options;
    if ((pingHere || pingGroups.length > 0) && Date.now() - pingDelay > this.lastPing) {
      message.content = `${pingHere ? '@here - ' : ''}Admin Requested in ${this.server.serverName}`;
      if (pingGroups.length > 0)
        message.content += ` - ${pingGroups.map((groupID) => `<@&${groupID}>`).join(' ')}`;
      this.lastPing = Date.now();
    }

    await this.sendDiscordMessage(message);

    if (amountAdmins === 0 && this.options.showInGameAdmins)
      await this.server.rcon.warn(
        player.eosID,
        `There are no in-game admins, however, an admin has been notified via Discord. Please wait for us to get back to you.`
      );
    else if (this.options.showInGameAdmins)
      await this.server.rcon.warn(
        player.eosID,
        `There ${amountAdmins > 1 ? 'are' : 'is'} ${amountAdmins} in-game admin${
          amountAdmins > 1 ? 's' : ''
        }. Please wait for us to get back to you.`
      );
    else
      await this.server.rcon.warn(
        player.eosID,
        `An admin has been notified. Please wait for us to get back to you.`
      );
  }
}
