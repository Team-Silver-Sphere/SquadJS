import net from 'net';
import util from 'util';

import EventEmitter from './event-emitter.js';
import Logger from './logger.js';

const SERVERDATA_EXECCOMMAND = 0x02;
const SERVERDATA_RESPONSE_VALUE = 0x00;
const SERVERDATA_AUTH = 0x03;
const SERVERDATA_AUTH_RESPONSE = 0x02;
const SERVERDATA_CHAT_VALUE = 0x01;

const MID_PACKET_ID = 0x01;
const END_PACKET_ID = 0x02;

// Size field limits for received packets. An empty packet has size 10. Squad splits large responses at about 4096
// characters, so packets with multibyte player names are larger than 4096 bytes (4127 bytes seen; 4096 characters
// of 4 bytes each would be about 16 KB). A size field read from bytes that are not a packet header is usually far
// larger, so it shows that the stream is out of step.
const MINIMUM_PACKET_SIZE = 10;
const MAXIMUM_PACKET_SIZE = 65536;

export default class Rcon extends EventEmitter {
  constructor(options = {}) {
    super();

    // store config
    for (const option of ['host', 'port', 'password'])
      if (!(option in options)) throw new Error(`${option} must be specified.`);

    this.host = options.host;
    this.port = options.port;
    this.password = options.password;
    this.autoReconnectDelay = options.autoReconnectDelay || 5000;
    // Time without a response after which the connection is closed and opened again. 0 disables it.
    this.commandTimeout = options.commandTimeout ?? 10000;
    // Time the server gets to close the connection after disconnect(). After that it is closed from this side.
    this.disconnectTimeout = 5000;

    // bind methods
    this.connect = this.connect.bind(this);
    this.reconnect = this.reconnect.bind(this); // we bind this as we call it on the auto reconnect timeout
    this.onPacket = this.onPacket.bind(this);
    this.onClose = this.onClose.bind(this);
    this.onError = this.onError.bind(this);
    this.decodeData = this.decodeData.bind(this);
    this.encodePacket = this.encodePacket.bind(this);

    // setup socket
    this.client = new net.Socket();
    this.client.on('data', this.decodeData);
    this.client.on('close', this.onClose);
    this.client.on('error', this.onError);

    // constants
    this.maximumPacketSize = 4096;

    // internal variables
    this.connected = false;
    this.autoReconnect = false;
    this.autoReconnectTimeout = null;
    this.connectRunning = null;

    this.incomingData = Buffer.from([]);
    this.incomingResponse = [];
    this.responseCallbackQueue = [];
    // Used For tracking Callbacks
    this.callbackIds = [];
    this.count = 1;
    this.loggedin = false;
  }

  onPacket(decodedPacket) {
    // the logic in this method simply splits data sent via the data event into packets regardless of how they're
    // distributed in the event calls
    Logger.verbose(
      'RCON',
      2,
      `Processing decoded packet: ${this.decodedPacketToString(decodedPacket)}`
    );

    // Squad answers commands in the order it receives them, and the callbacks are called in the same order. A
    // response for any other command than the oldest pending one would go to the wrong callback.
    const oldestPending = this.callbackIds[0];
    if (
      decodedPacket.type === SERVERDATA_RESPONSE_VALUE &&
      oldestPending &&
      decodedPacket.count !== oldestPending.id
    ) {
      this.recycleConnection(
        `Response for packet ${decodedPacket.count} arrived while packet ${oldestPending.id} has no response`
      );
      return;
    }

    switch (decodedPacket.type) {
      case SERVERDATA_RESPONSE_VALUE:
      case SERVERDATA_AUTH_RESPONSE:
        switch (decodedPacket.id) {
          case MID_PACKET_ID:
            this.incomingResponse.push(decodedPacket);

            break;
          case END_PACKET_ID: {
            this.callbackIds = this.callbackIds.filter((p) => p.id !== decodedPacket.count);

            const callback = this.responseCallbackQueue.shift();
            const response = this.incomingResponse.map((packet) => packet.body).join('');
            this.incomingResponse = [];
            if (callback) callback(response);
            else Logger.verbose('RCON', 1, 'Ignored a response that no command is waiting for.');

            break;
          }
          default:
            Logger.verbose(
              'RCON',
              1,
              `Unknown packet ID ${decodedPacket.id} in: ${this.decodedPacketToString(
                decodedPacket
              )}`
            );
            this.recycleConnection('Unknown packet ID');
        }
        break;

      case SERVERDATA_CHAT_VALUE:
        this.processChatPacket(decodedPacket);
        break;

      default:
        Logger.verbose(
          'RCON',
          1,
          `Unknown packet type ${decodedPacket.type} in: ${this.decodedPacketToString(
            decodedPacket
          )}`
        );
        this.recycleConnection('Unknown packet type');
    }
  }

  decodeData(data) {
    Logger.verbose('RCON', 4, `Got data: ${this.bufToHexString(data)}`);

    this.incomingData = Buffer.concat([this.incomingData, data]);

    while (this.incomingData.byteLength >= 4) {
      const size = this.incomingData.readInt32LE(0);
      const packetSize = size + 4;

      if (size < MINIMUM_PACKET_SIZE || size > MAXIMUM_PACKET_SIZE) {
        this.recycleConnection(`Packet size ${size} is not possible`);
        return;
      }

      if (this.incomingData.byteLength < packetSize) {
        Logger.verbose(
          'RCON',
          4,
          `Waiting for more data... Have: ${this.incomingData.byteLength} Expected: ${packetSize}`
        );
        break;
      }
      const packet = this.incomingData.slice(0, packetSize);

      Logger.verbose('RCON', 4, `Processing packet: ${this.bufToHexString(packet)}`);
      const decodedPacket = this.decodePacket(packet);

      const matchCount = this.callbackIds.filter((d) => d.id === decodedPacket.count);

      if (
        matchCount.length > 0 ||
        [SERVERDATA_AUTH_RESPONSE, SERVERDATA_CHAT_VALUE].includes(decodedPacket.type)
      ) {
        this.onPacket(decodedPacket);
        this.incomingData = this.incomingData.slice(packetSize);
        continue;
      }
      // The packet following an empty packet will report to be 10 long (14 including the size header bytes), but in
      // it should report 17 long (21 including the size header bytes). Therefore, if the packet is 10 in size
      // and there's enough data for it to be a longer packet then we need to probe to check it's this broken packet.
      const probePacketSize = 21;

      if (size === 10 && this.incomingData.byteLength >= 21) {
        // copy the section of the incoming data of interest
        const probeBuf = this.incomingData.slice(0, probePacketSize);
        // decode it
        const decodedProbePacket = this.decodePacket(probeBuf);
        // check whether body matches
        if (decodedProbePacket.body === '\x00\x00\x00\x01\x00\x00\x00') {
          // it does so it's the broken packet
          // remove the broken packet from the incoming data
          this.incomingData = this.incomingData.slice(probePacketSize);
          Logger.verbose('RCON', 4, `Ignoring some data: ${this.bufToHexString(probeBuf)}`);
          continue;
        }
      }

      // We should only get this far into the loop when we are done processing packets from this onData event.
      break;
    }
  }

  decodePacket(packet) {
    return {
      size: packet.readUInt32LE(0),
      id: packet.readUInt8(4),
      count: packet.readUInt16LE(6),
      type: packet.readUInt32LE(8),
      body: packet.toString('utf8', 12, packet.byteLength - 2)
    };
  }

  processChatPacket(decodedPacket) {}

  onClose(hadError) {
    this.connected = false;
    this.loggedin = false;
    Logger.verbose(
      'RCON',
      1,
      `Socket closed ${hadError ? 'with' : 'without'} an error. ${hadError}`
    );

    // Cleanup all local state onClose
    if (this.incomingData.length > 0) {
      Logger.verbose('RCON', 2, `Clearing Buffered Data`);
      this.incomingData = Buffer.from([]);
    }
    if (this.incomingResponse.length > 0) {
      Logger.verbose('RCON', 2, `Clearing Buffered Response Data`);
      this.incomingResponse = [];
    }
    if (this.responseCallbackQueue.length > 0) {
      Logger.verbose('RCON', 2, `Clearing Pending Callbacks`);

      // Cleanup Pending Callbacks; We should maybe retry these on next connection
      // However, depending on the reason we got disconnected it may be a while.
      // IE, Squad server crash, Squad server shutdown for multiple minutes.

      while (this.responseCallbackQueue.length > 0) {
        this.responseCallbackQueue.shift()(new Error('RCON DISCONNECTED'));
      }
      this.callbackIds = [];
    }

    if (this.autoReconnect) {
      Logger.verbose('RCON', 1, `Sleeping ${this.autoReconnectDelay}ms before reconnecting.`);
      this.autoReconnectTimeout = setTimeout(this.reconnect, this.autoReconnectDelay);
    }
  }

  async reconnect() {
    // A failed attempt (connection refused while the Squad server restarts, or a login the server closes) must
    // not become an unhandled rejection, which ends the Node process. The failed attempt also closes the socket,
    // so onClose() schedules the next attempt.
    try {
      await this.connect();
    } catch (err) {
      Logger.verbose('RCON', 1, `Reconnect to ${this.host}:${this.port} failed.`, err);
    }
  }

  recycleConnection(reason) {
    // The stream cannot be read any further. Closing the socket rejects every pending command in onClose(), and
    // auto reconnect opens a new connection with a clean stream. Several pending commands can time out at the
    // same moment; only the first one closes the socket.
    if (this.client.destroyed) return;
    Logger.verbose('RCON', 1, `${reason}. Closing the connection to ${this.host}:${this.port}.`);
    this.incomingData = Buffer.from([]);
    this.incomingResponse = [];
    this.client.destroy();
  }

  onError(err) {
    Logger.verbose('RCON', 1, `Socket had error:`, err);
    this.emit('RCON_ERROR', err);
  }

  // Two logins on one socket make the connection unusable, so calls at the same time share one attempt.
  connect() {
    if (this.connectRunning) return this.connectRunning;
    if (this.loggedin && this.client.writable) return Promise.resolve();

    this.connectRunning = this.openConnection().finally(() => {
      this.connectRunning = null;
    });
    return this.connectRunning;
  }

  openConnection() {
    return new Promise((resolve, reject) => {
      Logger.verbose('RCON', 1, `Connecting to: ${this.host}:${this.port}`);

      const removeListeners = () => {
        this.client.removeListener('connect', onConnect);
        this.client.removeListener('error', onError);
        this.client.removeListener('close', onClose);
      };

      const onConnect = async () => {
        removeListeners();
        this.connected = true;

        Logger.verbose('RCON', 1, `Connected to: ${this.host}:${this.port}`);

        try {
          // connected successfully, now try auth...
          await this.write(SERVERDATA_AUTH, this.password);
          resolve();
        } catch (err) {
          reject(err);
        }
      };

      const onError = (err) => {
        removeListeners();

        Logger.verbose('RCON', 1, `Failed to connect to: ${this.host}:${this.port}`, err);

        reject(err);
      };

      // disconnect() was called before the connection was open. No error is emitted in that case.
      const onClose = () => {
        // The close event of the previous connection can arrive after this attempt has started. When this
        // attempt is closed, the socket is no longer connecting.
        if (this.client.connecting) return;
        removeListeners();
        reject(new Error('Disconnected before the connection was open.'));
      };

      this.client.once('connect', onConnect);
      this.client.once('error', onError);
      this.client.once('close', onClose);

      this.client.connect(this.port, this.host);
    });
  }

  disconnect() {
    return new Promise((resolve, reject) => {
      Logger.verbose('RCON', 1, `Disconnecting from: ${this.host}:${this.port}`);

      // prevent any auto reconnection happening
      this.autoReconnect = false;
      // clear the timeout just in case the socket closed and then we DCed
      clearTimeout(this.autoReconnectTimeout);

      // A socket that is already closed (for example while a reconnect was pending) emits no further close event.
      if (this.client.destroyed) {
        Logger.verbose('RCON', 1, `Disconnected from: ${this.host}:${this.port}`);
        resolve();
        return;
      }

      let forceClose = null;

      const onClose = () => {
        clearTimeout(forceClose);
        this.client.removeListener('error', onError);

        Logger.verbose('RCON', 1, `Disconnected from: ${this.host}:${this.port}`);

        resolve();
      };

      const onError = (err) => {
        clearTimeout(forceClose);
        this.client.removeListener('close', onClose);

        Logger.verbose('RCON', 1, `Failed to disconnect from: ${this.host}:${this.port}`, err);

        reject(err);
      };

      this.client.once('close', onClose);
      this.client.once('error', onError);

      // Without a login there is nothing to finish. Waiting for the server here would let the login succeed after
      // disconnect(), and end() never closes a socket that is not connected.
      if (!this.loggedin) {
        this.client.destroy();
        return;
      }

      this.client.end();
      // end() only closes this side. A server that hangs or is gone never closes the other side.
      forceClose = setTimeout(() => this.client.destroy(), this.disconnectTimeout);
    });
  }

  execute(command) {
    const promise = this.write(SERVERDATA_EXECCOMMAND, command);
    // Many plugins send commands without waiting for the result. When such a command fails (for example because
    // the connection closed), its rejection has no handler, and an unhandled rejection ends the Node process.
    // This handler logs the failure and marks the promise as handled. Callers that await it still get the error.
    promise.catch((err) =>
      Logger.verbose('RCON', 1, `Command "${command}" failed: ${err.message}`)
    );
    return promise;
  }

  write(type, body) {
    return new Promise((resolve, reject) => {
      if (!this.connected) {
        reject(new Error('Not connected.'));
        return;
      }

      if (!this.client.writable) {
        reject(new Error('Unable to write to socket.'));
        return;
      }

      if (!this.loggedin && type !== SERVERDATA_AUTH) {
        reject(new Error('RCON not Logged in'));
        return;
      }

      const isAuth = type === SERVERDATA_AUTH;
      const shownBody = isAuth ? '***' : body; // the login packet contains the password
      Logger.verbose('RCON', 2, `Writing packet with type "${type}" and body "${shownBody}".`);

      const encodedPacket = this.encodePacket(
        type,
        type !== SERVERDATA_AUTH ? MID_PACKET_ID : END_PACKET_ID,
        body
      );

      const encodedEmptyPacket = this.encodePacket(type, END_PACKET_ID, '');

      if (this.maximumPacketSize < encodedPacket.length) {
        reject(new Error('Packet too long.'));
        return;
      }

      // the auth packet also sends a normal response, so we add an extra empty action to ignore it

      if (type === SERVERDATA_AUTH) {
        this.callbackIds.push({ id: this.count, cmd: 'login' });

        this.responseCallbackQueue.push(() => {});
        this.responseCallbackQueue.push((decodedPacket) => {
          if (decodedPacket instanceof Error) {
            // Called from onClose(): the connection closed before the login was answered. Squad answers a wrong
            // password this way: it closes the connection about 250 ms after the auth packet, without a reply. It
            // does not send an auth response with id -1.
            Logger.verbose('RCON', 1, 'Authentication failed.');
            reject(
              new Error(
                'Authentication failed: the connection closed before the login was answered (wrong password?)'
              )
            );
          } else {
            Logger.verbose('RCON', 1, 'Authentication succeeded.');
            this.loggedin = true;
            // Set together with loggedin, so a disconnect() right after the login is not overruled.
            this.autoReconnect = true;
            resolve();
          }
        });
      } else {
        this.callbackIds.push({ id: this.count, cmd: body });
        this.responseCallbackQueue.push((response) => {
          if (response instanceof Error) {
            // Called from onClose()
            reject(response);
          } else {
            Logger.verbose(
              'RCON',
              2,
              `Returning complete response: ${response.replace(/\r\n|\r|\n/g, '\\n')}`
            );

            resolve(response);
          }
        });
      }

      const pendingCommand = this.callbackIds[this.callbackIds.length - 1];
      const commandLabel = type === SERVERDATA_AUTH ? 'login' : body;
      if (this.commandTimeout > 0) {
        setTimeout(() => {
          // Squad answers commands in the order it receives them. While this command has no response, no later
          // command can get one either, so the stream is stuck.
          if (this.callbackIds.includes(pendingCommand))
            this.recycleConnection(
              `No response to "${commandLabel}" within ${this.commandTimeout} ms`
            );
        }, this.commandTimeout).unref();
      }

      // No error listener per packet: after a socket error, net.Socket always emits 'close', and onClose()
      // rejects every pending callback. One listener per pending packet exceeded the default limit of 10
      // listeners (MaxListenersExceededWarning) when 10 or more commands were pending.

      if (this.count + 1 > 65535) {
        this.count = 1;
      }

      Logger.verbose(
        'RCON',
        4,
        `Sending packet: ${isAuth ? 'login (not shown)' : this.bufToHexString(encodedPacket)}`
      );
      this.client.write(encodedPacket);

      if (type !== SERVERDATA_AUTH) {
        Logger.verbose(
          'RCON',
          4,
          `Sending empty packet: ${this.bufToHexString(encodedEmptyPacket)}`
        );
        this.client.write(encodedEmptyPacket);
        this.count++;
      }
    });
  }

  encodePacket(type, id, body, encoding = 'utf8') {
    const size = Buffer.byteLength(body) + 14;
    const buf = Buffer.alloc(size);

    buf.writeUInt32LE(size - 4, 0);
    buf.writeUInt8(id, 4);
    buf.writeUInt8(0, 5);
    buf.writeUInt16LE(this.count, 6);
    buf.writeUInt32LE(type, 8);
    buf.write(body, 12, size - 2, encoding);
    buf.writeUInt16LE(0, size - 2);

    return buf;
  }

  bufToHexString(buf) {
    return buf.toString('hex').match(/../g).join(' ');
  }

  decodedPacketToString(decodedPacket) {
    return util.inspect(decodedPacket, { breakLength: Infinity });
  }

  warn(anyID, message) {
    return this.execute(`AdminWarn "${anyID}" ${message}`);
  }

  kick(anyID, reason) {
    return this.execute(`AdminKick "${anyID}" ${reason}`);
  }

  forceTeamChange(anyID) {
    return this.execute(`AdminForceTeamChange "${anyID}"`);
  }
}
