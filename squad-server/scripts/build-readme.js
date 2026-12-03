import SquadServerFactory from '../factory.js';

console.log('Building readme...');
SquadServerFactory.buildReadmeFile()
  .then(() => {
    console.log('Done.');
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
