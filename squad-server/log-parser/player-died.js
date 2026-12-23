import { iterateIDs, capitalID } from 'core/id-parser';

export default {
  regex:
    /^\[([0-9.:-]+)]\[([ 0-9]*)]LogSquadTrace: \[DedicatedServer](?:ASQSoldier::)?Die\(\): Player:(.+) KillingDamage=(?:-)*([0-9.]+) from (?:([A-Za-z_0-9]+) \(Online IDs:([^)|]+)\| Contoller ID: ([\w\d]+)\) caused by ([A-Za-z_0-9-]+)_C)?/,
  onMatch: (args, logParser) => {
    const { session, wounds } = logParser.eventStore;
    const previous = session[args[3]];
    const wound = wounds[args[3]];
    // The wound is over, the next wound or death of this player starts without it.
    delete session[args[3]];
    delete wounds[args[3]];

    if (!args[6] || args[6].includes('INVALID')) return; // bail in case of bad IDs or no weapon.
    const data = {
      ...previous,
      raw: args[0],
      time: args[1],
      // Without a wound the player died at once.
      woundTime: wound ? wound.time : args[1],
      chainID: args[2],
      victimName: args[3],
      damage: parseFloat(args[4]),
      attackerPlayerController: args[5],
      weapon: args[8]
    };

    iterateIDs(args[6]).forEach((platform, id) => {
      data['attacker' + capitalID(platform)] = id;
    });

    logParser.emit('PLAYER_DIED', data);
  }
};
