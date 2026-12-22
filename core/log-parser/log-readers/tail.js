import EventEmitter from 'events';
import fs from 'fs';
import path from 'path';
import { StringDecoder } from 'string_decoder';

import TailFile from '@logdna/tail-file';

import Logger from '../../logger.js';

const DEFAULT_POLL_INTERVAL = 100;
const RESTART_DELAY = 1000;

export default class TailLogReader {
  constructor(queueLine, options = {}) {
    if (!('logDir' in options)) throw new Error(`logDir must be specified.`);

    if (typeof queueLine !== 'function')
      throw new Error('queueLine argument must be specified and be a function.');

    this.filePath = path.join(options.logDir, options.filename);
    this.pollInterval = Number(options.pollInterval) || DEFAULT_POLL_INTERVAL;
    this.restartDelay = RESTART_DELAY;

    // Plugins can listen to this emitter for raw log lines.
    this.reader = new EventEmitter();
    this.reader.on('line', queueLine);

    this.tail = null;
    this.position = undefined;
    this.restartTimeout = null;
    this.session = 0;
    this.lastError = null;
    this.resetLine();
  }

  async watch() {
    await this.startTail();
  }

  async startTail() {
    // TailFile follows the file by inode. When the game moves the log to a backup file on a
    // restart, it reads the rest of the old file and then the new file from its start.
    const tail = new TailFile(this.filePath, {
      // Polling works on every file system, including network and container mounts where
      // fs.watch events can be missing. One check is one stat call.
      pollFileIntervalMs: this.pollInterval,
      // The default stops tailing after the file is missing for 10 checks (2 seconds).
      maxPollFailures: Infinity,
      startPos: this.position
    });
    this.tail = tail;

    // The listeners stay attached after unwatch(): TailFile can still emit while it stops, and an
    // 'error' event without a listener ends the process.
    const ifCurrent =
      (listener) =>
      (...args) => {
        if (this.tail === tail) listener(...args);
      };
    const onNewFile = ifCurrent(() => {
      this.position = 0;
      this.endLine();
    });

    tail.on(
      'data',
      ifCurrent((chunk) => {
        if (this.position !== undefined) this.position += chunk.length;
        this.readChunk(chunk);
      })
    );
    tail.on('renamed', onNewFile);
    tail.on('truncated', onNewFile);
    tail.on(
      'flush',
      ifCurrent(({ lastReadPosition }) => {
        this.position = lastReadPosition;
        this.lastError = null;
      })
    );
    tail.on(
      'tail_error',
      ifCurrent((error) => this.logError(error))
    );
    // TailFile stops for good on every error except a missing file, for example when a network
    // mount fails once, so continue with a new one from the same position.
    tail.on(
      'error',
      ifCurrent((error) => {
        this.logError(error);
        this.scheduleRestart();
      })
    );

    await tail.start();
  }

  scheduleRestart() {
    clearTimeout(this.restartTimeout);
    const session = this.session;
    this.restartTimeout = setTimeout(async () => {
      try {
        // The position belongs to the old file when the log is gone.
        if (!fs.existsSync(this.filePath)) this.position = 0;
        await this.startTail();
      } catch (error) {
        if (this.session !== session) return; // unwatch() was called in the meantime
        this.logError(error);
        this.scheduleRestart();
      }
    }, this.restartDelay);
  }

  logError(error) {
    // The same error can repeat on every check, so it is logged once until reading works again.
    const message = error.meta?.actual?.message ?? error.message;
    if (message === this.lastError) return;
    this.lastError = message;
    Logger.verbose('LogParser', 1, `Error while tailing ${this.filePath}: ${message}`);
  }

  resetLine() {
    this.decoder = new StringDecoder('utf8');
    this.line = '';
  }

  readChunk(chunk) {
    // Not readline: it also splits lines at a lone \r and at U+2028 and U+2029, which player names
    // can contain.
    const lines = (this.line + this.decoder.write(chunk)).split('\n');
    this.line = lines.pop();
    for (const line of lines) this.emitLine(line);
  }

  // Emits the last line of a file that does not end with a line break.
  endLine() {
    const line = this.line + this.decoder.end();
    this.resetLine();
    if (line !== '') this.emitLine(line);
  }

  emitLine(line) {
    try {
      this.reader.emit('line', line.endsWith('\r') ? line.slice(0, -1) : line);
    } catch (error) {
      // TailFile would report this as a read error and drop the other lines of the chunk.
      Logger.verbose('LogParser', 1, 'A log line listener failed:', error);
    }
  }

  async unwatch() {
    this.session++;
    clearTimeout(this.restartTimeout);
    const tail = this.tail;
    this.tail = null;
    this.position = undefined;
    this.resetLine();
    // Not awaited: quit() waits for a final read, which does not finish while the file is missing.
    tail?.quit().catch(() => {});
  }
}
