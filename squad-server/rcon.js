import Logger from 'core/logger';
import Rcon from 'core/rcon';
import { iterateIDs, capitalID, lowerID } from 'core/id-parser';

// Player names, squad names, chat messages and warn reasons are chosen by players and can hold text that looks like
// another packet. The patterns below are therefore anchored, and an ID list only counts when it holds nothing but
// "platform: id" pairs with a full EOS ID among them. The start of such a packet is at least 50 characters long,
// which does not fit in a Steam name (32 characters) with a normal clan tag before it. "s" is set because "." does not
// match all characters a name can contain (U+2028 and U+2029).
const ID_PAIR = String.raw`[^\s:|()[\]]+:\s*[^\s:|()[\]]+`;
const EOS_ID = String.raw`[Ee][Oo][Ss]:\s*[0-9A-Fa-f]{32}`;
const ID_LIST = String.raw`(\s*(?:${ID_PAIR}\s+)*${EOS_ID}(?:\s+${ID_PAIR})*\s*)`;
const LISTED_EOS_ID = String.raw`[[(]Online I[Dd]s[:=]\s*(?:${ID_PAIR}\s+)*${EOS_ID}`;

const CHAT = new RegExp(
  String.raw`^\[(ChatAll|ChatTeam|ChatSquad|ChatAdmin)] \[Online IDs:${ID_LIST}\] (.+?) : ([^\r\n]*)`,
  's'
);
const POSSESSED_ADMIN_CAMERA = new RegExp(
  String.raw`^\[Online Ids:${ID_LIST}\] (.+) has possessed admin camera\.\s*$`,
  's'
);
const UNPOSSESSED_ADMIN_CAMERA = new RegExp(
  String.raw`^\[Online IDs:${ID_LIST}\] (.+) has unpossessed admin camera\.\s*$`,
  's'
);
// This packet has no IDs. Only the quote at its end tells it from a "has created Squad" packet of a player whose
// name starts with the same words.
const WARNED = /^Remote admin has warned player (.*)\. Message was "(.*)"\s*$/s;
const KICKED = new RegExp(
  String.raw`^Kicked player ([0-9]+)\. \[Online IDs=${ID_LIST}\] ([^\r\n]*)`,
  's'
);
const BANNED = new RegExp(
  String.raw`^Banned player ([0-9]+)\. \[Online IDs=${ID_LIST}\] (.*) for interval ([^\r\n]*)`,
  's'
);
// The only packet that starts with a player name, so the text before the first ID list must not hold an ID list itself:
// then it is another kind of packet, with this text in a chat message or a warn reason.
const SQUAD_CREATED = new RegExp(
  String.raw`^(?<playerName>(?:(?!${LISTED_EOS_ID}).)+?) \(Online IDs:${ID_LIST}\) has created Squad (?<squadID>\d+) \(Squad Name: (?<squadName>.+)\) on (?<teamName>[^\r\n]+)`,
  's'
);

export default class SquadRcon extends Rcon {
  processChatPacket(decodedPacket) {
    const matchChat = decodedPacket.body.match(CHAT);
    if (matchChat) {
      Logger.verbose('SquadRcon', 2, `Matched chat message: ${decodedPacket.body}`);

      const result = {
        raw: decodedPacket.body,
        chat: matchChat[1],
        name: matchChat[3],
        message: matchChat[4],
        time: new Date()
      };
      iterateIDs(matchChat[2]).forEach((platform, id) => {
        result[lowerID(platform)] = id;
      });
      this.emit('CHAT_MESSAGE', result);
      return;
    }

    const matchPossessedAdminCam = decodedPacket.body.match(POSSESSED_ADMIN_CAMERA);
    if (matchPossessedAdminCam) {
      Logger.verbose('SquadRcon', 2, `Matched admin camera possessed: ${decodedPacket.body}`);
      const result = {
        raw: decodedPacket.body,
        name: matchPossessedAdminCam[2],
        time: new Date()
      };
      iterateIDs(matchPossessedAdminCam[1]).forEach((platform, id) => {
        result[lowerID(platform)] = id;
      });
      this.emit('POSSESSED_ADMIN_CAMERA', result);
      return;
    }

    const matchUnpossessedAdminCam = decodedPacket.body.match(UNPOSSESSED_ADMIN_CAMERA);
    if (matchUnpossessedAdminCam) {
      Logger.verbose('SquadRcon', 2, `Matched admin camera unpossessed: ${decodedPacket.body}`);
      const result = {
        raw: decodedPacket.body,
        name: matchUnpossessedAdminCam[2],
        time: new Date()
      };
      iterateIDs(matchUnpossessedAdminCam[1]).forEach((platform, id) => {
        result[lowerID(platform)] = id;
      });
      this.emit('UNPOSSESSED_ADMIN_CAMERA', result);
      return;
    }

    const matchWarn = decodedPacket.body.match(WARNED);
    if (matchWarn) {
      Logger.verbose('SquadRcon', 2, `Matched warn message: ${decodedPacket.body}`);

      this.emit('PLAYER_WARNED', {
        raw: decodedPacket.body,
        name: matchWarn[1],
        reason: matchWarn[2],
        time: new Date()
      });

      return;
    }

    const matchKick = decodedPacket.body.match(KICKED);
    if (matchKick) {
      Logger.verbose('SquadRcon', 2, `Matched kick message: ${decodedPacket.body}`);

      const result = {
        raw: decodedPacket.body,
        playerID: matchKick[1],
        name: matchKick[3],
        time: new Date()
      };
      iterateIDs(matchKick[2]).forEach((platform, id) => {
        result[lowerID(platform)] = id;
      });
      this.emit('PLAYER_KICKED', result);
      return;
    }

    const matchSqCreated = decodedPacket.body.match(SQUAD_CREATED);
    if (matchSqCreated) {
      Logger.verbose('SquadRcon', 2, `Matched Squad Created: ${decodedPacket.body}`);
      const result = {
        time: new Date(),
        ...matchSqCreated.groups
      };
      iterateIDs(matchSqCreated[2]).forEach((platform, id) => {
        result['player' + capitalID(platform)] = id;
      });
      this.emit('SQUAD_CREATED', result);
      return;
    }

    const matchBan = decodedPacket.body.match(BANNED);
    if (matchBan) {
      Logger.verbose('SquadRcon', 2, `Matched ban message: ${decodedPacket.body}`);

      const result = {
        raw: decodedPacket.body,
        playerID: matchBan[1],
        name: matchBan[3],
        interval: matchBan[4],
        time: new Date()
      };
      iterateIDs(matchBan[2]).forEach((platform, id) => {
        result[lowerID(platform)] = id;
      });
      this.emit('PLAYER_BANNED', result);
    }
  }

  async getCurrentMap() {
    const response = await this.execute('ShowCurrentMap');
    const match = response.match(/^Current level is ([^,]*), layer is ([^,]*)/);
    return { level: match[1], layer: match[2] };
  }

  async getNextMap() {
    const response = await this.execute('ShowNextMap');
    const match = response.match(/^Next level is ([^,]*), layer is ([^,]*)/);
    return {
      level: match ? (match[1] !== '' ? match[1] : null) : null,
      layer: match ? (match[2] !== 'To be voted' ? match[2] : null) : null,
      toBeVoted: match ? match[2] === 'To be voted' : false
    };
  }

  async getListPlayers() {
    const response = await this.execute('ListPlayers');

    const players = [];

    if (!response || response.length < 1) return players;

    for (const line of response.split('\n')) {
      const match = line.match(
        /^ID: (?<playerID>\d+) \| Online IDs:([^|]+)\| Name: (?<name>.+) \| Team ID: (?<teamID>\d|N\/A)(?: \| Party ID: [^|]*?)? \| Squad ID: (?<squadID>\d+|N\/A) \| Is Leader: (?<isLeader>True|False) \| Role: (?<role>.+?)(?: \| Vehicle: .*)?$/s
      );
      if (!match) continue;

      const data = match.groups;
      data.playerID = +data.playerID;
      data.isLeader = data.isLeader === 'True';
      data.teamID = data.teamID !== 'N/A' ? +data.teamID : null;
      data.squadID = data.squadID !== 'N/A' ? +data.squadID : null;
      iterateIDs(match[2]).forEach((platform, id) => {
        data[lowerID(platform)] = id;
      });
      players.push(data);
    }
    return players;
  }

  async getSquads() {
    const responseSquad = await this.execute('ListSquads');

    const squads = [];
    const tickets = [0, 0];
    let teamName;
    let teamID;

    if (!responseSquad || responseSquad.length < 1) return [squads, tickets];

    for (const line of responseSquad.split('\n')) {
      const matchSide = line.match(
        /^Team ID: (?<teamID>\d) \((?<unitName>.+)\) - Tickets: (?<tickets>\d+)/
      );
      if (matchSide) {
        teamID = +matchSide.groups.teamID;
        teamName = matchSide.groups.unitName;
        tickets[teamID - 1] = +matchSide.groups.tickets;
        continue;
      }
      const match = line.match(
        /^ID: (?<squadID>\d+) \| Name: (?<squadName>.+) \| Size: (?<size>\d+) \| Locked: (?<locked>True|False) \| Creator Name: (?<creatorName>.+) \| Creator Online IDs:([^|]+)/s
      );
      if (!match) continue;
      match.groups.squadID = +match.groups.squadID;
      const squad = {
        ...match.groups,
        teamID: teamID,
        teamName: teamName
      };
      iterateIDs(match[6]).forEach((platform, id) => {
        squad['creator' + capitalID(platform)] = id;
      });
      squads.push(squad);
    }
    return [squads, tickets];
  }

  broadcast(message) {
    return this.execute(`AdminBroadcast ${message}`);
  }

  setFogOfWar(mode) {
    return this.execute(`AdminSetFogOfWar ${mode}`);
  }

  warn(anyID, message) {
    return this.execute(`AdminWarn "${anyID}" ${message}`);
  }

  // 0 = Perm | 1m = 1 minute | 1d = 1 Day | 1M = 1 Month | etc...
  ban(anyID, banLength, message) {
    return this.execute(`AdminBan "${anyID}" ${banLength} ${message}`);
  }

  switchTeam(anyID) {
    return this.execute(`AdminForceTeamChange "${anyID}"`);
  }
}
