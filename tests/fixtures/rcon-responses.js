// Squad RCON responses and chat packets. The formats follow output from real servers described
// in SquadJS pull requests (#444, #455, #462); names and IDs are made up.
import { EOS_1, EOS_2, EOS_3, STEAM_1, STEAM_2, STEAM_3 } from './ids.js';

// Squad 10.6 added "Party ID" and a trailing "Vehicle" to every player line.
export const listPlayers106 = [
  '----- Active Players -----',
  `ID: 0 | Online IDs: EOS: ${EOS_1} steam: ${STEAM_1} | Name: [TAG] Player One | Team ID: 1 | Party ID: N/A | Squad ID: 1 | Is Leader: True | Role: BAF_SL_02 | Vehicle: BAF_LPPV (Driver)`,
  `ID: 1 | Online IDs: EOS: ${EOS_2} steam: ${STEAM_2} | Name: Player Two | Team ID: 2 | Party ID: 5 | Squad ID: N/A | Is Leader: False | Role: RGF_Rifleman_01 | Vehicle: N/A`,
  `ID: 2 | Online IDs: EOS: ${EOS_3} | Name: Console | Player | Team ID: N/A | Party ID: N/A | Squad ID: N/A | Is Leader: False | Role: USA_Rifleman_01 | Vehicle: N/A`,
  '----- Recently Disconnected Players [Max of 15] -----',
  `ID: 7 | Online IDs: EOS: 0002dddddddddddddddddddddddddd04 steam: 76561190000000004 | Since Disconnect: 02m.30s | Name: Gone Player`
].join('\n');

export const listPlayersPre106 = [
  '----- Active Players -----',
  `ID: 0 | Online IDs: EOS: ${EOS_1} steam: ${STEAM_1} | Name: [TAG] Player One | Team ID: 1 | Squad ID: 1 | Is Leader: True | Role: USA_SL_01`,
  `ID: 1 | Online IDs: EOS: ${EOS_2} steam: ${STEAM_2} | Name: Player | Two | Team ID: 2 | Squad ID: N/A | Is Leader: False | Role: RGF_Rifleman_01`,
  '----- Recently Disconnected Players [Max of 15] -----'
].join('\n');

// Since Squad 10.6 every team line ends in " - Tickets: N".
export const listSquads106 = [
  '----- Active Squads -----',
  'Team ID: 1 (148th Artillery Brigade) - Tickets: 287',
  `ID: 1 | Name: ARMOR | Size: 2 | Locked: True | Creator Name: [TAG] Player One | Creator Online IDs: EOS: ${EOS_1} steam: ${STEAM_1}`,
  `ID: 2 | Name: INF | Size: 9 | Locked: False | Creator Name: Player Three | Creator Online IDs: EOS: ${EOS_3} steam: ${STEAM_3}`,
  'Team ID: 2 (75th Logistics Battalion) - Tickets: 245',
  `ID: 1 | Name: Squad 1 | Size: 6 | Locked: False | Creator Name: Player Two | Creator Online IDs: EOS: ${EOS_2} steam: ${STEAM_2}`
].join('\n');

export const chat = {
  all: `[ChatAll] [Online IDs:EOS: ${EOS_1} steam: ${STEAM_1}] [TAG] Player One : !admin help : now`,
  team: `[ChatTeam] [Online IDs:EOS: ${EOS_1} steam: ${STEAM_1}] [TAG] Player One : rally on me`,
  squad: `[ChatSquad] [Online IDs:EOS: ${EOS_1} steam: ${STEAM_1}] [TAG] Player One : need ammo`,
  admin: `[ChatAdmin] [Online IDs:EOS: ${EOS_1} steam: ${STEAM_1}] [TAG] Player One : check team 2`,
  possessedAdminCam: `[Online Ids:EOS: ${EOS_1} steam: ${STEAM_1}] [TAG] Player One has possessed admin camera.`,
  unpossessedAdminCam: `[Online IDs:EOS: ${EOS_1} steam: ${STEAM_1}] [TAG] Player One has unpossessed admin camera.`,
  warn: 'Remote admin has warned player Player Two. Message was "Please stop teamkilling"',
  kick: `Kicked player 1. [Online IDs=EOS: ${EOS_2} steam: ${STEAM_2}] Player Two`,
  squadCreated: `Player Two (Online IDs: EOS: ${EOS_2} steam: ${STEAM_2}) has created Squad 3 (Squad Name: MORTARS) on 75th Logistics Battalion`,
  ban: `Banned player 1. [Online IDs=EOS: ${EOS_2} steam: ${STEAM_2}] Player Two for interval 1d`
};
