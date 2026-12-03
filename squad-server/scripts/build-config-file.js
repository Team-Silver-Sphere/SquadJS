import SquadServerFactory from '../factory.js';

console.log('Building config...');
SquadServerFactory.buildConfigFile()
  .then(() => {
    console.log('Done.');
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
