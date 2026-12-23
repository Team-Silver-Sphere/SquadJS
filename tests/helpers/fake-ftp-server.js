// A small FTP server on the local machine that serves files from memory: enough of the protocol to
// download a file, also from an offset (SIZE, REST, RETR over passive mode).
import net from 'node:net';
import { once } from 'node:events';

// Another address of the local machine. Linux and Windows accept it, macOS only after it has been
// configured, so tests that need it have to check canUseOtherAddress().
export const OTHER_ADDRESS = '127.0.0.2';

export async function canUseOtherAddress() {
  const server = net.createServer();
  server.listen(0, OTHER_ADDRESS);
  try {
    await once(server, 'listening');
    return true;
  } catch {
    return false;
  } finally {
    server.close();
  }
}

export default class FakeFTPServer {
  // files: { '/path': 'content' }, can be changed at any time.
  // dataAddress: the address that accepts the data connections and that PASV announces.
  // supportsEPSV: false for a server that only knows PASV.
  // encoding: of the commands, and so of the file names in them.
  constructor({
    user,
    password,
    files,
    dataAddress = '127.0.0.1',
    supportsEPSV = true,
    encoding = 'utf8'
  }) {
    Object.assign(this, { user, password, files, dataAddress, supportsEPSV, encoding });
    this.commands = [];
    this.connections = new Set();
    this.server = net.createServer((socket) => this.onConnection(socket));
  }

  async listen() {
    this.server.listen(0, '127.0.0.1');
    await once(this.server, 'listening');
    this.port = this.server.address().port;
  }

  async close() {
    this.server.close();
    for (const socket of this.connections) socket.destroy();
  }

  onConnection(socket) {
    const session = { user: null, loggedIn: false, offset: 0, data: null, transfer: null };
    this.connections.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => {
      this.connections.delete(socket);
      session.data?.close();
    });
    socket.write('220 Ready\r\n');

    let buffered = '';
    // One command at a time, in order, as a real server answers them.
    let queue = Promise.resolve();
    socket.on('data', (chunk) => {
      buffered += chunk.toString(this.encoding);
      const lines = buffered.split('\r\n');
      buffered = lines.pop();
      for (const line of lines)
        queue = queue.then(async () => {
          const reply = await this.onCommand(line, session, socket);
          if (reply && !socket.destroyed) socket.write(`${reply}\r\n`);
        });
    });
  }

  async onCommand(line, session, socket) {
    const [, name, argument] = line.match(/^(\S+) ?(.*)$/);
    this.commands.push(line);

    if (name === 'QUIT') {
      socket.end('221 Bye\r\n');
      return;
    }
    if (name === 'USER') {
      session.user = argument;
      return '331 Password required';
    }
    if (name === 'PASS') {
      session.loggedIn = session.user === this.user && argument === this.password;
      return session.loggedIn ? '230 Logged in' : '530 Login incorrect';
    }
    if (!session.loggedIn) return '530 Not logged in';

    switch (name) {
      case 'TYPE':
        return '200 OK';
      case 'SIZE':
        if (!(argument in this.files)) return '550 No such file';
        return `213 ${Buffer.byteLength(this.files[argument])}`;
      case 'EPSV':
      case 'PASV': {
        if (name === 'EPSV' && !this.supportsEPSV) return '500 Unknown command';
        session.data?.close();
        session.data = net.createServer();
        session.data.listen(0, name === 'EPSV' ? '127.0.0.1' : this.dataAddress);
        await once(session.data, 'listening');
        // The client may connect before it sends RETR.
        session.transfer = once(session.data, 'connection');
        const { port } = session.data.address();
        if (name === 'EPSV') return `229 Entering Extended Passive Mode (|||${port}|)`;
        const address = [...this.dataAddress.split('.'), port >> 8, port & 255].join(',');
        return `227 Entering Passive Mode (${address})`;
      }
      case 'REST':
        session.offset = Number(argument);
        return '350 Restarting';
      case 'RETR': {
        const content = this.files[argument];
        if (content === undefined) return '550 No such file';
        const { offset } = session;
        session.offset = 0;
        const [transfer] = await session.transfer;
        transfer.on('error', () => {});
        socket.write('150 Opening data connection\r\n');
        transfer.end(Buffer.from(content).subarray(offset));
        await once(transfer, 'close');
        session.data.close();
        return '226 Transfer complete';
      }
      default:
        return '500 Unknown command';
    }
  }
}
