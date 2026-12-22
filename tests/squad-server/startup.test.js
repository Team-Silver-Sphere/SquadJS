import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import { Layers } from '../../squad-server/layers/index.js';
import printLogo from '../../squad-server/utils/print-logo.js';

import { captureLogger } from '../helpers/capture-logger.js';
import { fakeHTTP } from '../helpers/fake-http.js';
import { sleep } from '../helpers/fake-rcon-server.js';
import { createSquadServer } from '../helpers/squad-server.js';

const WAITS = { timeout: 3000 };

const LAYERS = JSON.stringify({
  Maps: [{ Name: 'Narva AAS v1', rawName: 'Narva_AAS_v1', levelName: 'Narva_AAS_v1' }]
});
const noAnswer = () => new Promise(() => {});

// Makes the timeouts of the requests a thousand times shorter.
function shortenTimeouts(t) {
  const { setTimeout } = globalThis;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => setTimeout(fn, ms / 1000, ...args));
}

beforeEach(() => {
  Object.assign(Layers, { layers: [], units: {}, pulled: false, pulling: null, pullFailed: false });
});

describe('layers', () => {
  test('pull() rejects when there is no answer', WAITS, async (t) => {
    const logged = captureLogger(t);
    fakeHTTP(t, noAnswer);
    shortenTimeouts(t);
    await assert.rejects(Layers.pull(), { message: /No answer within 30000 ms/ });
    assert.ok(logged.some((message) => /Failed to pull layers: No answer/.test(message)));
  });

  test('a lookup after a failed pull does not wait, and pulls again', WAITS, async (t) => {
    captureLogger(t);
    let answer = () => ({ status: 503, data: '' });
    let requests = 0;
    fakeHTTP(t, () => {
      requests++;
      return answer();
    });
    assert.equal(await Layers.getLayerById('Narva_AAS_v1'), null);

    let finish;
    answer = () => new Promise((resolve) => (finish = resolve));
    assert.equal(await Layers.getLayerById('Narva_AAS_v1'), null);
    assert.equal(await Layers.getLayerByClassname('Narva_AAS_v1'), null);
    await sleep(5);
    assert.equal(requests, 2); // both lookups share one pull

    finish({ data: LAYERS });
    await sleep(5);
    assert.equal((await Layers.getLayerById('Narva_AAS_v1')).name, 'Narva AAS v1');
    assert.equal(requests, 2);
  });

  test('a failed forced pull keeps the layers', WAITS, async (t) => {
    captureLogger(t);
    let data = LAYERS;
    fakeHTTP(t, () => ({ data }));
    await Layers.pull();
    data = '<html>not a layer list</html>';
    await assert.rejects(Layers.pull(true), /not a layer list/);
    assert.equal(Layers.layers.length, 1);
  });

  test('SquadServer starts without layers and gets them later', WAITS, async (t) => {
    const logged = captureLogger(t);
    let answer = { status: 503, data: '' };
    fakeHTTP(t, () => answer);
    const server = createSquadServer(t, {
      responses: {
        ShowCurrentMap: 'Current level is Narva, layer is Narva_AAS_v1, factions USMC RGF',
        ShowNextMap: 'Next level is , layer is To be voted',
        ShowServerInfo: '{}'
      }
    });
    server.pingSquadJSAPI = async () => {}; // tests send no ping

    await server.watch();
    assert.ok(logged.some((message) => /Starting without layer information/.test(message)));
    assert.equal(server.currentLayer, null);
    assert.deepEqual(server.layerHistory, []);

    answer = { data: LAYERS };
    await server.updateLayerInformation();
    await sleep(5);
    await server.updateLayerInformation();
    assert.equal(server.currentLayer.name, 'Narva AAS v1');
    assert.equal(server.layerHistory[0].layer.name, 'Narva AAS v1');
  });
});

describe('logo', () => {
  const print = async (t) => {
    const printed = [];
    t.mock.method(console, 'log', (text) => printed.push(text));
    await printLogo();
    return printed.join('\n');
  };

  test('shows the latest version', WAITS, async (t) => {
    fakeHTTP(t, () => ({ data: '{"version":"99.0.0"}' }));
    const printed = await print(t);
    assert.match(printed, /99\.0\.0/);
    assert.match(printed, /version is outdated/);
  });

  for (const [label, handler, reason] of [
    ['there is no answer', noAnswer, /No answer within 5000 ms/],
    ['the request fails', () => ({ status: 404, data: '' }), /status code 404/],
    ['the answer has no version', () => ({ data: 'hello' }), /Could not check/]
  ]) {
    test(`is printed when ${label}`, WAITS, async (t) => {
      fakeHTTP(t, handler);
      shortenTimeouts(t);
      const printed = await print(t);
      assert.match(printed, /Powered by SquadJS/);
      assert.match(printed, /Latest Version: \S*unknown/);
      assert.match(printed, reason);
    });
  }
});
