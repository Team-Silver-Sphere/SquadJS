import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { iterateIDs, capitalID, lowerID, playerIdNames } from 'core/id-parser';

const collect = (str) => {
  const pairs = [];
  iterateIDs(str).forEach((platform, id) => pairs.push([platform, id]));
  return pairs;
};

describe('iterateIDs', () => {
  test('reads the IDs of an "Online IDs:" field', () => {
    assert.deepEqual(collect(' EOS: 0002aaaaaaaaaaaaaaaaaaaaaaaaaa01 steam: 76561190000000001'), [
      ['EOS', '0002aaaaaaaaaaaaaaaaaaaaaaaaaa01'],
      ['steam', '76561190000000001']
    ]);
  });

  test('allows extra whitespace around the colon and between pairs', () => {
    assert.deepEqual(collect('  platform1:id1 platform2: id2    platform3  :  id3   '), [
      ['platform1', 'id1'],
      ['platform2', 'id2'],
      ['platform3', 'id3']
    ]);
  });

  test('yields nothing for an empty string', () => {
    assert.deepEqual(collect(''), []);
  });

  test('works with for...of', () => {
    const keys = [];
    for (const { key } of iterateIDs('EOS: a steam: b')) keys.push(key);
    assert.deepEqual(keys, ['EOS', 'steam']);
  });
});

describe('ID name formatting', () => {
  test('capitalID', () => {
    assert.equal(capitalID('steam'), 'SteamID');
    assert.equal(capitalID('EOS'), 'EOSID');
  });

  test('lowerID', () => {
    assert.equal(lowerID('steam'), 'steamID');
    assert.equal(lowerID('EOS'), 'eosID');
  });

  test('lowerID of the log platforms gives the player ID names', () => {
    assert.deepEqual(['steam', 'EOS'].map(lowerID).sort(), [...playerIdNames].sort());
  });
});
