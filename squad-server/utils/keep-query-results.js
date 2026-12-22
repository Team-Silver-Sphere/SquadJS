import sequelize from 'sequelize';

const { DataTypes } = sequelize;

// Sequelize gives the driver a "typeCast" function, which converts some types itself and leaves the others to
// the driver by calling next(). This replaces what the driver does then. With "typeCast": true in a config,
// there is no such function and the driver converts all values.
const replaceConversion = (typeCast, convert) =>
  typeof typeCast === 'function'
    ? (field, next) => typeCast(field, () => convert(field, next))
    : convert;

// JSON from a MariaDB server is text with a marker. mysql2 2 returned the text, version 3 parses it.
// MySQL servers have a type of their own for JSON, which both versions parse. Only version 3 returns whole
// numbers in it as text when they are too big to be exact, such as Steam IDs. Version 2 rounded them.
function readJSONAsText(field, next) {
  return field.extendedFormat === 'json' ? field.string() : next();
}

function connectToMySQL(driver, config) {
  const connection = driver.createConnection({
    ...config,
    // With false, all values are buffers.
    typeCast: config.typeCast !== false && replaceConversion(config.typeCast, readJSONAsText)
  });

  // mysql2 2 sent every number in a bind parameter as DOUBLE and buffers as text. Version 3 sends whole numbers
  // as integers if the server expects them. MySQL 8 then returns other results: COUNT(*) / $1 is '2.0000' instead
  // of 2, and subtracting $1 from an unsigned column fails below zero. JSON columns do not accept its buffers.
  const { DOUBLE, VAR_STRING } = driver.TypedParameter;
  const toParameter = (value) => {
    if (typeof value === 'number') return DOUBLE(value);
    return Buffer.isBuffer(value) ? VAR_STRING(value) : value;
  };

  // Queries with bind parameters return DATE columns as dates, all others as text (2026-12-31).
  // mysql2 3 uses the conversion of Sequelize for both, which would turn these dates into text, too.
  const execute = connection.execute.bind(connection);
  connection.execute = (query, values, ...callback) =>
    execute(
      { typeCast: readJSONAsText, ...(typeof query === 'string' ? { sql: query } : query) },
      Array.isArray(values) ? values.map(toParameter) : values,
      ...callback
    );
  return connection;
}

// Version 3 of the driver reads and writes dates in the time zone of this computer instead of the one of the
// connection, so they would be off by the difference. Sequelize itself only takes care of DATETIME columns
// and of the dates in its models.
async function connectToMariaDB(driver, config, { keepDefaultTimezone }) {
  const { DATE } = DataTypes.mariadb;
  const { bigNumberStrings, dateStrings, skipSetTimezone, supportBigInt, typeCast } = config;
  // The time zone from Sequelize, unless the config has one for the driver. Besides names, that can be "local"
  // or "auto", the time zone of the server, which only worked if it was UTC.
  const hostZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const timezone = { local: hostZone, auto: '+00:00' }[config.timezone] ?? config.timezone;

  const readValue = (field, next) => {
    if (!['DATETIME', 'TIMESTAMP', 'NEWDECIMAL'].includes(field.type)) return next();
    const value = field.string();
    if (value === null) return null;
    // Version 3 returns whole numbers as text when they are too big to be exact.
    if (field.type === 'NEWDECIMAL') return bigNumberStrings ? value : Number(value);
    if (dateStrings) return value;
    if (value.startsWith('0000-00-00')) return null;
    return DATE.parse({ string: () => value }, { timezone });
  };
  const writeDates = (value) => {
    if (Array.isArray(value)) return value.map(writeDates); // also lists, as for IN ($1)
    return value instanceof Date ? new DATE().stringify(value, { timezone }) : value;
  };

  const connection = await driver.createConnection({
    // The defaults of version 2, unless the config sets these options.
    bitOneIsBoolean: false, // BIT(1) columns are buffers, like other BIT columns
    charsetNumber: 224, // utf8mb4_unicode_ci instead of the default collation of the server
    // Both versions wait 1 second by default. Version 2 only for the connection, but version 3 for the whole
    // login, which takes longer if the server is slow or far away. The MySQL driver also waits 10 seconds.
    connectTimeout: 10000,
    ...config,
    typeCast: replaceConversion(typeCast, readValue),
    // Sequelize sets the time zone itself, unless "keepDefaultTimezone" is set. Version 3 would do it, too,
    // but does not connect with names such as Etc/GMT0 or those that the server does not know. Only version 2
    // knows "skipSetTimezone".
    timezone: keepDefaultTimezone && !skipSetTimezone && timezone !== hostZone ? timezone : 'local',
    // Integers are numbers, and text if they are too big to be exact, for which version 2 had an object. With
    // "bigNumberStrings" in a config, version 3 would return all of them as text. Only version 2 knows
    // "supportBigInt".
    bigNumberStrings: false,
    supportBigNumbers: !supportBigInt
  });
  const query = connection.query.bind(connection);
  connection.query = (sql, values) => query(sql, writeDates(values));
  return connection;
}

/**
 * Newer versions of the MySQL and MariaDB drivers send, return or store some values differently. Custom
 * plugins use the connector directly, so this keeps the results that they were written for.
 */
export default function keepQueryResults(connector) {
  const connect = { mysql: connectToMySQL, mariadb: connectToMariaDB }[connector.getDialect()];
  if (!connect) return;

  const { connectionManager, options } = connector;
  const driver = connectionManager.lib; // Sequelize only uses it to open connections.
  connectionManager.lib = Object.create(driver, {
    createConnection: { value: (config) => connect(driver, config, options) }
  });
}
