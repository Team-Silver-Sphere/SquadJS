import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import { afterEach, beforeEach, describe, test } from 'node:test';

import Sequelize from 'sequelize';

import DBLog from '../../../squad-server/plugins/db-log.js';
import { silenceLogger } from '../../helpers/quiet-logger.js';

silenceLogger('DBLog');

let database;
let server;
beforeEach(() => {
  database = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  server = Object.assign(new EventEmitter(), { id: 1, serverName: 'Test server' });
});
afterEach(() => database.close());

// Creates the plugin on the in-memory database, the way the factory and index.js do.
async function startPlugin() {
  const plugin = new DBLog(server, { database: 'sqlite' }, { sqlite: database });
  await plugin.prepareToMount();
  await plugin.mount();
  return plugin;
}

describe('unmount', () => {
  test('removes every listener', async () => {
    const plugin = await startPlugin();
    assert.equal(server.eventNames().length, 7);
    await plugin.unmount();
    assert.deepEqual(server.eventNames(), []);
  });
});
