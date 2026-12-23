import Logger from 'core/logger';

import getWithTimeout from '../utils/get-with-timeout.js';

import Layer from './layer.js';

const PULL_TIMEOUT = 30 * 1000;

class Layers {
  constructor() {
    this.layers = [];
    this.units = {};

    this.pulled = false;
    this.pulling = null;
    this.pullFailed = false;
  }

  // Rejects when the layers cannot be pulled. The layers of an earlier pull are kept then.
  async pull(force = false) {
    if (this.pulled && !force) {
      Logger.verbose('Layers', 2, 'Already pulled layers.');
      return;
    }
    if (force) Logger.verbose('Layers', 1, 'Forcing update to layer information...');

    if (!this.pulling)
      this.pulling = this.runPull()
        .catch((err) => {
          this.pullFailed = true;
          Logger.verbose('Layers', 1, `Failed to pull layers: ${err.message}`);
          throw err;
        })
        .finally(() => {
          this.pulling = null;
        });
    return this.pulling;
  }

  async runPull() {
    Logger.verbose('Layers', 1, 'Pulling layers...');
    const { data } = await getWithTimeout(
      'https://raw.githubusercontent.com/fantinodavide/SquadLayerList/main/layers.json',
      PULL_TIMEOUT
    );
    if (!Array.isArray(data?.Maps)) throw new Error('The response is not a layer list.');

    const units = data.Units || {};
    const layers = [];

    let skipped = 0;
    for (const layer of data.Maps) {
      try {
        layers.push(new Layer(layer, units));
      } catch (err) {
        skipped++;
        Logger.verbose('Layers', 1, `Skipped layer ${layer?.rawName}: ${err.message}`);
      }
    }

    this.units = units;
    this.layers = layers;

    Logger.verbose(
      'Layers',
      1,
      `Pulled ${this.layers.length} layers` + (skipped > 0 ? ` (skipped ${skipped}).` : '.')
    );

    this.pulled = true;

    return this.layers;
  }

  async getLayerByCondition(condition) {
    if (!this.pulled) {
      const pull = this.pull().catch(() => {}); // already logged
      // After a failed pull, lookups do not wait for the next one: NEW_GAME needs a lookup, and the events
      // after it must not overtake it. SquadServer.updateLayerInformation() does a lookup at least every 30 seconds.
      if (!this.pullFailed) await pull;
    }

    const matches = this.layers.filter(condition);
    if (matches.length === 1) return matches[0];

    return null;
  }

  getLayerById(layerId) {
    return this.getLayerByCondition((layer) => layer.layerid === layerId);
  }

  getLayerByClassname(classname) {
    return this.getLayerByCondition((layer) => layer.classname === classname);
  }
}

export default new Layers();
