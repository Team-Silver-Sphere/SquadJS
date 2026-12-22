import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';

import Sequelize from 'sequelize';

import DBLog from '../../../squad-server/plugins/db-log.js';
import { EOS_1, EOS_2, EOS_3, IP_1, IP_2, STEAM_1, STEAM_2, STEAM_3 } from '../../fixtures/ids.js';
import { silenceLogger } from '../../helpers/quiet-logger.js';

silenceLogger('DBLog', 'CustomDBLog');

const createDatabase = (options) =>
  new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false, ...options });

let database;
let server;
beforeEach(() => {
  database = createDatabase();
  server = Object.assign(new EventEmitter(), { id: 1, serverName: 'Test server' });
});
afterEach(() => database.close());

// Creates the plugin on the in-memory database, the way the factory and index.js do.
async function startPlugin(Plugin = DBLog) {
  const plugin = new Plugin(server, { database: 'sqlite' }, { sqlite: database });
  await plugin.prepareToMount();
  await plugin.mount();
  return plugin;
}

const time = new Date('2026-10-01T12:00:00Z');
const player1 = { eosID: EOS_1, steamID: STEAM_1, name: 'TestPlayerOne', teamID: 1, squadID: 1 };
const player2 = { eosID: EOS_2, steamID: STEAM_2, name: 'TestVictim', teamID: 2, squadID: 1 };
const newGame = { time, dlc: 'Game', mapClassname: 'Narva', layerClassname: 'Narva_AAS_v1' };
const events = {
  TICK_RATE: { time, tickRate: 50 },
  UPDATED_A2S_INFORMATION: { a2sPlayerCount: 1, publicQueue: 0, reserveQueue: 0 },
  NEW_GAME: newGame,
  PLAYER_CONNECTED: { player: player1, ip: IP_1 },
  PLAYER_WOUNDED: { time, attacker: player1, victim: player2 },
  PLAYER_DIED: { time, attacker: player1, victim: player2 },
  PLAYER_REVIVED: { time, attacker: player1, victim: player2, reviver: player2 }
};

// Calls the listeners of an event and waits for them, which emit() does not do.
const send = (event, data = events[event]) =>
  Promise.all(server.listeners(event).map((listener) => listener(data)));

const databaseError = (code, sql) =>
  new Sequelize.DatabaseError(Object.assign(new Error(`failed with ${code}`), { code, sql }));

describe('unmount', () => {
  test('removes every listener', async () => {
    const plugin = await startPlugin();
    assert.equal(server.eventNames().length, 7);
    await plugin.unmount();
    assert.deepEqual(server.eventNames(), []);
  });
});

describe('errors', () => {
  for (const event of Object.keys(events))
    test(`${event} does not reject when the database fails`, async (t) => {
      const plugin = await startPlugin();
      const verbose = t.mock.method(plugin, 'verbose', () => {});
      const query = t.mock.method(database, 'query', async () => {
        throw new Error('server has gone away');
      });
      await send(event);
      assert.equal(verbose.mock.callCount(), 1);
      assert.match(verbose.mock.calls[0].arguments[1], /server has gone away/);

      query.mock.restore();
      await send(event);
      assert.equal(verbose.mock.callCount(), 1);
    });

  test('events are not logged to the previous match when saving a new match fails', async (t) => {
    const plugin = await startPlugin();
    await send('NEW_GAME');
    const create = t.mock.method(plugin.models.Match, 'create', async () => {
      throw new Error('server has gone away');
    });
    await send('NEW_GAME');
    create.mock.restore();
    await send('TICK_RATE');
    assert.equal((await plugin.models.TickRate.findOne()).match, null);
  });

  describe('when the end of a match is not saved', () => {
    const hour = (hours) => new Date(Date.UTC(2026, 9, 1, hours));
    const startMatch = (hours, winner) =>
      send('NEW_GAME', { ...newGame, time: hour(hours), winner });
    const matches = async (plugin) =>
      (await plugin.models.Match.findAll({ order: ['id'] })).map((match) => [
        match.startTime,
        match.endTime,
        match.winner
      ]);

    test('the match gets its own end time and winner at a later NEW_GAME', async (t) => {
      const plugin = await startPlugin();
      await startMatch(12);
      const query = t.mock.method(database, 'query', async () => {
        throw new Error('server has gone away');
      });
      await startMatch(13, 'USA');
      await startMatch(14, 'RUS');
      query.mock.restore();
      await startMatch(15, 'GB');
      await startMatch(16, 'CAF');
      assert.deepEqual(await matches(plugin), [
        [hour(12), hour(13), 'USA'],
        [hour(15), hour(16), 'CAF'],
        [hour(16), null, null]
      ]);
    });

    test('later matches are saved, also when the database refuses the winner', async (t) => {
      const plugin = await startPlugin();
      await startMatch(12);
      const { Match } = plugin.models;
      const update = Match.update.bind(Match);
      t.mock.method(Match, 'update', async (values, options) => {
        if (values.winner === 'refused') throw databaseError('ER_TRUNCATED_WRONG_VALUE_FOR_FIELD');
        return update(values, options);
      });
      await startMatch(13, 'refused');
      await startMatch(14, 'RUS');
      assert.deepEqual(await matches(plugin), [
        [hour(12), hour(14), 'RUS'],
        [hour(14), null, null]
      ]);
    });
  });

  test('PLAYER_CONNECTED without a player saves nothing', async (t) => {
    const plugin = await startPlugin();
    const verbose = t.mock.method(plugin, 'verbose', () => {});
    await send('PLAYER_CONNECTED', { player: null, ip: IP_1 });
    assert.equal(await plugin.models.Player.count(), 0);
    assert.equal(verbose.mock.callCount(), 0);
  });
});

describe('wounds, deaths and revives', () => {
  const player3 = { eosID: EOS_3, steamID: STEAM_3, name: 'TestMedic', teamID: 2, squadID: 1 };
  const playerColumns = (row, role) => ({
    steamID: row[role],
    eosID: row[`${role}EosID`],
    name: row[`${role}Name`],
    teamID: row[`${role}TeamID`],
    squadID: row[`${role}SquadID`]
  });

  for (const [event, model, players] of [
    ['PLAYER_WOUNDED', 'Wound', { attacker: player1, victim: player2 }],
    ['PLAYER_DIED', 'Death', { attacker: player1, victim: player2 }],
    ['PLAYER_REVIVED', 'Revive', { attacker: player1, victim: player2, reviver: player3 }]
  ])
    test(`${event} saves both IDs of every player`, async () => {
      const plugin = await startPlugin();
      await send(event, { time, ...players });
      const row = await plugin.models[model].findOne({ raw: true });
      for (const [role, player] of Object.entries(players))
        assert.deepEqual(playerColumns(row, role), player);
    });
});

describe('players', () => {
  let plugin;
  beforeEach(async () => {
    plugin = await startPlugin();
    plugin.verbose = (level, message) => assert.fail(message);
  });

  const connect = (player, ip = IP_1) => send('PLAYER_CONNECTED', { player, ip });
  const wound = (attacker) => send('PLAYER_WOUNDED', { time, attacker });
  const players = () =>
    plugin.models.Player.findAll({
      attributes: ['eosID', 'steamID', 'lastName', 'lastIP'],
      order: ['id'],
      raw: true
    });
  const withoutSteamID = { ...player1, steamID: undefined };
  const row = { eosID: EOS_1, steamID: STEAM_1, lastName: player1.name, lastIP: IP_1 };

  test('a new name updates the row and keeps the IP', async () => {
    await connect(player1);
    await wound({ ...player1, name: 'NewName' });
    assert.deepEqual(await players(), [{ ...row, lastName: 'NewName' }]);
  });

  test('a player saved with only an EOS ID gets their Steam ID', async () => {
    await connect(withoutSteamID);
    await wound(player1);
    assert.deepEqual(await players(), [row]);
    assert.equal((await plugin.models.Wound.findOne()).attacker, STEAM_1);
  });

  test('a player saved with only a Steam ID gets their EOS ID', async () => {
    await plugin.models.Player.create({ steamID: STEAM_1 });
    await connect(player1);
    assert.deepEqual(await players(), [row]);
  });

  test('a player with a row for each ID gets both IDs in one of them', async () => {
    await plugin.models.Player.create({ steamID: STEAM_1 });
    await connect(withoutSteamID);
    await wound(player1);
    // The other row stays: a table of a custom plugin can reference its id.
    assert.deepEqual(await players(), [row, { ...row, eosID: null, steamID: null }]);
  });

  test('the row with the Steam ID keeps its IP when it gets the EOS ID of another row', async () => {
    await plugin.models.Player.create({ steamID: STEAM_1, lastIP: IP_2 });
    await connect(withoutSteamID, IP_1);
    await wound(player1);
    assert.deepEqual(await players(), [
      { ...row, lastIP: IP_2 },
      { ...row, eosID: null, steamID: null }
    ]);
  });

  test('a row that gets a Steam ID in the meantime keeps it', async (t) => {
    await connect(withoutSteamID);
    const { Player } = plugin.models;
    const count = Player.count.bind(Player);
    const mock = t.mock.method(Player, 'count', async (options) => {
      mock.mock.restore();
      const result = await count(options);
      await connect(player1);
      return result;
    });
    await connect({ ...player1, steamID: STEAM_2 });
    assert.deepEqual(await players(), [
      { ...row, eosID: null },
      { ...row, steamID: STEAM_2 }
    ]);
  });

  for (const [name, error] of [
    ['another instance saves the same player first', new Sequelize.UniqueConstraintError({})],
    ['there is a deadlock with another event', databaseError('ER_LOCK_DEADLOCK')]
  ])
    test(`tries again when ${name}`, async (t) => {
      const { Player } = plugin.models;
      const upsert = Player.upsert;
      const mock = t.mock.method(Player, 'upsert', async function (...args) {
        if (mock.mock.callCount() === 0) throw error;
        return upsert.apply(this, args);
      });
      await connect(player1);
      assert.deepEqual(await players(), [row]);
    });

  test('a player seen without a Steam ID keeps the saved one', async () => {
    await connect(player1);
    await connect(withoutSteamID);
    assert.deepEqual(await players(), [row]);
  });

  test('an EOS ID that moves to another Steam ID leaves the old wounds alone', async () => {
    await connect(player1);
    await wound(player1);
    await connect({ ...player1, steamID: STEAM_2 });
    assert.deepEqual(await players(), [
      { ...row, eosID: null },
      { ...row, steamID: STEAM_2 }
    ]);
    assert.equal((await plugin.models.Wound.findOne()).attacker, STEAM_1);
  });

  test('events with the same new players at the same time are all saved', async () => {
    await connect(withoutSteamID);
    await Promise.all(Array.from({ length: 20 }, () => send('PLAYER_WOUNDED')));
    assert.equal(await plugin.models.Player.count(), 2);
    assert.equal(await plugin.models.Wound.count(), 20);
  });
});

describe('migration from SteamUsers to Players', () => {
  // The tables as they were before Players existed: wounds, deaths and revives reference SteamUsers.
  const combatTable = (name, players) =>
    `CREATE TABLE \`${name}\` (\`id\` INTEGER PRIMARY KEY AUTOINCREMENT, \`time\` DATETIME, ` +
    '`woundTime` DATETIME, `victimName` VARCHAR(255), `victimTeamID` INTEGER, `victimSquadID` INTEGER, ' +
    '`attackerName` VARCHAR(255), `attackerTeamID` INTEGER, `attackerSquadID` INTEGER, `damage` FLOAT, ' +
    '`weapon` VARCHAR(255), `teamkill` TINYINT(1), `reviverName` VARCHAR(255), `reviverTeamID` INTEGER, ' +
    '`reviverSquadID` INTEGER, `server` INTEGER NOT NULL REFERENCES `DBLog_Servers` (`id`), `match` INTEGER, ' +
    players
      .map(
        (player) =>
          `\`${player}\` VARCHAR(255) REFERENCES \`DBLog_SteamUsers\` (\`steamID\`) ` +
          'ON DELETE CASCADE ON UPDATE CASCADE'
      )
      .join(', ') +
    ')';

  // A custom plugin that extends DBLog and has a table of its own. Plugins for old versions link it to SteamUser.
  const createCustomDBLog = (userModel) =>
    class CustomDBLog extends DBLog {
      constructor(...args) {
        super(...args);
        this.createModel('PlayerTime', { seconds: { type: Sequelize.DataTypes.INTEGER } });
        this.models[userModel].hasMany(this.models.PlayerTime, {
          sourceKey: 'steamID',
          foreignKey: { name: 'player' }
        });
      }

      async prepareToMount() {
        await super.prepareToMount();
        await this.models.PlayerTime.sync();
      }
    };

  async function createOldTables() {
    for (const sql of [
      'CREATE TABLE `DBLog_Servers` (`id` INTEGER PRIMARY KEY AUTOINCREMENT, `name` VARCHAR(255))',
      'CREATE TABLE `DBLog_SteamUsers` (`steamID` VARCHAR(255) PRIMARY KEY, `lastName` VARCHAR(255))',
      combatTable('DBLog_Wounds', ['attacker', 'victim']),
      combatTable('DBLog_Deaths', ['attacker', 'victim']),
      combatTable('DBLog_Revives', ['attacker', 'victim', 'reviver']),
      "INSERT INTO `DBLog_Servers` VALUES (1, 'Test server')",
      `INSERT INTO \`DBLog_SteamUsers\` VALUES ('${STEAM_1}', 'OldName'), ('${STEAM_3}', 'TestPlayerThree')`,
      `INSERT INTO \`DBLog_Wounds\` (\`server\`, \`attacker\`, \`victim\`) VALUES (1, '${STEAM_1}', '${STEAM_3}')`
    ])
      await database.query(sql);
  }
  beforeEach(createOldTables);

  const steamIDs = async (plugin) =>
    (await plugin.models.Player.findAll({ order: ['steamID'] })).map((player) => player.steamID);
  const wounds = async (plugin) =>
    (await plugin.models.Wound.findAll({ order: ['id'] })).map((row) => [row.attacker, row.victim]);

  test('copies the users, keeps the rows and saves events of new players', async () => {
    const plugin = await startPlugin();
    assert.deepEqual(await steamIDs(plugin), [STEAM_1, STEAM_3]);
    await send('PLAYER_WOUNDED');
    await send('PLAYER_DIED');
    await send('PLAYER_REVIVED');
    assert.deepEqual(await wounds(plugin), [
      [STEAM_1, STEAM_3],
      [STEAM_1, STEAM_2]
    ]);
    assert.equal(await plugin.models.Death.count(), 1);
    assert.equal(await plugin.models.Revive.count(), 1);
    assert.equal(await plugin.models.SteamUser.count(), 2);
    assert.equal((await database.query('PRAGMA integrity_check'))[0][0].integrity_check, 'ok');
    assert.equal((await database.query('PRAGMA writable_schema'))[0][0].writable_schema, 0);
  });

  test('keeps a player that is already in Players', async () => {
    const plugin = new DBLog(server, { database: 'sqlite' }, { sqlite: database });
    await plugin.prepareToMount();
    await plugin.models.Player.create({ steamID: STEAM_1, eosID: EOS_1, lastName: 'NewName' });
    await plugin.mount();
    assert.deepEqual(await steamIDs(plugin), [STEAM_1, STEAM_3]);
    const player = await plugin.models.Player.findOne({ where: { steamID: STEAM_1 } });
    assert.equal(player.lastName, 'NewName');
    assert.equal(player.eosID, EOS_1);
  });

  test('changes nothing at the next start', async () => {
    await (await startPlugin()).unmount();
    const plugin = await startPlugin();
    assert.deepEqual(await steamIDs(plugin), [STEAM_1, STEAM_3]);
    assert.deepEqual(await wounds(plugin), [[STEAM_1, STEAM_3]]);
  });

  test('removes the foreign keys of the tables of custom plugins', async () => {
    await (await startPlugin(createCustomDBLog('SteamUser'))).unmount();
    const plugin = await startPlugin(createCustomDBLog('Player'));
    await send('PLAYER_CONNECTED', { player: player2, ip: IP_1 });
    await plugin.models.PlayerTime.create({ player: STEAM_2, seconds: 60 });
    assert.equal(await plugin.models.PlayerTime.count(), 1);
  });

  test('custom plugins that still use SteamUsers can save rows', async () => {
    for (const [index, steamID] of ['new1', 'new2', 'new3'].entries()) {
      const plugin = await startPlugin(createCustomDBLog('SteamUser'));
      await plugin.models.SteamUser.upsert({ steamID });
      await plugin.models.PlayerTime.create({ player: steamID, seconds: 60 });
      assert.equal(await plugin.models.PlayerTime.count(), index + 1);
      await plugin.unmount();
    }
  });

  test('versions that know only SteamUsers can save events of new players afterwards', async () => {
    const plugin = await startPlugin();
    await plugin.models.SteamUser.create({ steamID: STEAM_2 });
    await database.query(
      `INSERT INTO \`DBLog_Wounds\` (\`server\`, \`victim\`) VALUES (1, '${STEAM_2}')`
    );
    assert.equal(await plugin.models.Wound.count(), 2);
  });

  test('does not copy a player again who was deleted after the migration', async () => {
    let plugin = await startPlugin();
    await plugin.models.Player.destroy({ where: { steamID: STEAM_1 } });
    await plugin.unmount();
    plugin = await startPlugin();
    assert.deepEqual(await steamIDs(plugin), [STEAM_3]);
  });

  // Runs a function with two connections to the same old database file.
  async function withDatabaseFile(callback) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'squadjs-test-'));
    // One attempt per query, because each waits a second for a lock.
    const options = { storage: path.join(directory, 'db.sqlite'), retry: { max: 1 } };
    await database.close();
    database = createDatabase(options);
    const other = createDatabase(options);
    try {
      await createOldTables();
      const plugin = new DBLog(server, { database: 'sqlite' }, { sqlite: database });
      await plugin.prepareToMount();
      await plugin.models.Player.create({ steamID: STEAM_2 });
      await callback(plugin, other);
    } finally {
      await other.close();
      await database.close();
      fs.rmSync(directory, { recursive: true, force: true });
      database = createDatabase(); // for afterEach
    }
  }

  test('other connections use the new foreign keys', () =>
    withDatabaseFile(async (plugin, other) => {
      await other.query('SELECT * FROM `DBLog_Wounds`'); // reads the table definitions
      await plugin.dropAllForeignKeys();
      await other.query(
        `INSERT INTO \`DBLog_Wounds\` (\`server\`, \`victim\`) VALUES (1, '${STEAM_2}')`
      );
    }));

  test('leaves no lock when another program reads the SQLite file', (t) =>
    withDatabaseFile(async (plugin, other) => {
      t.mock.method(console, 'warn', () => {}); // Sequelize reports the failed transaction
      const transaction = await other.transaction({ type: 'DEFERRED' });
      await other.query('SELECT * FROM `DBLog_Wounds`', { transaction });
      await assert.rejects(plugin.dropAllForeignKeys(), /SQLITE_BUSY/);
      await transaction.rollback();
      await plugin.models.Server.upsert({ id: 1, name: 'NewName' });
      assert.equal(await plugin.dropAllForeignKeys(), 7);
    }));

  // Runs the migration of a plugin that was changed for it, and returns the messages it logged.
  async function migrate(t, change, Plugin = DBLog) {
    const plugin = new Plugin(server, { database: 'sqlite' }, { sqlite: database });
    await plugin.prepareToMount();
    const verbose = t.mock.method(plugin, 'verbose', () => {});
    await change(plugin);
    await plugin.migrateSteamUsersIntoPlayers();
    return { plugin, messages: verbose.mock.calls.map((call) => call.arguments[1]) };
  }

  // Replaces a method of the Player model.
  const migrateWith = (t, method, implementation) =>
    migrate(t, ({ models: { Player } }) => {
      const original = Player[method].bind(Player);
      t.mock.method(Player, method, (...args) => implementation(original, ...args));
    });

  test('reports users that the database did not copy', async (t) => {
    // MySQL and MariaDB ignore more errors than duplicates.
    const { messages } = await migrateWith(t, 'bulkCreate', (bulkCreate, users, options) =>
      bulkCreate(users.slice(1), options)
    );
    assert.equal(messages.length, 1);
    assert.match(messages[0], /^Unable to migrate .*1 users could not be copied/);
  });

  // Together with the 2 users of the old tables, these fill two batches of 1000 and a part of a third.
  const createManyUsers = () =>
    database.query(
      'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2500) ' +
        "INSERT INTO `DBLog_SteamUsers` SELECT 'user' || i, 'Name' || i FROM n"
    );
  async function assertAllCopied(plugin) {
    const [missing] = await database.query(
      'SELECT u.steamID FROM `DBLog_SteamUsers` u LEFT JOIN `DBLog_Players` p ' +
        'ON p.steamID = u.steamID AND p.lastName = u.lastName WHERE p.id IS NULL'
    );
    assert.deepEqual(missing, []);
    assert.equal(await plugin.models.Player.count(), 2502);
  }

  test('copies the users of every batch', async (t) => {
    await createManyUsers();
    let batches = 0;
    const { plugin, messages } = await migrateWith(t, 'bulkCreate', (bulkCreate, ...args) => {
      batches++;
      return bulkCreate(...args);
    });
    assert.equal(batches, 3);
    assert.match(messages.at(-1), /successful: copied 2502 users/);
    await assertAllCopied(plugin);
  });

  test('copies the other batches at the next start when it stops after the first one', async (t) => {
    await createManyUsers();
    let batches = 0;
    const first = await migrateWith(t, 'bulkCreate', (bulkCreate, ...args) => {
      if (++batches === 2) throw new Error('server has gone away');
      return bulkCreate(...args);
    });
    assert.match(first.messages.at(-1), /^Unable to migrate .*server has gone away/);
    assert.equal(await first.plugin.models.Player.count(), 1000);

    const { plugin, messages } = await migrate(t, () => {});
    assert.match(messages.at(-1), /successful: copied 1502 users/);
    await assertAllCopied(plugin);
  });

  test('leaves out a user without a Steam ID', async (t) => {
    // SQLite allows NULL in this primary key.
    await database.query("INSERT INTO `DBLog_SteamUsers` VALUES (NULL, 'NoSteamID')");
    const { plugin, messages } = await migrate(t, () => {});
    assert.deepEqual(messages, [
      'Migration from SteamUsers to Players successful: copied 2 users and removed 7 foreign keys.'
    ]);
    assert.deepEqual(await steamIDs(plugin), [STEAM_1, STEAM_3]);
  });

  for (const code of ['ER_TABLEACCESS_DENIED_ERROR', '42501'])
    test(`removes the foreign keys without the right to create a table (${code})`, async (t) => {
      const denyCreate = ({ models }) =>
        t.mock.method(models.SteamUserMigration, 'sync', async () => {
          throw databaseError(code);
        });
      // Without that table nobody is copied: players who were deleted later would come back at every start.
      let { plugin, messages } = await migrate(t, denyCreate);
      assert.equal(messages.length, 1);
      assert.match(messages[0], /^Unable to migrate .*players can be missing in Players/);
      assert.ok(messages[0].includes(`failed with ${code}`));
      assert.deepEqual(await steamIDs(plugin), []);
      assert.equal(await plugin.dropAllForeignKeys(), 0);

      // Nothing to report when an older version has copied the users.
      await plugin.models.Player.bulkCreate([{ steamID: STEAM_1 }, { steamID: STEAM_3 }]);
      ({ messages } = await migrate(t, denyCreate));
      assert.deepEqual(messages, [
        'Skipping migration from SteamUsers to Players: there is nothing to migrate.'
      ]);
    });

  // The table of a custom plugin with the foreign key at the end, not at the column.
  const createPlayerTimes = async (foreignKey) => {
    const sql =
      'CREATE TABLE `DBLog_PlayerTimes` (`id` INTEGER PRIMARY KEY, `seconds` INTEGER, ' +
      `\`player\` VARCHAR(255), ${foreignKey})`;
    await database.query(sql);
    return sql;
  };
  for (const foreignKey of [
    'CONSTRAINT `player_fk` FOREIGN KEY (`player`) REFERENCES `DBLog_SteamUsers` (`steamID`) ON DELETE CASCADE',
    'FOREIGN KEY("player") REFERENCES "DBLog_SteamUsers"("steamID")'
  ])
    test(`removes the ${foreignKey}`, async () => {
      await createPlayerTimes(foreignKey);
      const plugin = await startPlugin(createCustomDBLog('Player'));
      await plugin.models.PlayerTime.create({ player: STEAM_2, seconds: 60 });
      assert.equal(await plugin.models.PlayerTime.count(), 1);
    });

  test('copies the users when a foreign key has an unknown format', async (t) => {
    const table = await createPlayerTimes(
      'FOREIGN KEY ([player]) REFERENCES [DBLog_SteamUsers] ([steamID])'
    );
    const { plugin, messages } = await migrate(t, () => {}, createCustomDBLog('SteamUser'));
    assert.equal(messages.length, 1);
    assert.match(
      messages[0],
      /^Unable to migrate .*the foreign keys of DBLog_PlayerTimes have an unknown format/
    );
    assert.deepEqual(await steamIDs(plugin), [STEAM_1, STEAM_3]);
    const [[{ sql }]] = await database.query(
      "SELECT sql FROM sqlite_master WHERE name = 'DBLog_PlayerTimes'"
    );
    assert.equal(sql, table);
    assert.equal((await database.query('PRAGMA writable_schema'))[0][0].writable_schema, 0);
  });

  test('finds the foreign keys when the server has all table names in lower case', async (t) => {
    // lower_case_table_names on MySQL and MariaDB, the default on Windows.
    const plugin = await startPlugin();
    const key = { constraintName: 'key', referencedTableName: 'dblog_steamusers' };
    const queryInterface = database.getQueryInterface();
    t.mock.method(queryInterface, 'getForeignKeyReferencesForTable', async () => [
      key,
      { constraintName: 'other', referencedTableName: 'dblog_players' }
    ]);
    assert.deepEqual(await plugin.findSteamUserForeignKeys(plugin.models.Wound), [key]);
  });

  test('keeps a player who is saved while the users are copied', async (t) => {
    const { plugin, messages } = await migrateWith(t, 'bulkCreate', async (bulkCreate, ...args) => {
      await database.models.DBLog_Player.create({ steamID: STEAM_1, lastName: 'NewName' });
      return bulkCreate(...args);
    });
    assert.match(messages.at(-1), /^Migration .* successful/);
    assert.deepEqual(await steamIDs(plugin), [STEAM_1, STEAM_3]);
    const player = await plugin.models.Player.findOne({ where: { steamID: STEAM_1 } });
    assert.equal(player.lastName, 'NewName');
  });

  test('copies the users again after a deadlock with another instance', async (t) => {
    let attempts = 0;
    const { plugin, messages } = await migrateWith(t, 'bulkCreate', (bulkCreate, ...args) => {
      if (++attempts === 1) throw databaseError('ER_LOCK_DEADLOCK');
      return bulkCreate(...args);
    });
    assert.equal(attempts, 2);
    assert.deepEqual(await steamIDs(plugin), [STEAM_1, STEAM_3]);
    assert.match(messages.at(-1), /successful: copied 2 users/);
  });

  test('does not report success when it fails, and continues at the next start', async (t) => {
    let plugin = new DBLog(server, { database: 'sqlite' }, { sqlite: database });
    await plugin.prepareToMount();
    const verbose = t.mock.method(plugin, 'verbose', () => {});
    t.mock.method(plugin.models.Player, 'bulkCreate', async () => {
      throw new Error('server has gone away');
    });
    await plugin.mount();
    const messages = verbose.mock.calls.map((call) => call.arguments[1]);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /^Unable to migrate .*server has gone away/);
    await plugin.unmount();

    plugin = await startPlugin();
    assert.deepEqual(await steamIDs(plugin), [STEAM_1, STEAM_3]);
    assert.deepEqual(await wounds(plugin), [[STEAM_1, STEAM_3]]);
  });

  test('refuses a dialect it does not support', async (t) => {
    const plugin = new DBLog(server, { database: 'sqlite' }, { sqlite: database });
    await plugin.prepareToMount();
    const verbose = t.mock.method(plugin, 'verbose', () => {});
    t.mock.method(database, 'getDialect', () => 'mssql');
    await plugin.migrateSteamUsersIntoPlayers();
    assert.match(verbose.mock.calls[0].arguments[1], /not supported on mssql/);
    assert.deepEqual(await steamIDs(plugin), []);
  });
});

describe('foreign keys to SteamUsers on Postgres', () => {
  test('are looked up by table, not by name, and removed once', async (t) => {
    // Another schema can have tables and foreign keys with the same names. Sequelize finds those too.
    const plugin = await startPlugin();
    const queryInterface = database.getQueryInterface();
    const byName = t.mock.method(queryInterface, 'getForeignKeyReferencesForTable', async () => []);
    const remove = t.mock.method(queryInterface, 'removeConstraint', async () => {});
    t.mock.method(database, 'getDialect', () => 'postgres');
    t.mock.method(database, 'transaction', (run) => run({}));
    const lookups = [];
    t.mock.method(database, 'query', async (sql, { replacements }) => {
      if (!sql.includes('pg_constraint')) return [];
      assert.match(
        sql,
        /conrelid = to_regclass\(:table\) AND confrelid = to_regclass\(:steamUsers\)/
      );
      assert.match(replacements.steamUsers, /DBLog_SteamUsers/);
      lookups.push(replacements.table);
      return replacements.table.includes('DBLog_Wounds')
        ? [{ constraintName: 'DBLog_Wounds_attacker_fkey' }]
        : [];
    });
    assert.equal(await plugin.dropAllForeignKeys(), 1);
    assert.equal(lookups.length, Object.keys(plugin.models).length);
    assert.equal(byName.mock.callCount(), 0);
    assert.deepEqual(
      remove.mock.calls.map((call) => call.arguments.slice(0, 2)),
      [['DBLog_Wounds', 'DBLog_Wounds_attacker_fkey']]
    );
  });
});

describe('schema option of Sequelize', () => {
  beforeEach(async () => {
    await database.close();
    database = createDatabase({ define: { schema: 'squad' } });
  });

  test('a new database has nothing to migrate and saves events', async (t) => {
    const verbose = t.mock.method(DBLog.prototype, 'verbose', () => {});
    const plugin = await startPlugin();
    await send('PLAYER_WOUNDED');
    assert.equal(await plugin.models.Wound.count(), 1);
    assert.equal(verbose.mock.callCount(), 0);
  });

  test('the migration runs on Postgres', async (t) => {
    const plugin = await startPlugin();
    const verbose = t.mock.method(plugin, 'verbose', () => {});
    t.mock.method(database, 'getDialect', () => 'postgres');
    const query = database.query.bind(database);
    t.mock.method(database, 'query', async (sql, options) =>
      sql.includes('pg_constraint') ? [] : query(sql, options)
    );
    await plugin.migrateSteamUsersIntoPlayers();
    assert.match(verbose.mock.calls[0].arguments[1], /^Skipping migration .*nothing to migrate/);
  });

  test('refuses the migration on a dialect without real schemas', async (t) => {
    const plugin = await startPlugin();
    await plugin.models.SteamUser.create({ steamID: STEAM_1 });
    const verbose = t.mock.method(plugin, 'verbose', () => {});
    await plugin.migrateSteamUsersIntoPlayers();
    assert.match(verbose.mock.calls[0].arguments[1], /not supported on sqlite with a schema/);
  });
});

describe('EOS ID columns and indexes of an existing database', () => {
  const columns = {
    Wound: ['victimEosID', 'attackerEosID'],
    Death: ['victimEosID', 'attackerEosID'],
    Revive: ['victimEosID', 'attackerEosID', 'reviverEosID']
  };

  // Makes the tables like the ones of versions without these columns.
  async function removeColumns(plugin) {
    const queryInterface = database.getQueryInterface();
    for (const [name, names] of Object.entries(columns)) {
      const table = plugin.models[name].getTableName();
      for (const index of await queryInterface.showIndex(table))
        if (index.fields.some((field) => names.includes(field.attribute)))
          await database.query(`DROP INDEX \`${index.name}\``);
      for (const column of names)
        await database.query(
          `ALTER TABLE ${queryInterface.queryGenerator.quoteTable(table)} DROP COLUMN \`${column}\``
        );
    }
  }

  // The indexes that the models have. Versions up to v4.2.0 did not add them.
  async function findIndexes() {
    const queryInterface = database.getQueryInterface();
    const indexes = [];
    for (const table of ['DBLog_Players', 'DBLog_Wounds', 'DBLog_Deaths', 'DBLog_Revives'])
      for (const { name, unique } of await queryInterface.showIndex(table))
        if (!unique) indexes.push(name);
    return indexes.sort();
  }
  async function removeIndexes() {
    for (const index of await findIndexes()) await database.query(`DROP INDEX \`${index}\``);
  }

  for (const [label, options] of [
    ['', {}],
    [' with the schema option of Sequelize', { define: { schema: 'squad' } }]
  ])
    test(`are added${label}, and the rows stay`, async () => {
      await database.close();
      database = createDatabase(options);
      let plugin = await startPlugin();
      await send('PLAYER_WOUNDED');
      await plugin.unmount();
      await removeColumns(plugin);

      plugin = await startPlugin();
      await send('PLAYER_WOUNDED');
      const wounds = await plugin.models.Wound.findAll({ order: ['id'] });
      assert.deepEqual(
        wounds.map((wound) => [wound.victim, wound.victimEosID]),
        [
          [STEAM_2, null],
          [STEAM_2, EOS_2]
        ]
      );
      for (const [name, names] of Object.entries(columns)) {
        const table = plugin.models[name].getTableName();
        const indexed = (await database.getQueryInterface().showIndex(table)).flatMap((index) =>
          index.fields.map((field) => field.attribute)
        );
        for (const column of names) assert.equal(indexed.filter((i) => i === column).length, 1);
      }
    });

  test('are added with a lock timeout', async (t) => {
    const oldPlugin = await startPlugin();
    await oldPlugin.unmount();
    const indexes = await findIndexes();
    await removeColumns(oldPlugin);
    await removeIndexes();

    let hasTimeout = false;
    const { runWithLockTimeout } = DBLog.prototype;
    t.mock.method(DBLog.prototype, 'runWithLockTimeout', async function (step) {
      hasTimeout = true;
      await runWithLockTimeout.call(this, step);
      hasTimeout = false;
    });
    const queryInterface = database.getQueryInterface();
    for (const method of ['addColumn', 'addIndex']) {
      const original = queryInterface[method].bind(queryInterface);
      t.mock.method(queryInterface, method, async (...args) => {
        assert.ok(hasTimeout);
        return original(...args);
      });
    }
    await startPlugin();
    assert.deepEqual(await findIndexes(), indexes);
  });

  test('are not added for a column that differs only in upper and lower case', async () => {
    let plugin = await startPlugin();
    await plugin.unmount();
    await removeColumns(plugin);
    await database.query('ALTER TABLE `DBLog_Wounds` ADD COLUMN `victimEOSID` VARCHAR(255)');
    for (const starts of [1, 2]) {
      plugin = await startPlugin();
      await send('PLAYER_WOUNDED');
      await plugin.unmount();
      const [rows] = await database.query('SELECT `victimEOSID` FROM `DBLog_Wounds`');
      assert.deepEqual(rows, Array(starts).fill({ victimEOSID: EOS_2 }));
    }
  });

  for (const [name, queries] of [
    ['an expression', ['CREATE INDEX `custom` ON `DBLog_Wounds` (substr(`time`, 1, 10))']],
    [
      'a generated column',
      [
        'ALTER TABLE `DBLog_Wounds` ADD COLUMN `day` TEXT GENERATED ALWAYS AS (substr(`time`, 1, 10))',
        'CREATE INDEX `custom` ON `DBLog_Wounds` (`day`)'
      ]
    ]
  ])
    test(`are added to a table with an index on ${name}`, async () => {
      let plugin = await startPlugin();
      await plugin.unmount();
      await removeColumns(plugin);
      for (const sql of queries) await database.query(sql);
      for (const starts of [1, 2]) {
        plugin = await startPlugin();
        await send('PLAYER_WOUNDED');
        await plugin.unmount();
        assert.equal(await plugin.models.Wound.count({ where: { victimEosID: EOS_2 } }), starts);
      }
    });

  test('are added on Postgres in the schema where a query finds the table', async (t) => {
    // The tables of a role with its own schema are not in "public", where Sequelize looks for them.
    const plugin = await startPlugin();
    const queryInterface = database.getQueryInterface();
    const table = { tableName: 'DBLog_Wounds', schema: 'squadjs' };
    const calls = [];
    const mock = (method, result) =>
      t.mock.method(queryInterface, method, async (name, column) => {
        calls.push([method, name, ...(method === 'addColumn' ? [column] : [])]);
        return result;
      });
    mock('showIndex', []);
    mock('addColumn');
    mock('addIndex');
    t.mock.method(database, 'getDialect', () => 'postgres');
    t.mock.method(database, 'transaction', (run) => run({}));
    t.mock.method(plugin, 'findColumns', async (name) => {
      calls.push(['findColumns', name]);
      // On Postgres this is another column.
      return ['id', 'victimEOSID'];
    });
    t.mock.method(database, 'query', async (sql, { replacements }) =>
      replacements?.table.includes('DBLog_Wounds') ? [table] : []
    );
    const messages = [];
    plugin.verbose = (level, message) => messages.push(message);
    await plugin.addColumnsAndIndexes();
    assert.deepEqual(calls, [
      ['findColumns', table],
      ['showIndex', table],
      ['addColumn', table, 'victimEosID'],
      ['addColumn', table, 'attackerEosID'],
      ['addIndex', table],
      ['addIndex', table],
      ['addIndex', table],
      ['addIndex', table]
    ]);
    assert.equal(messages.at(-1), 'Added columns and indexes to DBLog_Wounds.');
  });

  // The table of another role in "public". Sequelize sees no columns of a table that the role has no rights on.
  function mockPublicTable(t, isHidden) {
    const table = { tableName: 'DBLog_Wounds', schema: 'public' };
    t.mock.method(database, 'getDialect', () => 'postgres');
    t.mock.method(database.getQueryInterface(), 'showIndex', async () =>
      assert.fail('no table should be found')
    );
    t.mock.method(database, 'query', async (sql, { replacements }) =>
      isHidden(sql, replacements) ? [] : [table]
    );
    return table;
  }

  test('are not added on Postgres to a table that sync() does not use', async (t) => {
    // The role has its own schema, which is still empty. Without rights on the table in "public", sync() creates one
    // in the own schema.
    const plugin = await startPlugin();
    const tableExists = t.mock.method(
      database.getQueryInterface(),
      'tableExists',
      async () => false
    );
    const table = mockPublicTable(
      t,
      (sql, { exists }) => sql.includes('(:exists OR n.nspname = current_schema())') && !exists
    );
    await plugin.addColumnsAndIndexes();

    // With rights on the table, sync() uses it.
    tableExists.mock.mockImplementation(async () => true);
    assert.deepEqual(await plugin.findTable(plugin.models.Wound), table);
  });

  test('are not added on Postgres to a table that the role may not read', async (t) => {
    const plugin = await startPlugin();
    mockPublicTable(t, (sql) => sql.includes("has_any_column_privilege(c.oid, 'SELECT')"));
    await plugin.addColumnsAndIndexes();
  });

  for (const [name, call] of [
    ['looks for the table', 1],
    ['looks for missing columns', 2]
  ])
    test(`are complete when another instance adds them on SQLite while this one ${name}`, async (t) => {
      let plugin = await startPlugin();
      await plugin.unmount();
      await removeColumns(plugin);

      const queryInterface = database.getQueryInterface();
      const query = database.query.bind(database);
      let calls = 0;
      t.mock.method(database, 'query', async (sql, options) => {
        const result = await query(sql, options);
        // Sequelize has read the columns, and reads the indexes next.
        if (/PRAGMA TABLE_INFO.*DBLog_Wounds/.test(sql) && ++calls === call) {
          for (const column of columns.Wound)
            await queryInterface.addColumn('DBLog_Wounds', column, Sequelize.DataTypes.STRING);
          for (const column of columns.Wound)
            await queryInterface.addIndex('DBLog_Wounds', [column]);
        }
        return result;
      });
      plugin = await startPlugin();
      assert.ok(calls > call);
      await send('PLAYER_WOUNDED');
      assert.equal((await plugin.models.Wound.findOne()).victimEosID, EOS_2);
    });

  test('are not added to a missing table, which is an error on MySQL and MariaDB', async (t) => {
    const plugin = await startPlugin();
    t.mock.method(database, 'query', async () => {
      throw databaseError('ER_NO_SUCH_TABLE');
    });
    await plugin.addColumnsAndIndexes();
  });

  test('stop the start when the table can not be read', async (t) => {
    const plugin = await startPlugin();
    const query = t.mock.method(database, 'query', async () => {
      throw new Error('server has gone away');
    });
    await assert.rejects(plugin.addColumnsAndIndexes(), /server has gone away/);
    assert.equal(query.mock.callCount(), 1);
  });

  test('stop the start when another query locks the table', async (t) => {
    const plugin = await startPlugin();
    await removeColumns(plugin);
    t.mock.method(database.getQueryInterface(), 'addColumn', async () => {
      throw databaseError('ER_LOCK_WAIT_TIMEOUT');
    });
    await assert.rejects(plugin.addColumnsAndIndexes(), /failed with ER_LOCK_WAIT_TIMEOUT/);
  });

  describe('when the database user may not change the tables', () => {
    // Starts the plugin on tables like the ones of v4.2.0, which have neither the columns nor the indexes that sync()
    // adds. Returns it with the messages it logged.
    async function startWithout(t, methods, code) {
      const queryInterface = database.getQueryInterface();
      const oldPlugin = await startPlugin();
      await oldPlugin.unmount();
      await removeColumns(oldPlugin);
      await removeIndexes();

      const messages = [];
      t.mock.method(DBLog.prototype, 'verbose', (level, message) => messages.push(message));
      for (const method of methods)
        t.mock.method(queryInterface, method, async () => {
          throw databaseError(code);
        });
      const plugin = await startPlugin();
      return { plugin, messages };
    }

    async function saveEvents({ Player, Wound, Death, Revive }) {
      for (const event of Object.keys(events)) await send(event);
      assert.equal(await Player.count(), 2);
      for (const model of [Wound, Death, Revive]) assert.equal(await model.count(), 1);
    }

    for (const code of ['ER_TABLEACCESS_DENIED_ERROR', '42501'])
      test(`rows are saved without them after ${code}`, async (t) => {
        const { plugin, messages } = await startWithout(t, ['addColumn', 'addIndex'], code);
        for (const table of ['DBLog_Wounds', 'DBLog_Deaths', 'DBLog_Revives'])
          assert.ok(
            messages.includes(
              `Unable to add EOS ID columns to ${table}: failed with ${code}. No EOS IDs are saved in this table.`
            )
          );
        await saveEvents(plugin.models);
        assert.equal((await plugin.models.Wound.findOne()).victimEosID, undefined);
      });

    test('rows are saved with them when only the indexes can not be added', async (t) => {
      const { plugin, messages } = await startWithout(t, ['addIndex'], '42501');
      for (const table of ['DBLog_Players', 'DBLog_Wounds', 'DBLog_Deaths', 'DBLog_Revives'])
        assert.ok(
          messages.includes(
            `Unable to add indexes to ${table}: failed with 42501. Continuing without them.`
          )
        );
      assert.ok(!messages.some((message) => message.includes('No EOS IDs')));
      await saveEvents(plugin.models);
      assert.equal((await plugin.models.Wound.findOne()).victimEosID, EOS_2);
    });

    test('a missing table stops the start', async (t) => {
      await (await startPlugin()).unmount();
      await database.query('DROP TABLE `DBLog_Revives`');
      const query = database.query.bind(database);
      t.mock.method(database, 'query', async (sql, options) => {
        if (sql.includes('CREATE TABLE')) throw databaseError('42501', sql);
        return query(sql, options);
      });
      await assert.rejects(startPlugin(), /failed with 42501/);
    });

    test('another error stops the start', async (t) => {
      await (await startPlugin()).unmount();
      await database.query('DROP INDEX `d_b_log__players_eos_i_d`');
      t.mock.method(database.getQueryInterface(), 'addIndex', async () => {
        throw databaseError('ER_LOCK_WAIT_TIMEOUT');
      });
      await assert.rejects(startPlugin(), /failed with ER_LOCK_WAIT_TIMEOUT/);
    });
  });
});

describe('migration steps', () => {
  let plugin;
  beforeEach(async () => {
    plugin = await startPlugin();
  });

  for (const code of ['ER_LOCK_WAIT_TIMEOUT', 'ER_LOCK_DEADLOCK', '55P03', '40P01'])
    test(`a step runs again after ${code}`, async (t) => {
      const step = t.mock.fn(async () => {
        if (step.mock.callCount() === 0) throw databaseError(code);
      });
      await plugin.runMigrationStep('table', step, async () => false);
      assert.equal(step.mock.callCount(), 2);
    });

  test('a step gives up after 6 lock errors', async (t) => {
    const step = t.mock.fn(async () => {
      throw databaseError('ER_LOCK_WAIT_TIMEOUT');
    });
    await assert.rejects(plugin.runMigrationStep('table', step, async () => false));
    assert.equal(step.mock.callCount(), 6);
  });

  test('a step does not run again after another error', async (t) => {
    const step = t.mock.fn(async () => {
      throw databaseError('ER_PARSE_ERROR');
    });
    await assert.rejects(plugin.runMigrationStep('table', step, async () => false));
    assert.equal(step.mock.callCount(), 1);
  });

  test('a step that another instance already did counts as done', async (t) => {
    const step = t.mock.fn(async () => {
      throw databaseError('ER_DUP_FIELDNAME');
    });
    await plugin.runMigrationStep('table', step, async () => true);
    assert.equal(step.mock.callCount(), 1);
  });

  for (const code of ['ER_DUP_KEYNAME', 'ER_TABLE_EXISTS_ERROR', '42P07', '42710', '23505'])
    test(`a table is synced again after ${code}`, async (t) => {
      const sync = t.mock.method(plugin.models.Wound, 'sync', async () => {
        if (sync.mock.callCount() === 0) throw databaseError(code);
      });
      await plugin.syncTable(plugin.models.Wound);
      assert.equal(sync.mock.callCount(), 2);
    });

  test('a table is not synced more than 10 times', async (t) => {
    const sync = t.mock.method(plugin.models.Wound, 'sync', async () => {
      throw databaseError('ER_DUP_KEYNAME');
    });
    await assert.rejects(plugin.syncTable(plugin.models.Wound), /failed with ER_DUP_KEYNAME/);
    assert.equal(sync.mock.callCount(), 10);
  });

  test('a table is not synced again after another error', async (t) => {
    const sync = t.mock.method(plugin.models.Wound, 'sync', async () => {
      throw databaseError('ER_PARSE_ERROR');
    });
    await assert.rejects(plugin.syncTable(plugin.models.Wound), /failed with ER_PARSE_ERROR/);
    assert.equal(sync.mock.callCount(), 1);
  });

  test('a new database gets every index when another instance is always faster', async (t) => {
    const queryInterface = database.getQueryInterface();
    await queryInterface.dropAllTables();
    const addIndex = queryInterface.addIndex.bind(queryInterface);
    t.mock.method(queryInterface, 'addIndex', async (...args) => {
      await addIndex(...args); // the other instance
      return addIndex(...args);
    });
    await startPlugin();
    const indexes = await queryInterface.showIndex('DBLog_Revives');
    assert.equal(indexes.length, 6);
  });

  // The queries that limit the wait for a lock, on a stubbed connection.
  for (const [dialect, expected] of [
    ['postgres', ["SET LOCAL lock_timeout = '5s'", 'step']],
    [
      'mysql',
      [
        'SELECT @@SESSION.lock_wait_timeout AS previous',
        'SET SESSION lock_wait_timeout = 5',
        'step',
        'SET SESSION lock_wait_timeout = 31536000'
      ]
    ]
  ])
    test(`a step on ${dialect} runs with a lock timeout`, async (t) => {
      const queries = [];
      const transaction = {};
      t.mock.method(database, 'getDialect', () => dialect);
      t.mock.method(database, 'transaction', (callback) => callback(transaction));
      t.mock.method(database, 'query', async (sql, options) => {
        assert.equal(options.transaction, transaction);
        queries.push(sql);
        return [{ previous: 31536000 }];
      });
      const error = new Error('step failed');
      await assert.rejects(
        plugin.runWithLockTimeout(async (options) => {
          assert.equal(options.transaction, transaction);
          queries.push('step');
          throw error;
        }),
        error
      );
      assert.deepEqual(queries, expected);
    });
});

describe('open match at startup', () => {
  const layer = { classname: 'Narva_AAS_v1', name: 'Narva AAS v1', map: { name: 'Narva' } };
  const otherLayer = { classname: 'Gorodok_RAAS_v1', name: 'Gorodok RAAS v1' };
  const later = new Date('2026-10-01T14:00:00Z');

  // Starts a match, then restarts the plugin while the server has the given layer.
  async function restart(matchLayer, currentLayer, matchStartTime) {
    const plugin = await startPlugin();
    await send('NEW_GAME', { ...newGame, layer: matchLayer });
    await plugin.unmount();
    Object.assign(server, { currentLayer, matchStartTime });
    return startPlugin();
  }

  test('continues when the server is still on the same layer', async () => {
    // The start time can be hours later for the same match, for example when the log has local times.
    const plugin = await restart(layer, layer, later);
    await send('TICK_RATE');
    assert.equal((await plugin.models.TickRate.findOne()).match, 1);
    assert.equal((await plugin.models.Match.findOne()).endTime, null);
  });

  test('ends when the server is on another layer', async () => {
    const plugin = await restart(layer, otherLayer, later);
    await send('TICK_RATE');
    assert.equal((await plugin.models.TickRate.findOne()).match, null);
    assert.deepEqual((await plugin.models.Match.findOne()).endTime, later);
  });

  test('ends only the open match of its own server', async () => {
    let plugin = await startPlugin();
    await plugin.models.Server.create({ id: 2, name: 'Other server' });
    await plugin.models.Match.bulkCreate([
      { server: 1, startTime: time, endTime: time, winner: 'USA' },
      { server: 2, startTime: time }
    ]);
    await plugin.unmount();
    plugin = await restart(layer, otherLayer, later);
    const matches = await plugin.models.Match.findAll({ order: ['id'] });
    assert.deepEqual(
      matches.map((match) => [match.server, match.endTime]),
      [
        [1, time],
        [2, null],
        [1, later]
      ]
    );
  });

  for (const [name, matchStartTime] of [
    ['unknown', undefined],
    ['not a valid date', new Date(NaN)],
    ['before the open match', new Date(0)]
  ])
    test(`ends now when the start time of the current match is ${name}`, async () => {
      const start = Date.now();
      const plugin = await restart(layer, otherLayer, matchStartTime);
      const { endTime } = await plugin.models.Match.findOne();
      assert.ok(endTime >= start && endTime <= Date.now());
    });

  for (const [name, matchLayer, currentLayer] of [
    ['the current layer is unknown', layer, null],
    ['the layer of the match is not in the layer list', null, otherLayer]
  ])
    test(`continues when ${name}`, async () => {
      const plugin = await restart(matchLayer, currentLayer, later);
      assert.equal(plugin.match.id, 1);
      assert.equal((await plugin.models.Match.findOne()).endTime, null);
    });
});
