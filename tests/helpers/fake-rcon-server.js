// An in-memory stand-in for the TCP socket of core/rcon.js, with a fake Squad server behind it.
// Nothing here opens a network connection.
import EventEmitter from 'events';

export const SERVERDATA_RESPONSE_VALUE = 0x00;
export const SERVERDATA_CHAT_VALUE = 0x01;
export const SERVERDATA_EXECCOMMAND = 0x02;
export const SERVERDATA_AUTH_RESPONSE = 0x02;
export const SERVERDATA_AUTH = 0x03;
export const MID_PACKET_ID = 0x01;
export const END_PACKET_ID = 0x02;

// Builds a packet in the layout core/rcon.js reads: size (int32), id (uint8), 0 (uint8),
// count (uint16), type (int32), body, two null bytes.
export function encode({ id, count, type, body = '' }) {
  const size = Buffer.byteLength(body) + 14;
  const buf = Buffer.alloc(size);
  buf.writeInt32LE(size - 4, 0);
  buf.writeUInt8(id, 4);
  buf.writeUInt8(0, 5);
  buf.writeUInt16LE(count, 6);
  buf.writeInt32LE(type, 8);
  buf.write(body, 12);
  return buf;
}

export function decodeAll(buf) {
  const packets = [];
  let offset = 0;
  while (offset + 4 <= buf.length) {
    const size = buf.readInt32LE(offset);
    const packet = buf.subarray(offset, offset + size + 4);
    packets.push({
      id: packet.readUInt8(4),
      count: packet.readUInt16LE(6),
      type: packet.readInt32LE(8),
      body: packet.toString('utf8', 12, packet.length - 2)
    });
    offset += size + 4;
  }
  return packets;
}

// The malformed packet that core/rcon.js skips after an empty response: its size field says 10,
// but it is 21 bytes long and its body is "\0\0\0\x01\0\0\0".
export function brokenEmptyFollowUp(count) {
  const buf = Buffer.alloc(21);
  buf.writeInt32LE(10, 0);
  buf.writeUInt8(0, 4);
  buf.writeUInt16LE(count, 6);
  buf.writeInt32LE(SERVERDATA_RESPONSE_VALUE, 8);
  buf.write('\x00\x00\x00\x01\x00\x00\x00', 12, 'binary');
  return buf;
}

export class FakeSocket extends EventEmitter {
  constructor() {
    super();
    this.destroyed = false;
    this.writable = false;
    this.connecting = false;
    this.connectAttempts = 0;
    // When true, end() is not answered: the server keeps its side of the connection open.
    this.ignoreEnd = false;
    this.failNextConnect = false;
    this.onClientPacket = null;
  }

  connect() {
    this.connectAttempts++;
    this.connecting = true;
    this.destroyed = false;
    setImmediate(() => {
      // Like net.Socket, a socket destroyed while connecting emits no 'connect'.
      if (!this.connecting) return;
      this.connecting = false;
      if (this.failNextConnect) {
        this.failNextConnect = false;
        const err = new Error('connect ECONNREFUSED (fake)');
        this.emit('error', err);
        this.destroyed = true;
        this.emit('close', true);
        return;
      }
      this.destroyed = false;
      this.writable = true;
      this.emit('connect');
    });
    return this;
  }

  write(buf) {
    for (const packet of decodeAll(buf)) if (this.onClientPacket) this.onClientPacket(packet);
    return true;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.connecting = false;
    this.writable = false;
    setImmediate(() => this.emit('close', false));
  }

  // The server closes its side after it has sent the answers it was already working on.
  end() {
    this.writable = false;
    if (!this.ignoreEnd) setTimeout(() => this.destroy(), 5);
  }

  // Sends bytes from the server to the client. A destroyed socket emits no more data.
  send(...buffers) {
    if (this.destroyed) return;
    this.emit('data', Buffer.concat(buffers));
  }
}

// Replaces the net.Socket that the Rcon constructor created (it never connected) with a FakeSocket.
export function attachFakeSocket(rcon) {
  rcon.client.removeAllListeners();
  const socket = new FakeSocket();
  socket.on('data', rcon.decodeData);
  socket.on('close', rcon.onClose);
  socket.on('error', rcon.onError);
  rcon.client = socket;
  return socket;
}

/**
 * Answers like a Squad server:
 * - login: two packets with the login's count (a response value and an auth response), or closes
 *   the connection without a reply when the password is wrong;
 * - command: the response split into packets of at most `splitAt` characters, then an empty end
 *   packet once the client's empty packet arrives, then (unless `sendBrokenFollowUp` is false) the
 *   malformed packet core/rcon.js says Squad sends after an empty response.
 *
 * `responses` maps a command to its response text, or to a function returning it. A command that
 * maps to `null` gets no answer at all.
 */
export function startFakeSquadServer(socket, options = {}) {
  const {
    password = 'secret',
    responses = {},
    splitAt = 4096,
    sendBrokenFollowUp = true,
    chunkSize = 0
  } = options;

  const server = { commands: [], logins: 0, password };
  const pendingCommands = new Map();

  const send = (...packets) => {
    const data = Buffer.concat(packets);
    if (!chunkSize) return socket.send(data);
    for (let i = 0; i < data.length; i += chunkSize) socket.send(data.subarray(i, i + chunkSize));
  };

  socket.onClientPacket = (packet) => {
    setImmediate(() => {
      if (packet.type === SERVERDATA_AUTH) {
        server.logins++;
        if (packet.body !== server.password) {
          socket.destroy();
          return;
        }
        send(
          encode({ id: END_PACKET_ID, count: packet.count, type: SERVERDATA_RESPONSE_VALUE }),
          encode({ id: END_PACKET_ID, count: packet.count, type: SERVERDATA_AUTH_RESPONSE })
        );
        return;
      }

      if (packet.type !== SERVERDATA_EXECCOMMAND) return;

      if (packet.id === MID_PACKET_ID) {
        server.commands.push(packet.body);
        pendingCommands.set(packet.count, packet.body);
        return;
      }

      // The client's empty packet: answer the command it follows.
      const command = pendingCommands.get(packet.count);
      pendingCommands.delete(packet.count);
      const answer = responses[command];
      if (answer === null) return;
      const text = typeof answer === 'function' ? answer(command) : (answer ?? '');

      const packets = [];
      for (let i = 0; i < text.length; i += splitAt) {
        packets.push(
          encode({
            id: MID_PACKET_ID,
            count: packet.count,
            type: SERVERDATA_RESPONSE_VALUE,
            body: text.slice(i, i + splitAt)
          })
        );
      }
      packets.push(
        encode({ id: END_PACKET_ID, count: packet.count, type: SERVERDATA_RESPONSE_VALUE })
      );
      if (sendBrokenFollowUp) packets.push(brokenEmptyFollowUp(packet.count));
      send(...packets);
    });
  };

  return server;
}

export const tick = () => new Promise((resolve) => setImmediate(resolve));
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Waits until condition() is true, checking every few milliseconds. Polling instead of sleeping a
// fixed time keeps timing tests reliable on slow machines.
// The default stays below the 3000 ms test timeout, so this message is the one reported.
export async function waitFor(condition, { timeout = 2000, message = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${message}`);
    await sleep(5);
  }
}
