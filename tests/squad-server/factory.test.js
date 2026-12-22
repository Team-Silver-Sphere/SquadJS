import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Client } from 'discord.js';

import SquadServerFactory from '../../squad-server/factory.js';

import { recordLogs, settle } from '../helpers/plugins.js';

test('an error event of the Discord client is logged instead of thrown', async (t) => {
  const logs = recordLogs(t);
  t.mock.method(Client.prototype, 'login', async () => {});
  const client = await SquadServerFactory.createConnector({}, 'discord', 'main', 'token');
  t.after(() => client.destroy());

  // discord.js emits "error" itself when a listener rejects.
  const error = new Error('Missing Permissions');
  client.on('messageCreate', async () => {
    throw error;
  });
  client.emit('messageCreate', {});
  await settle();

  const log = logs.find((entry) => entry.extras.includes(error));
  assert.match(log.message, /Discord connector main/);
});
