import { iterateIDs, capitalID } from 'core/id-parser';

export default {
  regex:
    /^\[([0-9.:-]+)]\[([ 0-9]*)]LogSquadTrace: \[DedicatedServer](?:ASQSoldier::)?Wound\(\): Player:(.+) KillingDamage=(?:-)*([0-9.]+) from (?:([A-Za-z_0-9]+) \(Online IDs:([^)|]+)\| Controller ID: ([\w\d]+)\) caused by ([A-Za-z_0-9-]+)_C)?/,
  onMatch: (args, logParser) => {
    if (!args[6] || args[6].includes('INVALID')) {
      // bail in case of bad IDs or no weapon. The stored damage and wound have nothing to do with this wound.
      delete logParser.eventStore.session[args[3]];
      logParser.eventStore.wounds[args[3]] = { time: args[1] };
      return;
    }
    const data = {
      ...logParser.eventStore.session[args[3]],
      raw: args[0],
      time: args[1],
      chainID: args[2],
      victimName: args[3],
      damage: parseFloat(args[4]),
      attackerPlayerController: args[5],
      weapon: args[8]
    };

    logParser.eventStore.session[args[3]] = data;
    // A later damage line replaces the session entry, but not the wound.
    logParser.eventStore.wounds[args[3]] = data;
    iterateIDs(args[6]).forEach((platform, id) => {
      data['attacker' + capitalID(platform)] = id;
    });

    logParser.emit('PLAYER_WOUNDED', data);
  }
};
