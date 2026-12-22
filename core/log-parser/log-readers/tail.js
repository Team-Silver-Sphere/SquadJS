import EventEmitter from 'events';
import fs from 'fs';
import path from 'path';
import { StringDecoder } from 'string_decoder';

import Logger from '../../logger.js';

const DEFAULT_POLL_INTERVAL = 100;
const ERROR_RETRY_DELAY = 1000;
const BUFFER_SIZE = 64 * 1024;

// Follows the log file by inode. When the game moves the log to a backup file on a restart, the
// rest of the old file is read through its open file handle, then the new file from its start.
// The file is polled, because fs.watch can miss changes on network and container mounts. One
// check is one stat call.
export default class TailLogReader {
  constructor(queueLine, options = {}) {
    if (!('logDir' in options)) throw new Error(`logDir must be specified.`);

    if (typeof queueLine !== 'function')
      throw new Error('queueLine argument must be specified and be a function.');

    this.filePath = path.join(options.logDir, options.filename);
    // setTimeout() waits only 1 ms for a value that is negative or too large.
    const pollInterval = Number(options.pollInterval);
    this.pollInterval =
      pollInterval > 0 && pollInterval < 2 ** 31 ? pollInterval : DEFAULT_POLL_INTERVAL;
    this.errorRetryDelay = ERROR_RETRY_DELAY;

    // Plugins can listen to this emitter for raw log lines.
    this.reader = new EventEmitter();
    this.reader.on('line', queueLine);

    // Everything that belongs to one watch() call, so a stopped loop cannot affect a new one.
    this.session = null;
  }

  async watch() {
    // Not awaited: nothing may run before the new session is set, so the last call always wins.
    this.unwatch();

    const session = {
      stopped: false,
      wake: null,
      file: null,
      inode: null,
      position: 0,
      buffer: Buffer.alloc(BUFFER_SIZE),
      decoder: new StringDecoder('utf8'),
      line: '',
      lastError: null
    };
    this.session = session;

    // Lines written before the start are not read. A log that cannot be opened rejects here.
    const { file, stats } = await this.openFile();
    session.file = file;
    session.inode = stats.ino;
    session.position = Number(stats.size);

    // Not awaited: it runs until unwatch(), and handles its own errors.
    this.run(session);
  }

  async unwatch() {
    // Not awaited: a read on a network mount can hang. The loop closes the file when it ends.
    if (!this.session) return;
    this.session.stopped = true;
    this.session.wake?.();
    this.session = null;
  }

  async run(session) {
    while (!session.stopped) {
      let delay = this.pollInterval;
      try {
        await this.check(session);
        session.lastError = null;
      } catch (error) {
        this.logError(session, error);
        // The handle can be unusable after an error, so the next check opens the file again.
        await this.closeFile(session);
        delay = this.errorRetryDelay;
      }
      if (!session.stopped)
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, delay);
          session.wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
    }
    await this.closeFile(session);
  }

  async check(session) {
    let stats;
    try {
      stats = await fs.promises.stat(this.filePath, { bigint: true });
    } catch (error) {
      // The log is missing for a moment while the game replaces it.
      if (error.code !== 'ENOENT') throw error;
      await this.readToEnd(session);
      return;
    }

    if (!session.file || stats.ino !== session.inode) {
      // Lines can be written to the old file until just before it is moved.
      await this.readToEnd(session);
      if (session.stopped) return;

      const opened = await this.openFile();
      await this.closeFile(session);
      session.file = opened.file;
      stats = opened.stats;
      // After an error, the same file is opened again and read from the same position.
      if (stats.ino !== session.inode) {
        session.inode = stats.ino;
        this.startFromZero(session);
      }
    }

    if (stats.size < session.position) this.startFromZero(session); // truncated
    if (stats.size > session.position) await this.readToEnd(session);
  }

  async openFile() {
    const file = await fs.promises.open(this.filePath, 'r');
    try {
      return { file, stats: await file.stat({ bigint: true }) };
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  async closeFile(session) {
    const { file } = session;
    session.file = null;
    try {
      await file?.close();
    } catch (error) {
      this.logError(session, error);
    }
  }

  async readToEnd(session) {
    while (session.file && !session.stopped) {
      const { buffer, position } = session;
      const { bytesRead } = await session.file.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0 || session.stopped) return;
      session.position += bytesRead;

      // Not readline: it also splits lines at a lone \r and at U+2028 and U+2029, which player
      // names can contain.
      const text = session.line + session.decoder.write(buffer.subarray(0, bytesRead));
      const lines = text.split('\n');
      session.line = lines.pop();
      for (const line of lines) this.emitLine(session, line);
    }
  }

  startFromZero(session) {
    // The last line of the old file can lack a line break.
    const line = session.line + session.decoder.end();
    session.decoder = new StringDecoder('utf8');
    session.line = '';
    session.position = 0;
    if (line !== '') this.emitLine(session, line);
  }

  emitLine(session, line) {
    if (session.stopped) return;
    try {
      this.reader.emit('line', line.endsWith('\r') ? line.slice(0, -1) : line);
    } catch (error) {
      Logger.verbose('LogParser', 1, 'A log line listener failed:', error);
    }
  }

  logError(session, error) {
    // The same error can repeat on every check, so it is logged once until reading works again.
    if (session.stopped || error.message === session.lastError) return;
    session.lastError = error.message;
    Logger.verbose('LogParser', 1, `Error while tailing ${this.filePath}: ${error.message}`);
  }
}
