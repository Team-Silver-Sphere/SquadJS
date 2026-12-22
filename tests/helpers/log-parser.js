import fs from 'fs';
import os from 'os';
import path from 'path';

import SquadLogParser from '../../squad-server/log-parser/index.js';
import { silenceLogger } from './quiet-logger.js';

silenceLogger('LogParser', 'SquadLogParser');

// Creates a SquadLogParser with all rules loaded, without tailing a real log file. The tail reader
// needs an existing file when it's created, so an empty one in a temporary folder is used and
// stopped again straight away.
export async function createLogParser() {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'squadjs-test-'));
  try {
    fs.writeFileSync(path.join(logDir, 'SquadGame.log'), '');
    const parser = new SquadLogParser({ logDir });
    await parser.logReader.unwatch();
    await parser.setupRules();
    return parser;
  } finally {
    fs.rmSync(logDir, { recursive: true, force: true });
  }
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
