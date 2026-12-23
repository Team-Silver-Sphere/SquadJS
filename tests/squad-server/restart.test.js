import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Layers } from '../../squad-server/layers/index.js';

import { captureLogger } from '../helpers/capture-logger.js';
import { sleep, waitFor } from '../helpers/fake-rcon-server.js';
import { silenceLogger } from '../helpers/quiet-logger.js';
import { createSquadServer } from '../helpers/squad-server.js';

silenceLogger('RCON', 'SquadServer', 'LogParser', 'SquadLogParser', 'Layers');
Layers.pulled = true; // the layer list is not downloaded in tests

const WAITS = { timeout: 3000 };

const openSockets = (server) => server.sockets.filter((socket) => !socket.destroyed);
const activeReaders = (server) => server.logReaders.filter((reader) => reader.watching > 0);

describe('restartRCON', () => {
  test('overlapping restarts leave one connection', WAITS, async (t) => {
    const server = createSquadServer(t);
    await server.connectRCON();

    await Promise.all([server.restartRCON(), server.restartRCON()]);
    await server.restartRCON();
    await sleep(60);

    assert.equal(openSockets(server).length, 1);
    assert.equal(openSockets(server)[0], server.rcon.client);
    assert.equal(server.rcon.loggedin, true);
  });

  test('a restart during a reconnect leaves one connection', WAITS, async (t) => {
    const server = createSquadServer(t);
    await server.connectRCON();
    const [first] = server.sockets;

    // Resolves inside the reconnect attempt, so the restart always starts before its login.
    const reconnecting = new Promise((resolve) => {
      const connect = first.connect;
      first.connect = function () {
        resolve();
        return connect.call(this);
      };
    });
    first.destroy();
    await reconnecting;
    await server.restartRCON();
    await sleep(60);

    assert.equal(first.destroyed, true);
    assert.equal(first.connectAttempts, 2);
    assert.equal(openSockets(server).length, 1);
  });

  test('a restart takes over from a first connection that keeps failing', WAITS, async (t) => {
    const server = createSquadServer(t);
    const [first] = server.sockets;
    first.failNextConnect = true;

    const connected = server.connectRCON();
    await waitFor(() => first.connectAttempts === 1 && first.destroyed);
    await Promise.all([connected, server.restartRCON()]);
    await sleep(60);

    assert.equal(first.connectAttempts, 1);
    assert.equal(server.sockets[1].connectAttempts, 1);
    assert.equal(server.rcon.loggedin, true);
  });

  // watch() connects the instance that the restart is connecting at that moment.
  test('a restart while watch() is still loading the layers logs in once', WAITS, async (t) => {
    const server = createSquadServer(t);
    let layersLoaded;
    t.mock.method(Layers, 'pull', () => new Promise((resolve) => (layersLoaded = resolve)));

    const watched = server.watch();
    const restarted = server.restartRCON();
    await waitFor(() => server.sockets[1].connectAttempts === 1);
    layersLoaded();
    await Promise.all([watched, restarted]);

    assert.equal(server.squadServers[1].logins, 1);
    assert.equal(server.sockets[1].connectAttempts, 1);
    assert.equal(openSockets(server).length, 1);
    assert.equal(server.rcon.loggedin, true);
  });
});

describe('restartLogParser', () => {
  test('overlapping restarts leave one log reader', WAITS, async (t) => {
    const server = createSquadServer(t);
    await server.logParser.watch();

    await Promise.all([server.restartLogParser(), server.restartLogParser()]);
    await server.restartLogParser();

    assert.equal(activeReaders(server).length, 1);
    assert.equal(activeReaders(server)[0], server.logParser.logReader);
  });

  test('a restart waits for a log reader that is still starting', WAITS, async (t) => {
    const server = createSquadServer(t);
    const started = server.logParser.watch();
    await server.restartLogParser();
    await started;
    await sleep(20);

    assert.equal(server.logReaders[0].watching, 0);
    assert.equal(activeReaders(server).length, 1);
  });

  test('watching twice starts the log reader once', WAITS, async (t) => {
    const server = createSquadServer(t);
    await Promise.all([server.logParser.watch(), server.logParser.watch()]);
    await server.logParser.watch();
    assert.equal(server.logParser.logReader.watching, 1);
  });
});

describe('polling', () => {
  for (const [method, timer] of [
    ['updateLayerInformation', 'updateLayerInformationTimeout'],
    ['updateA2SInformation', 'updateA2SInformationTimeout']
  ])
    test(`several ${method}() calls at once leave one timer`, WAITS, async (t) => {
      const server = createSquadServer(t);
      await server.connectRCON();
      const timers = new Set();
      Object.defineProperty(server, timer, {
        configurable: true,
        get: () => [...timers].at(-1),
        set: (value) => timers.add(value)
      });
      await Promise.all([server[method](), server[method](), server[method]()]);

      assert.equal(timers.size, 3);
      assert.equal([...timers].filter((value) => !value._destroyed).length, 1);
    });
});

describe('unwatch', () => {
  const timers = [
    'updatePlayerListTimeout',
    'updateSquadListTimeout',
    'updateLayerInformationTimeout',
    'updateA2SInformationTimeout'
  ];
  const start = async (server) => {
    await server.connectRCON();
    await server.updateSquadList();
    await server.updatePlayerList();
    await server.updateLayerInformation();
    await server.updateA2SInformation();
    await server.logParser.watch();
  };

  test('stops the polling timers, the connection and the log reader', WAITS, async (t) => {
    const server = createSquadServer(t);
    await start(server);
    for (const timer of timers) assert.equal(server[timer]._destroyed, false, timer);

    await server.unwatch();

    for (const timer of timers) assert.equal(server[timer]._destroyed, true, timer);
    assert.equal(openSockets(server).length, 0);
    assert.equal(activeReaders(server).length, 0);
  });

  test('an update that is still running does not start the polling again', WAITS, async (t) => {
    const server = createSquadServer(t);
    await start(server);
    const updates = [
      server.updatePlayerList(),
      server.updateSquadList(),
      server.updateLayerInformation(),
      server.updateA2SInformation()
    ];
    await server.unwatch();
    await Promise.all(updates);

    for (const timer of timers) assert.equal(server[timer]._destroyed, true, timer);
  });

  test('a watch() from before does not continue when watch() is called again', WAITS, async (t) => {
    const server = createSquadServer(t);
    const [socket] = server.sockets;
    socket.failNextConnect = true;

    const first = server.watch();
    await waitFor(() => socket.connectAttempts === 1 && socket.destroyed);
    await server.unwatch();
    await Promise.all([first, server.watch()]);
    await sleep(60);

    assert.equal(server.squadServers[0].logins, 1);
    assert.equal(server.pings, 1);
    assert.equal(server.logParser.logReader.watching, 1);
  });

  test('a restart after unwatch() logs that it does not connect', WAITS, async (t) => {
    const logged = captureLogger(t);
    const server = createSquadServer(t);
    await start(server);
    await server.unwatch();

    await server.restartRCON();
    assert.match(logged.at(-1), /Not connecting to RCON: unwatch\(\) was called/);
    await server.restartLogParser();
    assert.match(logged.at(-1), /Not watching the log file: unwatch\(\) was called/);

    assert.equal(server.sockets[1].connectAttempts, 0);
    assert.equal(activeReaders(server).length, 0);
  });

  test('a restart that is still running does not connect again', WAITS, async (t) => {
    const server = createSquadServer(t);
    await start(server);
    const restarts = [server.restartRCON(), server.restartLogParser()];
    await server.unwatch();
    await Promise.all(restarts);
    await sleep(60);

    assert.equal(openSockets(server).filter((socket) => socket.connectAttempts > 0).length, 0);
    assert.equal(activeReaders(server).length, 0);
  });
});
