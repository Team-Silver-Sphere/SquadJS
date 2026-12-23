import BasePlugin from './base-plugin.js';

export default class ChatCommands extends BasePlugin {
  static get description() {
    return (
      'The <code>ChatCommands</code> plugin can be configured to make chat commands that broadcast or warn the ' +
      'caller with present messages.'
    );
  }

  static get defaultEnabled() {
    return true;
  }

  static get optionsSpecification() {
    return {
      commands: {
        required: false,
        description:
          'An array of objects containing the following properties: ' +
          '<ul>' +
          '<li><code>command</code> - The command that initiates the message, or an array of commands that ' +
          'all give the same message.</li>' +
          '<li><code>type</code> - Either <code>warn</code> or <code>broadcast</code>.</li>' +
          '<li><code>response</code> - The message to respond with.</li>' +
          '<li><code>ignoreChats</code> - A list of chats to ignore the commands in. Use this to limit it to admins.</li>' +
          '</ul>',
        default: [
          {
            command: 'squadjs',
            type: 'warn',
            response: 'This server is powered by SquadJS.',
            ignoreChats: []
          }
        ]
      }
    };
  }

  constructor(server, options, connectors) {
    super(server, options, connectors);

    this.listeners = [];
  }

  async mount() {
    for (const command of this.options.commands) {
      const names = Array.isArray(command.command) ? command.command : [command.command];
      const respond = this.catchErrors(async (data) => {
        if (command.ignoreChats?.includes(data.chat)) return;

        if (command.type === 'broadcast') {
          await this.server.rcon.broadcast(command.response);
        } else if (command.type === 'warn') {
          // The player is null when they are not in the player list.
          await this.server.rcon.warn((data.player || data).eosID, command.response);
        }
      });

      for (const name of names) {
        const event = `CHAT_COMMAND:${name.toLowerCase()}`;
        this.listeners.push([event, respond]);
        this.server.on(event, respond);
      }
    }
  }

  async unmount() {
    for (const [event, listener] of this.listeners) this.server.removeListener(event, listener);
    this.listeners = [];
  }
}
