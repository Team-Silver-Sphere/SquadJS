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

  test('the reason of an error is logged when it is not in the stack', (t) => {
    const logged = captureLogger(t);
    const fail = (err) => {
      const emitter = new EventEmitter();
      emitter.on('TICK_RATE', () => {
        throw err;
      });
      emitter.emit('TICK_RATE');
      return logged.pop();
    };

    // Like Sequelize, which replaces the stack of query errors with one that has no message.
    const queryError = new Error('no such table: TickRates');
    queryError.name = 'SequelizeDatabaseError';
    queryError.stack = 'Error\n    at Query.run (query.js:1:1)';
    queryError.original = new Error('SQLITE_ERROR: no such table: TickRates');
    queryError.sql = 'INSERT INTO TickRates';
    const message = fail(queryError);
    assert.match(message, /A listener for TICK_RATE failed: /);
    assert.match(message, /SequelizeDatabaseError/);
    assert.match(message, /SQLITE_ERROR: no such table: TickRates/);
    assert.match(message, /INSERT INTO TickRates/);

    const fetchError = new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') });
    assert.match(fail(fetchError), /fetch failed[^]*connect ECONNREFUSED/);
    assert.match(fail({ code: 50013 }), /code: 50013/);
    assert.match(fail(undefined), /failed: undefined/);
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
