import { createHash, timingSafeEqual } from 'crypto';
import EventEmitter from 'events';
import { createServer } from 'http';
import { Server } from 'socket.io';

import BasePlugin from './base-plugin.js';

const eventsToBroadcast = [
  'CHAT_MESSAGE',
  'POSSESSED_ADMIN_CAMERA',
  'UNPOSSESSED_ADMIN_CAMERA',
  'RCON_ERROR',
  'ADMIN_BROADCAST',
  'DEPLOYABLE_DAMAGED',
  'DEPLOYABLE_SPAWNED',
  'CAPTURE_ZONE_NEUTRALIZED',
  'CAPTURE_ZONE_CAPTURED',
  'MAP_MARKER_PLACED',
  'NEW_GAME',
  'PLAYER_CONNECTED',
  'PLAYER_DISCONNECTED',
  'PLAYER_DAMAGED',
  'PLAYER_WOUNDED',
  'PLAYER_DIED',
  'PLAYER_REVIVED',
  'TEAMKILL',
  'PLAYER_POSSESS',
  'PLAYER_UNPOSSESS',
  'TICK_RATE',
  'PLAYER_TEAM_CHANGE',
  'PLAYER_SQUAD_CHANGE',
  'UPDATED_PLAYER_INFORMATION',
  'UPDATED_LAYER_INFORMATION',
  'UPDATED_A2S_INFORMATION',
  'PLAYER_AUTO_KICKED',
  'PLAYER_WARNED',
  'PLAYER_KICKED',
  'PLAYER_BANNED',
  'SQUAD_CREATED'
];

// Properties with such a name are never sent, at any depth. Booleans are: ShowServerInfo has a "Password_b" flag.
const SECRET_NAME = /password|passphrase|secret|token|private_?key/i;
const MAX_VALUES = 1000000;

// Copies a value to plain JSON data, which socket.io can always send. Data with circular references, timers or BigInts
// makes socket.io throw, which ends the process. Objects that hold internal state (emitters such as clients and
// sockets, and timers) are left out: a timer links to all other timers and what they hold.
function toPlainData(value) {
  const parents = [];
  let count = 0;
  const json = JSON.stringify(value, function (key, item) {
    if (++count > MAX_VALUES) throw new Error('The response is too large.');
    if (SECRET_NAME.test(key) && typeof item !== 'boolean') return undefined;
    if (typeof item === 'bigint') return item.toString();
    if (typeof item !== 'object' || item === null) return item;
    // this[key] is the value before its toJSON() was called
    if (this[key] instanceof EventEmitter || typeof this[key].hasRef === 'function')
      return undefined;

    while (parents.length > 0 && parents[parents.length - 1] !== this) parents.pop();
    if (parents.includes(item)) return '[Circular]';
    parents.push(item);
    return item;
  });
  return json === undefined ? undefined : JSON.parse(json);
}

// Compares hashes, so the time does not depend on how much of the token is right.
function isSameToken(token, expected) {
  if (typeof token !== typeof expected) return false;
  const hash = (value) => createHash('sha256').update(String(value)).digest();
  return timingSafeEqual(hash(token), hash(expected));
}

export default class SocketIOAPI extends BasePlugin {
  static get description() {
    return (
      'The <code>SocketIOAPI</code> plugin allows remote access to a SquadJS instance via Socket.IO' +
      '<br />As a client example you can use this to connect to the socket.io server;' +
      `<pre><code>
      const socket = io.connect('ws://IP:PORT', {
        auth: {
          token: "MySecretPassword"
        }
      })
    </code></pre>` +
      'If you need more documentation about socket.io please go ahead and read the following;' +
      '<br />General Socket.io documentation: <a href="https://socket.io/docs/v3" target="_blank">Socket.io Docs</a>' +
      '<br />Authentication and securing your websocket: <a href="https://socket.io/docs/v3/middlewares/#Sending-credentials" target="_blank">Sending-credentials</a>' +
      '<br />How to use, install and configure a socketIO-client: <a href="https://github.com/11TStudio/SocketIO-Examples-for-SquadJS" target="_blank">Usage Guide with Examples</a>'
    );
  }

  static get defaultEnabled() {
    return false;
  }

  static get optionsSpecification() {
    return {
      websocketPort: {
        required: true,
        description: 'The port for the websocket.',
        default: '',
        example: '3000'
      },
      securityToken: {
        required: true,
        description: 'Your secret token/password for connecting.',
        secret: true,
        default: '',
        example: 'MySecretPassword'
      }
    };
  }

  constructor(server, options, connectors) {
    super(server, options, connectors);

    this.httpServer = createServer();

    this.io = new Server(this.httpServer, {
      cors: {
        origin: 'http://localhost:3000',
        methods: ['GET', 'POST']
      }
    });

    this.io.use((socket, next) => {
      if (isSameToken(socket.handshake.auth?.token, this.options.securityToken)) {
        next();
      } else {
        next(new Error('Invalid token.'));
      }
    });

    this.io.on('connection', (socket) => {
      this.verbose(1, 'New Connection Made.');
      this.bindListeners(socket, this.server);
      this.bindListeners(socket, this.server.rcon, 'rcon.');
    });

    // One listener per event sends it to all clients, so clients leave no listeners behind when they disconnect.
    this.broadcasters = eventsToBroadcast.map((event) => [
      event,
      (...args) => {
        try {
          this.io.emit(event, ...args.map(toPlainData));
        } catch (err) {
          this.verbose(1, `Failed to send ${event}: ${err.message}`);
        }
      }
    ]);
  }

  async mount() {
    for (const [event, broadcast] of this.broadcasters) this.server.on(event, broadcast);
    this.httpServer.listen(this.options.websocketPort);
  }

  async unmount() {
    for (const [event, broadcast] of this.broadcasters)
      this.server.removeListener(event, broadcast);
    this.io.disconnectSockets(true);
    this.httpServer.close();
  }

  bindListeners(socket, obj, prefix = '') {
    const ignore = [
      'options',
      'constructor',
      'watch',
      'unwatch',
      'setupRCON',
      'setupLogParser',
      'getPlayerByCondition',
      'pingSquadJSAPI',
      '_events',
      '_eventsCount',
      '_maxListeners',
      'plugins',
      'rcon',
      'logParser',
      'updatePlayerListInterval',
      'updatePlayerListTimeout',
      'updateLayerInformationInterval',
      'updateLayerInformationTimeout',
      'updateA2SInformationInterval',
      'updateA2SInformationTimeout',
      'pingSquadJSAPIInterval',
      'pingSquadJSAPI',
      'pingSquadJSAPITimeout',
      'updatePlayerListRunning',
      'updatePlayerListPending',
      'updateSquadListTimeout',
      'updateSquadListRunning',
      'updateSquadListPending',
      // internal steps of watch(), restartRCON() and restartLogParser(), which are not safe to call on their own
      'runRestartRCON',
      'runRestartLogParser',
      'connectRCON',
      // the parts of updatePlayerList() and updateSquadList() that must not run at the same time
      'runUpdatePlayerList',
      'runUpdateSquadList',
      'rcon.constructor',
      'rcon.processChatPacket',
      'rcon._events',
      'rcon._eventsCount',
      'rcon._maxListeners',
      'rcon.options',
      'rcon.password',
      'rcon.connect',
      'rcon.onData',
      'rcon.onClose',
      'rcon.onError',
      'rcon.client',
      'rcon.autoReconnect',
      'rcon.autoReconnectTimeout',
      'rcon.incomingData',
      'rcon.incomingResponse',
      'rcon.responseCallbackQueue',
      // the commands that wait for a response
      'rcon.callbackIds'
    ];
    // restartRCON() replaces the rcon object, so it is looked up for each call.
    const target = () => (prefix === 'rcon.' ? this.server.rcon : obj);
    // The acknowledgement callback, which clients can leave out, is always the last argument.
    const splitArgs = (args) =>
      typeof args[args.length - 1] === 'function'
        ? [args.slice(0, -1), args[args.length - 1]]
        : [args, () => {}];

    const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(obj));
    for (const key of methods) {
      if (ignore.includes(`${prefix}${key}`)) continue;
      this.verbose(1, `Setting method listener for ${prefix}${key}...`);
      socket.on(`${prefix}${key}`, async (...rawArgs) => {
        // socket.io does not handle the promise this listener returns, so an error must be caught here.
        try {
          const [args, callback] = splitArgs(rawArgs);
          this.verbose(1, `Call to ${prefix}${key}(${args.join(', ')})`);
          const reponse = await target()[key](...args);
          callback(toPlainData(reponse));
        } catch (err) {
          this.verbose(1, `Call to ${prefix}${key} failed: ${err?.message}`);
        }
      });
    }

    for (const key of Object.getOwnPropertyNames(obj)) {
      if (ignore.includes(`${prefix}${key}`) || SECRET_NAME.test(key)) continue;
      // methods that the constructor binds
      if (methods.includes(key)) continue;
      this.verbose(1, `Setting properties listener for ${prefix}${key}...`);
      socket.on(`${prefix}${key}`, (...rawArgs) => {
        try {
          const [, callback] = splitArgs(rawArgs);
          this.verbose(1, `Call to ${prefix}${key}...`);
          callback(toPlainData(target()[key]));
        } catch (err) {
          this.verbose(1, `Call to ${prefix}${key} failed: ${err?.message}`);
        }
      });
    }
  }
}
