import { iterateIDs, capitalID } from 'core/id-parser';

export default {
  // <reviver> has revived <victim>
  regex:
    /^\[([0-9.:-]+)]\[([ 0-9]*)]LogSquad: (.+) \(Online IDs:([^)]+)\) has revived (.+) \(Online IDs:([^)]+)\)\./,
  onMatch: (args, logParser) => {
    // The victim's last damage or wound: who wounded them, when and with what.
    const wound = logParser.eventStore.session[args[5]];
    const data = {
      ...wound,
      raw: args[0],
      time: args[1],
      // Only the wound line stores attackerPlayerController.
      woundTime: wound?.attackerPlayerController ? wound.time : undefined,
      chainID: args[2],
      reviverName: args[3],
      victimName: args[5]
    };
    iterateIDs(args[4]).forEach((platform, id) => {
      data['reviver' + capitalID(platform)] = id;
    });
    iterateIDs(args[6]).forEach((platform, id) => {
      data['victim' + capitalID(platform)] = id;
    });

    // The wound is over, a later death is not caused by it.
    delete logParser.eventStore.session[args[5]];

    logParser.emit('PLAYER_REVIVED', data);
  }
};
