import Sequelize from 'sequelize';

import BasePlugin from './base-plugin.js';
import DBLog from './db-log.js';

const { Op } = Sequelize;
const knifeWoundDeduplicationWindow = 10 * 1000;
const knifeWeapons = [
  'BP_AK74Bayonet',
  'BP_AKMBayonet',
  'BP_Bayonet2000',
  'BP_G3Bayonet',
  'BP_M9Bayonet',
  'BP_OKC-3S',
  'BP_QNL-95_Bayonet',
  'BP_SA80Bayonet',
  'BP_SKS_Bayonet',
  'BP_SKS_Optic_Bayonet',
  'BP_SOCP_Knife_AUS',
  'BP_SOCP_Knife_ADF'
];
const vehicleWeaponPattern =
  /kord|stryker|uh60|projectile|mortar|btr80|btr82|deployable|kornet|s5|s8|tow|crows|50cal|warrior|coax|l30a1|_hesh|_ap|technical|shield|dshk|brdm|2a20|lav|m1126|t72|bmp2|spg9|fv4034|truck|logi|fv432|2a46|tigr/i;

function isKnifeWeapon(weapon) {
  return knifeWeapons.includes(weapon) || /bayonet|knife/i.test(weapon || '');
}

function isVehicleWeapon(weapon) {
  return vehicleWeaponPattern.test(weapon || '');
}

function getFavoriteWeapon(wounds) {
  const counts = new Map();
  for (const { weapon } of wounds) {
    if (weapon) counts.set(weapon, (counts.get(weapon) || 0) + 1);
  }
  return (
    [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ||
    'None'
  );
}

function getEventTime(time) {
  const timestamp = time instanceof Date ? time.getTime() : Date.parse(time);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function getMatchVictimKey(event) {
  return `${event.match}\0${event.victim}`;
}

function groupByMatchVictim(events) {
  const groups = new Map();
  for (const event of events) {
    if (event.match == null || !event.victim || getEventTime(event.time) == null) continue;
    const key = getMatchVictimKey(event);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(event);
  }
  for (const eventsForVictim of groups.values()) {
    eventsForVictim.sort((a, b) => getEventTime(a.time) - getEventTime(b.time));
  }
  return groups;
}

function getKnifeWoundKillEvents(wounds) {
  const knifeKillEvents = [];

  for (const victimWounds of groupByMatchVictim(wounds).values()) {
    let start = 0;
    while (start < victimWounds.length) {
      const firstWound = victimWounds[start];
      if (firstWound.teamkill === true || !firstWound.attacker || !isKnifeWeapon(firstWound.weapon)) {
        start++;
        continue;
      }

      const windowStart = getEventTime(firstWound.time);
      let end = start + 1;
      while (
        end < victimWounds.length &&
        getEventTime(victimWounds[end].time) - windowStart <= knifeWoundDeduplicationWindow
      ) {
        end++;
      }

      const lastWound = victimWounds[end - 1];
      if (
        lastWound.attacker &&
        lastWound.teamkill !== true &&
        isKnifeWeapon(lastWound.weapon)
      ) {
        knifeKillEvents.push(lastWound);
      }

      start = end;
    }
  }

  return knifeKillEvents.sort((a, b) => getEventTime(a.time) - getEventTime(b.time));
}

function getKnifeWoundKillCounts(wounds) {
  const counts = new Map();

  for (const victimWounds of groupByMatchVictim(wounds).values()) {
    let start = 0;
    while (start < victimWounds.length) {
      const firstWound = victimWounds[start];
      if (firstWound.teamkill === true || !firstWound.attacker || !isKnifeWeapon(firstWound.weapon)) {
        start++;
        continue;
      }

      const windowStart = getEventTime(firstWound.time);
      let end = start + 1;
      while (
        end < victimWounds.length &&
        getEventTime(victimWounds[end].time) - windowStart <= knifeWoundDeduplicationWindow
      ) {
        end++;
      }

      const lastWound = victimWounds[end - 1];
      if (
        lastWound.attacker &&
        lastWound.teamkill !== true &&
        isKnifeWeapon(lastWound.weapon)
      ) {
        counts.set(
          lastWound.attacker,
          (counts.get(lastWound.attacker) || 0) + 1
        );
      }

      start = end;
    }
  }

  return counts;
}

function escapeDiscordMarkdown(value = '') {
  return String(value).replace(/([_*`~|>])/g, '\\$1');
}

function formatKnifeKillPairs(events) {
  if (events.length === 0) return 'None';

  const lines = events.map((event) => {
    const attacker = String(event.attackerName || event.attacker)
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 20);
    const victim = String(event.victimName || event.victim)
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 20);
    return `- ${escapeDiscordMarkdown(attacker)} → ${escapeDiscordMarkdown(victim)}`;
  });

  const shownLines = [];
  for (const line of lines) {
    const omitted = lines.length - shownLines.length - 1;
    const suffix = omitted > 0 ? `\n... and ${omitted} more` : '';
    const separator = shownLines.length > 0 ? '\n' : '';
    if (`${shownLines.join('\n')}${separator}${line}${suffix}`.length > 1024) break;
    shownLines.push(line);
  }

  let omitted = lines.length - shownLines.length;
  let suffix = omitted > 0 ? `... and ${omitted} more` : '';
  while (shownLines.length > 0 && `${shownLines.join('\n')}\n${suffix}`.length > 1024) {
    shownLines.pop();
    omitted = lines.length - shownLines.length;
    suffix = `... and ${omitted} more`;
  }

  return [...shownLines, ...(omitted > 0 ? [suffix] : [])].join('\n') || 'None';
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export default class DBLogStats extends BasePlugin {
  static get description() {
    return 'Posts end-of-match leaders and Discord lifetime lookups to separate channels.';
  }

  static get defaultEnabled() {
    return false;
  }

  static get optionsSpecification() {
    return {
      discordClient: {
        required: true,
        connector: 'discord',
        description: 'The Discord connector used to post stats.',
        default: 'discord'
      },
      database: {
        required: true,
        connector: 'sequelize',
        description: 'The Sequelize connector used by the DBLog plugin.',
        default: 'sqlite'
      },
      command: {
        required: false,
        description: 'Discord command for player lifetime stats, without the leading exclamation mark.',
        default: 'mystats'
      },
      matchResultsChannelID: {
        required: false,
        description: 'Discord channel ID for end-of-match results.',
        default: ''
      },
      statsChannelID: {
        required: false,
        description: 'Discord channel ID for the configured player stats command.',
        default: ''
      },
      topPlayers: {
        required: false,
        description: 'Number of players to show in each end-of-match category (maximum 5).',
        default: 5
      }
    };
  }

  constructor(server, options, connectors) {
    super(server, options, connectors);

    this.onRoundEnded = this.onRoundEnded.bind(this);
    this.onDiscordMessage = this.onDiscordMessage.bind(this);
  }

  async mount() {
    this.dbLog = this.server.plugins.find((plugin) => plugin instanceof DBLog);
    if (!this.dbLog) {
      throw new Error('DBLogStats requires the DBLog plugin to be enabled.');
    }

    if (this.dbLog.options.database !== this.options.database) {
      throw new Error('DBLogStats and DBLog must use the same Sequelize connector.');
    }

    this.matchResultsChannel = await this.fetchDiscordChannel(
      this.options.matchResultsChannelID,
      'match results'
    );
    this.statsChannel = await this.fetchDiscordChannel(
      this.options.statsChannelID,
      `!${this.getCommandName()}`
    );

    if (!this.matchResultsChannel)
      console.warn('[DBLogStats] Match results disabled: matchResultsChannelID is not configured.');
    if (!this.statsChannel)
      console.warn(`[DBLogStats] !${this.getCommandName()} disabled: statsChannelID is not configured.`);

    this.server.on('ROUND_ENDED', this.onRoundEnded);
    this.options.discordClient.on('messageCreate', this.onDiscordMessage);

    console.log(
      `[DBLogStats] Mounted. Discord command !${this.getCommandName()} listens in stats channel ${this.options.statsChannelID || '(not configured)'}.`
    );
  }

  getCommandName() {
    return this.options.command.replace(/^!/, '').toLowerCase();
  }

  async fetchDiscordChannel(channelID, label) {
    if (!channelID) return null;

    const channel = await this.options.discordClient.channels.fetch(channelID);
    if (!channel || typeof channel.send !== 'function') {
      throw new Error(`The configured ${label} channel does not support messages.`);
    }
    return channel;
  }

  async unmount() {
    this.server.removeEventListener('ROUND_ENDED', this.onRoundEnded);
    this.options.discordClient.removeEventListener('messageCreate', this.onDiscordMessage);
  }

  getServerID() {
    return this.dbLog.options.overrideServerID || this.server.id;
  }

  async onRoundEnded(info) {
    try {
      const match = this.dbLog.match;
      if (!match) {
        console.warn('[DBLogStats] ROUND_ENDED received without an active DBLog match.');
        this.verbose(1, 'No active DBLog match was found; skipping match stats.');
        return;
      }
      console.log(`[DBLogStats] Building match results for match ${match.id}.`);

      const { Death, Revive, VehicleDeath, Wound } = this.dbLog.models;
      const [deaths, wounds, revives, vehicleDeaths] = await Promise.all([
        Death.findAll({
          where: { server: this.getServerID(), match: match.id },
          attributes: [
            'time',
            'attacker',
            'attackerName',
            'victim',
            'victimName',
            'teamkill',
            'weapon',
            'match'
          ]
        }),
        Wound.findAll({
          where: { server: this.getServerID(), match: match.id },
          attributes: [
            'time',
            'attacker',
            'attackerName',
            'victim',
            'victimName',
            'weapon',
            'teamkill',
            'match'
          ]
        }),
        Revive.findAll({
          where: { server: this.getServerID(), match: match.id },
          attributes: ['time', 'victim', 'reviver', 'reviverName', 'match']
        }),
        VehicleDeath.findAll({
          where: { server: this.getServerID(), match: match.id },
          attributes: ['attacker', 'attackerName']
        })
      ]);

      const players = new Map();
      const getPlayer = (id, name) => {
        if (!id) return null;
        if (!players.has(id)) {
          players.set(id, {
            id,
            name: name || id,
            kills: 0,
            deaths: 0,
            teamkills: 0,
            timesTeamkilled: 0,
            vehicleKills: 0,
            revives: 0
          });
        } else if (name) {
          players.get(id).name = name;
        }
        return players.get(id);
      };

      for (const row of deaths) {
        const victim = getPlayer(row.victim, row.victimName);
        const attacker = getPlayer(row.attacker, row.attackerName);
        if (victim) victim.deaths++;
        if (attacker) attacker.kills++;
        if (row.teamkill === true) {
          if (victim) victim.timesTeamkilled++;
          if (attacker) attacker.teamkills++;
        }
      }

      for (const row of vehicleDeaths) {
        const attacker = getPlayer(row.attacker, row.attackerName);
        if (attacker) attacker.vehicleKills++;
      }

      const knifeKillEvents = getKnifeWoundKillEvents(wounds);

      for (const row of revives) {
        const reviver = getPlayer(row.reviver, row.reviverName);
        if (reviver) reviver.revives++;
      }

      const leaders = (stat, limit = Math.max(1, Math.min(5, this.options.topPlayers))) => {
        const lines = [...players.values()]
          .filter((player) => player[stat] > 0)
          .sort((a, b) => b[stat] - a[stat] || a.name.localeCompare(b.name))
          .slice(0, limit)
          .map((player) => {
            const name = player.name.trim().replace(/\s+/g, ' ').slice(0, 20);
            return `- ${escapeDiscordMarkdown(name)} - ${player[stat]}`;
          });
        return lines.join('\n') || 'None';
      };

      const layer =
        match.layer ||
        match.layerClassname ||
        info.winner?.layer ||
        this.server.currentLayer?.name ||
        'Unknown layer';
      if (!this.matchResultsChannel) {
        console.warn('[DBLogStats] Cannot post match results: no match results channel is configured.');
        return;
      }

      await this.matchResultsChannel.send({
        embeds: [
          {
            title: `Squad Match Stats — ${escapeDiscordMarkdown(layer)}`,
            color: 16766720,
            fields: [
              { name: 'Top Kills', value: leaders('kills'), inline: false },
              {
                name: 'Vehicle Kills',
                value: leaders('vehicleKills'),
                inline: false
              },
              { name: 'Public Enemy #1', value: leaders('teamkills', 1), inline: true },
              {
                name: 'Most Teamkilled',
                value: leaders('timesTeamkilled'),
                inline: true
              },
              { name: 'Top Revives', value: leaders('revives'), inline: true },
              {
                name: 'Knife Kills',
                value: formatKnifeKillPairs(knifeKillEvents),
                inline: true
              }
            ],
            footer: { text: 'Powered by SquadJS' },
            timestamp: new Date().toISOString()
          }
        ],
        allowedMentions: { parse: [] }
      });
      console.log(
        `[DBLogStats] Posted match results for match ${match.id} to channel ${this.options.matchResultsChannelID}.`
      );
    } catch (error) {
      console.error('[DBLogStats] Failed to generate or post match results:', error);
      this.verbose(1, 'Failed to generate or broadcast match stats:', error);
    }
  }

  async onDiscordMessage(message) {
    if (message.author.bot) return;

    const commandPattern = new RegExp(
      `^!${escapeRegExp(this.getCommandName())}(?:\\s+(.+?))?\\s*$`,
      'i'
    );
    const match = String(message.content || '').match(commandPattern);
    if (!match) return;

    const identifier = (match[1] || '').trim();
    console.log(
      `[DBLogStats] Saw Discord !${this.getCommandName()} from ${message.author.tag || message.author.username} in channel ${message.channel.id}; lookup=${identifier || '(missing)'}.`
    );
    if (message.channel.id !== this.options.statsChannelID) {
      console.warn(
        `[DBLogStats] Ignoring command: statsChannelID is "${this.options.statsChannelID || '(not configured)'}".`
      );
      return;
    }
    if (!this.statsChannel) {
      console.error('[DBLogStats] Cannot handle Discord command: statsChannelID is not configured.');
      return;
    }

    if (!identifier) {
      try {
        await this.statsChannel.send(
          `Usage: \`!${this.getCommandName()} <SteamID or EOSID>\`.`
        );
        console.log(`[DBLogStats] Sent Discord !${this.getCommandName()} usage response.`);
      } catch (error) {
        console.error(
          `[DBLogStats] Failed to send Discord !${this.getCommandName()} usage response:`,
          error
        );
      }
      return;
    }

    await this.sendPlayerStats(identifier, message.author.tag || message.author.username);
  }

  async sendPlayerStats(identifier, requesterName) {
    try {
      console.log(`[DBLogStats] Looking up player ${identifier} in DBLog_Players.`);
      const player = await this.dbLog.models.Player.findOne({
        where: {
          [Op.or]: [{ steamID: identifier }, { eosID: identifier }]
        }
      });

      if (!player) {
        console.warn(`[DBLogStats] No player record found for ID ${identifier}.`);
        await this.statsChannel.send(`No player found for ID \`${escapeDiscordMarkdown(identifier)}\`.`);
        return;
      }

      if (!this.statsChannel) {
        console.error('[DBLogStats] Cannot post lifetime stats: statsChannelID is not configured.');
        return;
      }
      console.log(
        `[DBLogStats] Found ${player.lastName || identifier} (SteamID ${player.steamID}); querying lifetime totals.`
      );

      const steamID = player.steamID;
      const server = this.getServerID();
      const { Death, Revive, Wound } = this.dbLog.models;
      const [
        kills,
        deaths,
        revives,
        playerWounds
      ] = await Promise.all([
        Death.count({ where: { server, attacker: steamID } }),
        Death.count({ where: { server, victim: steamID } }),
        Revive.count({ where: { server, reviver: steamID } }),
        Wound.findAll({
          where: { server, attacker: steamID },
          attributes: ['time', 'attacker', 'victim', 'weapon', 'teamkill', 'match']
        })
      ]);

      const knifeVictims = [
        ...new Set(
          playerWounds
            .filter((wound) => isKnifeWeapon(wound.weapon))
            .map((wound) => wound.victim)
            .filter(Boolean)
        )
      ];
      const relatedWounds =
        knifeVictims.length > 0
          ? await Wound.findAll({
              where: { server, victim: { [Op.in]: knifeVictims } },
              attributes: ['time', 'attacker', 'victim', 'weapon', 'teamkill', 'match']
            })
          : [];
      const knifeKills = getKnifeWoundKillCounts(relatedWounds).get(steamID) || 0;

      let woundsInf = 0;
      let woundsVeh = 0;
      let teamkills = 0;
      for (const wound of playerWounds) {
        if (isVehicleWeapon(wound.weapon)) woundsVeh++;
        else woundsInf++;
        if (wound.teamkill === true) teamkills++;
      }
      const kd = deaths === 0 ? kills.toFixed(2) : (kills / deaths).toFixed(2);
      const name = (player.lastName || identifier).trim();
      const totalWounds = woundsInf + woundsVeh;
      const favoriteWeapon = getFavoriteWeapon(playerWounds);
      console.log(
        `[DBLogStats] Stats for ${identifier}: kills=${kills}, deaths=${deaths}, knifeKills=${knifeKills}, infantryWounds=${woundsInf}, vehicleWounds=${woundsVeh}, teamkills=${teamkills}, revives=${revives}.`
      );
      await this.statsChannel.send({
        embeds: [
          {
            title: 'Squad Player Stats — Lifetime',
            color: 16766720,
            fields: [
              { name: 'Name', value: escapeDiscordMarkdown(name), inline: false },
              { name: 'SteamID', value: `\`${escapeDiscordMarkdown(steamID)}\``, inline: true },
              { name: 'Kills', value: String(kills), inline: true },
              { name: 'Wounds', value: String(totalWounds), inline: true },
              { name: 'Deaths', value: String(deaths), inline: true },
              { name: 'K/D Ratio', value: kd, inline: true },
              { name: 'Times Teamkilled', value: String(teamkills), inline: true },
              { name: 'Revives', value: String(revives), inline: true },
              {
                name: 'Favorite Weapon',
                value: escapeDiscordMarkdown(favoriteWeapon),
                inline: false
              },
              { name: 'Knife Kills', value: String(knifeKills), inline: true },
              { name: 'Infantry Wounds', value: String(woundsInf), inline: true },
              { name: 'Vehicle Wounds', value: String(woundsVeh), inline: true }
            ],
            footer: {
              text: `Requested by ${requesterName || 'Player'} • Powered by SquadJS`
            },
            timestamp: new Date().toISOString()
          }
        ],
        allowedMentions: { parse: [] }
      });
      console.log(
        `[DBLogStats] Posted lifetime stats for ${identifier} to channel ${this.options.statsChannelID}.`
      );
    } catch (error) {
      console.error(`[DBLogStats] Failed to retrieve or post stats for ${identifier}:`, error);
      this.verbose(1, `Failed to retrieve lifetime stats for ${identifier}:`, error);
    }
  }
}
