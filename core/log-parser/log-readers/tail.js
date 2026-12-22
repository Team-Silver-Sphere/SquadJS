import EventEmitter from 'events';
import fs from 'fs';
import path from 'path';
import { StringDecoder } from 'string_decoder';

import Logger from '../../logger.js';

const DEFAULT_POLL_INTERVAL = 100;
const ERROR_RETRY_DELAY = 1000;
const BUFFER_SIZE = 64 * 1024;
const LAST_BYTES_SIZE = 1024;

// Follows the log file by inode. When the game moves the log to a backup file on a restart, the
// rest of the old file is read through its open file handle, then the new file from its start.
// The file is polled, because fs.watch can miss changes on network and container mounts. One
// check is one stat call.
//
// Network mounts can report an old size from a cache, and sshfs gives a new log the inode number
// of the old one. So when stat does not fit what was read, the log is opened again, and the last
// bytes that were read show whether it is still the same log.
//
// Known limit: a log that is truncated and grows back to its old size within one poll, or while a
// mount still reports the old size, loses its first lines.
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
      inode: null, // null when the next check has to open the log again
      position: 0,
      lastBytes: Buffer.alloc(0), // the bytes before the position, up to LAST_BYTES_SIZE
      buffer: Buffer.alloc(BUFFER_SIZE),
      decoder: new StringDecoder('utf8'),
      line: '',
      lastError: null
    };
    this.session = session;

    // Lines written before the start are not read. A log that cannot be opened rejects here.
    const { file, stats, lastBytes } = await this.openFile();
    session.file = file;
    session.inode = stats.ino;
    session.position = Number(stats.size);
    session.lastBytes = lastBytes;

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
        // The open file can be unusable after an error, so the next check opens the log again. The
        // file is kept until then: if the log is moved in the meantime, only it has the last lines.
        session.inode = null;
        // Not on EPERM: Windows can report that for a deleted log until every program closed it,
        // and the game cannot create a new one before that.
        if (error.code === 'EPERM') await this.closeFile(session);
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
    try {
      const stats = await fs.promises.stat(this.filePath, { bigint: true });
      if (stats.ino === session.inode && stats.size >= session.position) {
        await this.readToEnd(session, Number(stats.size));
        // The open file can be shorter: then the log is a new file with the same inode number.
        if (session.stopped || session.position >= stats.size) return;
      }
      await this.reopen(session);
    } catch (error) {
      // The log is missing for a moment while the game replaces it.
      if (error.code !== 'ENOENT') throw error;
      await this.readToEnd(session);
    }
  }

  async reopen(session) {
    // Lines can be written to the old file until just before it is moved. They are read before the
    // log is opened again, because on sshfs the old and the new file share one cache.
    try {
      const { file, position } = session;
      if (file && this.isSameLog(session, await this.readLastBytes(file, position)))
        await this.readToEnd(session);
      else await this.closeFile(session); // truncated
    } catch (error) {
      // The next check tries the old file once more.
      if (session.inode !== null) throw error;
      this.logError(session, error);
      await this.closeFile(session);
    }

    const { file, stats, lastBytes } = await this.openFile(session.position);
    const isOtherFile = session.inode !== null && stats.ino !== session.inode;
    await this.closeFile(session);
    session.file = file;
    session.inode = stats.ino;

    if (isOtherFile || !this.isSameLog(session, lastBytes)) this.startFromZero(session);
    await this.readToEnd(session, Number(stats.size));
  }

  // Also reads the last bytes before the position, or before the end of the file without one.
  async openFile(position) {
    const file = await fs.promises.open(this.filePath, 'r');
    try {
      const stats = await file.stat({ bigint: true });
      const lastBytes = await this.readLastBytes(file, position ?? Number(stats.size));
      return { file, stats, lastBytes };
    } catch (error) {
      await file.close();
      throw error;
    }
  }

  async closeFile(session) {
    const { file } = session;
    session.file = null;
    session.inode = null;
    try {
      await file?.close();
    } catch (error) {
      this.logError(session, error);
    }
  }

  async readLastBytes(file, position) {
    const length = Math.min(position, LAST_BYTES_SIZE);
    const start = position - length;
    const { bytesRead, buffer } = await file.read(Buffer.alloc(length), 0, length, start);
    return buffer.subarray(0, bytesRead);
  }

  // Whether a file with these bytes before the position is the log that was read. A stat of the
  // open file cannot tell: sshfs answers it by path, so it already describes the new file.
  isSameLog({ position, lastBytes }, bytes) {
    return bytes.length === Math.min(position, LAST_BYTES_SIZE) && bytes.equals(lastBytes);
  }

  // The limit is the size that stat reported. After reading past it, a later size from a cache
  // would not fit what was read. A file that was moved has no limit and is read to its real end.
  async readToEnd(session, limit = Infinity) {
    while (session.file && !session.stopped && session.position < limit) {
      const { buffer, position } = session;
      const length = Math.min(buffer.length, limit - position);
      const { bytesRead } = await session.file.read(buffer, 0, length, position);
      if (bytesRead === 0 || session.stopped) return;
      const bytes = buffer.subarray(0, bytesRead);
      session.position += bytesRead;
      session.lastBytes = Buffer.concat([session.lastBytes, bytes]).subarray(-LAST_BYTES_SIZE);

      // Not readline: it also splits lines at a lone \r and at U+2028 and U+2029, which player
      // names can contain.
      const text = session.line + session.decoder.write(bytes);
      const lines = text.split('\n');
      session.line = lines.pop();
      for (const line of lines) this.emitLine(session, line);
    }
  }

  startFromZero(session) {
    // The last line of the old file can lack a line break. After it, sshfs can return NUL bytes up
    // to the size of the new file.
    const line = (session.line + session.decoder.end()).replace(/\0+$/, '');
    session.decoder = new StringDecoder('utf8');
    session.line = '';
    session.position = 0;
    session.lastBytes = Buffer.alloc(0);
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
