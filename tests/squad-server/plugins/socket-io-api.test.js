import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import { beforeEach, describe, test } from 'node:test';

import SocketIOAPI from '../../../squad-server/plugins/socket-io-api.js';
import SquadRcon from '../../../squad-server/rcon.js';

import { silenceLogger } from '../../helpers/quiet-logger.js';
import { tick } from '../../helpers/fake-rcon-server.js';

silenceLogger('SocketIOAPI');

const newRcon = (host) => new SquadRcon({ host, port: 21114, password: 'rcon-password' });

// The parts of SquadServer that the plugin reads.
class FakeSquadServer extends EventEmitter {
  constructor() {
    super();
    this.options = { rconPassword: 'rcon-password' };
    this.players = [{ name: 'Player One' }];
    this.rcon = newRcon('old.invalid');
    this.updateSquadListTimeout = null;
    this.calls = [];
    this.updatePlayerList = this.updatePlayerList.bind(this);
  }

  async updatePlayerList() {
    await new Promise((resolve) => setImmediate(resolve));
    this.calls.push('updatePlayerList');
  }

  async connectRCON() {
    this.calls.push('connectRCON');
  }

  async runRestartRCON() {
    this.calls.push('runRestartRCON');
  }

  async runRestartLogParser() {
    this.calls.push('runRestartLogParser');
  }

  async runUpdatePlayerList() {
    this.calls.push('runUpdatePlayerList');
  }

  async runUpdateSquadList() {
    this.calls.push('runUpdateSquadList');
  }

  async echo(...args) {
    this.calls.push(args);
    return args;
  }
}

let server;
let plugin;
let sent;

beforeEach(async () => {
  server = new FakeSquadServer();
  plugin = new SocketIOAPI(server, { websocketPort: '3000', securityToken: 'right-token' }, {});
  // Nothing listens on a port, and what goes to all clients is recorded.
  plugin.httpServer.listen = () => {};
  sent = [];
  plugin.io.emit = (...args) => sent.push(JSON.parse(JSON.stringify(args)));
  await plugin.mount();
});

function connect() {
  const socket = new EventEmitter();
  plugin.io.sockets.emitReserved('connection', socket);
  return socket;
}

// Sends an event with an acknowledgement callback and returns what it got: undefined if it was not called.
async function request(socket, name, ...args) {
  let answer;
  socket.emit(name, ...args, (response) => {
    // socket.io-parser checks a response for binary data and then calls JSON.stringify().
    answer = JSON.parse(JSON.stringify([response]));
  });
  await tick();
  return answer;
}

describe('requests', () => {
  test('return properties and the results of methods', async () => {
    const socket = connect();
    assert.deepEqual(await request(socket, 'players'), [[{ name: 'Player One' }]]);
    assert.deepEqual(await request(socket, 'rcon.host'), ['old.invalid']);
    assert.deepEqual(await request(socket, 'echo', 1, { a: 'b' }), [[1, { a: 'b' }]]);
  });

  test('a method that the constructor binds is called once and answers when it is done', async () => {
    const answers = [];
    connect().emit('updatePlayerList', () => answers.push([...server.calls]));
    await tick();
    await tick();
    assert.deepEqual(answers, [['updatePlayerList']]);
    assert.deepEqual(server.calls, ['updatePlayerList']);
  });

  test('of internal methods are not answered', async () => {
    const socket = connect();
    for (const method of [
      'connectRCON',
      'runRestartRCON',
      'runRestartLogParser',
      'runUpdatePlayerList',
      'runUpdateSquadList'
    ])
      assert.equal(await request(socket, method), undefined);
    assert.deepEqual(server.calls, []);
  });

  test('without a callback keep their last argument', async () => {
    connect().emit('echo', 1, 2);
    await tick();
    assert.deepEqual(server.calls, [[1, 2]]);
  });

  test('of a property without a callback, or with other arguments, do not throw', async () => {
    const socket = connect();
    socket.emit('players');
    socket.emit('players', 'text');
    assert.deepEqual(await request(socket, 'players', 'text'), [[{ name: 'Player One' }]]);
  });

  test('with arguments that cannot be logged cause no unhandled rejection', async () => {
    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    try {
      connect().emit('echo', { toString: 1 }, () => {});
      await tick();
      await tick();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    assert.deepEqual(unhandled, []);
  });

  test('handle circular data, BigInts, dates, emitters and timers', async () => {
    const [player] = server.players;
    const timer = setTimeout(() => {}, 60000);
    try {
      Object.assign(player, { self: player, id: 1n, joined: new Date(0), squad: { a: 1 } });
      Object.assign(player, { sameSquad: player.squad, client: new EventEmitter(), timer });
      server.updateSquadListTimeout = timer;

      const socket = connect();
      assert.deepEqual(await request(socket, 'players'), [
        [
          {
            name: 'Player One',
            self: '[Circular]',
            id: '1',
            joined: '1970-01-01T00:00:00.000Z',
            squad: { a: 1 },
            sameSquad: { a: 1 }
          }
        ]
      ]);
      assert.equal(await request(socket, 'updateSquadListTimeout'), undefined);
    } finally {
      clearTimeout(timer);
    }
  });

  test('use the new rcon object after restartRCON()', async () => {
    const socket = connect();
    server.rcon = newRcon('new.invalid');
    server.rcon.execute = async (command) => command;
    assert.deepEqual(await request(socket, 'rcon.host'), ['new.invalid']);
    assert.deepEqual(await request(socket, 'rcon.broadcast', 'hi'), ['AdminBroadcast hi']);
  });
});

describe('secrets', () => {
  test('no property exposes the RCON password, also while a login is pending', async () => {
    server.rcon.callbackIds.push({ id: 1, cmd: 'rcon-password' });
    server.discordToken = 'a-secret';
    server.database = { host: 'db.invalid', password: 'a-secret' };

    const socket = connect();
    const answers = {};
    for (const key of Object.getOwnPropertyNames(server)) answers[key] = await request(socket, key);
    for (const key of Object.getOwnPropertyNames(server.rcon))
      answers[`rcon.${key}`] = await request(socket, `rcon.${key}`);

    assert.doesNotMatch(JSON.stringify(answers), /rcon-password|a-secret/);
    assert.deepEqual(answers.database, [{ host: 'db.invalid' }]);
    for (const key of ['options', 'discordToken', 'rcon.password', 'rcon.callbackIds'])
      assert.equal(answers[key], undefined, key);
  });

  test('only the right token is accepted', () => {
    const [authenticate] = plugin.io.sockets._fns;
    const login = (auth) => {
      let result;
      authenticate({ handshake: { auth } }, (err) => (result = err ? err.message : 'accepted'));
      return result;
    };
    assert.equal(login({ token: 'right-token' }), 'accepted');
    for (const auth of [
      undefined,
      {},
      { token: '' },
      { token: 'right-toke' },
      { token: ['right-token'] },
      { token: { toString: 1 } }
    ])
      assert.equal(login(auth), 'Invalid token.');
  });
});

describe('events', () => {
  test('go to all clients, also with circular data', () => {
    const data = { player: { name: 'Player One' }, raw: { Password_b: false } };
    data.player.data = data;
    server.emit('NEW_GAME', data);
    server.emit('UPDATED_PLAYER_INFORMATION');
    assert.deepEqual(sent, [
      [
        'NEW_GAME',
        { player: { name: 'Player One', data: '[Circular]' }, raw: { Password_b: false } }
      ],
      ['UPDATED_PLAYER_INFORMATION']
    ]);
  });

  test('clients leave no listeners on the server, and unmount() removes them all', async () => {
    const listeners = server.listenerCount('NEW_GAME');
    assert.equal(listeners, 1);
    for (let i = 0; i < 3; i++) connect().emit('disconnect');
    assert.equal(server.listenerCount('NEW_GAME'), listeners);

    await plugin.unmount();
    assert.deepEqual(server.eventNames(), []);
  });
});
