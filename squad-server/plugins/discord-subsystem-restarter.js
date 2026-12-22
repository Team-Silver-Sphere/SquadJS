import BasePlugin from './base-plugin.js';

export default class DiscordSubsystemRestarter extends BasePlugin {
  static get description() {
    return (
      'The <code>DiscordSubSystemRestarter</code> plugin allows you to manually restart SquadJS subsystems in case ' +
      'an issues arises with them.' +
      '<ul>' +
      '<li><code>!squadjs restartsubsystem rcon</code></li>' +
      '<li><code>!squadjs restartsubsystem logparser</code></li>' +
      '</ul>'
    );
  }

  static get defaultEnabled() {
    return false;
  }

  static get optionsSpecification() {
    return {
      discordClient: {
        required: true,
        description: 'Discord connector name.',
        connector: 'discord',
        default: 'discord'
      },
      role: {
        required: true,
        description: 'ID of role required to run the sub system restart commands.',
        default: '',
        example: '667741905228136459'
      }
    };
  }

  constructor(server, options, connectors) {
    super(server, options, connectors);

    this.onMessage = this.catchErrors(this.onMessage);
  }

  async mount() {
    this.options.discordClient.on('messageCreate', this.onMessage);
  }

  async unmount() {
    this.options.discordClient.removeListener('messageCreate', this.onMessage);
  }

  async onMessage(message) {
    // check the author of the message is not a bot
    if (message.author.bot) return;

    if (message.content.match(/!squadjs restartsubsystem rcon/i))
      await this.restartSubsystem(message, 'RCON', () => this.server.restartRCON());

    if (message.content.match(/!squadjs restartsubsystem logparser/i))
      await this.restartSubsystem(message, 'LogParser', () => this.server.restartLogParser());
  }

  async restartSubsystem(message, name, restart) {
    // A direct message has no member, so nobody has the role there.
    if (!message.member?.roles.cache.has(this.options.role)) {
      await message.reply('you do not have permission to do that.');
      return;
    }

    try {
      await restart();
    } catch (err) {
      this.verbose(1, `Failed to restart the ${name} subsystem:`, err);
      await message.reply(`failed to restart the SquadJS ${name} subsystem. See the SquadJS log.`);
      return;
    }

    await message.reply(`restarted the SquadJS ${name} subsystem.`);
  }
}
