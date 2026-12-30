import { setTimeout as delay } from 'timers/promises';

import EventEmitter from 'core/event-emitter';
import Logger from 'core/logger';
import { SQUADJS_API_DOMAIN } from 'core/constants';

import { Layers } from './layers/index.js';

import LogParser from './log-parser/index.js';
import Rcon from './rcon.js';

import { SQUADJS_VERSION } from './utils/constants.js';
import { requestWithTimeout } from './utils/get-with-timeout.js';
import publicPluginConfig from './utils/public-plugin-config.js';

import fetchAdminLists from './utils/admin-lists.js';
import { isPlayerID, anyIDToPlayer, anyIDsToPlayers } from './utils/any-id.js';
import { playerIdNames } from 'core/id-parser';

// The plugins are mounted after the first ping, so an API that does not answer must not hold up the start for long.
const PING_TIMEOUT = 10 * 1000;

export default class SquadServer extends EventEmitter {
  constructor(options = {}) {
    super();

    for (const option of ['host'])
      if (!(option in options)) throw new Error(`${option} must be specified.`);

    this.id = options.id;
    this.options = options;

    this.layerHistory = [];
    this.layerHistoryMaxLength = options.layerHistoryMaxLength || 20;

    this.players = [];

    // Players that the last player list updates no longer contain, by EOS ID. The disconnect log
    // line can be read after the player list was updated without the player.
    this.recentlyLeftPlayers = new Map();
    this.recentlyLeftPlayerRetention = 5 * 60 * 1000;

    this.squads = [];
    this.tickets = [];

    this.admins = {};
    this.adminsInAdminCam = {};

    this.plugins = [];

    // Set by unwatch(), so that nothing that is still running starts the polling or a connection again.
    this.stopped = false;
    // Counts the unwatch() calls, so that a watch() from before the last one does not continue when watch() is
    // called again.
    this.unwatchCount = 0;
    this.restartRCONRunning = null;
    this.restartLogParserRunning = null;

    this.setupRCON();
    this.setupLogParser();

    this.updatePlayerList = this.updatePlayerList.bind(this);
    this.updatePlayerListInterval = 30 * 1000;
    this.updatePlayerListTimeout = null;
    this.updatePlayerListRunning = null;
    this.updatePlayerListPending = null;

    this.updateSquadList = this.updateSquadList.bind(this);
    this.updateSquadListInterval = 30 * 1000;
    this.updateSquadListTimeout = null;
    this.updateSquadListRunning = null;
    this.updateSquadListPending = null;

    this.updateLayerInformation = this.updateLayerInformation.bind(this);
    this.updateLayerInformationInterval = 30 * 1000;
    this.updateLayerInformationTimeout = null;

    this.updateA2SInformation = this.updateA2SInformation.bind(this);
    this.updateA2SInformationInterval = 10 * 1000;
    this.updateA2SInformationTimeout = null;

    this.pingSquadJSAPI = this.pingSquadJSAPI.bind(this);
    this.pingSquadJSAPIInterval = 5 * 60 * 1000;
    this.pingSquadJSAPITimeout = null;
  }

  async watch() {
    this.stopped = false;
    const { unwatchCount } = this;

    Logger.verbose(
      'SquadServer',
      1,
      `Beginning to watch ${this.options.host}:${this.options.queryPort}...`
    );

    try {
      await Layers.pull();
    } catch {
      Logger.verbose(
        'SquadServer',
        1,
        'Starting without layer information. SquadJS keeps trying to pull the layers.'
      );
    }

    this.admins = await fetchAdminLists(this.options.adminLists);

    if (this.unwatchCount !== unwatchCount) return;
    await this.connectRCON();
    if (this.unwatchCount !== unwatchCount) return;
    await this.updateSquadList();
    await this.updatePlayerList(this);
    await this.updateLayerInformation();
    await this.updateA2SInformation();

    await this.restartLogParserRunning?.catch(() => {});
    if (this.unwatchCount !== unwatchCount) return;
    await this.logParser.watch();

    Logger.verbose('SquadServer', 1, `Watching ${this.serverName}...`);

    await this.pingSquadJSAPI();
  }

  async unwatch() {
    this.stopped = true;
    this.unwatchCount++;
    clearTimeout(this.updatePlayerListTimeout);
    clearTimeout(this.updateSquadListTimeout);
    clearTimeout(this.updateLayerInformationTimeout);
    clearTimeout(this.updateA2SInformationTimeout);
    clearTimeout(this.pingSquadJSAPITimeout);

    try {
      await this.rcon.disconnect();
    } finally {
      await this.logParser.unwatch();
    }
  }

  setupRCON() {
    this.rcon = new Rcon({
      host: this.options.rconHost || this.options.host,
      port: this.options.rconPort,
      password: this.options.rconPassword,
      autoReconnectDelay: this.options.rconAutoReconnectInterval
    });

    this.rcon.on('CHAT_MESSAGE', async (data) => {
      data.player = await this.getPlayerByEOSID(data.eosID);
      this.emit('CHAT_MESSAGE', data);

      // A command counts only at the start of the message, so a command named in a sentence does not run it.
      const command = data.message.match(/^\s*!([^ ]+) ?(.*)/);
      if (command)
        this.emit(`CHAT_COMMAND:${command[1].toLowerCase()}`, {
          ...data,
          message: command[2].trim()
        });
    });

    this.rcon.on('POSSESSED_ADMIN_CAMERA', async (data) => {
      data.player = await this.getPlayerByEOSID(data.eosID);

      this.adminsInAdminCam[data.eosID] = data.time;

      this.emit('POSSESSED_ADMIN_CAMERA', data);
    });

    this.rcon.on('UNPOSSESSED_ADMIN_CAMERA', async (data) => {
      data.player = await this.getPlayerByEOSID(data.eosID);
      if (this.adminsInAdminCam[data.eosID]) {
        data.duration = data.time.getTime() - this.adminsInAdminCam[data.eosID].getTime();
      } else {
        data.duration = 0;
      }

      delete this.adminsInAdminCam[data.eosID];

      this.emit('UNPOSSESSED_ADMIN_CAMERA', data);
    });

    this.rcon.on('RCON_ERROR', (data) => {
      this.emit('RCON_ERROR', data);
    });

    this.rcon.on('PLAYER_WARNED', async (data) => {
      data.player = await this.getPlayerByName(data.name);

      this.emit('PLAYER_WARNED', data);
    });

    this.rcon.on('PLAYER_KICKED', async (data) => {
      data.player = await this.getPlayerByEOSID(data.eosID);

      this.emit('PLAYER_KICKED', data);
    });

    this.rcon.on('PLAYER_BANNED', async (data) => {
      data.player = await this.getPlayerByEOSID(data.eosID);

      this.emit('PLAYER_BANNED', data);
    });

    this.rcon.on('SQUAD_CREATED', async (data) => {
      data.player = await this.getPlayerByEOSID(data.playerEOSID, true);

      // The player is null when the list does not contain them. The squad ID is text in the chat line and a
      // number in the player list.
      const squadID = Number(data.squadID);
      const oldSquadID = data.player?.squadID;
      if (data.player && oldSquadID !== squadID) {
        // The list was not up to date yet, so the next update would not report this change.
        data.player.squadID = squadID;
        this.emit('PLAYER_SQUAD_CHANGE', {
          player: data.player,
          oldSquadID,
          newSquadID: squadID
        });
      }

      delete data.playerName;
      for (const k in data) if (k.startsWith('player') && k.endsWith('ID')) delete data[k];

      this.emit('SQUAD_CREATED', data);
    });
  }

  // Two restarts at the same time would each leave a connection open, and every chat command would run
  // twice. A call during a restart shares it.
  restartRCON() {
    if (!this.restartRCONRunning)
      this.restartRCONRunning = this.runRestartRCON().finally(() => {
        this.restartRCONRunning = null;
      });
    return this.restartRCONRunning;
  }

  async runRestartRCON() {
    // The new instance is set first, so a connectRCON() that is still retrying stops using the old one.
    const oldRcon = this.rcon;
    Logger.verbose('SquadServer', 1, 'Setting up new RCON instance...');
    this.setupRCON();

    try {
      await oldRcon.disconnect();
    } catch (err) {
      Logger.verbose('SquadServer', 1, 'Failed to stop RCON instance when restarting.', err);
    }

    await this.connectRCON();
  }

  async connectRCON() {
    const { rcon, unwatchCount } = this;
    // Auto reconnect starts only after the first successful login. When SquadJS starts while the Squad server is
    // still starting (both restart together), the first attempt is refused and must be repeated here.
    while (!this.stopped && this.unwatchCount === unwatchCount) {
      // A restart replaced the instance and connects the new one.
      if (this.rcon !== rcon) return this.restartRCONRunning;

      try {
        await rcon.connect();
        return;
      } catch (err) {
        Logger.verbose(
          'SquadServer',
          1,
          `Failed to connect to RCON. Retrying in ${rcon.autoReconnectDelay}ms.`,
          err
        );
        await delay(rcon.autoReconnectDelay);
      }
    }
    Logger.verbose('SquadServer', 1, 'Not connecting to RCON: unwatch() was called.');
  }

  setupLogParser() {
    this.logParser = new LogParser({
      mode: this.options.logReaderMode,
      logDir: this.options.logDir,
      pollInterval: this.options.logReaderPollInterval,
      sftp: this.options.sftp,
      ftp: this.options.ftp
    });

    this.logParser.on('ADMIN_BROADCAST', (data) => {
      this.emit('ADMIN_BROADCAST', data);
    });

    this.logParser.on('DEPLOYABLE_DAMAGED', async (data) => {
      data.player = await this.getPlayerByNameSuffix(data.playerSuffix);

      delete data.playerSuffix;

      this.emit('DEPLOYABLE_DAMAGED', data);
    });

    this.logParser.on('DEPLOYABLE_SPAWNED', async (data) => {
      if (data.playerEOSID) data.player = await this.getPlayerByEOSID(data.playerEOSID);
      if (!data.player) data.player = await this.getPlayerByName(data.playerName);

      this.emit('DEPLOYABLE_SPAWNED', data);
    });

    this.logParser.on('CAPTURE_ZONE_NEUTRALIZED', (data) => {
      this.emit('CAPTURE_ZONE_NEUTRALIZED', data);
    });

    this.logParser.on('CAPTURE_ZONE_CAPTURED', (data) => {
      this.emit('CAPTURE_ZONE_CAPTURED', data);
    });

    this.logParser.on('MAP_MARKER_PLACED', async (data) => {
      if (data.playerEOSID) data.player = await this.getPlayerByEOSID(data.playerEOSID);
      if (!data.player) data.player = await this.getPlayerByName(data.playerName);
      this.emit('MAP_MARKER_PLACED', data);
    });

    this.logParser.on('NEW_GAME', async (data) => {
      data.layer = await Layers.getLayerByClassname(data.layerClassname);

      this.layerHistory.unshift({ layer: data.layer, time: data.time });
      this.layerHistory = this.layerHistory.slice(0, this.layerHistoryMaxLength);

      this.currentLayer = data.layer;
      this.emit('NEW_GAME', data);

      // Remote lists can take many seconds, so NEW_GAME does not wait for them. The events that follow in the
      // log would be emitted first.
      await this.updateAdmins();
    });

    this.logParser.on('JOIN_SUCCEEDED', async (data) => {
      Logger.verbose(
        'SquadServer',
        1,
        `Player connected ${data.playerSuffix} - SteamID: ${data.steamID} - EOSID: ${data.eosID} - IP: ${data.ip}`
      );

      data.player = await this.getPlayerByEOSID(data.eosID);
      if (data.player) data.player.suffix = data.playerSuffix;

      for (const k in data) if (playerIdNames.includes(k)) delete data[k];
      delete data.playerSuffix;

      this.emit('PLAYER_CONNECTED', data);
    });

    this.logParser.on('PLAYER_PREFIX', async (data) => {
      data.player = await this.getPlayerByEOSID(data.eosID, true);
      if (data.player && data.player.suffix) {
        const prefixLen = data.player.name.length - data.player.suffix.length - 1;
        data.player.prefix = data.player.name.substr(0, prefixLen);
        this.emit('PLAYER_PREFIX', data);
      }
    });

    this.logParser.on('PLAYER_DISCONNECTED', async (data) => {
      // A player in recentlyLeftPlayers is not in the player list, so a list update cannot find them.
      data.player =
        this.recentlyLeftPlayers.get(data.eosID)?.player ??
        (await this.getPlayerByEOSID(data.eosID));

      for (const k in data) if (playerIdNames.includes(k)) delete data[k];

      this.emit('PLAYER_DISCONNECTED', data);
    });

    this.logParser.on('PLAYER_DAMAGED', async (data) => {
      data.victim = await this.getPlayerByName(data.victimName);
      data.attacker = await this.getPlayerByEOSID(data.attackerEOSID);

      if (data.attacker && !data.attacker.playercontroller && data.attackerController)
        data.attacker.playercontroller = data.attackerController;

      if (data.victim && data.attacker) {
        data.teamkill =
          data.victim.teamID === data.attacker.teamID && data.victim.eosID !== data.attacker.eosID;
      }

      delete data.victimName;
      delete data.attackerName;

      this.emit('PLAYER_DAMAGED', data);
    });

    this.logParser.on('PLAYER_WOUNDED', async (data) => {
      data.victim = await this.getPlayerByName(data.victimName);
      data.attacker = await this.getPlayerByEOSID(data.attackerEOSID);
      if (!data.attacker)
        data.attacker = await this.getPlayerByController(data.attackerPlayerController);

      if (data.victim && data.attacker)
        data.teamkill =
          data.victim.teamID === data.attacker.teamID && data.victim.eosID !== data.attacker.eosID;

      delete data.victimName;
      delete data.attackerName;

      this.emit('PLAYER_WOUNDED', data);
      if (data.teamkill) this.emit('TEAMKILL', data);
    });

    this.logParser.on('PLAYER_DIED', async (data) => {
      data.victim = await this.getPlayerByName(data.victimName);
      data.attacker = await this.getPlayerByEOSID(data.attackerEOSID);
      if (!data.attacker)
        data.attacker = await this.getPlayerByController(data.attackerPlayerController);

      if (data.victim && data.attacker)
        data.teamkill =
          data.victim.teamID === data.attacker.teamID && data.victim.eosID !== data.attacker.eosID;

      delete data.victimName;
      delete data.attackerName;

      this.emit('PLAYER_DIED', data);
    });

    this.logParser.on('PLAYER_REVIVED', async (data) => {
      data.victim = await this.getPlayerByEOSID(data.victimEOSID);
      data.attacker = await this.getPlayerByEOSID(data.attackerEOSID);
      data.reviver = await this.getPlayerByEOSID(data.reviverEOSID);

      delete data.victimName;
      delete data.attackerName;
      delete data.reviverName;

      this.emit('PLAYER_REVIVED', data);
    });

    // The next log lines are processed during the first await and can already need the suffix, so it is set
    // before. A player who is not in the list yet gets it from the log parser when the list is updated.
    const setSuffix = ({ playerEOSID, playerSuffix }) => {
      const player = this.players.find(({ eosID }) => eosID === playerEOSID);
      if (player) player.suffix = playerSuffix;
    };

    this.logParser.on('PLAYER_POSSESS', async (data) => {
      setSuffix(data);
      data.player = await this.getPlayerByEOSID(data.playerEOSID);
      if (data.player) data.player.possessClassname = data.possessClassname;

      delete data.playerSuffix;

      this.emit('PLAYER_POSSESS', data);
    });

    this.logParser.on('PLAYER_UNPOSSESS', async (data) => {
      setSuffix(data);
      data.player = await this.getPlayerByEOSID(data.playerEOSID);

      delete data.playerSuffix;

      this.emit('PLAYER_UNPOSSESS', data);
    });

    this.logParser.on('ROUND_ENDED', async (data) => {
      this.emit('ROUND_ENDED', data);
    });

    this.logParser.on('TICK_RATE', (data) => {
      this.emit('TICK_RATE', data);
    });
  }

  // Same as restartRCON: two restarts at the same time would leave two log readers.
  restartLogParser() {
    if (!this.restartLogParserRunning)
      this.restartLogParserRunning = this.runRestartLogParser().finally(() => {
        this.restartLogParserRunning = null;
      });
    return this.restartLogParserRunning;
  }

  async runRestartLogParser() {
    try {
      await this.logParser.unwatch();
    } catch (err) {
      Logger.verbose('SquadServer', 1, 'Failed to stop LogParser instance when restarting.', err);
    }
    if (this.stopped) {
      Logger.verbose('SquadServer', 1, 'Not watching the log file: unwatch() was called.');
      return;
    }

    Logger.verbose('SquadServer', 1, 'Setting up new LogParser instance...');
    this.setupLogParser();
    await this.logParser.watch();
  }

  /**
   * @deprecated Kept for backwards compatibility with custom plugins.
   */
  getAdminPermsBySteamID(steamID) {
    return this.getAdminPermsByAnyID(steamID);
  }

  getAdminPermsByAnyID(anyID) {
    // using this.players directly to keep the function sync
    const player = anyIDToPlayer(anyID, this.players);
    if (player === undefined) return;
    // An admin can be listed by Steam ID in one list and by EOS ID in another.
    const entries = playerIdNames.map((idName) => this.admins[player[idName]]).filter(Boolean);
    if (entries.length > 0) return Object.assign({}, ...entries);
  }

  /**
   * Get ids of every admin that has the permission.
   * @overload
   * @arg {string} perm - permission to filter with.
   * @arg {('steamID'|'eosID'|'anyID')} type - return IDs of selected
   *   type. For <code>'steamID'</code> returns all matching steam IDs
   *   from admins lists plus maps online admins from eosIDs to steamIDs
   *   if both IDs are provided (and vice versa for
   *   <code>'eosID'</code>). For <code>'anyID'</code> returns both
   *   steam and eos IDs as is, no remapping applied.
   * @returns {string[]}
   */ /**
   * Get every admin that has the permission.
   * @overload
   * @arg {string} perm - permission to filter with.
   * @arg {'player'} type - return players instead of just IDs. Returns
   *   only admins that are online.
   * @returns {Player[]}
   */ /**
   * Get steamIDs of every admin that has the permission. This overload
   * exists for compatibility with pre-EOS API and is equivalent to
   * <code>getAdminsWithPermisson(perm, type='steamID')</code>.
   * @overload
   * @arg {string} perm - permission to filter with.
   * @returns {string[]}
   */
  getAdminsWithPermission(perm, type = 'steamID') {
    const steamRgx = /^\d{17}$/;
    const ret = [];
    for (const [anyID, perms] of Object.entries(this.admins)) {
      if (perm in perms) ret.push(anyID);
    }
    let filter = (ID) => ID.match(steamRgx) !== null; // true if steamID
    switch (type) {
      // 1) if admin is registered with steamID and is online then swap to eosID
      // 2) deduplicate output in case same admin was in 2 lists with different IDs
      case 'anyID':
        return [
          ...new Set(
            ret.map((ID) => {
              for (const adm of this.players) {
                if (isPlayerID(ID, adm)) return adm.eosID;
              }
              return ID;
            })
          )
        ];
      case 'player':
        return anyIDsToPlayers(ret, this.players);
      case 'eosID': {
        filter = (ID) => ID.match(steamRgx) === null;
        break;
      }
      case 'steamID':
        break;
      default:
        throw new Error(`Expected type == 'steamID'|'eosID'|'anyID'|'player', got '${type}'.`);
    }
    const matches = [];
    const fails = [];
    ret.forEach((ID) => (filter(ID) ? matches : fails).push(ID));
    if (fails.length) {
      // Players from the Epic Games Store have no Steam ID.
      const remappedIDs = anyIDsToPlayers(fails, this.players)
        .map((player) => player[type])
        .filter(Boolean);
      // deduplicate output after remapping
      return [...new Set(matches.concat(remappedIDs))];
    }
    return matches;
  }

  async updateAdmins() {
    this.admins = await fetchAdminLists(this.options.adminLists);
  }

  async updatePlayerList() {
    // Calls that arrive while an update is running share one follow-up update. A shared update
    // starts after the call, so the caller still gets a list that is newer than its call.
    if (this.updatePlayerListRunning) {
      if (!this.updatePlayerListPending)
        this.updatePlayerListPending = this.updatePlayerListRunning.then(() => {
          this.updatePlayerListPending = null;
          return this.updatePlayerList();
        });
      return this.updatePlayerListPending;
    }

    this.updatePlayerListRunning = this.runUpdatePlayerList().finally(() => {
      this.updatePlayerListRunning = null;
    });
    return this.updatePlayerListRunning;
  }

  async runUpdatePlayerList() {
    if (this.updatePlayerListTimeout) clearTimeout(this.updatePlayerListTimeout);

    Logger.verbose('SquadServer', 1, `Updating player list...`);

    try {
      const oldPlayerInfo = {};
      for (const player of this.players) {
        oldPlayerInfo[player.eosID] = player;
      }

      const players = [];
      for (const player of await this.rcon.getListPlayers(this)) {
        const oldInfo = oldPlayerInfo[player.eosID];
        // What the log says about the player. Damage lines store the controller as `controller`, the
        // join line as `playercontroller`. The store is empty after the log parser was restarted.
        const logInfo = this.logParser.eventStore.players[player.eosID];
        players.push({
          ...oldInfo,
          ...player,
          playercontroller:
            logInfo?.controller ?? logInfo?.playercontroller ?? oldInfo?.playercontroller ?? null,
          suffix: logInfo?.playerSuffix ?? oldInfo?.suffix,
          squad: await this.getSquadByID(player.teamID, player.squadID)
        });
      }

      this.players = players;

      const now = Date.now();
      const currentEOSIDs = new Set(players.map((player) => player.eosID));
      for (const eosID of currentEOSIDs) this.recentlyLeftPlayers.delete(eosID);
      for (const [eosID, player] of Object.entries(oldPlayerInfo))
        if (!currentEOSIDs.has(eosID)) this.recentlyLeftPlayers.set(eosID, { player, leftAt: now });
      for (const [eosID, { leftAt }] of this.recentlyLeftPlayers)
        if (now - leftAt > this.recentlyLeftPlayerRetention) this.recentlyLeftPlayers.delete(eosID);

      for (const player of this.players) {
        const oldInfo = oldPlayerInfo[player.eosID];
        if (oldInfo === undefined) continue;
        if (player.teamID !== oldInfo.teamID)
          this.emit('PLAYER_TEAM_CHANGE', {
            player: player,
            oldTeamID: oldInfo.teamID,
            newTeamID: player.teamID
          });
        if (player.squadID !== oldInfo.squadID)
          this.emit('PLAYER_SQUAD_CHANGE', {
            player: player,
            oldSquadID: oldInfo.squadID,
            newSquadID: player.squadID
          });
      }

      if (this.a2sPlayerCount > 0 && players.length === 0)
        Logger.verbose(
          'SquadServer',
          1,
          `Real Player Count: ${this.a2sPlayerCount} but loaded ${players.length}`
        );

      this.emit('UPDATED_PLAYER_INFORMATION');
    } catch (err) {
      Logger.verbose('SquadServer', 1, 'Failed to update player list.', err);
    }

    Logger.verbose('SquadServer', 1, `Updated player list.`);

    if (this.stopped) return;
    if (this.updatePlayerListTimeout) clearTimeout(this.updatePlayerListTimeout);
    this.updatePlayerListTimeout = setTimeout(this.updatePlayerList, this.updatePlayerListInterval);
  }

  async updateSquadList() {
    // Same coalescing as updatePlayerList.
    if (this.updateSquadListRunning) {
      if (!this.updateSquadListPending)
        this.updateSquadListPending = this.updateSquadListRunning.then(() => {
          this.updateSquadListPending = null;
          return this.updateSquadList();
        });
      return this.updateSquadListPending;
    }

    this.updateSquadListRunning = this.runUpdateSquadList().finally(() => {
      this.updateSquadListRunning = null;
    });
    return this.updateSquadListRunning;
  }

  async runUpdateSquadList() {
    if (this.updateSquadListTimeout) clearTimeout(this.updateSquadListTimeout);

    Logger.verbose('SquadServer', 1, `Updating squad list...`);

    try {
      [this.squads, this.tickets] = await this.rcon.getSquads();
    } catch (err) {
      Logger.verbose('SquadServer', 1, 'Failed to update squad list.', err);
    }

    Logger.verbose('SquadServer', 1, `Updated squad list.`);

    if (this.stopped) return;
    if (this.updateSquadListTimeout) clearTimeout(this.updateSquadListTimeout);
    this.updateSquadListTimeout = setTimeout(this.updateSquadList, this.updateSquadListInterval);
  }

  async updateLayerInformation() {
    if (this.updateLayerInformationTimeout) clearTimeout(this.updateLayerInformationTimeout);

    Logger.verbose('SquadServer', 1, `Updating layer information...`);

    try {
      const currentMap = await this.rcon.getCurrentMap();
      const nextMap = await this.rcon.getNextMap();
      const nextMapToBeVoted = nextMap.toBeVoted;

      const currentLayer = await Layers.getLayerById(currentMap.layer);
      const nextLayer = nextMapToBeVoted ? null : await Layers.getLayerById(nextMap.layer);

      // Until the layers are pulled, every layer is unknown.
      if (this.layerHistory.length === 0 && Layers.pulled) {
        this.layerHistory.unshift({ layer: currentLayer, time: Date.now() });
        this.layerHistory = this.layerHistory.slice(0, this.layerHistoryMaxLength);
      }

      this.currentLayer = currentLayer;
      this.nextLayer = nextLayer;
      this.nextLayerToBeVoted = nextMapToBeVoted;

      this.emit('UPDATED_LAYER_INFORMATION');
    } catch (err) {
      Logger.verbose('SquadServer', 1, 'Failed to update layer information.', err);
    }

    Logger.verbose('SquadServer', 1, `Updated layer information.`);

    if (this.stopped) return;
    // Another call can have set the timer in the meantime.
    clearTimeout(this.updateLayerInformationTimeout);
    this.updateLayerInformationTimeout = setTimeout(
      this.updateLayerInformation,
      this.updateLayerInformationInterval
    );
  }

  updateA2SInformation() {
    return this.updateServerInformation();
  }

  async updateServerInformation() {
    if (this.updateA2SInformationTimeout) clearTimeout(this.updateA2SInformationTimeout);

    Logger.verbose('SquadServer', 1, `Updating server information...`);

    try {
      const rawData = await this.rcon.execute(`ShowServerInfo`);
      Logger.verbose('SquadServer', 3, `Server information raw data`, rawData);
      const data = JSON.parse(rawData);
      Logger.verbose('SquadServer', 2, `Server information data`, data);

      const info = {
        raw: data,
        serverName: data.ServerName_s,

        maxPlayers: parseInt(data.MaxPlayers),
        publicQueueLimit: parseInt(data.PublicQueueLimit_I),
        reserveSlots: parseInt(data.PlayerReserveCount_I),

        playerCount: parseInt(data.PlayerCount_I),
        a2sPlayerCount: parseInt(data.PlayerCount_I),
        publicQueue: parseInt(data.PublicQueue_I),
        reserveQueue: parseInt(data.ReservedQueue_I),

        currentLayer: data.MapName_s,
        nextLayer: data.NextLayer_s,

        teamOne: data.TeamOne_s?.replace(new RegExp(data.MapName_s, 'i'), '') || '',
        teamTwo: data.TeamTwo_s?.replace(new RegExp(data.MapName_s, 'i'), '') || '',

        matchTimeout: parseFloat(data.MatchTimeout_d),
        matchStartTime: this.getMatchStartTimeByPlaytime(data.PLAYTIME_I),
        gameVersion: data.GameVersion_s
      };

      this.serverName = info.serverName;

      this.maxPlayers = info.maxPlayers;
      this.publicSlots = info.maxPlayers - info.reserveSlots;
      this.reserveSlots = info.reserveSlots;

      this.a2sPlayerCount = info.playerCount;
      this.playerCount = info.playerCount;
      this.publicQueue = info.publicQueue;
      this.reserveQueue = info.reserveQueue;

      this.matchTimeout = info.matchTimeout;
      this.matchStartTime = info.matchStartTime;
      this.gameVersion = info.gameVersion;

      // MapName_s is a layer ID (rawName), so it is looked up the same way as in updateLayerInformation.
      if (!this.currentLayer) this.currentLayer = await Layers.getLayerById(info.currentLayer);
      // NextLayer_s is not used as a fallback: after a map change it keeps the previous next
      // layer as a display name, even when ShowNextMap reports that no next map is defined.

      this.emit('UPDATED_A2S_INFORMATION', info);
      this.emit('UPDATED_SERVER_INFORMATION', info);
    } catch (err) {
      Logger.verbose('SquadServer', 1, 'Failed to update server information.', err);
    }

    Logger.verbose('SquadServer', 1, `Updated server information.`);

    if (this.stopped) return;
    // Another call can have set the timer in the meantime.
    clearTimeout(this.updateA2SInformationTimeout);
    this.updateA2SInformationTimeout = setTimeout(
      this.updateA2SInformation,
      this.updateA2SInformationInterval
    );
  }

  async getPlayerByCondition(condition, forceUpdate = false, retry = true) {
    let matches;

    if (!forceUpdate) {
      matches = this.players.filter(condition);
      if (matches.length === 1) return matches[0];

      if (!retry) return null;
    }

    await this.updatePlayerList();

    matches = this.players.filter(condition);
    if (matches.length === 1) return matches[0];

    return null;
  }

  async getSquadByCondition(condition, forceUpdate = false, retry = true) {
    let matches;

    if (!forceUpdate) {
      matches = this.squads.filter(condition);
      if (matches.length === 1) return matches[0];

      if (!retry) return null;
    }

    await this.updateSquadList();

    matches = this.squads.filter(condition);
    if (matches.length === 1) return matches[0];

    return null;
  }

  async getSquadByID(teamID, squadID) {
    if (squadID === null) return null;
    return this.getSquadByCondition(
      (squad) => squad.teamID === teamID && squad.squadID === squadID
    );
  }

  /**
   * @deprecated Kept for backwards compatibility with custom plugins.
   */
  async getPlayerBySteamID(steamID, forceUpdate) {
    return this.getPlayerByCondition((player) => player.steamID === steamID, forceUpdate);
  }

  async getPlayerByEOSID(eosID, forceUpdate) {
    return this.getPlayerByCondition((player) => player.eosID === eosID, forceUpdate);
  }

  async getPlayerByAnyID(anyID, forceUpdate) {
    return this.getPlayerByCondition(
      (player) =>
        Object.entries(player).filter(([parm, val]) => parm.endsWith('ID') && val === anyID).length,
      forceUpdate
    );
  }

  async getPlayerByName(name, forceUpdate) {
    return this.getPlayerByCondition((player) => player.name === name, forceUpdate);
  }

  async getPlayerByNameSuffix(suffix, forceUpdate) {
    return this.getPlayerByCondition((player) => player.suffix === suffix, forceUpdate, false);
  }

  async getPlayerByController(controller, forceUpdate) {
    return this.getPlayerByCondition(
      (player) => player.playercontroller === controller,
      forceUpdate
    );
  }

  async pingSquadJSAPI() {
    clearTimeout(this.pingSquadJSAPITimeout);

    Logger.verbose('SquadServer', 1, 'Pinging SquadJS API...');

    try {
      const payload = {
        // Send information about the server.
        server: {
          host: this.options.host,
          queryPort: this.options.queryPort,

          name: this.serverName,
          playerCount: this.a2sPlayerCount + this.publicQueue + this.reserveQueue
        },

        // Send information about SquadJS.
        squadjs: {
          version: SQUADJS_VERSION,
          logReaderMode: this.options.logReaderMode,

          // Send the plugin config, without secrets, so we can see what plugins they're using.
          plugins: this.plugins.map(publicPluginConfig)
        }
      };

      const { data } = await requestWithTimeout(
        {
          method: 'post',
          url: SQUADJS_API_DOMAIN + '/api/v1/ping',
          data: payload,
          maxContentLength: 1024 * 1024,
          // Behind a proxy, `protocol` is the one of the proxy.
          beforeRedirect: ({ href }) => {
            if (!href.startsWith('https:'))
              throw new Error('Redirected to an address without HTTPS.');
          }
        },
        PING_TIMEOUT
      );

      if (data.error)
        Logger.verbose(
          'SquadServer',
          1,
          `Successfully pinged the SquadJS API. Got back error: ${data.error}`
        );
      else
        Logger.verbose(
          'SquadServer',
          1,
          `Successfully pinged the SquadJS API. Got back message: ${data.message}`
        );
    } catch (err) {
      Logger.verbose('SquadServer', 1, 'Failed to ping the SquadJS API: ', err.message);
    }

    // During the ping, unwatch() or another ping may have been called.
    clearTimeout(this.pingSquadJSAPITimeout);
    if (this.stopped) return;
    this.pingSquadJSAPITimeout = setTimeout(this.pingSquadJSAPI, this.pingSquadJSAPIInterval);
  }

  getMatchStartTimeByPlaytime(playtime) {
    return new Date(Date.now() - +playtime * 1000);
  }
}
