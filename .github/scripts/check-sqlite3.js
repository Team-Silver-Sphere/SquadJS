// Checks that the native SQLite driver was installed and works. Otherwise SquadJS would only
// fail when a server owner connects to a SQLite database.
// Usage: node .github/scripts/check-sqlite3.js
import Sequelize from 'sequelize';

async function main() {
  const database = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
  const [[row]] = await database.query('SELECT sqlite_version() AS version;');
  await database.close();

  console.log(`SQLite ${row.version} works on Node.js ${process.version}.`);
}

main();
