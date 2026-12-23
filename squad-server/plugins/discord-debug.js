import DiscordBasePlugin from './discord-base-plugin.js';

export default class DiscordDebug extends DiscordBasePlugin {
  static get description() {
    return (
      'The <code>DiscordDebug</code> plugin can be used to help debug SquadJS by dumping SquadJS events to a ' +
      'Discord channel.'
    );
  }

  static get defaultEnabled() {
    return false;
  }

  static get optionsSpecification() {
    return {
      ...DiscordBasePlugin.optionsSpecification,
      channelID: {
        required: true,
        description: 'The ID of the channel to log events to.',
        default: '',
        example: '667741905228136459'
      },
      events: {
        required: true,
        description: 'A list of events to dump.',
        default: [],
        example: ['PLAYER_DIED']
      }
    };
  }

  constructor(server, options, connectors) {
    super(server, options, connectors);

    this.listeners = [];
  }

  async mount() {
    for (const event of this.options.events) {
      const listener = this.catchErrors((info) => this.logEvent(event, info));
      this.listeners.push([event, listener]);
      this.server.on(event, listener);
    }
  }

  async unmount() {
    for (const [event, listener] of this.listeners) this.server.removeListener(event, listener);
    this.listeners = [];
  }

  async logEvent(event, info) {
    const json = JSON.stringify({ ...info, event }, null, 2);
    // A Discord message has at most 2000 characters, 6 of which are the code block. The lookahead keeps
    // characters that take two UTF-16 units, such as emojis, in one piece.
    // Events contain text written by players, which must not mention anyone.
    for (const part of json.match(/[^]{1,1994}(?![\uDC00-\uDFFF])/g))
      await this.sendDiscordMessage({
        content: `\`\`\`${part}\`\`\``,
        allowedMentions: { parse: [] }
      });
  }
}
