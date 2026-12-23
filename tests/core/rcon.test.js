import assert from 'node:assert/strict';
import { after, afterEach, before, describe, test } from 'node:test';

import Rcon from 'core/rcon';

import { captureLogger } from '../helpers/capture-logger.js';
import { silenceLogger } from '../helpers/quiet-logger.js';
import {
  attachFakeSocket,
  decodeAll,
  encode,
  sleep,
  startFakeSquadServer,
  tick,
  waitFor,
  MID_PACKET_ID,
  END_PACKET_ID,
  SERVERDATA_AUTH,
  SERVERDATA_AUTH_RESPONSE,
  SERVERDATA_CHAT_VALUE,
  SERVERDATA_EXECCOMMAND,
  SERVERDATA_RESPONSE_VALUE
} from '../helpers/fake-rcon-server.js';

silenceLogger('RCON');

const created = [];

// Tests that wait on the fake server get their own timeout, so a broken fix fails one test
// instead of hanging the file.
const WAITS = { timeout: 3000 };

// core/rcon.js unrefs its command timeout timer. While a test waits only on that timer, Node 20's
// test runner sees an empty event loop and cancels the test, so keep the loop busy.
let keepAlive;
before(() => {
  keepAlive = setInterval(() => {}, 1000);
});
after(() => clearInterval(keepAlive));

// An Rcon client wired to a fake Squad server. Short timeouts keep the timing tests fast.
function setup(serverOptions = {}, rconOptions = {}) {
  const rcon = new Rcon({
    host: 'squad.invalid',
    port: 21114,
    password: 'secret',
    autoReconnectDelay: 20,
    commandTimeout: 0,
    ...rconOptions
  });
  const socket = attachFakeSocket(rcon);
  const server = startFakeSquadServer(socket, serverOptions);
  created.push(rcon);
  return { rcon, socket, server };
}

afterEach(async () => {
  // Stop pending reconnects so no timer outlives its test.
  for (const rcon of created.splice(0)) {
    rcon.autoReconnect = false;
    clearTimeout(rcon.autoReconnectTimeout);
  }
});

describe('packets', () => {
  test('encodePacket writes size, id, count, type, body and two null bytes', () => {
    const rcon = new Rcon({ host: 'squad.invalid', port: 1, password: 'x' });
    rcon.count = 7;
    const buf = rcon.encodePacket(SERVERDATA_EXECCOMMAND, MID_PACKET_ID, 'ListPlayers');

    assert.equal(buf.length, 4 + 10 + 'ListPlayers'.length);
    assert.equal(buf.readInt32LE(0), buf.length - 4);
    assert.equal(buf.readUInt8(4), MID_PACKET_ID);
    assert.equal(buf.readUInt8(5), 0);
    assert.equal(buf.readUInt16LE(6), 7);
    assert.equal(buf.readInt32LE(8), SERVERDATA_EXECCOMMAND);
    assert.equal(buf.toString('utf8', 12, buf.length - 2), 'ListPlayers');
    assert.equal(buf.readUInt16LE(buf.length - 2), 0);
  });

  test('encodePacket counts the body in bytes, not characters', () => {
    const rcon = new Rcon({ host: 'squad.invalid', port: 1, password: 'x' });
    const body = 'AdminBroadcast Привет 🙂';
    const buf = rcon.encodePacket(SERVERDATA_EXECCOMMAND, MID_PACKET_ID, body);
    assert.equal(buf.length, 14 + Buffer.byteLength(body));
    assert.equal(decodeAll(buf)[0].body, body);
  });

  test('decodePacket reads what encodePacket wrote', () => {
    const rcon = new Rcon({ host: 'squad.invalid', port: 1, password: 'x' });
    rcon.count = 300;
    const decoded = rcon.decodePacket(
      rcon.encodePacket(SERVERDATA_EXECCOMMAND, END_PACKET_ID, 'ShowCurrentMap')
    );
    assert.deepEqual(decoded, {
      size: 10 + 'ShowCurrentMap'.length,
      id: END_PACKET_ID,
      count: 300,
      type: SERVERDATA_EXECCOMMAND,
      body: 'ShowCurrentMap'
    });
  });
});

describe('login', () => {
  test('connect() logs in with the password', WAITS, async () => {
    const { rcon, socket } = setup();
    await rcon.connect();

    assert.equal(rcon.connected, true);
    assert.equal(rcon.loggedin, true);
    assert.equal(rcon.autoReconnect, true);
    assert.equal(socket.connectAttempts, 1);
  });

  test('the login packet carries the password', WAITS, async () => {
    const { rcon, socket } = setup();
    const sent = [];
    const onClientPacket = socket.onClientPacket;
    socket.onClientPacket = (packet) => {
      sent.push(packet);
      onClientPacket(packet);
    };
    await rcon.connect();
    assert.equal(sent[0].type, SERVERDATA_AUTH);
    assert.equal(sent[0].body, 'secret');
  });

  test(
    'a wrong password rejects connect() with an authentication error (#458)',
    WAITS,
    async () => {
      const { rcon } = setup({ password: 'something-else' });
      await assert.rejects(rcon.connect(), /Authentication failed/);
      assert.equal(rcon.loggedin, false);
    }
  );

  test('commands are refused before connecting', WAITS, async () => {
    const { rcon } = setup();
    await assert.rejects(rcon.execute('ListPlayers'), /Not connected/);
  });

  test('commands are refused while connected but not logged in', WAITS, async () => {
    const { rcon, socket } = setup();
    rcon.connected = true;
    socket.writable = true;
    await assert.rejects(rcon.execute('ListPlayers'), /not Logged in/);
  });
});

test('the password is not logged at any verboseness', WAITS, async (t) => {
  const logged = captureLogger(t, 4);
  const { rcon } = setup();
  const connected = rcon.connect();
  await tick();
  assert.deepEqual(
    rcon.callbackIds.map((pending) => pending.cmd),
    ['login']
  );
  await connected;
  await rcon.execute('ShowCurrentMap');

  assert.ok(logged.some((message) => message.includes('ShowCurrentMap')));
  const hex = rcon.bufToHexString(Buffer.from('secret'));
  for (const message of logged)
    assert.ok(!message.includes('secret') && !message.includes(hex), message);
});

describe('commands', () => {
  test('execute() resolves with the response', WAITS, async () => {
    const { rcon, server } = setup({
      responses: {
        ShowCurrentMap: 'Current level is Narva, layer is Narva_AAS_v1, factions USMC RGF'
      }
    });
    await rcon.connect();

    const response = await rcon.execute('ShowCurrentMap');
    assert.equal(response, 'Current level is Narva, layer is Narva_AAS_v1, factions USMC RGF');
    assert.deepEqual(server.commands, ['ShowCurrentMap']);
  });

  test('an empty response resolves with an empty string', WAITS, async () => {
    const { rcon } = setup({ responses: { AdminBroadcast: '' } });
    await rcon.connect();
    assert.equal(await rcon.execute('AdminBroadcast'), '');
  });

  test(
    'a response split over several packets is joined without separators (#462)',
    WAITS,
    async () => {
      const lines = Array.from({ length: 30 }, (_, i) => `ID: ${i} | Name: Player ${i}`);
      const text = lines.join('\n');
      const { rcon } = setup({ responses: { ListPlayers: text }, splitAt: 50 });
      await rcon.connect();

      const response = await rcon.execute('ListPlayers');
      assert.equal(response, text);
      assert.ok(!response.includes(','), 'response contains a comma');
    }
  );

  test('handles data that arrives one byte at a time', WAITS, async () => {
    const text = 'Current level is Narva, layer is Narva_AAS_v1';
    const { rcon } = setup({ responses: { ShowCurrentMap: text }, chunkSize: 1, splitAt: 7 });
    await rcon.connect();
    assert.equal(await rcon.execute('ShowCurrentMap'), text);
  });

  test('handles multibyte characters split across data chunks', WAITS, async () => {
    const text = 'Name: Михаил 🙂 | Team ID: 1';
    const { rcon } = setup({ responses: { ListPlayers: text }, chunkSize: 3 });
    await rcon.connect();
    assert.equal(await rcon.execute('ListPlayers'), text);
  });

  test('several commands in flight each get their own response', WAITS, async () => {
    const { rcon } = setup({
      responses: { One: 'first', Two: 'second', Three: 'third' }
    });
    await rcon.connect();

    const results = await Promise.all([
      rcon.execute('One'),
      rcon.execute('Two'),
      rcon.execute('Three')
    ]);
    assert.deepEqual(results, ['first', 'second', 'third']);
  });

  test('skips the malformed packet Squad sends after an empty response', WAITS, async () => {
    const { rcon } = setup({
      responses: { One: 'first', Two: 'second' },
      sendBrokenFollowUp: true
    });
    await rcon.connect();

    assert.equal(await rcon.execute('One'), 'first');
    assert.equal(await rcon.execute('Two'), 'second');
    assert.equal(rcon.incomingData.length, 0);
  });

  test('the packet count wraps around after 65535', WAITS, async () => {
    const { rcon } = setup({ responses: { A: 'a', B: 'b' } });
    await rcon.connect();
    rcon.count = 65534;

    assert.equal(await rcon.execute('A'), 'a');
    assert.equal(await rcon.execute('B'), 'b');
    assert.ok(rcon.count >= 1 && rcon.count < 65535, `count is ${rcon.count}`);
  });

  test('accepts a response packet larger than 4096 bytes (#459)', WAITS, async () => {
    // Squad splits responses at about 4096 characters, so a packet of multibyte names is larger.
    const text = 'Ж'.repeat(2060);
    const { rcon } = setup({ responses: { ListPlayers: text } });
    await rcon.connect();
    assert.equal(await rcon.execute('ListPlayers'), text);
  });

  test('a response that no command is waiting for is ignored', WAITS, async () => {
    const { rcon, socket } = setup({ responses: { ListPlayers: 'players' } });
    await rcon.connect();
    socket.send(encode({ id: END_PACKET_ID, count: 9, type: SERVERDATA_AUTH_RESPONSE }));
    assert.equal(await rcon.execute('ListPlayers'), 'players');
  });

  test('a dozen pending commands do not exceed the listener limit (#456)', WAITS, async () => {
    const names = Array.from({ length: 12 }, (_, i) => `Command${i}`);
    const { rcon } = setup({ responses: Object.fromEntries(names.map((n) => [n, n])) });
    await rcon.connect();

    const warnings = [];
    const onWarning = (warning) => warnings.push(warning.name);
    process.on('warning', onWarning);
    try {
      assert.deepEqual(await Promise.all(names.map((n) => rcon.execute(n))), names);
      await tick();
    } finally {
      process.off('warning', onWarning);
    }
    assert.ok(!warnings.includes('MaxListenersExceededWarning'), `warnings: ${warnings}`);
  });

  test('a command longer than the maximum packet size is refused', WAITS, async () => {
    const { rcon } = setup();
    await rcon.connect();
    await assert.rejects(rcon.execute('AdminBroadcast ' + 'x'.repeat(5000)), /Packet too long/);
  });
});

describe('chat packets', () => {
  test('are passed to processChatPacket, even with no command pending', WAITS, async () => {
    const { rcon, socket } = setup();
    await rcon.connect();

    const received = [];
    rcon.processChatPacket = (packet) => received.push(packet);
    socket.send(
      encode({
        id: 0,
        count: 0,
        type: SERVERDATA_CHAT_VALUE,
        body: '[ChatAll] [Online IDs:EOS: x steam: y] Someone : hello'
      })
    );

    assert.equal(received.length, 1);
    assert.equal(received[0].body, '[ChatAll] [Online IDs:EOS: x steam: y] Someone : hello');
  });

  test(
    'a chat packet between the parts of a response does not break the response',
    WAITS,
    async () => {
      const { rcon, socket } = setup({ responses: { One: null } });
      await rcon.connect();
      const chats = [];
      rcon.processChatPacket = (packet) => chats.push(packet.body);

      const pending = rcon.execute('One');
      await tick();
      await tick();
      const count = rcon.callbackIds[0].id;
      socket.send(
        encode({ id: MID_PACKET_ID, count, type: SERVERDATA_RESPONSE_VALUE, body: 'part 1, ' }),
        encode({ id: 0, count: 0, type: SERVERDATA_CHAT_VALUE, body: 'chat' }),
        encode({ id: MID_PACKET_ID, count, type: SERVERDATA_RESPONSE_VALUE, body: 'part 2' }),
        encode({ id: END_PACKET_ID, count, type: SERVERDATA_RESPONSE_VALUE })
      );

      assert.equal(await pending, 'part 1, part 2');
      assert.deepEqual(chats, ['chat']);
    }
  );
});

describe('broken streams', () => {
  test(
    'an impossible packet size closes the connection and rejects pending commands',
    WAITS,
    async () => {
      const { rcon, socket } = setup({ responses: { One: null } });
      await rcon.connect();
      rcon.autoReconnect = false;

      const pending = rcon.execute('One');
      const garbage = Buffer.alloc(8);
      garbage.writeInt32LE(1000000, 0);
      socket.send(garbage);

      await assert.rejects(pending, /RCON DISCONNECTED/);
      assert.equal(socket.destroyed, true);
    }
  );

  test(
    'a response for a command that is not the oldest pending one closes the connection',
    WAITS,
    async () => {
      const { rcon, socket } = setup({ responses: { One: null, Two: null } });
      await rcon.connect();
      rcon.autoReconnect = false;

      const one = rcon.execute('One');
      const two = rcon.execute('Two');
      await tick();
      await tick();
      const secondCount = rcon.callbackIds[1].id;
      socket.send(
        encode({ id: END_PACKET_ID, count: secondCount, type: SERVERDATA_RESPONSE_VALUE })
      );

      await assert.rejects(one, /RCON DISCONNECTED/);
      await assert.rejects(two, /RCON DISCONNECTED/);
      assert.equal(socket.destroyed, true);
    }
  );

  test('a packet size below the minimum closes the connection (#459)', WAITS, async () => {
    const { rcon, socket } = setup({ responses: { One: null } });
    await rcon.connect();
    rcon.autoReconnect = false;

    const pending = rcon.execute('One');
    const garbage = Buffer.alloc(8);
    garbage.writeInt32LE(5, 0);
    socket.send(garbage);

    await assert.rejects(pending, /RCON DISCONNECTED/);
    assert.equal(socket.destroyed, true);
  });

  for (const [what, packet] of [
    ['an unknown packet type', { id: END_PACKET_ID, type: 7 }],
    ['an unknown packet ID', { id: 9, type: SERVERDATA_RESPONSE_VALUE }]
  ]) {
    test(`${what} closes the connection (#459)`, WAITS, async () => {
      const { rcon, socket } = setup({ responses: { One: null } });
      await rcon.connect();
      rcon.autoReconnect = false;

      const pending = rcon.execute('One');
      await tick();
      await tick();
      socket.send(encode({ ...packet, count: rcon.callbackIds[0].id }));

      await assert.rejects(pending, /RCON DISCONNECTED/);
      assert.equal(socket.destroyed, true);
    });
  }

  test(
    'a command without a response closes the connection after commandTimeout (#459)',
    WAITS,
    async () => {
      const { rcon, socket } = setup({ responses: { Stuck: null } }, { commandTimeout: 30 });
      await rcon.connect();
      rcon.autoReconnect = false;

      await assert.rejects(rcon.execute('Stuck'), /RCON DISCONNECTED/);
      assert.equal(socket.destroyed, true);
    }
  );

  test('a command answered in time is not affected by commandTimeout', WAITS, async () => {
    const { rcon, socket } = setup({ responses: { Quick: 'ok' } }, { commandTimeout: 300 });
    await rcon.connect();

    assert.equal(await rcon.execute('Quick'), 'ok');
    // Wait past the timeout: its timer must not close the connection.
    await sleep(400);
    assert.equal(socket.destroyed, false);
  });
});

describe('closing and reconnecting', () => {
  test('a closed connection rejects pending commands', WAITS, async () => {
    const { rcon, socket } = setup({ responses: { Slow: null } });
    await rcon.connect();
    rcon.autoReconnect = false;

    const pending = rcon.execute('Slow');
    socket.destroy();

    await assert.rejects(pending, /RCON DISCONNECTED/);
    assert.equal(rcon.connected, false);
    assert.equal(rcon.loggedin, false);
    assert.deepEqual(rcon.callbackIds, []);
  });

  test('reconnects and logs in again after the connection closes', WAITS, async () => {
    const { rcon, socket } = setup({ responses: { After: 'back' } });
    await rcon.connect();

    socket.destroy();
    await waitFor(() => socket.connectAttempts === 2 && rcon.loggedin, {
      message: 'the new login'
    });

    assert.equal(socket.connectAttempts, 2);
    assert.equal(await rcon.execute('After'), 'back');
  });

  test('a failed reconnect does not throw and is retried (#456)', WAITS, async () => {
    const { rcon, socket } = setup();
    await rcon.connect();

    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    try {
      socket.failNextConnect = true;
      socket.destroy();
      await waitFor(() => socket.connectAttempts >= 3 && rcon.loggedin, {
        message: 'the login after the failed attempt'
      });
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }

    assert.deepEqual(unhandled, []);
    assert.ok(socket.connectAttempts >= 3, `only ${socket.connectAttempts} connect attempts`);
    assert.equal(rcon.loggedin, true);
  });

  test('disconnect() stops a pending reconnect (#481)', WAITS, async () => {
    const { rcon, socket } = setup({}, { autoReconnectDelay: 30 });
    await rcon.connect();

    socket.destroy();
    await waitFor(() => rcon.autoReconnectTimeout, { message: 'the scheduled reconnect' });

    await rcon.disconnect();
    // Wait well past autoReconnectDelay: no reconnect may happen.
    await sleep(150);

    assert.equal(socket.connectAttempts, 1);
    assert.equal(rcon.autoReconnect, false);
  });

  test('disconnect() closes an open connection without reconnecting', WAITS, async () => {
    const { rcon, socket } = setup();
    await rcon.connect();

    await rcon.disconnect();
    await sleep(50);

    assert.equal(socket.destroyed, true);
    assert.equal(socket.connectAttempts, 1);
  });

  // Before the login is answered, disconnect() must win: the login may not finish afterwards.
  for (const [when, ready] of [
    ['while the socket is connecting', (socket) => socket.connecting],
    ['while the login is not answered', (socket) => socket.loginSent]
  ]) {
    test(`disconnect() during a reconnect, ${when}, is final`, WAITS, async () => {
      const { rcon, socket } = setup();
      await rcon.connect();

      const onClientPacket = socket.onClientPacket;
      socket.onClientPacket = (packet) => {
        socket.loginSent = true;
        onClientPacket(packet);
      };
      socket.destroy();
      while (!ready(socket)) await tick();

      await rcon.disconnect();
      await sleep(80);

      assert.equal(socket.connectAttempts, 2);
      assert.equal(socket.destroyed, true);
      assert.equal(rcon.autoReconnect, false);
      assert.equal(rcon.loggedin, false);
    });
  }

  test('disconnect() right after the login is final', WAITS, async () => {
    const { rcon, socket } = setup();
    const connected = rcon.connect();
    let disconnected;
    // Runs in the same tick as the answer to the login.
    socket.on('data', () => {
      if (rcon.loggedin && !disconnected) disconnected = rcon.disconnect();
    });
    await connected;
    await disconnected;
    await sleep(80);
    assert.equal(socket.connectAttempts, 1);
    assert.equal(socket.destroyed, true);
  });

  test(
    'disconnect() while connecting rejects connect(), which can be used again',
    WAITS,
    async () => {
      const { rcon, socket } = setup({ responses: { After: 'back' } });
      const connecting = rcon.connect();
      await Promise.all([
        assert.rejects(connecting, /Disconnected before the connection was open/),
        rcon.disconnect()
      ]);

      const logins = [];
      const onClientPacket = socket.onClientPacket;
      socket.onClientPacket = (packet) => {
        if (packet.type === SERVERDATA_AUTH) logins.push(packet);
        onClientPacket(packet);
      };
      await rcon.connect();
      assert.equal(logins.length, 1);
      assert.equal(await rcon.execute('After'), 'back');
    }
  );

  // The close event of the old connection arrives after the new attempt has started.
  test('connect() works right after the connection was dropped', WAITS, async () => {
    for (const disconnect of [true, false]) {
      const { rcon, socket, server } = setup({ responses: { After: 'back' } });
      await rcon.connect();

      rcon.recycleConnection('test');
      if (disconnect) await rcon.disconnect();
      await rcon.connect();
      await sleep(50); // longer than autoReconnectDelay

      assert.equal(await rcon.execute('After'), 'back');
      assert.equal(socket.connectAttempts, 2);
      assert.equal(server.logins, 2);
    }
  });

  test('connect() calls at the same time share one login', WAITS, async () => {
    const { rcon, socket, server } = setup({ responses: { After: 'back' } });
    const first = rcon.connect();
    await Promise.all([first, rcon.connect()]);
    await rcon.connect(); // already logged in

    assert.equal(await rcon.execute('After'), 'back');
    assert.equal(socket.connectAttempts, 1);
    assert.equal(server.logins, 1);

    // A failed attempt is not shared with later calls.
    await rcon.disconnect();
    socket.failNextConnect = true;
    await assert.rejects(rcon.connect(), /ECONNREFUSED/);
    await rcon.connect();
    assert.equal(server.logins, 2);
  });

  test('disconnect() closes the connection when the server does not', WAITS, async () => {
    const { rcon, socket } = setup();
    await rcon.connect();
    socket.ignoreEnd = true;
    rcon.disconnectTimeout = 30;

    await rcon.disconnect();
    assert.equal(socket.destroyed, true);
  });

  test(
    'a command that fails without a catch handler does not cause an unhandled rejection (#460)',
    WAITS,
    async () => {
      const { rcon } = setup();

      const unhandled = [];
      const onUnhandled = (err) => unhandled.push(err);
      process.on('unhandledRejection', onUnhandled);
      try {
        rcon.execute('AdminBroadcast hello');
        await sleep(10);
      } finally {
        process.off('unhandledRejection', onUnhandled);
      }
      assert.deepEqual(unhandled, []);
    }
  );
});
