import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import EventEmitter from 'node:events';

import TeamRandomizer from '../../squad-server/plugins/team-randomizer.js';
import { silenceLogger } from '../helpers/quiet-logger.js';
import { EOS_1, EOS_2, EOS_3 } from '../fixtures/ids.js';

silenceLogger('TeamRandomizer');

let server;
let plugin;
let calls;
beforeEach(() => {
  calls = [];
  const record =
    (name) =>
    async (...args) => {
      calls.push([name, ...args]);
    };
  server = new EventEmitter();
  server.players = [EOS_1, EOS_2, EOS_3].map((eosID) => ({ eosID, name: eosID, teamID: 1 }));
  server.rcon = {
    broadcast: record('broadcast'),
    switchTeam: record('switchTeam'),
    warn: record('warn')
  };
  plugin = new TeamRandomizer(server, {}, {});
});

const command = { chat: 'ChatAdmin', eosID: EOS_1, name: 'Admin', player: null };
const named = (name) => calls.filter((call) => call[0] === name);

describe('TeamRandomizer', () => {
  test('ignores the command outside admin chat', async () => {
    await plugin.onChatCommand({ ...command, chat: 'ChatAll' });
    assert.deepEqual(calls, []);
  });

  test('alternates the teams and reports to an admin who is not in the player list', async () => {
    await plugin.onChatCommand(command);
    assert.equal(named('broadcast').length, 1);
    assert.equal(named('switchTeam').length, 1);
    assert.deepEqual(named('warn'), [
      ['warn', EOS_1, 'Randomization complete. 1 player(s) switched.']
    ]);
  });

  test('refuses a second command while one is running', async () => {
    await Promise.all([plugin.onChatCommand(command), plugin.onChatCommand(command)]);
    assert.equal(named('broadcast').length, 1);
    assert.ok(named('warn').some((call) => call[2] === 'Randomization already in progress.'));
  });

  test('does not reject when RCON fails, and can run again', async () => {
    const { broadcast, warn } = server.rcon;
    server.rcon.broadcast = async () => {
      throw new Error('Not connected.');
    };
    await plugin.onChatCommand(command);
    assert.deepEqual(calls, []);

    server.rcon.broadcast = broadcast;
    server.rcon.warn = async () => {
      throw new Error('Not connected.');
    };
    await plugin.onChatCommand(command);
    assert.equal(named('switchTeam').length, 1);

    server.rcon.warn = warn;
    await plugin.onChatCommand(command);
    assert.equal(named('warn').length, 1);
  });

  test('continues when one player cannot be switched', async () => {
    server.players.push({ eosID: 'x', name: 'x', teamID: 1 });
    server.rcon.switchTeam = async (eosID) => {
      calls.push(['switchTeam', eosID]);
      if (named('switchTeam').length === 1) throw new Error('failed');
    };
    await plugin.onChatCommand(command);
    assert.equal(named('switchTeam').length, 2);
    assert.equal(named('warn')[0][2], 'Randomization complete. 1 player(s) switched.');
  });
});
