import { iterateIDs, capitalID } from 'core/id-parser';

export default {
  // <reviver> has revived <victim>
  regex:
    /^\[([0-9.:-]+)]\[([ 0-9]*)]LogSquad: (.+) \(Online IDs:([^)]+)\) has revived (.+) \(Online IDs:([^)]+)\)\./,
  onMatch: (args, logParser) => {
    const { session, wounds } = logParser.eventStore;
    // Who wounded the victim, when and with what. The last damage is the best guess without a wound line.
    const wound = wounds[args[5]];
    const data = {
      ...(wound ?? session[args[5]]),
      raw: args[0],
      time: args[1],
      woundTime: wound?.time,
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
    delete session[args[5]];
    delete wounds[args[5]];

    logParser.emit('PLAYER_REVIVED', data);
  }
};
