import path from 'path';
import { Client as FTPClient } from 'basic-ftp';
import { FTPTail } from 'ftp-tail';

export default class TailLogReader {
  constructor(queueLine, options = {}) {
    for (const option of ['ftp', 'logDir'])
      if (!(option in options)) throw new Error(`${option} must be specified.`);

    this.options = options;

    this.reader = new FTPTail({
      ftp: options.ftp,
      fetchInterval: options.fetchInterval || 0,
      maxTempFileSize: options.maxTempFileSize || 5 * 1000 * 1000 // 5 MB
    });

    // Some servers, for example behind NAT, announce another address for the transfer. basic-ftp
    // only accepts that with an option that ftp-tail cannot set, so replace the client it created.
    const { encoding, log } = this.reader.client.ftp;
    this.reader.client = new FTPClient(options.ftp.timeout, { allowSeparateTransferHost: true });
    Object.assign(this.reader.client.ftp, { encoding, log });

    if (typeof queueLine !== 'function')
      throw new Error('queueLine argument must be specified and be a function.');

    this.reader.on('line', queueLine);
  }

  async watch() {
    await this.reader.watch(
      path.join(this.options.logDir, this.options.filename).replace(/\\/g, '/')
    );
  }

  async unwatch() {
    await this.reader.unwatch();
  }
}
