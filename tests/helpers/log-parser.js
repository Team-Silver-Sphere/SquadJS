import SquadLogParser from '../../squad-server/log-parser/index.js';
import { silenceLogger } from './quiet-logger.js';

silenceLogger('LogParser', 'SquadLogParser');

// Creates a SquadLogParser with all rules loaded. It reads no log, because watch() is not called.
export async function createLogParser() {
  const parser = new SquadLogParser({ logDir: 'not-used' });
  await parser.setupRules();
  return parser;
}

// Feeds lines through the parser and returns the events it emitted, in order.
export async function parseLines(parser, ...lines) {
  const events = [];
  const emit = parser.emit;
  parser.emit = function (name, data) {
    events.push({ name, data });
    return emit.call(this, name, data);
  };
  try {
    for (const line of lines) await parser.processLine(line);
  } finally {
    parser.emit = emit;
  }
  return events;
}
