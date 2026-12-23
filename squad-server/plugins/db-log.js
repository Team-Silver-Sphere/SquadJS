import Sequelize from 'sequelize';

import BasePlugin from './base-plugin.js';

const { DataTypes, Op, QueryTypes, UniqueConstraintError } = Sequelize;

const MIGRATION_LOCK_TIMEOUT_SECONDS = 5;
const MIGRATION_LOCK_ATTEMPTS = 6;
const MIGRATION_DIALECTS = ['mysql', 'mariadb', 'postgres', 'sqlite'];
const MIGRATION_BATCH_SIZE = 1000;
const PLAYER_SAVE_ATTEMPTS = 5;
const SYNC_ATTEMPTS = 10;

export default class DBLog extends BasePlugin {
  static get description() {
    return (
      'The <code>mysql-log</code> plugin will log various server statistics and events to a database. This is great ' +
      'for server performance monitoring and/or player stat tracking.' +
      '\n\n' +
      'Grafana:\n' +
      '<ul><li> <a href="https://grafana.com/">Grafana</a> is a cool way of viewing server statistics stored in the database.</li>\n' +
      '<li>Install Grafana.</li>\n' +
      '<li>Add your database as a datasource named <code>SquadJS</code>.</li>\n' +
      '<li>Import the <a href="https://github.com/Team-Silver-Sphere/SquadJS/blob/master/squad-server/templates/SquadJS-Dashboard-v2.json">SquadJS Dashboard</a> to get a preconfigured MySQL only Grafana dashboard.</li>\n' +
      '<li>Install any missing Grafana plugins.</li></ul>'
    );
  }

  static get defaultEnabled() {
    return false;
  }

  static get optionsSpecification() {
    return {
      database: {
        required: true,
        connector: 'sequelize',
        description: 'The Sequelize connector to log server information to.',
        default: 'mysql'
      },
      overrideServerID: {
        required: false,
        description: 'A overridden server ID.',
        default: null
      }
    };
  }

  constructor(server, options, connectors) {
    super(server, options, connectors);

    this.models = {};

    this.createModel('Server', {
      id: {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true
      },
      name: {
        type: DataTypes.STRING
      }
    });

    this.createModel('Match', {
      id: {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true
      },
      dlc: {
        type: DataTypes.STRING
      },
      mapClassname: {
        type: DataTypes.STRING
      },
      layerClassname: {
        type: DataTypes.STRING
      },
      map: {
        type: DataTypes.STRING
      },
      layer: {
        type: DataTypes.STRING
      },
      startTime: {
        type: DataTypes.DATE,
        notNull: true
      },
      endTime: {
        type: DataTypes.DATE
      },
      winner: {
        type: DataTypes.STRING
      }
    });

    this.createModel('TickRate', {
      id: {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true
      },
      time: {
        type: DataTypes.DATE,
        notNull: true
      },
      tickRate: {
        type: DataTypes.FLOAT,
        notNull: true
      }
    });

    this.createModel('PlayerCount', {
      id: {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true
      },
      time: {
        type: DataTypes.DATE,
        notNull: true,
        defaultValue: DataTypes.NOW
      },
      players: {
        type: DataTypes.INTEGER,
        notNull: true
      },
      publicQueue: {
        type: DataTypes.INTEGER,
        notNull: true
      },
      reserveQueue: {
        type: DataTypes.INTEGER,
        notNull: true
      }
    });

    this.createModel(
      'SteamUser',
      {
        steamID: {
          type: DataTypes.STRING,
          primaryKey: true
        },
        lastName: {
          type: DataTypes.STRING
        }
      },
      {
        charset: 'utf8mb4',
        collate: 'utf8mb4_unicode_ci'
      }
    );

    // A row means that all SteamUsers are in Players. The table exists only in databases with SteamUsers.
    this.createModel('SteamUserMigration', {
      id: {
        type: DataTypes.INTEGER,
        primaryKey: true,
        autoIncrement: true
      },
      time: {
        type: DataTypes.DATE,
        notNull: true,
        defaultValue: DataTypes.NOW
      }
    });

    this.createModel(
      'Player',
      {
        id: {
          type: DataTypes.INTEGER,
          primaryKey: true,
          autoIncrement: true
        },
        eosID: {
          type: DataTypes.STRING,
          unique: true
        },
        steamID: {
          type: DataTypes.STRING,
          notNull: true,
          unique: true
        },
        lastName: {
          type: DataTypes.STRING
        },
        lastIP: {
          type: DataTypes.STRING
        }
      },
      {
        charset: 'utf8mb4',
        collate: 'utf8mb4_unicode_ci',
        indexes: [
          {
            fields: ['eosID']
          },
          {
            fields: ['steamID']
          }
        ]
      }
    );

    this.createModel(
      'Wound',
      {
        id: {
          type: DataTypes.INTEGER,
          primaryKey: true,
          autoIncrement: true
        },
        time: {
          type: DataTypes.DATE,
          notNull: true
        },
        victimName: {
          type: DataTypes.STRING
        },
        victimEosID: {
          type: DataTypes.STRING
        },
        victimTeamID: {
          type: DataTypes.INTEGER
        },
        victimSquadID: {
          type: DataTypes.INTEGER
        },
        attackerName: {
          type: DataTypes.STRING
        },
        attackerEosID: {
          type: DataTypes.STRING
        },
        attackerTeamID: {
          type: DataTypes.INTEGER
        },
        attackerSquadID: {
          type: DataTypes.INTEGER
        },
        damage: {
          type: DataTypes.FLOAT
        },
        weapon: {
          type: DataTypes.STRING
        },
        teamkill: {
          type: DataTypes.BOOLEAN
        }
      },
      {
        charset: 'utf8mb4',
        collate: 'utf8mb4_unicode_ci',
        // The player columns reference DBLog_Players.steamID with ON UPDATE CASCADE. Without these
        // indexes, every Player upsert scans this table once per foreign key on SQLite.
        indexes: [
          {
            fields: ['attacker']
          },
          {
            fields: ['victim']
          },
          {
            fields: ['attackerEosID']
          },
          {
            fields: ['victimEosID']
          }
        ]
      }
    );

    this.createModel(
      'Death',
      {
        id: {
          type: DataTypes.INTEGER,
          primaryKey: true,
          autoIncrement: true
        },
        time: {
          type: DataTypes.DATE,
          notNull: true
        },
        woundTime: {
          type: DataTypes.DATE
        },
        victimName: {
          type: DataTypes.STRING
        },
        victimEosID: {
          type: DataTypes.STRING
        },
        victimTeamID: {
          type: DataTypes.INTEGER
        },
        victimSquadID: {
          type: DataTypes.INTEGER
        },
        attackerName: {
          type: DataTypes.STRING
        },
        attackerEosID: {
          type: DataTypes.STRING
        },
        attackerTeamID: {
          type: DataTypes.INTEGER
        },
        attackerSquadID: {
          type: DataTypes.INTEGER
        },
        damage: {
          type: DataTypes.FLOAT
        },
        weapon: {
          type: DataTypes.STRING
        },
        teamkill: {
          type: DataTypes.BOOLEAN
        }
      },
      {
        charset: 'utf8mb4',
        collate: 'utf8mb4_unicode_ci',
        indexes: [
          {
            fields: ['attacker']
          },
          {
            fields: ['victim']
          },
          {
            fields: ['attackerEosID']
          },
          {
            fields: ['victimEosID']
          }
        ]
      }
    );

    this.createModel(
      'Revive',
      {
        id: {
          type: DataTypes.INTEGER,
          primaryKey: true,
          autoIncrement: true
        },
        time: {
          type: DataTypes.DATE,
          notNull: true
        },
        woundTime: {
          type: DataTypes.DATE
        },
        victimName: {
          type: DataTypes.STRING
        },
        victimEosID: {
          type: DataTypes.STRING
        },
        victimTeamID: {
          type: DataTypes.INTEGER
        },
        victimSquadID: {
          type: DataTypes.INTEGER
        },
        attackerName: {
          type: DataTypes.STRING
        },
        attackerEosID: {
          type: DataTypes.STRING
        },
        attackerTeamID: {
          type: DataTypes.INTEGER
        },
        attackerSquadID: {
          type: DataTypes.INTEGER
        },
        damage: {
          type: DataTypes.FLOAT
        },
        weapon: {
          type: DataTypes.STRING
        },
        teamkill: {
          type: DataTypes.BOOLEAN
        },
        reviverName: {
          type: DataTypes.STRING
        },
        reviverEosID: {
          type: DataTypes.STRING
        },
        reviverTeamID: {
          type: DataTypes.INTEGER
        },
        reviverSquadID: {
          type: DataTypes.INTEGER
        }
      },
      {
        charset: 'utf8mb4',
        collate: 'utf8mb4_unicode_ci',
        indexes: [
          {
            fields: ['attacker']
          },
          {
            fields: ['victim']
          },
          {
            fields: ['reviver']
          },
          {
            fields: ['attackerEosID']
          },
          {
            fields: ['victimEosID']
          },
          {
            fields: ['reviverEosID']
          }
        ]
      }
    );

    this.models.Server.hasMany(this.models.TickRate, {
      foreignKey: { name: 'server', allowNull: false },
      onDelete: 'CASCADE'
    });

    this.models.Server.hasMany(this.models.PlayerCount, {
      foreignKey: { name: 'server', allowNull: false },
      onDelete: 'CASCADE'
    });

    this.models.Server.hasMany(this.models.Match, {
      foreignKey: { name: 'server', allowNull: false },
      onDelete: 'CASCADE'
    });

    this.models.Server.hasMany(this.models.Wound, {
      foreignKey: { name: 'server', allowNull: false },
      onDelete: 'CASCADE'
    });

    this.models.Server.hasMany(this.models.Death, {
      foreignKey: { name: 'server', allowNull: false },
      onDelete: 'CASCADE'
    });

    this.models.Server.hasMany(this.models.Revive, {
      foreignKey: { name: 'server', allowNull: false },
      onDelete: 'CASCADE'
    });

    this.models.Player.hasMany(this.models.Wound, {
      sourceKey: 'steamID',
      foreignKey: { name: 'attacker' },
      onDelete: 'CASCADE'
    });

    this.models.Player.hasMany(this.models.Wound, {
      sourceKey: 'steamID',
      foreignKey: { name: 'victim' },
      onDelete: 'CASCADE'
    });

    this.models.Player.hasMany(this.models.Death, {
      sourceKey: 'steamID',
      foreignKey: { name: 'attacker' },
      onDelete: 'CASCADE'
    });

    this.models.Player.hasMany(this.models.Death, {
      sourceKey: 'steamID',
      foreignKey: { name: 'victim' },
      onDelete: 'CASCADE'
    });

    this.models.Player.hasMany(this.models.Revive, {
      sourceKey: 'steamID',
      foreignKey: { name: 'attacker' },
      onDelete: 'CASCADE'
    });

    this.models.Player.hasMany(this.models.Revive, {
      sourceKey: 'steamID',
      foreignKey: { name: 'victim' },
      onDelete: 'CASCADE'
    });

    this.models.Player.hasMany(this.models.Revive, {
      sourceKey: 'steamID',
      foreignKey: { name: 'reviver' },
      onDelete: 'CASCADE'
    });

    this.models.Match.hasMany(this.models.TickRate, {
      foreignKey: { name: 'match' },
      onDelete: 'CASCADE'
    });

    this.models.Match.hasMany(this.models.PlayerCount, {
      foreignKey: { name: 'match' },
      onDelete: 'CASCADE'
    });

    this.models.Match.hasMany(this.models.Wound, {
      foreignKey: { name: 'match' },
      onDelete: 'CASCADE'
    });

    this.models.Match.hasMany(this.models.Death, {
      foreignKey: { name: 'match' },
      onDelete: 'CASCADE'
    });

    this.models.Match.hasMany(this.models.Revive, {
      foreignKey: { name: 'match' },
      onDelete: 'CASCADE'
    });

    this.onTickRate = this.catchErrors(this.onTickRate);
    this.onUpdatedA2SInformation = this.catchErrors(this.onUpdatedA2SInformation);
    this.onNewGame = this.catchErrors(this.onNewGame);
    this.onPlayerConnected = this.catchErrors(this.onPlayerConnected);
    this.onPlayerWounded = this.catchErrors(this.onPlayerWounded);
    this.onPlayerDied = this.catchErrors(this.onPlayerDied);
    this.onPlayerRevived = this.catchErrors(this.onPlayerRevived);
    this.migrateSteamUsersIntoPlayers = this.migrateSteamUsersIntoPlayers.bind(this);
    this.dropAllForeignKeys = this.dropAllForeignKeys.bind(this);
  }

  catchErrors(handler) {
    // Nothing awaits an event handler, so an error in one (a database restart, a deadlock) is an unhandled
    // rejection, which ends the process.
    return async (...args) => {
      try {
        await handler.apply(this, args);
      } catch (error) {
        this.verbose(
          1,
          `${handler.name} failed, the event is not saved: ${this.describeError(error)}`
        );
      }
    };
  }

  describeError(error) {
    // The message of a Sequelize error can be as short as "Validation error", its parent is the database error.
    return `${error.name}: ${error.parent?.message || error.message}`;
  }

  createModel(name, schema, options = {}) {
    this.models[name] = this.options.database.define(`DBLog_${name}`, schema, {
      timestamps: false,
      ...options
    });
  }

  getPlayerConflictFields(player) {
    // Players from the Epic Games Store have no Steam ID. A NULL steamID never conflicts, so their upsert
    // would insert a second row and fail on the unique eosID.
    return player.steamID ? ['steamID'] : ['eosID'];
  }

  async savePlayer(player, values = {}) {
    for (let attempt = 1; ; attempt++) {
      try {
        if (player.eosID && player.steamID) await this.linkPlayerIDs(player);
        await this.models.Player.upsert(
          { eosID: player.eosID, steamID: player.steamID, lastName: player.name, ...values },
          { conflictFields: this.getPlayerConflictFields(player) }
        );
        return;
      } catch (error) {
        // Another event or another instance can save the same player between or during these queries.
        const isConflict = error instanceof UniqueConstraintError || this.isDeadlock(error);
        if (!isConflict || attempt === PLAYER_SAVE_ATTEMPTS) throw error;
      }
    }
  }

  async linkPlayerIDs({ eosID, steamID }) {
    // The upsert finds the player by Steam ID. When another row has the EOS ID, it fails on the unique eosID,
    // or on MySQL and MariaDB, which match a row on any unique column, it can update that row instead.
    const { Player } = this.models;
    const row = await Player.findOne({ where: { eosID } });
    if (!row || row.steamID === steamID) return;

    // The condition on the Steam ID leaves the row alone when another event changed it in the meantime.
    const where = { id: row.id, steamID: row.steamID };
    if (!row.steamID) {
      if (!(await Player.count({ where: { steamID } }))) {
        await Player.update({ steamID }, { where });
        return;
      }
      // The player has two rows, one for each ID.
      await Player.update({ lastIP: row.lastIP }, { where: { steamID, lastIP: null } });
    }
    // The row stays without its EOS ID, because other tables can reference it. Wounds, deaths and revives
    // reference the Steam ID, and tables of custom plugins can reference the id. They should not reference the
    // EOS ID: the database sets such a reference to NULL here.
    await Player.update({ eosID: null }, { where });
  }

  async prepareToMount() {
    await this.syncTable(this.models.Server);
    await this.syncTable(this.models.Match);
    await this.syncTable(this.models.TickRate);
    await this.syncTable(this.models.PlayerCount);
    await this.syncTable(this.models.SteamUser);
    await this.addColumnsAndIndexes();
    await this.syncTable(this.models.Player);
    await this.syncTable(this.models.Wound);
    await this.syncTable(this.models.Death);
    await this.syncTable(this.models.Revive);
  }

  async syncTable(model) {
    for (let attempt = 1; ; attempt++) {
      try {
        await model.sync();
        return;
      } catch (error) {
        // sync() looks for a missing table or index before it creates it. Another instance that starts at the same
        // time can create it in between, and then the next attempt finds it.
        if (this.isDuplicateError(error) && attempt < SYNC_ATTEMPTS) continue;

        // sync() adds missing indexes to an existing table, which the database user may not have the right to do. Rows
        // can be saved without the indexes, but not without the table.
        if (!this.isPermissionError(error) || error.sql?.startsWith('CREATE TABLE')) throw error;
        this.verbose(
          1,
          `Unable to add indexes to ${model.tableName}: ${error.message}. Continuing without them.`
        );
        return;
      }
    }
  }

  async mount() {
    await this.migrateSteamUsersIntoPlayers();

    await this.models.Server.upsert({
      id: this.options.overrideServerID || this.server.id,
      name: this.server.serverName
    });

    this.match = await this.models.Match.findOne({
      where: { server: this.options.overrideServerID || this.server.id, endTime: null }
    });
    if (this.match && this.isOtherLayer(this.match)) await this.closeMissedMatch();

    this.server.on('TICK_RATE', this.onTickRate);
    this.server.on('UPDATED_A2S_INFORMATION', this.onUpdatedA2SInformation);
    this.server.on('NEW_GAME', this.onNewGame);
    this.server.on('PLAYER_CONNECTED', this.onPlayerConnected);
    this.server.on('PLAYER_WOUNDED', this.onPlayerWounded);
    this.server.on('PLAYER_DIED', this.onPlayerDied);
    this.server.on('PLAYER_REVIVED', this.onPlayerRevived);
  }

  isOtherLayer(match) {
    // Compares only layers in the layer list: the class name from the log and the one from the list are the same
    // for those. A mod layer can be missing from the list, or be listed under another name.
    // A new match on the same layer is not noticed. server.matchStartTime does not tell it from a match that is
    // still running: it is the local clock minus the play time from the server, and startTime comes from the log.
    // They differ by hours when the log has local times, or when the play time does not count from the map load.
    const { currentLayer } = this.server;
    return Boolean(
      match.layer && currentLayer?.classname && currentLayer.classname !== match.layerClassname
    );
  }

  async closeMissedMatch() {
    // The map changed while SquadJS was not running. The match ended before the current one started. Like at the
    // first start, events have no match until the next NEW_GAME.
    const { matchStartTime, currentLayer } = this.server;
    const endTime = matchStartTime > this.match.startTime ? matchStartTime : new Date();
    this.verbose(
      1,
      `Closing match ${this.match.id} on ${this.match.layerClassname}: the server is now on ${currentLayer.classname}.`
    );
    await this.models.Match.update(
      { endTime },
      { where: { server: this.options.overrideServerID || this.server.id, endTime: null } }
    );
    this.match = null;
  }

  async unmount() {
    this.server.removeListener('TICK_RATE', this.onTickRate);
    this.server.removeListener('UPDATED_A2S_INFORMATION', this.onUpdatedA2SInformation);
    this.server.removeListener('NEW_GAME', this.onNewGame);
    this.server.removeListener('PLAYER_CONNECTED', this.onPlayerConnected);
    this.server.removeListener('PLAYER_WOUNDED', this.onPlayerWounded);
    this.server.removeListener('PLAYER_DIED', this.onPlayerDied);
    this.server.removeListener('PLAYER_REVIVED', this.onPlayerRevived);
  }

  async onTickRate(info) {
    await this.models.TickRate.create({
      server: this.options.overrideServerID || this.server.id,
      match: this.match ? this.match.id : null,
      time: info.time,
      tickRate: info.tickRate
    });
  }

  async onUpdatedA2SInformation(info) {
    await this.models.PlayerCount.create({
      server: this.options.overrideServerID || this.server.id,
      match: this.match ? this.match.id : null,
      players: info.a2sPlayerCount,
      publicQueue: info.publicQueue,
      reserveQueue: info.reserveQueue
    });
  }

  async onNewGame(info) {
    const { Match } = this.models;
    const where = { server: this.options.overrideServerID || this.server.id, endTime: null };
    const matchEnd = { endTime: info.time, winner: info.winner };
    // The end that the database did not save at an earlier NEW_GAME. That match is still open, and would get the end
    // time and winner of a later one.
    const { missedMatchEnd } = this;
    this.missedMatchEnd = missedMatchEnd || matchEnd;
    try {
      // An error here comes up again in the next query, unless the database refuses these values. They must not keep
      // later matches from being saved.
      if (missedMatchEnd) await Match.update(missedMatchEnd, { where }).catch(() => {});
      await Match.update(matchEnd, { where });
      this.missedMatchEnd = null;

      this.match = await Match.create({
        server: this.options.overrideServerID || this.server.id,
        dlc: info.dlc,
        mapClassname: info.mapClassname,
        layerClassname: info.layerClassname,
        map: info.layer ? info.layer.map.name : null,
        layer: info.layer ? info.layer.name : null,
        startTime: info.time
      });
    } catch (error) {
      // The events of this match do not belong to the previous one.
      this.match = null;
      throw error;
    }
  }

  async onPlayerWounded(info) {
    if (info.attacker) await this.savePlayer(info.attacker);
    if (info.victim) await this.savePlayer(info.victim);

    await this.models.Wound.create({
      server: this.options.overrideServerID || this.server.id,
      match: this.match ? this.match.id : null,
      time: info.time,
      victim: info.victim ? info.victim.steamID : null,
      victimName: info.victim ? info.victim.name : null,
      victimEosID: info.victim ? info.victim.eosID : null,
      victimTeamID: info.victim ? info.victim.teamID : null,
      victimSquadID: info.victim ? info.victim.squadID : null,
      attacker: info.attacker ? info.attacker.steamID : null,
      attackerName: info.attacker ? info.attacker.name : null,
      attackerEosID: info.attacker ? info.attacker.eosID : null,
      attackerTeamID: info.attacker ? info.attacker.teamID : null,
      attackerSquadID: info.attacker ? info.attacker.squadID : null,
      damage: info.damage,
      weapon: info.weapon,
      teamkill: info.teamkill
    });
  }

  async onPlayerDied(info) {
    if (info.attacker) await this.savePlayer(info.attacker);
    if (info.victim) await this.savePlayer(info.victim);

    await this.models.Death.create({
      server: this.options.overrideServerID || this.server.id,
      match: this.match ? this.match.id : null,
      time: info.time,
      woundTime: info.woundTime,
      victim: info.victim ? info.victim.steamID : null,
      victimName: info.victim ? info.victim.name : null,
      victimEosID: info.victim ? info.victim.eosID : null,
      victimTeamID: info.victim ? info.victim.teamID : null,
      victimSquadID: info.victim ? info.victim.squadID : null,
      attacker: info.attacker ? info.attacker.steamID : null,
      attackerName: info.attacker ? info.attacker.name : null,
      attackerEosID: info.attacker ? info.attacker.eosID : null,
      attackerTeamID: info.attacker ? info.attacker.teamID : null,
      attackerSquadID: info.attacker ? info.attacker.squadID : null,
      damage: info.damage,
      weapon: info.weapon,
      teamkill: info.teamkill
    });
  }

  async onPlayerRevived(info) {
    if (info.attacker) await this.savePlayer(info.attacker);
    if (info.victim) await this.savePlayer(info.victim);
    if (info.reviver) await this.savePlayer(info.reviver);

    await this.models.Revive.create({
      server: this.options.overrideServerID || this.server.id,
      match: this.match ? this.match.id : null,
      time: info.time,
      woundTime: info.woundTime,
      victim: info.victim ? info.victim.steamID : null,
      victimName: info.victim ? info.victim.name : null,
      victimEosID: info.victim ? info.victim.eosID : null,
      victimTeamID: info.victim ? info.victim.teamID : null,
      victimSquadID: info.victim ? info.victim.squadID : null,
      attacker: info.attacker ? info.attacker.steamID : null,
      attackerName: info.attacker ? info.attacker.name : null,
      attackerEosID: info.attacker ? info.attacker.eosID : null,
      attackerTeamID: info.attacker ? info.attacker.teamID : null,
      attackerSquadID: info.attacker ? info.attacker.squadID : null,
      damage: info.damage,
      weapon: info.weapon,
      teamkill: info.teamkill,
      reviver: info.reviver ? info.reviver.steamID : null,
      reviverName: info.reviver ? info.reviver.name : null,
      reviverEosID: info.reviver ? info.reviver.eosID : null,
      reviverTeamID: info.reviver ? info.reviver.teamID : null,
      reviverSquadID: info.reviver ? info.reviver.squadID : null
    });
  }

  async onPlayerConnected(info) {
    // The player can be missing from the player list, for example when they leave while they join.
    if (!info.player) return;

    await this.savePlayer(info.player, { lastIP: info.ip });
  }

  async addColumnsAndIndexes() {
    // Tables created before the EOS ID columns existed get them here, because sync() does not add missing columns.
    // It adds missing indexes, but waits for a lock without a limit, so they are added here too.
    const queryInterface = this.options.database.getQueryInterface();
    // Only on Postgres, names that differ just in upper and lower case are different columns.
    const isPostgres = this.options.database.getDialect() === 'postgres';
    const toKey = (column) => (isPostgres ? column : column.toLowerCase());

    for (const modelName of ['Player', 'Wound', 'Death', 'Revive']) {
      const model = this.models[modelName];
      const { tableName } = model;
      const table = await this.findTable(model);
      if (!table) continue;

      const columns = Object.keys(model.tableAttributes).filter((column) =>
        column.endsWith('EosID')
      );
      const findMissing = async () => {
        const existingColumns = (await this.findColumns(table)).map(toKey);
        // By name, like sync() does it.
        const existingIndexes = (await queryInterface.showIndex(table)).map((index) => index.name);
        return {
          columns: columns.filter((column) => !existingColumns.includes(toKey(column))),
          indexes: model._indexes.filter((index) => !existingIndexes.includes(index.name))
        };
      };

      const missing = await findMissing();
      if (missing.columns.length === 0 && missing.indexes.length === 0) continue;

      this.verbose(
        1,
        `Adding columns and indexes to ${tableName}. Indexing existing rows can take a while on a large table.`
      );

      try {
        for (const column of missing.columns)
          await this.runMigrationStep(
            tableName,
            (options) =>
              queryInterface.addColumn(table, column, model.tableAttributes[column], options),
            async () => !(await findMissing()).columns.includes(column)
          );
        for (const index of missing.indexes)
          await this.runMigrationStep(
            tableName,
            (options) => queryInterface.addIndex(table, { ...options, ...index }),
            async () => !(await findMissing()).indexes.includes(index)
          );
      } catch (error) {
        if (this.isPermissionError(error)) {
          // The database user can have the right to save rows, but not to change the table. Without the missing
          // columns in the model, rows are saved like in older versions. syncTable() reports missing indexes.
          const { columns: missingColumns } = await findMissing();
          for (const column of missingColumns) model.removeAttribute(column);
          if (missingColumns.length > 0)
            this.verbose(
              1,
              `Unable to add EOS ID columns to ${tableName}: ${error.message}. No EOS IDs are saved in this table.`
            );
          continue;
        }
        if (this.isLockError(error))
          this.verbose(
            1,
            `Unable to add columns and indexes to ${tableName}: another query held a lock on the table in ` +
              `${MIGRATION_LOCK_ATTEMPTS} attempts of ${MIGRATION_LOCK_TIMEOUT_SECONDS} seconds. Restart SquadJS to try again.`
          );
        else this.verbose(1, `Unable to add columns and indexes to ${tableName}: ${error.message}`);
        throw error;
      }

      this.verbose(1, `Added columns and indexes to ${tableName}.`);
    }
  }

  async findTable(model) {
    // Returns the existing table that sync() uses, for the methods of the query interface, or null without one.
    // tableExists() alone is not enough: it finds no table with the Sequelize option "schema" on MariaDB and SQLite,
    // and on Postgres it looks only in the schema "public", while a query finds a table in every schema of the
    // search_path.
    const database = this.options.database;
    const queryInterface = database.getQueryInterface();
    const table = model.getTableName();

    if (database.getDialect() === 'postgres') {
      // When tableExists() is false, sync() creates the table in the first schema of the search_path. A later schema
      // can have the tables of another role, which this role may not read or change.
      const [found] = await database.query(
        'SELECT c.relname AS "tableName", n.nspname AS "schema" FROM pg_class c ' +
          'JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = to_regclass(:table) ' +
          "AND has_any_column_privilege(c.oid, 'SELECT') AND (:exists OR n.nspname = current_schema())",
        {
          replacements: {
            table: queryInterface.queryGenerator.quoteTable(table),
            exists: await queryInterface.tableExists(table)
          },
          type: QueryTypes.SELECT
        }
      );
      return found || null;
    }

    return (await this.findColumns(table)).length > 0 ? table : null;
  }

  async findColumns(table) {
    // Returns the names of the columns, or none without the table. This is the query of describeTable(), which also
    // reads the indexes on SQLite. There it fails when an index is on an expression, or when another instance adds a
    // column and its index at the same time.
    const database = this.options.database;
    const { tableName, schema, delimiter } = table.tableName ? table : { tableName: table };
    const sql = database
      .getQueryInterface()
      .queryGenerator.describeTableQuery(tableName, schema, delimiter);
    try {
      return Object.keys(await database.query(sql, { type: QueryTypes.DESCRIBE }));
    } catch (error) {
      if (error.parent?.code === 'ER_NO_SUCH_TABLE') return [];
      throw error;
    }
  }

  async runMigrationStep(tableName, step, isDone) {
    await this.repeatOnLockError(tableName, () => this.runWithLockTimeout(step), isDone);
  }

  async repeatOnLockError(tableName, step, isDone) {
    for (let attempt = 1; ; attempt++) {
      try {
        await step();
        return;
      } catch (error) {
        // Several SquadJS instances can share one database and start at the same time, so a step that fails
        // because another instance already did it counts as done.
        if (await isDone()) {
          this.verbose(1, `${tableName} was changed by another instance: ${error.message}`);
          return;
        }
        if (!this.isLockError(error) || attempt === MIGRATION_LOCK_ATTEMPTS) throw error;
        this.verbose(
          1,
          `Another query holds a lock on ${tableName} (attempt ${attempt} of ${MIGRATION_LOCK_ATTEMPTS}): ${error.message}`
        );
      }
    }
  }

  async runWithLockTimeout(step) {
    // ALTER TABLE waits for a lock that a long query on the table can hold, and while it waits, new queries on
    // the table wait behind it. A short limit with several attempts keeps that wait short for other instances.
    const database = this.options.database;
    const dialect = database.getDialect();

    if (dialect === 'postgres')
      return database.transaction(async (transaction) => {
        // SET LOCAL ends with the transaction.
        await database.query(`SET LOCAL lock_timeout = '${MIGRATION_LOCK_TIMEOUT_SECONDS}s'`, {
          transaction
        });
        await step({ transaction });
      });

    if (dialect === 'mysql' || dialect === 'mariadb')
      return database.transaction(async (transaction) => {
        // lock_wait_timeout is a session variable, so the transaction keeps the step on one connection, and the
        // previous value goes back before the connection returns to the pool.
        const [{ previous }] = await database.query(
          'SELECT @@SESSION.lock_wait_timeout AS previous',
          { transaction, type: QueryTypes.SELECT }
        );
        await database.query(`SET SESSION lock_wait_timeout = ${MIGRATION_LOCK_TIMEOUT_SECONDS}`, {
          transaction
        });
        try {
          await step({ transaction });
        } finally {
          await database
            .query(`SET SESSION lock_wait_timeout = ${Number(previous)}`, { transaction })
            .catch((error) =>
              this.verbose(1, `Unable to reset lock_wait_timeout: ${error.message}`)
            );
        }
      });

    return step({});
  }

  isLockError(error) {
    // ER_LOCK_WAIT_TIMEOUT on MySQL and MariaDB, lock_not_available (55P03) on Postgres.
    const code = error.parent && error.parent.code;
    return code === 'ER_LOCK_WAIT_TIMEOUT' || code === '55P03' || this.isDeadlock(error);
  }

  isDeadlock(error) {
    // ER_LOCK_DEADLOCK on MySQL and MariaDB, deadlock_detected (40P01) on Postgres.
    const code = error.parent && error.parent.code;
    return code === 'ER_LOCK_DEADLOCK' || code === '40P01';
  }

  isDuplicateError(error) {
    // Postgres has duplicate_table (42P07, also for an index), duplicate_object (42710) or a unique_violation (23505)
    // in a system table. SQLite has only the message.
    const { code, message } = error.parent || error;
    return (
      ['ER_DUP_KEYNAME', 'ER_TABLE_EXISTS_ERROR', '42P07', '42710', '23505'].includes(code) ||
      message.endsWith(' already exists')
    );
  }

  isPermissionError(error) {
    // ER_TABLEACCESS_DENIED_ERROR on MySQL and MariaDB, insufficient_privilege (42501) on Postgres.
    const code = error.parent && error.parent.code;
    return code === 'ER_TABLEACCESS_DENIED_ERROR' || code === '42501';
  }

  async migrateSteamUsersIntoPlayers() {
    // Old versions saved players in SteamUsers, and wounds, deaths and revives referenced that table. Every step
    // can run again, so a migration that stops halfway continues at the next start. SteamUsers itself is kept.
    const dialect = this.options.database.getDialect();
    // With the Sequelize option "schema", getTableName() returns an object. Sequelize finds the foreign keys of
    // such a table only on Postgres.
    const hasSchema = typeof this.models.SteamUser.getTableName() !== 'string';
    if (!MIGRATION_DIALECTS.includes(dialect) || (hasSchema && dialect !== 'postgres')) {
      if (await this.models.SteamUser.count())
        this.verbose(
          1,
          `Unable to migrate SteamUsers to Players: this is not supported on ${dialect}${
            hasSchema ? ' with a schema' : ''
          }. Nothing was changed.`
        );
      return;
    }

    // One part can fail at every start, for example when the database user may not change the tables. The other
    // part does not need it.
    const run = async (part, problem) => {
      try {
        return await part();
      } catch (error) {
        this.verbose(
          1,
          `Unable to migrate SteamUsers to Players: ${this.describeError(error)}. ` +
            `No data is lost, but ${problem} until the migration succeeds. Restart SquadJS to try again.`
        );
        return null;
      }
    };
    const copiedUsers = await run(
      () => this.copySteamUsersIntoPlayers(),
      'players can be missing in Players'
    );
    const removedForeignKeys = await run(
      () => this.dropAllForeignKeys(),
      'events of new players may not be saved'
    );
    if (copiedUsers === null || removedForeignKeys === null) return;

    this.verbose(
      1,
      copiedUsers || removedForeignKeys
        ? `Migration from SteamUsers to Players successful: copied ${copiedUsers} users and removed ${removedForeignKeys} foreign keys.`
        : 'Skipping migration from SteamUsers to Players: there is nothing to migrate.'
    );
  }

  async copySteamUsersIntoPlayers() {
    // Returns the number of copied users. After a complete copy a user who is not in Players was deleted there on
    // purpose, so they are not copied again. Without the table that remembers this, for example because the database
    // user may not create it, nobody is copied, and a missing user is reported.
    const { SteamUser, SteamUserMigration, Player } = this.models;
    if (!(await SteamUser.count())) return 0;
    let tableError = null;
    try {
      await this.runMigrationStep(
        SteamUserMigration.tableName,
        (options) => SteamUserMigration.sync(options),
        async () => Boolean(await this.findTable(SteamUserMigration))
      );
      if (await SteamUserMigration.count()) return 0;
    } catch (error) {
      tableError = error;
    }

    let copied = 0;
    // On SQLite a user can have no Steam ID. NULL is not greater than '', so such a row is left out.
    let lastSteamID = '';

    for (;;) {
      const users = await SteamUser.findAll({
        where: { steamID: { [Op.gt]: lastSteamID } },
        order: ['steamID'],
        limit: MIGRATION_BATCH_SIZE,
        raw: true
      });
      if (users.length === 0) break;
      lastSteamID = users[users.length - 1].steamID;

      const findMissing = async () => {
        const players = await Player.findAll({
          attributes: ['steamID'],
          where: { steamID: users.map((user) => user.steamID) },
          raw: true
        });
        const steamIDs = new Set(players.map((player) => player.steamID));
        return users.filter((user) => !steamIDs.has(user.steamID));
      };

      const missing = await findMissing();
      if (missing.length === 0) continue;
      if (tableError) throw tableError;

      // Another instance can copy the same users at the same time. MySQL and MariaDB also ignore other errors
      // here, so check the result.
      await this.repeatOnLockError(
        Player.tableName,
        () => Player.bulkCreate(missing, { ignoreDuplicates: true }),
        async () => (await findMissing()).length === 0
      );
      const failed = await findMissing();
      if (failed.length > 0) throw new Error(`${failed.length} users could not be copied`);
      copied += missing.length;
    }

    if (!tableError) await SteamUserMigration.create();
    return copied;
  }

  async dropAllForeignKeys() {
    // Removes the foreign keys to SteamUsers, which block the events of players that are not in that table. Custom
    // plugins that extend this one can have more tables with such a key.
    const queryInterface = this.options.database.getQueryInterface();
    let dropped = 0;

    for (const model of Object.values(this.models)) {
      const { tableName } = model;
      const foreignKeys = await this.findSteamUserForeignKeys(model);
      if (foreignKeys.length === 0) continue;

      if (this.options.database.getDialect() === 'sqlite') {
        await this.dropSQLiteForeignKeys(model);
      } else {
        for (const { constraintName } of foreignKeys)
          await this.runMigrationStep(
            tableName,
            (options) =>
              queryInterface.removeConstraint(model.getTableName(), constraintName, options),
            async () =>
              !(
                await this.findSteamUserForeignKeys(model)
              ).some((key) => key.constraintName === constraintName)
          );
      }
      dropped += foreignKeys.length;
    }

    return dropped;
  }

  async findSteamUserForeignKeys(model, options) {
    const database = this.options.database;
    const queryInterface = database.getQueryInterface();
    const { SteamUser } = this.models;

    if (database.getDialect() === 'postgres') {
      // getForeignKeyReferencesForTable() goes by names only, so it mixes up tables and foreign keys that have the
      // same names in several schemas, for example of another SquadJS instance.
      const quote = (table) => queryInterface.queryGenerator.quoteTable(table.getTableName());
      return database.query(
        `SELECT conname AS "constraintName" FROM pg_constraint WHERE contype = 'f' ` +
          'AND conrelid = to_regclass(:table) AND confrelid = to_regclass(:steamUsers)',
        {
          replacements: { table: quote(model), steamUsers: quote(SteamUser) },
          type: QueryTypes.SELECT
        }
      );
    }

    const foreignKeys = await queryInterface.getForeignKeyReferencesForTable(
      model.getTableName(),
      options
    );
    return foreignKeys.filter(
      (key) => key.referencedTableName.toLowerCase() === SteamUser.tableName.toLowerCase()
    );
  }

  async dropSQLiteForeignKeys(model) {
    // SQLite has no statement for this. Changing the table definition is the documented way to do it without
    // copying the table (https://sqlite.org/lang_altertable.html#otheralter).
    const database = this.options.database;
    const { tableName } = model;
    // The foreign key of a column, as Sequelize writes it, or of the table, as other tools write it.
    const foreignKey = new RegExp(
      '(,\\s*(CONSTRAINT \\S+ )?FOREIGN KEY ?\\([^)]*\\))? REFERENCES ' +
        `[\`"]${this.models.SteamUser.tableName}[\`"] ?\\([^)]*\\)` +
        '( ON (DELETE|UPDATE) (CASCADE|RESTRICT|SET NULL|SET DEFAULT|NO ACTION))*',
      'g'
    );

    // EXCLUSIVE waits for other programs that read the file before it starts. With IMMEDIATE the commit waits, and
    // when that fails, Sequelize leaves the transaction and its lock open.
    await database.transaction({ type: 'EXCLUSIVE' }, async (transaction) => {
      const [version] = await database.query('PRAGMA schema_version', {
        transaction,
        type: QueryTypes.SELECT
      });
      const [table] = await database.query(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = :tableName",
        { replacements: { tableName }, transaction, type: QueryTypes.SELECT }
      );
      await database.query('PRAGMA writable_schema = ON', { transaction });
      try {
        await database.query(
          "UPDATE sqlite_master SET sql = :sql WHERE type = 'table' AND name = :tableName",
          { replacements: { sql: table.sql.replace(foreignKey, ''), tableName }, transaction }
        );
        // Makes every connection read the new definition.
        await database.query(`PRAGMA schema_version = ${version.schema_version + 1}`, {
          transaction
        });
      } finally {
        await database.query('PRAGMA writable_schema = OFF', { transaction });
      }
      // Reads the new definition before the commit. An error here keeps the old one.
      if ((await this.findSteamUserForeignKeys(model, { transaction })).length > 0)
        throw new Error(`the foreign keys of ${tableName} have an unknown format`);
    });
  }
}
