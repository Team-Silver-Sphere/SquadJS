import { iterateIDs, capitalID } from 'core/id-parser';

export default {
  regex:
    /^\[([0-9.:-]+)]\[([ 0-9]*)]LogSquadTrace: \[DedicatedServer](?:ASQSoldier::)?Die\(\): Player:(.+) KillingDamage=(?:-)*([0-9.]+) from ([A-z_0-9]+) \(Online IDs:([^)|]+)\| Contoller ID: ([\w\d]+)\) caused by ([A-z_0-9-]+)_C/,
  onMatch: (args, logParser) => {
    if (args[6].includes('INVALID')) return; // bail in case of bad IDs.
    const previous = logParser.eventStore.session[args[3]];
    const data = {
      ...previous,
      raw: args[0],
      time: args[1],
      // Only the wound line stores attackerPlayerController. Without one the player died at once.
      woundTime: previous?.attackerPlayerController ? previous.time : args[1],
      chainID: args[2],
      victimName: args[3],
      damage: parseFloat(args[4]),
      attackerPlayerController: args[5],
      weapon: args[8]
    };

    // The wound is over, the next wound or death of this player starts without it.
    delete logParser.eventStore.session[args[3]];
    iterateIDs(args[6]).forEach((platform, id) => {
      data['attacker' + capitalID(platform)] = id;
    });

    logParser.emit('PLAYER_DIED', data);
  }
};
