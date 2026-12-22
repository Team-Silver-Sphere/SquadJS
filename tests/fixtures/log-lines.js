// Squad server log lines (SquadGame.log), one or more per log-parser rule. Names, IDs and addresses
// are made up.
//
// Where a real line was posted in a SquadJS issue or pull request, the fixture keeps its format
// (marked "real format" below, with the issue or PR). The other lines are built from the rule's
// regex or its example comment, so they show what the rule expects, not necessarily what Squad
// writes today. Replace them with real lines when you have them.
import { EOS_1, EOS_2, STEAM_1, STEAM_2, IP_1 } from './ids.js';

export const lines = {
  adminBroadcast:
    '[2025.07.19-16.46.53:928][470]LogSquad: ADMIN COMMAND: Message broadcasted <Server restart in 5 minutes> from RCON',

  // Real format: PR #425.
  captureZoneCaptured:
    "[2026.10.01-23.15.47:335][548]LogSquad: Capture zone Shu' Aiba was fully captured by team 1",

  captureZoneNeutralized:
    '[2026.10.01-12.00.00:000][123]LogSquad: Capture zone 03-Village was neutralized by team 2 (was owned by team 1)',

  // Built to match the rule. The real lines in PR #409 (GE mod) don't match it; see the todo tests.
  deployableDamaged:
    '[2025.07.19-16.46.53:928][470]LogSquadTrace: [DedicatedServer]TakeDamage(): GE_RGF_Hab_C_2145023677: 200.00 damage attempt by causer BP_Deployable_IED_C_2144631956 instigator TestPlayerOne with damage type BP_Fragmentation_DamageType_C health remaining 500.00',

  deployableSpawned: `[2026.10.01-12.00.00:000][123]LogSquad: Deployable BP_FOBRadio_Woodland_C_2147 spawned for team 1 at location {X=1250.5,Y=-300.25,Z=42.0} by player TestPlayerOne (ID: 42, OnlineIDs: EOS: ${EOS_1} steam: ${STEAM_1})`,

  // Real format: PR #424. The chain ID can have a leading space.
  mapMarkerPlaced: `[2026.10.02-06.50.04:649][ 64]LogSquad: Player TestPlayerOne (Team: 1; ID: EOS: ${EOS_1} steam: ${STEAM_1}) placed a new map marker for team 1 : Type: BP_MapMarker_Option_Marksman ; Location: -109220.00000, -25138.00000, 667.00000`,

  // Real format: PR #401 (with a standard map).
  newGame:
    '[2025.02.22-22.42.54:323][177]LogWorld: Bringing World /Game/Maps/Narva/Gameplay_Layers/Narva_AAS_v1.Narva_AAS_v1 up for play (max tick rate 50) at 2025.02.22-23.42.54',

  // Real format: PR #394.
  newGameMod:
    '[2025.01.31-09.45.27:921][378]LogWorld: Bringing World /TitanLeagueMod_44th/Maps/Anvil/Gameplay_Layers/TL_Anvilv1.TL_Anvilv1 up for play (max tick rate 40) at 2025.01.31-11.45.27',

  // A map plugin has no map folder: the plugin folder is the map.
  newGameMapPlugin:
    '[2026.10.01-12.00.00:000][123]LogWorld: Bringing World /Harju/Maps/Gameplay_Layers/Harju_AAS_v3.Harju_AAS_v3 up for play (max tick rate 50) at 2026.10.01-14.00.00',
  newGameMapPluginLayers:
    '[2026.12.22-15.45.50:006][770]LogWorld: Bringing World /OskilRiver/Maps/Layers/OskilRiver_Skirmish_v1.OskilRiver_Skirmish_v1 up for play (max tick rate 50) at 2026.12.22-15.45.50',

  newGameTransition:
    '[2026.10.01-12.00.00:000][123]LogWorld: Bringing World /Game/Maps/TransitionMap.TransitionMap up for play (max tick rate 50) at 2026.10.01-14.00.00',

  // Real format: PR #398.
  playerConnected: `[2025.02.08-10.34.30:881][672]LogSquad: PostLogin: NewPlayer: BP_PlayerController_C /Game/Maps/Mutaha/Gameplay_Layers/Mutaha_AAS_v1.Mutaha_AAS_v1:PersistentLevel.BP_PlayerController_C_2146458266 (IP: ${IP_1} | Online IDs: EOS: ${EOS_1} steam: ${STEAM_1})`,

  // Real format: PR #377. Mods and admin tools rename the player controller class.
  playerConnectedModController: `[2024.08.10-11.22.49:452][158]LogSquad: PostLogin: NewPlayer: SD_BP_PlayerController_C /Steel_Division/Maps/Mutaha/Gameplay_Layers/SD_Mutaha_Seed_v1.SD_Mutaha_Seed_v1:PersistentLevel.SD_BP_PlayerController_C_2146627067 (IP: ${IP_1} | Online IDs: EOS: ${EOS_1} steam: ${STEAM_1})`,

  // Real format: issue #45.
  playerJoinSucceeded: '[2025.02.08-10.34.31:002][672]LogNet: Join succeeded: TestPlayerOne',

  // Damage and death: formats from PR #217 (ActualDamage) and issue #373 (Die), with the Online IDs
  // part the rules expect since Squad V7. The Wound line is built from its rule.
  playerDamaged: `[2024.08.03-15.19.09:100][ 83]LogSquad: Player:TestVictim ActualDamage=31.500000 from TestPlayerOne (Online IDs: EOS: ${EOS_1} steam: ${STEAM_1} | Player Controller ID: BP_PlayerController_C_2147481608)caused by BP_Soldier_RU_Rifleman_C_2147479210`,

  playerWounded: `[2024.08.03-15.19.09:101][ 83]LogSquadTrace: [DedicatedServer]ASQSoldier::Wound(): Player:TestVictim KillingDamage=-300.000000 from BP_PlayerController_C_2147481608 (Online IDs: EOS: ${EOS_1} steam: ${STEAM_1} | Controller ID: BP_PlayerController_C_2147481608) caused by BP_Soldier_RU_Rifleman_C_2147479210`,

  playerDied: `[2024.08.03-15.19.14:524][ 90]LogSquadTrace: [DedicatedServer]ASQSoldier::Die(): Player:TestVictim KillingDamage=-300.000000 from BP_PlayerController_C_2147481608 (Online IDs: EOS: ${EOS_1} steam: ${STEAM_1} | Contoller ID: BP_PlayerController_C_2147481608) caused by BP_Soldier_RU_Rifleman_C_2147479210`,

  // Real format: PR #377.
  playerDisconnected: `[2024.08.10-08.35.52:000][393]LogNet: UChannel::Close: Sending CloseBunch. ChIndex == 0. Name: [UChannel] ChIndex: 0, Closing: 0 [UNetConnection] RemoteAddr: ${IP_1}:65079, Name: EOSIpNetConnection_2146795950, Driver: GameNetDriver EOSNetDriver_2147482534, IsServer: YES, PC: BP_PlayerController_C_2146458266, Owner: BP_PlayerController_C_2146458266, UniqueId: RedpointEOS:${EOS_1}`,

  // Real format: PR #377. A join beacon closing (PC: NULL) is not a player leaving.
  joinBeaconClosed: `[2024.08.10-08.30.19:792][567]LogNet: UChannel::Close: Sending CloseBunch. ChIndex == 0. Name: [UChannel] ChIndex: 0, Closing: 0 [UNetConnection] RemoteAddr: ${IP_1}:52726, Name: EOSIpNetConnection_2146796295, Driver: EOSNetDriver_2146922353 EOSNetDriver_2146922353, IsServer: YES, PC: NULL, Owner: SQJoinBeaconClient_2146796291, UniqueId: RedpointEOS:${EOS_1}`,

  playerPossess: `[2026.10.01-12.00.00:000][200]LogSquadTrace: [DedicatedServer]ASQPlayerController::OnPossess(): PC=TestPlayerOne (Online IDs: EOS: ${EOS_1} steam: ${STEAM_1}) Pawn=BP_Soldier_USA_Rifleman_C_2145903899 FullPath=BP_Soldier_USA_Rifleman_C /Game/Maps/Narva/Gameplay_Layers/Narva_AAS_v1.Narva_AAS_v1:PersistentLevel.BP_Soldier_USA_Rifleman_C_2145903899`,

  playerUnPossess: `[2026.10.01-12.00.05:000][200]LogSquadTrace: [DedicatedServer]ASQPlayerController::OnUnPossess(): PC=TestPlayerOne (Online IDs: EOS: ${EOS_1} steam: ${STEAM_1})`,

  playerRevived: `[2026.10.01-12.00.00:000][300]LogSquad: TestPlayerOne (Online IDs: EOS: ${EOS_1} steam: ${STEAM_1}) has revived TestVictim (Online IDs: EOS: ${EOS_2} steam: ${STEAM_2}).`,

  roundTicketsWon:
    '[2026.10.01-12.30.00:000][500]LogSquadGameEvents: Display: Team 1, 1st Battalion, 5th Marines ( United States Marine Corps ) has won the match with 250 Tickets on layer Narva AAS v1 (level Narva)!',

  roundTicketsLost:
    '[2026.10.01-12.30.00:000][500]LogSquadGameEvents: Display: Team 2, 49th Combined Arms Army ( Russian Ground Forces ) has lost the match with 0 Tickets on layer Narva AAS v1 (level Narva)!',

  // Real format: PR #256.
  roundWinner:
    '[2022.09.28-18.23.37:222][892]LogSquadTrace: [DedicatedServer]DetermineMatchWinner(): Local Militia Group won on Kamdesh Highlands',

  roundDraw:
    '[2022.09.28-18.23.37:222][892]LogSquadTrace: [DedicatedServer]DetermineMatchWinner(): The game was a draw on Kamdesh Highlands',

  // Real format: PR #256.
  roundEnded:
    '[2022.09.28-18.23.37:223][892]LogGameState: Match State Changed from InProgress to WaitingPostMatch',

  serverTickRate: '[2026.10.01-12.00.00:000][100]LogSquad: USQGameState: Server Tick Rate: 49.87'
};

// The event (if any) each line emits on its own, in a fresh parser. Lines that only store data
// for a later event emit nothing.
export const expectedEvent = {
  adminBroadcast: 'ADMIN_BROADCAST',
  captureZoneCaptured: 'CAPTURE_ZONE_CAPTURED',
  captureZoneNeutralized: 'CAPTURE_ZONE_NEUTRALIZED',
  deployableDamaged: 'DEPLOYABLE_DAMAGED',
  deployableSpawned: 'DEPLOYABLE_SPAWNED',
  mapMarkerPlaced: 'MAP_MARKER_PLACED',
  newGame: 'NEW_GAME',
  newGameMod: 'NEW_GAME',
  newGameMapPlugin: 'NEW_GAME',
  newGameMapPluginLayers: 'NEW_GAME',
  newGameTransition: null,
  playerConnected: 'PLAYER_CONNECTED',
  playerConnectedModController: 'PLAYER_CONNECTED',
  playerDamaged: 'PLAYER_DAMAGED',
  playerWounded: 'PLAYER_WOUNDED',
  playerDied: 'PLAYER_DIED',
  playerDisconnected: 'PLAYER_DISCONNECTED',
  joinBeaconClosed: null,
  playerPossess: 'PLAYER_POSSESS',
  playerUnPossess: 'PLAYER_UNPOSSESS',
  playerRevived: 'PLAYER_REVIVED',
  roundTicketsWon: null,
  roundTicketsLost: null,
  roundWinner: null,
  roundDraw: null,
  roundEnded: 'ROUND_ENDED',
  serverTickRate: 'TICK_RATE'
};
