import BasePlugin from './base-plugin.js';

export default class AutoKickUnassigned extends BasePlugin {
  static get description() {
    return (
      'The <code>AutoKickUnassigned</code> plugin will automatically kick players that are not in a squad after a ' +
      'specified ammount of time.'
    );
  }

  static get defaultEnabled() {
    return true;
  }

  static get optionsSpecification() {
    return {
      warningMessage: {
        required: false,
        description: 'Message SquadJS will send to players warning them they will be kicked',
        default: 'Join a squad, you are unassigned and will be kicked'
      },
      kickMessage: {
        required: false,
        description: 'Message to send to players when they are kicked',
        default: 'Unassigned - automatically removed'
      },
      frequencyOfWarnings: {
        required: false,
        description:
          'How often in <b>Seconds</b> should we warn the player about being unassigned?',
        default: 30
      },
      unassignedTimer: {
        required: false,
        description: 'How long in <b>Seconds</b> to wait before a unassigned player is kicked',
        default: 360
      },
      playerThreshold: {
        required: false,
        description:
          'Player count required for AutoKick to start kicking players, set to -1 to disable',
        default: 93
      },
      roundStartDelay: {
        required: false,
        description:
          'Time delay in <b>Seconds</b> from start of the round before AutoKick starts kicking again',
        default: 900
      },
      ignoreAdmins: {
        required: false,
        description:
          '<ul>' +
          '<li><code>true</code>: Admins will <b>NOT</b> be kicked</li>' +
          '<li><code>false</code>: Admins <b>WILL</b> be kicked</li>' +
          '</ul>',
        default: false
      },
      ignoreWhitelist: {
        required: false,
        description:
          '<ul>' +
          '<li><code>true</code>: Reserve slot players will <b>NOT</b> be kicked</li>' +
          '<li><code>false</code>: Reserve slot players <b>WILL</b> be kicked</li>' +
          '</ul>',
        default: false
      },
      finalWarnings: {
        required: false,
        description:
          'Extra warnings in the last seconds before the kick, as a list of seconds before the kick, ' +
          'for example <code>[15, 10, 5]</code>. They are sent in addition to the regular warnings.',
        default: [],
        example: [15, 10, 5]
      }
    };
  }

  /**
   * trackedPlayers[<steam64ID>] = <tracker>
   *
   *  <tracker> = {
   *         player: <playerObj>
   *       warnings: <int>
   *      startTime: <Epoch Date>
   *    warnTimerID: <intervalID>
   *    kickTimerID: <timeoutID>
   *    finalWarningTimerIDs: [<timeoutID>]
   *  }
   */
  constructor(server, options, connectors) {
    super(server, options, connectors);

    this.adminPermission = 'canseeadminchat';
    this.whitelistPermission = 'reserve';

    this.kickTimeout = this.options.unassignedTimer * 1000;
    this.warningInterval = this.options.frequencyOfWarnings * 1000;
    this.gracePeriod = this.options.roundStartDelay * 1000;

    this.trackingListUpdateFrequency = 1 * 60 * 1000; // 1min
    this.cleanUpFrequency = 20 * 60 * 1000; // 20min

    this.betweenRounds = false;
    this.unmounted = false;

    this.trackedPlayers = {};

    this.onNewGame = this.onNewGame.bind(this);
    this.onPlayerSquadChange = this.onPlayerSquadChange.bind(this);
    this.onPlayerDisconnected = this.onPlayerDisconnected.bind(this);
    this.updateTrackingList = this.updateTrackingList.bind(this);
    this.clearDisconnectedPlayers = this.clearDisconnectedPlayers.bind(this);
  }

  async mount() {
    this.unmounted = false;
    this.server.on('NEW_GAME', this.onNewGame);
    this.server.on('PLAYER_SQUAD_CHANGE', this.onPlayerSquadChange);
    this.server.on('PLAYER_DISCONNECTED', this.onPlayerDisconnected);
    this.updateTrackingListInterval = setInterval(
      // Not in the constructor: the kick timer must see the error, so that it does not kick.
      this.catchErrors(this.updateTrackingList),
      this.trackingListUpdateFrequency
    );
    this.clearDisconnectedPlayersInterval = setInterval(
      this.clearDisconnectedPlayers,
      this.cleanUpFrequency
    );
  }

  async unmount() {
    this.server.removeListener('NEW_GAME', this.onNewGame);
    this.server.removeListener('PLAYER_SQUAD_CHANGE', this.onPlayerSquadChange);
    this.server.removeListener('PLAYER_DISCONNECTED', this.onPlayerDisconnected);
    clearInterval(this.updateTrackingListInterval);
    clearInterval(this.clearDisconnectedPlayersInterval);
    clearTimeout(this.gracePeriodTimeout);
    this.betweenRounds = false;
    this.unmounted = true;
    for (const eosID of Object.keys(this.trackedPlayers)) this.untrackPlayer(eosID);
  }

  async onNewGame() {
    this.betweenRounds = true;
    clearTimeout(this.gracePeriodTimeout);
    this.gracePeriodTimeout = setTimeout(() => {
      this.betweenRounds = false;
    }, this.gracePeriod);
    await this.updateTrackingList();
  }

  async onPlayerSquadChange({ player, newSquadID }) {
    if (player.eosID in this.trackedPlayers && newSquadID !== null)
      this.untrackPlayer(player.eosID);
  }

  async onPlayerDisconnected(info) {
    // SquadServer removes the bare ID fields from this event; the ID is only on info.player.
    const eosID = info.player?.eosID;
    if (eosID && eosID in this.trackedPlayers) this.untrackPlayer(eosID);
  }

  async updateTrackingList() {
    const run = !(this.betweenRounds || this.server.players.length < this.options.playerThreshold);

    this.verbose(
      3,
      `Update Tracking List? ${run} (Between rounds: ${
        this.betweenRounds
      }, Below player threshold: ${this.server.players.length < this.options.playerThreshold})`
    );

    if (!run) {
      for (const eosID of Object.keys(this.trackedPlayers)) this.untrackPlayer(eosID);
      return;
    }

    // The server player list refreshes every 30 s. Without a refresh here, a player who left a few seconds
    // ago is still listed as unassigned and is tracked again after PLAYER_DISCONNECTED untracked them.
    await this.server.updatePlayerList();
    // The plugin was unmounted or a new game started while the player list was updated.
    if (this.unmounted || this.betweenRounds) return;
    await this.clearDisconnectedPlayers();

    const admins = this.server.getAdminsWithPermission(this.adminPermission, 'eosID');
    const whitelist = this.server.getAdminsWithPermission(this.whitelistPermission, 'eosID');

    // loop through players on server and start tracking players not in a squad
    for (const player of this.server.players) {
      const isTracked = player.eosID in this.trackedPlayers;
      const isUnassigned = player.squadID === null;
      const isAdmin = admins.includes(player.eosID);
      const isWhitelist = whitelist.includes(player.eosID);

      // tracked player joined a squad remove them (redundant afer adding PLAYER_SQUAD_CHANGE, keeping for now)
      if (!isUnassigned && isTracked) this.untrackPlayer(player.eosID);

      if (!isUnassigned) continue;

      if (isAdmin) this.verbose(2, `Admin is Unassigned: ${player.name}`);
      if (isAdmin && this.options.ignoreAdmins) continue;

      if (isWhitelist) this.verbose(2, `Whitelist player is Unassigned: ${player.name}`);
      if (isWhitelist && this.options.ignoreWhitelist) continue;

      // start tracking player
      if (!isTracked) this.trackedPlayers[player.eosID] = this.trackPlayer({ player });
    }
  }

  async clearDisconnectedPlayers() {
    const onlineEosIDs = new Set(this.server.players.map((player) => player.eosID));
    // TRACK
    for (const eosID of Object.keys(this.trackedPlayers))
      if (!onlineEosIDs.has(eosID)) this.untrackPlayer(eosID);
  }

  msFormat(ms) {
    // take in generic # of ms and return formatted MM:SS
    let min = Math.floor((ms / 1000 / 60) << 0);
    let sec = Math.floor((ms / 1000) % 60);
    min = ('' + min).padStart(2, '0');
    sec = ('' + sec).padStart(2, '0');
    return `${min}:${sec}`;
  }

  trackPlayer(info) {
    this.verbose(2, `Tracking: ${info.player.name}`);

    const tracker = {
      player: info.player,
      warnings: 0,
      startTime: Date.now()
    };

    // tracker.warnings also counts the final warnings, so it does not tell the time left.
    let regularWarnings = 0;

    // continuously warn player at rate set in options; an interval of 0 would warn every millisecond
    if (this.warningInterval > 0)
      tracker.warnTimerID = setInterval(async () => {
        const msLeft = this.kickTimeout - this.warningInterval * ++regularWarnings;

        // clear on last warning
        if (msLeft < this.warningInterval + 1) clearInterval(tracker.warnTimerID);

        const timeLeft = this.msFormat(msLeft);
        this.server.rcon.warn(tracker.player.eosID, `${this.options.warningMessage} - ${timeLeft}`);
        this.verbose(2, `Warning: ${tracker.player.name} (${timeLeft})`);
        tracker.warnings++;
      }, this.warningInterval);

    // extra warnings in the last seconds before the kick
    tracker.finalWarningTimerIDs = [];
    for (const secondsLeft of this.options.finalWarnings) {
      const msLeft = secondsLeft * 1000;
      if (msLeft <= 0 || msLeft >= this.kickTimeout) continue;

      // Regular warnings are sent every warningInterval after tracking starts; skip those times.
      const msAfterStart = this.kickTimeout - msLeft;
      if (msAfterStart % this.warningInterval === 0) continue;

      const timerID = setTimeout(() => {
        const timeLeft = this.msFormat(msLeft);
        this.server.rcon.warn(tracker.player.eosID, `${this.options.warningMessage} - ${timeLeft}`);
        this.verbose(2, `Warning: ${tracker.player.name} (${timeLeft})`);
        tracker.warnings++;
      }, msAfterStart);
      tracker.finalWarningTimerIDs.push(timerID);
    }

    // set timeout to kick player
    const kick = async () => {
      // ensures player is still Unassigned
      await this.updateTrackingList();

      // return if player in tracker was removed from list, or was removed and is tracked again
      if (this.trackedPlayers[tracker.player.eosID] !== tracker) return;

      this.server.rcon.kick(info.player.eosID, this.options.kickMessage);
      this.server.emit('PLAYER_AUTO_KICKED', {
        player: tracker.player,
        warnings: tracker.warnings,
        startTime: tracker.startTime
      });
      this.verbose(1, `Kicked: ${tracker.player.name}`);
      this.untrackPlayer(tracker.player.eosID);
    };
    tracker.kickTimerID = setTimeout(this.catchErrors(kick), this.kickTimeout);

    return tracker;
  }

  untrackPlayer(eosID) {
    const tracker = this.trackedPlayers[eosID];
    clearInterval(tracker.warnTimerID);
    clearTimeout(tracker.kickTimerID);
    for (const timerID of tracker.finalWarningTimerIDs) clearTimeout(timerID);
    delete this.trackedPlayers[eosID];
    this.verbose(2, `unTrack: ${tracker.player.name}`);
  }
}
