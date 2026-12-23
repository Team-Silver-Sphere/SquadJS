import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';

import SquadServerFactory from '../../squad-server/factory.js';
import FakeMySQLServer, { TYPE } from '../helpers/fake-mysql-server.js';
import { silenceLogger } from '../helpers/quiet-logger.js';

silenceLogger('SquadServerFactory', 'Sequelize');

// The connections use UTC, so results that depend on the time zone of this computer would be wrong.
process.env.TZ = 'America/New_York';

const MARIADB = '11.8.0-MariaDB';
const PASSWORD = 'pa$$ wörd';
const cleanups = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function startServer(options) {
  const server = new FakeMySQLServer(options);
  await server.listen();
  cleanups.push(() => server.close());
  return server;
}

async function connect(dialect, { port }, options) {
  const connector = await SquadServerFactory.createConnector(null, 'sequelize', dialect, {
    dialect,
    host: '127.0.0.1',
    port,
    username: 'squadjs',
    password: PASSWORD,
    database: 'squadjs',
    ...options
  });
  cleanups.push(() => connector.close());
  return connector;
}

const select = async (connector, sql, bind) => (await connector.query(sql, { bind }))[0];

describe('database connector for MySQL', () => {
  // mysql2 3.26 and newer refuse this unless the config allows it, so an update to them stops SquadJS from
  // reaching its database after the next restart of the database server.
  test('logs in without TLS after a MySQL 8 server was restarted', async () => {
    const connector = await connect('mysql', await startServer({ password: PASSWORD }));
    assert.deepEqual(await select(connector, 'SELECT 1+1 AS result'), [{ result: 2 }]);
  });

  test('returns JSON from a MariaDB server as text', async () => {
    const json = '{"kills": [1, "é"]}';
    const result = {
      columns: {
        stats: { type: TYPE.BLOB, format: 'json' },
        agg: { type: TYPE.VAR_STRING, format: 'json' },
        name: { type: TYPE.VAR_STRING }
      },
      rows: [[json, '[1,2]', 'é']]
    };
    const results = { 'SELECT * FROM p': result, 'SELECT * FROM p WHERE id = ?': result };
    const server = await startServer({ version: MARIADB, results });

    const expected = [{ stats: json, agg: '[1,2]', name: 'é' }];
    for (const dialectOptions of [{}, { typeCast: true }]) {
      const connector = await connect('mysql', server, { dialectOptions });
      assert.deepEqual(await select(connector, 'SELECT * FROM p'), expected);
      assert.deepEqual(await select(connector, 'SELECT * FROM p WHERE id = $1', [1]), expected);
    }
  });

  test('returns a DATE column as text, or as a date for a query with bind parameters', async () => {
    const result = { columns: { day: { type: TYPE.DATE } }, rows: [['2026-12-31']] };
    const results = { 'SELECT day FROM p': result, 'SELECT day FROM p WHERE id = ?': result };
    const connector = await connect('mysql', await startServer({ results }));

    assert.deepEqual(await select(connector, 'SELECT day FROM p'), [{ day: '2026-12-31' }]);
    assert.deepEqual(await select(connector, 'SELECT day FROM p WHERE id = $1', [1]), [
      { day: new Date('2026-12-31T00:00:00Z') }
    ]);
  });

  test('returns buffers with "typeCast": false', async () => {
    const result = { columns: { name: { type: TYPE.VAR_STRING } }, rows: [['é']] };
    const server = await startServer({ results: { 'SELECT name FROM p': result } });
    const connector = await connect('mysql', server, { dialectOptions: { typeCast: false } });
    assert.deepEqual(await select(connector, 'SELECT name FROM p'), [{ name: Buffer.from('é') }]);
  });

  // MySQL 8 returns other results for calculations with integers, for example the text 2.0000 instead of the
  // number 2, and does not store other buffers in JSON columns.
  test('sends numbers in bind parameters as DOUBLE and buffers as text', async () => {
    const server = await startServer({});
    const connector = await connect('mysql', server);
    await connector.query('SET @a = $1, @b = $2, @c = $3', { bind: [2, 2.5, Buffer.from('{}')] });
    assert.deepEqual(server.parameterTypes, [TYPE.DOUBLE, TYPE.DOUBLE, TYPE.VAR_STRING]);
  });
});

describe('database connector for MariaDB', () => {
  const time = '2026-07-01 12:00:00.250';
  const utc = new Date('2026-07-01T12:00:00.250Z');

  test('reads TIMESTAMP columns in the time zone of the connection', async () => {
    const rows = [[time], [null], ['0000-00-00 00:00:00']];
    const results = {
      'SELECT at FROM p': { columns: { at: { type: TYPE.TIMESTAMP } }, rows },
      'SELECT day FROM p': { columns: { day: { type: TYPE.DATETIME } }, rows: [[time]] }
    };
    const server = await startServer({ version: MARIADB, results });

    for (const [options, at] of [
      [{}, utc],
      [{ timezone: '+05:00' }, new Date('2026-07-01T12:00:00.250+05:00')],
      // The settings of the driver itself.
      [{ dialectOptions: { typeCast: true } }, utc],
      [{ dialectOptions: { timezone: 'Etc/GMT0' } }, utc],
      [{ dialectOptions: { timezone: 'Asia/Kolkata' } }, new Date('2026-07-01T12:00:00.250+05:30')],
      [{ dialectOptions: { timezone: 'local' } }, new Date('2026-07-01T12:00:00.250-04:00')]
    ]) {
      const connector = await connect('mariadb', server, options);
      assert.deepEqual(
        await select(connector, 'SELECT at FROM p'),
        [{ at }, { at: null }, { at: null }],
        JSON.stringify(options)
      );
    }
    const asText = await connect('mariadb', server, { dialectOptions: { dateStrings: true } });
    assert.deepEqual((await select(asText, 'SELECT at FROM p'))[0], { at: time });

    // Sequelize converts DATETIME columns itself, unless the driver has to convert all values.
    for (const dialectOptions of [{}, { typeCast: true }]) {
      const connector = await connect('mariadb', server, { dialectOptions });
      assert.deepEqual(await select(connector, 'SELECT day FROM p'), [{ day: utc }]);
    }
  });

  test('sends dates in the time zone of the connection', async () => {
    const server = await startServer({ version: MARIADB });
    const connector = await connect('mariadb', server);
    await connector.query('SET @a = $1, @b = $2, @c = $3, @d = $4 IN ($5)', {
      bind: [utc, 5, null, utc, [utc, 6]]
    });
    assert.equal(
      server.statements.at(-1),
      `SET @a = '${time}', @b = 5, @c = NULL, @d = '${time}' IN ('${time}',6)`
    );

    const other = await connect('mariadb', server, { timezone: '+05:00' });
    await other.query('SET @a = $1', { bind: [utc] });
    assert.equal(server.statements.at(-1), "SET @a = '2026-07-01 17:00:00.250'");
  });

  // The driver waits only one second by default, and since version 3 for the whole login.
  test('waits for a slow login', async () => {
    const server = await startServer({ version: MARIADB, delay: 1200 });
    // With a version, Sequelize does not open another connection to ask for it.
    const connector = await connect('mariadb', server, { databaseVersion: '11.8.0' });
    assert.deepEqual(await select(connector, 'SELECT 1+1 AS result'), [{ result: 2 }]);
  });

  test('sets the time zone of the connection on the server', async () => {
    for (const keepDefaultTimezone of [false, true]) {
      const server = await startServer({ version: MARIADB });
      await connect('mariadb', server, { timezone: '+05:00', keepDefaultTimezone });
      assert.ok(server.statements.some((sql) => /^SET time_zone ?= ?'\+05:00'$/.test(sql)));
    }

    // It keeps its own if the config says so, or if it would be the one of this computer.
    for (const dialectOptions of [{ skipSetTimezone: true }, { timezone: 'local' }]) {
      const server = await startServer({ version: MARIADB });
      await connect('mariadb', server, { keepDefaultTimezone: true, dialectOptions });
      assert.ok(!server.statements.some((sql) => sql.includes('time_zone')));
    }
  });

  test('returns numbers as numbers, and integers that are too big for that as text', async () => {
    const [big, bigger] = ['76561198000000001', '76561198000000001.5'];
    const { LONGLONG, NEWDECIMAL } = TYPE;
    const types = { kills: LONGLONG, id: LONGLONG, ratio: NEWDECIMAL, sum: NEWDECIMAL };
    const columns = Object.fromEntries(
      Object.entries(types).map(([name, type]) => [name, { type }])
    );
    const results = { 'SELECT * FROM p': { columns, rows: [['12', big, '1.50', bigger]] } };
    const server = await startServer({ version: MARIADB, results });

    for (const [dialectOptions, row] of [
      [{}, { kills: 12, id: big, ratio: 1.5, sum: Number(bigger) }],
      [{ typeCast: true }, { kills: 12, id: big, ratio: 1.5, sum: Number(bigger) }],
      [{ bigNumberStrings: true }, { kills: 12, id: big, ratio: '1.50', sum: bigger }],
      [{ supportBigInt: true }, { kills: 12n, id: BigInt(big), ratio: 1.5, sum: Number(bigger) }]
    ]) {
      const connector = await connect('mariadb', server, { dialectOptions });
      const rows = await select(connector, 'SELECT * FROM p');
      assert.deepEqual(rows, [row], JSON.stringify(dialectOptions));
    }
  });

  test('returns BIT(1) columns as buffers and uses utf8mb4_unicode_ci', async () => {
    const flag = { columns: { on: { type: TYPE.BIT } }, rows: [[Buffer.from([1])], [null]] };
    const server = await startServer({ version: MARIADB, results: { 'SELECT on FROM p': flag } });
    const connector = await connect('mariadb', server);
    assert.deepEqual(await select(connector, 'SELECT on FROM p'), [
      { on: Buffer.from([1]) },
      { on: null }
    ]);
    assert.match(server.statements[0], /^SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci$/i);

    const dialectOptions = { bitOneIsBoolean: true, collation: 'UTF8MB4_BIN' };
    const configured = await connect('mariadb', server, { dialectOptions });
    assert.deepEqual(await select(configured, 'SELECT on FROM p'), [{ on: true }, { on: null }]);
    assert.ok(server.statements.some((sql) => /COLLATE utf8mb4_bin$/i.test(sql)));
  });
});
