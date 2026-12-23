import async from 'async';
import moment from 'moment';

import EventEmitter from '../event-emitter.js';
import Logger from '../logger.js';

import TailLogReader from './log-readers/tail.js';
import SFTPLogReader from './log-readers/sftp.js';
import FTPLogReader from './log-readers/ftp.js';

export default class LogParser extends EventEmitter {
  constructor(filename = 'filename.log', options = {}) {
    super();

    options.filename = filename;

    this.eventStore = {
      disconnected: {}, // holding area, cleared on map change.
      players: {}, // persistent data, steamid, controller, suffix.
      session: {}, // old eventstore, nonpersistent data
      wounds: {}, // the wound of each player who is down, cleared on map change.
      joinRequests: []
    };

    this.linesPerMinute = 0;
    this.matchingLinesPerMinute = 0;
    this.matchingLatency = 0;
    this.parsingStatsInterval = null;
    this.watchPromise = null;

    this.processLine = this.processLine.bind(this);
    this.logStats = this.logStats.bind(this);

    this.queue = async.queue(this.processLine);

    switch (options.mode || 'tail') {
      case 'tail':
        this.logReader = new TailLogReader(this.queue.push, options);
        break;
      case 'sftp':
        this.logReader = new SFTPLogReader(this.queue.push, options);
        break;
      case 'ftp':
        this.logReader = new FTPLogReader(this.queue.push, options);
        break;
      default:
        throw new Error('Invalid mode.');
    }
  }

  async processLine(line) {
    Logger.verbose('LogParser', 4, `Matching on line: ${line}`);

    for (const rule of this.getRules()) {
      const match = line.match(rule.regex);
      if (!match) continue;

      Logger.verbose('LogParser', 3, `Matched on line: ${match[0]}`);

      match[1] = moment.utc(match[1], 'YYYY.MM.DD-hh.mm.ss:SSS').toDate();
      match[2] = parseInt(match[2]);

      // The queue drops errors, so without this log line the event would be lost without a trace.
      try {
        rule.onMatch(match, this);
      } catch (err) {
        Logger.verbose('LogParser', 1, `Failed to process line: ${match[0]}`, err);
      }

      this.matchingLinesPerMinute++;
      this.matchingLatency += Date.now() - match[1];

      break;
    }

    this.linesPerMinute++;
  }

  // manage cleanup disconnected players, session data.
  clearEventStore() {
    Logger.verbose('LogParser', 2, 'Cleaning Eventstore');
    for (const eosID of Object.keys(this.eventStore.disconnected)) {
      Logger.verbose('LogParser', 2, `Removing ${eosID} from eventStore`);
      delete this.eventStore.players[eosID];
      delete this.eventStore.disconnected[eosID];
    }
    this.eventStore.session = {};
    this.eventStore.wounds = {};
  }

  getRules() {
    return [];
  }

  // Watching twice would emit every event twice, so a second call shares the first one.
  watch() {
    if (!this.watchPromise)
      this.watchPromise = this.startWatching().catch((err) => {
        this.watchPromise = null;
        throw err;
      });
    return this.watchPromise;
  }

  async startWatching() {
    Logger.verbose('LogParser', 1, 'Attempting to watch log file...');
    await this.logReader.watch();
    Logger.verbose('LogParser', 1, 'Watching log file...');

    this.parsingStatsInterval = setInterval(this.logStats, 60 * 1000);
  }

  logStats() {
    Logger.verbose(
      'LogParser',
      1,
      `Lines parsed per minute: ${
        this.linesPerMinute
      } lines per minute | Matching lines per minute: ${
        this.matchingLinesPerMinute
      } matching lines per minute | Average matching latency: ${
        this.matchingLinesPerMinute > 0
          ? Math.round(this.matchingLatency / this.matchingLinesPerMinute)
          : 0
      }ms`
    );
    this.linesPerMinute = 0;
    this.matchingLinesPerMinute = 0;
    this.matchingLatency = 0;
  }

  async unwatch() {
    // A log reader that is still connecting cannot be stopped: it would start reading afterwards.
    await this.watchPromise?.catch(() => {});
    this.watchPromise = null;

    await this.logReader.unwatch();

    clearInterval(this.parsingStatsInterval);
  }
}
