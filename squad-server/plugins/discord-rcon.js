import BasePlugin from './base-plugin.js';

export default class DiscordRcon extends BasePlugin {
  static get description() {
    return (
      'The <code>DiscordRcon</code> plugin allows a specified Discord channel to be used as a RCON console to ' +
      'run RCON commands.'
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
      channelID: {
        required: true,
        description: 'ID of channel to turn into RCON console.',
        default: '',
        example: '667741905228136459'
      },
      permissions: {
        required: false,
        description:
          '<ul>' +
          '<li>Dictionary of roles and a list of the permissions they are allowed to use.' +
          '<li>If dictionary is empty (<code>{}</code>) permissions will be disabled</li>' +
          '<li>A list of available RCON commands can be found here <a>https://squad.gamepedia.com/Server_Administration#Admin_Console_Commands</a>.' +
          '</ul>',
        default: {},
        example: {
          '123456789123456789': ['AdminBroadcast', 'AdminForceTeamChange', 'AdminDemoteCommander']
        }
      },
      prependAdminNameInBroadcast: {
        required: false,
        description: 'Prepend admin names when making announcements.',
        default: false
      }
    };
  }

  constructor(server, options, connectors) {
    super(server, options, connectors);

    this.onMessage = this.onMessage.bind(this);
  }

  async mount() {
    this.options.discordClient.on('messageCreate', this.onMessage);
  }

  async unmount() {
    this.options.discordClient.removeListener('messageCreate', this.onMessage);
  }

  async onMessage(message) {
    // discord.js does not handle the promise this listener returns, so an error (for example a missing permission to
    // send messages) must be caught here. An unhandled rejection ends the process.
    try {
      await this.runCommand(message);
    } catch (err) {
      this.verbose(1, `Failed to handle a message in the RCON console channel: ${err.message}`);
    }
  }

  async runCommand(message) {
    // check the author of the message is not a bot and that the channel is the RCON console channel
    if (message.author.bot || message.channel.id !== this.options.channelID) return;

    let command = message.content.trim();

    // images, pins and other messages without text
    if (command === '') return;

    // check the admin has permissions
    if (Object.keys(this.options.permissions).length !== 0) {
      const commandPrefix = command.split(/\s/)[0].toLowerCase();

      let hasPermission = false;
      for (const [role, allowedCommands] of Object.entries(this.options.permissions)) {
        if (!message.member?.roles.cache.has(role)) continue;

        for (const allowedCommand of allowedCommands)
          if (commandPrefix === allowedCommand.toLowerCase()) hasPermission = true;
      }

      if (!hasPermission) {
        await message.reply('you do not have permission to run that command.');
        return;
      }

      // only the first word was checked, and another line could hold another command
      if (/[\r\n\v\f\u0085\u2028\u2029]/.test(command)) {
        await message.reply('please send one command on a single line.');
        return;
      }
    }

    // write admin's name into broadcast command if prependAdminNameInBroadcast is enabled
    if (this.options.prependAdminNameInBroadcast) {
      // The message was checked for line breaks above, so the name must not add one.
      const adminName = (message.member?.displayName ?? message.author.username).replace(
        /[\r\n\v\f\u0085\u2028\u2029]+/g,
        ' '
      );
      // a function, because "$" has a special meaning in a replacement string
      command = command.replace(/^AdminBroadcast\s/i, () => `AdminBroadcast ${adminName}: `);
    }

    // execute command and print response
    let response;
    try {
      response = await this.server.rcon.execute(command);
    } catch (err) {
      response = `Failed to run the command: ${err.message}`;
    }
    await this.respondToMessage(message, response);
  }

  async respondToMessage(message, response) {
    // Responses contain player names. A zero-width space after each backtick keeps them from closing the code block.
    const safeResponse = response.replace(/`/g, '`\u200b');

    // The line break after the opening backticks keeps Discord from reading the first line as a language name.
    for (const splitResponse of this.splitLongResponse(safeResponse))
      await message.channel.send({
        content: `\`\`\`\n${splitResponse}\`\`\``,
        allowedMentions: { parse: [] }
      });
  }

  splitLongResponse(response) {
    // Discord allows 2000 characters, of which respondToMessage() adds 7.
    const maxLength = 1993;
    const responseMessages = [];
    let current = null;

    for (let line of response.split('\n')) {
      if (current !== null && current.length + 1 + line.length <= maxLength) {
        current += `\n${line}`;
        continue;
      }

      if (current !== null) responseMessages.push(current);

      while (line.length > maxLength) {
        // do not cut a character made of two code units (such as an emoji) in half
        const end = /[\uD800-\uDBFF]/.test(line[maxLength - 1]) ? maxLength - 1 : maxLength;
        responseMessages.push(line.slice(0, end));
        line = line.slice(end);
      }
      current = line;
    }
    responseMessages.push(current);

    return responseMessages;
  }
}
