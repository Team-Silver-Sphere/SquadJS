import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { Layers } from '../../squad-server/layers/index.js';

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

    first.destroy();
    await waitFor(() => first.connectAttempts === 2);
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
