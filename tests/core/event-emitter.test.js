import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import EventEmitter from 'core/event-emitter';
import Rcon from 'core/rcon';
import LogParser from 'core/log-parser';

import SquadServer from '../../squad-server/index.js';

import { captureLogger } from '../helpers/capture-logger.js';
import { tick } from '../helpers/fake-rcon-server.js';

describe('event emitter', () => {
  test('SquadServer, Rcon and LogParser use it', () => {
    for (const Class of [SquadServer, Rcon, LogParser])
      assert.ok(Class.prototype instanceof EventEmitter, Class.name);
  });

  test('a listener that throws is logged and does not stop the other listeners', (t) => {
    const logged = captureLogger(t);
    const emitter = new EventEmitter();
    const received = [];
    emitter.on('NEW_GAME', () => {
      throw new Error('broken plugin');
    });
    emitter.on('NEW_GAME', (data) => received.push(data));

    assert.equal(emitter.emit('NEW_GAME', 1), true);

    assert.deepEqual(received, [1]);
    assert.equal(logged.length, 1);
    assert.match(logged[0], /A listener for NEW_GAME failed: Error: broken plugin\n +at /);
  });

  test('an async listener that rejects is logged, not an unhandled rejection', async (t) => {
    const logged = captureLogger(t);
    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    try {
      const emitter = new EventEmitter();
      emitter.on('NEW_GAME', async () => {
        throw new Error('broken plugin');
      });
      emitter.emit('NEW_GAME');
      await tick();
      await tick();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }

    assert.deepEqual(unhandled, []);
    assert.equal(logged.length, 1);
    assert.match(logged[0], /A listener for NEW_GAME failed: Error: broken plugin/);
  });

  test('keeps the behaviour of the Node.js EventEmitter', () => {
    const emitter = new EventEmitter();
    let calls = 0;
    emitter.once('A', function (one, two) {
      assert.equal(this, emitter);
      assert.deepEqual([one, two], [1, 2]);
      calls++;
    });
    assert.equal(emitter.emit('A', 1, 2), true);
    assert.equal(emitter.emit('A', 1, 2), false);
    assert.equal(calls, 1);
    assert.throws(() => emitter.emit('error', new Error('no listener')), /no listener/);
  });
});
