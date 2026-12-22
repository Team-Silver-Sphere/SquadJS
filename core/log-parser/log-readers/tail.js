import EventEmitter from 'events';
import fs from 'fs';
import path from 'path';
import { StringDecoder } from 'string_decoder';

import Logger from '../../logger.js';

const DEFAULT_POLL_INTERVAL = 100;
const SLOW_POLL_INTERVAL = 2000;
const BUFFER_SIZE = 64 * 1024;
const HEAD_SIZE = 1024;
const SMB_TYPES = [0xff534d42, 0xfe534d42]; // what statfs reports for SMB 1, and for SMB 2 and 3

// Follows the log across restarts of the game. The game copies the log to a backup file and empties
// it. When another program moves the log instead, the rest of the old file is read through its open
// file handle, then the new file from its start.
// The log is polled, because fs.watch can miss changes on network and container mounts. A check
// without changes is one stat call.
//
// A log begins with the time when the game started, so its first bytes show whether a file is
// still the same log. The inode number does not: sshfs gives a new log the number of the old one,
// and tools like rsync replace the file when they copy the same log again.
//
// Known limits:
// - Network mounts can show new lines late, for example up to a minute on sshfs, and on SMB when
//   another program lists the folder. If the game restarts before that, the last lines of the old
//   log are lost.
// - Lines that were written after the last check are lost when the log is emptied, and on Windows,
//   where it is only open while it is read, also when it is moved or deleted.
// - When a script keeps only the last lines of the log, its first bytes change, so these lines are
//   read again.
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
    this.slowPollInterval = SLOW_POLL_INTERVAL; // after errors, and on SMB mounts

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
      inode: null, // the inode number and size that stat reported at the last check
      size: null,
      position: 0,
      head: Buffer.alloc(0), // the first bytes of the log, up to HEAD_SIZE
      buffer: Buffer.alloc(BUFFER_SIZE),
      decoder: new StringDecoder('utf8'),
      line: '',
      lastError: null
    };
    this.session = session;

    // Lines written before the start are not read. A log that cannot be opened rejects here.
    session.file = await fs.promises.open(this.filePath, 'r');
    try {
      const { ino, size } = await session.file.stat({ bigint: true });
      session.inode = ino;
      session.position = Number(size);
      session.head = await this.readHead(session);
    } catch (error) {
      await this.closeFile(session);
      throw error;
    }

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
    let isOnSmb = null;
    while (!session.stopped) {
      let delay = this.pollInterval;
      // The log can be missing at this moment, so this is asked again until there is an answer.
      if (isOnSmb === null) isOnSmb = await this.isOnSmb().catch(() => null);
      try {
        await this.check(session);
        session.lastError = null;
      } catch (error) {
        // The log is missing for a moment while it is replaced. On Windows it can be locked while a
        // tool copies another file over it.
        if (error.code !== 'ENOENT' && error.code !== 'EBUSY') {
          // The file stays open: if the log is moved in the meantime, only this file has the last
          // lines. It is only opened again when reading fails twice, for example on sshfs after a
          // reconnect.
          if (error.syscall === 'read' && session.lastError) await this.closeFile(session);
          this.logError(session, error);
          delay = this.slowPollInterval;
        }
      }
      // As long as a file is open on Windows, no other file can be renamed over it, and its folder
      // cannot be renamed. On an SMB mount its path leads to it, even when the log was moved, and
      // new lines are hidden or NUL bytes. So the file is only open there while it is read.
      if (isOnSmb || process.platform === 'win32') await this.closeFile(session);
      // SMB clients really close it a second later, so the next check waits for that.
      if (isOnSmb) delay = this.slowPollInterval;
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

  // Windows reports the network path of a drive, and Linux the type of the file system.
  async isOnSmb() {
    const realPath = await fs.promises.realpath(this.filePath);
    if (realPath.startsWith('\\\\')) return true;
    const { type } = await fs.promises.statfs(this.filePath);
    return SMB_TYPES.includes(type);
  }

  async check(session) {
    const stats = await fs.promises.stat(this.filePath, { bigint: true });
    const size = Number(stats.size);
    if (stats.ino === session.inode && size === session.size) return;

    // Lines can be written to the old file until just before it is moved, so it is read once more.
    const isReplaced = stats.ino !== session.inode || size < session.position;
    if (session.file) await this.readNewLines(session);
    // An empty log shows nothing yet: a tool is just copying it, or the old file still gets lines.
    // The next one can have the size of the last one, so its start is compared in any case.
    if (size === 0) session.inode = null;
    if (session.stopped || size === 0) return;

    // The open file can also have less than stat reported: on sshfs a new log has the inode number
    // of the old one, and on 9p the new lines can be missing until the log is opened again.
    if (isReplaced || session.position < size) {
      // The old file is closed first, because on sshfs the new one would show its content.
      await this.closeFile(session);
      session.file = await fs.promises.open(this.filePath, 'r');
      // A tool that copies the log can set the full size first, and then the lines are NUL bytes
      // until they are written. As long as the last byte is missing, the next check tries again.
      const { buffer } = await session.file.read(Buffer.alloc(1), 0, 1, size - 1);
      if (buffer[0] === 0) return;
      if (!(await this.readNewLines(session, size))) {
        this.startFromZero(session);
        await this.readNewLines(session, size);
      }
    }
    session.inode = stats.ino;
    session.size = size;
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

  async readHead({ file, position }) {
    const length = Math.min(position, HEAD_SIZE);
    const { bytesRead, buffer } = await file.read(Buffer.alloc(length), 0, length, 0);
    return buffer.subarray(0, bytesRead);
  }

  // Returns false without reading further when the open file is not the log that was read before.
  async readNewLines(session, limit = Infinity) {
    // A shorter file is the same log too: its size can come from a cache, it can have lost its end
    // in a crash, or a tool is just copying it.
    const head = await this.readHead(session);
    if (!head.equals(session.head.subarray(0, head.length))) return false;
    // A tool has just emptied the log. A line that the game writes now would be read twice.
    if (head.length < session.head.length) return true;

    while (!session.stopped && session.position < limit) {
      const { file, buffer, position } = session;
      const length = Math.min(buffer.length, limit - position);
      const { bytesRead } = await file.read(buffer, 0, length, position);
      let bytes = buffer.subarray(0, bytesRead);
      // SMB and 9p, which WSL uses for Windows folders, can return NUL bytes for lines that were
      // written after the file was opened. check() opens the log again then, and reads only up to
      // the size from before that.
      if (limit === Infinity && bytes.includes(0)) bytes = bytes.subarray(0, bytes.indexOf(0));
      if (bytes.length === 0) break;
      session.position += bytes.length;
      session.head = Buffer.concat([session.head, bytes]).subarray(0, HEAD_SIZE);

      // A tool that empties the log while the game runs leaves NUL bytes before the next line.
      // Not readline: it also splits lines at a lone \r and at U+2028 and U+2029, which player
      // names can contain.
      const text = session.line + session.decoder.write(bytes).replaceAll('\0', '');
      const lines = text.split('\n');
      session.line = lines.pop();
      for (const line of lines) this.emitLine(session, line);
    }
    return true;
  }

  startFromZero(session) {
    // The last line of the old file can lack a line break.
    const line = session.line + session.decoder.end(); // end() also resets the decoder
    session.line = '';
    session.position = 0;
    session.head = Buffer.alloc(0);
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
