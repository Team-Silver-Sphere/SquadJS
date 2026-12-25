import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';

import SquadServer from '../../squad-server/index.js';
import { Layers } from '../../squad-server/layers/index.js';
import BasePlugin from '../../squad-server/plugins/base-plugin.js';
import Plugins from '../../squad-server/plugins/index.js';
import SocketIOAPI from '../../squad-server/plugins/socket-io-api.js';
import publicPluginConfig from '../../squad-server/utils/public-plugin-config.js';

import { captureLogger } from '../helpers/capture-logger.js';
import { fakeHTTP } from '../helpers/fake-http.js';
import { sleep, waitFor } from '../helpers/fake-rcon-server.js';
import { createSquadServer } from '../helpers/squad-server.js';

const WAITS = { timeout: 3000 };
const OK = { data: '{"message":"pong"}' };
const noAnswer = () => new Promise(() => {});

// A SquadServer that sends the real ping, which the helper replaces.
function createPingingServer(t, options) {
  let server = null;
  // No ping after the test, also when it failed. This must run before the helper calls unwatch().
  t.after(() => {
    clearTimeout(server.pingSquadJSAPITimeout);
    server.pingSquadJSAPI = async () => {};
  });
  server = createSquadServer(t, options);
  server.pingSquadJSAPI = SquadServer.prototype.pingSquadJSAPI.bind(server);
  return server;
}

// Makes the time limit of the request a thousand times shorter. The next ping would be sent after 300 ms.
function shortenTimeouts(t) {
  const { setTimeout } = globalThis;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => setTimeout(fn, ms / 1000, ...args));
}

class CustomPlugin extends BasePlugin {
  static get optionsSpecification() {
    return {
      channelID: { default: '' },
      endpoint: { default: '', secret: true },
      apiKey: { default: '' },
      targets: { default: [] }
    };
  }
}

describe('the ping to the SquadJS API', () => {
  test('contains the documented data, but not the token of SocketIOAPI', WAITS, async (t) => {
    captureLogger(t);
    const requests = [];
    fakeHTTP(t, (request) => {
      requests.push(request);
      return OK;
    });
    const server = createPingingServer(t, { queryPort: 27165, logReaderMode: 'tail' });
    Object.assign(server, {
      serverName: 'Test Server',
      a2sPlayerCount: 80,
      publicQueue: 3,
      reserveQueue: 1
    });
    const options = { enabled: true, websocketPort: '3000', securityToken: 'made-up-token' };
    const plugin = new SocketIOAPI(server, options, {});
    server.plugins = [plugin];

    await server.pingSquadJSAPI();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'post');
    assert.equal(requests[0].url, 'https://squadjs.thomas-smyth.uk/api/v1/ping');
    assert.ok(!requests[0].data.includes('made-up-token'));
    const { server: sentServer, squadjs } = JSON.parse(requests[0].data);
    assert.deepEqual(sentServer, {
      host: 'squad.invalid',
      queryPort: 27165,
      name: 'Test Server',
      playerCount: 84
    });
    assert.equal(squadjs.logReaderMode, 'tail');
    assert.match(squadjs.version, /^\d+\.\d+\.\d+/);
    assert.deepEqual(squadjs.plugins, [
      { enabled: true, websocketPort: '3000', plugin: 'SocketIOAPI' }
    ]);

    assert.ok(SocketIOAPI.optionsSpecification.securityToken.secret);
    const { beforeRedirect } = requests[0];
    assert.throws(
      () => beforeRedirect({ protocol: 'https:', href: 'http://host.invalid/' }),
      /without HTTPS/
    );
    beforeRedirect({ protocol: 'http:', href: 'https://host.invalid/' }); // the API may move

    // The plugin itself keeps its token.
    assert.equal(plugin.options.securityToken, 'made-up-token');
    assert.equal(plugin.rawOptions.securityToken, 'made-up-token');
  });

  test('holds up the start for a limited time when there is no answer', WAITS, async (t) => {
    const logged = captureLogger(t);
    Object.assign(Layers, { layers: [], pulled: true });
    fakeHTTP(t, noAnswer);
    const server = createPingingServer(t, {
      responses: {
        ShowCurrentMap: 'Current level is Narva, layer is Narva_AAS_v1, factions USMC RGF',
        ShowNextMap: 'Next level is , layer is To be voted',
        ShowServerInfo: '{}'
      }
    });
    shortenTimeouts(t);

    await server.watch();
    assert.ok(
      logged.some((message) => /Failed to ping .* No answer within 10000 ms/.test(message))
    );
    assert.ok(server.pingSquadJSAPITimeout.hasRef()); // the next ping
  });

  test('is sent again after an error, also one in the payload', WAITS, async (t) => {
    const logged = captureLogger(t);
    fakeHTTP(t, () => ({ status: 500, data: '' }));
    const server = createPingingServer(t);
    let pings = 0;
    server.pingSquadJSAPIInterval = 5;
    const ping = server.pingSquadJSAPI;
    server.pingSquadJSAPI = () => ping(++pings);

    const circular = {};
    circular.self = circular;
    server.plugins = [new CustomPlugin(server, { targets: circular }, {})];
    await server.pingSquadJSAPI();
    server.plugins = [];
    await waitFor(() => pings >= 3, { message: 'the third ping' });
    assert.ok(logged.some((message) => /Failed to ping .* circular/.test(message)));
    assert.ok(logged.some((message) => /Failed to ping .* status code 500/.test(message)));
  });

  for (const [label, duringPing] of [
    ['between two pings', false],
    ['during a ping', true]
  ])
    test(`stops with unwatch() ${label}`, WAITS, async (t) => {
      captureLogger(t);
      let pings = 0;
      let answer;
      fakeHTTP(t, () => {
        pings++;
        return new Promise((resolve) => (answer = () => resolve(OK)));
      });
      const server = createPingingServer(t);
      server.pingSquadJSAPIInterval = 5;

      const ping = server.pingSquadJSAPI();
      await sleep(1);
      if (!duringPing) {
        answer();
        await ping;
      }
      await server.unwatch();
      answer();
      await ping;
      await sleep(30);
      assert.equal(pings, 1);
    });

  test('stops with unwatch() after two pings overlapped', WAITS, async (t) => {
    captureLogger(t);
    let pings = 0;
    fakeHTTP(t, () => {
      pings++;
      return OK;
    });
    const server = createPingingServer(t);
    server.pingSquadJSAPIInterval = 20;
    await Promise.all([server.pingSquadJSAPI(), server.pingSquadJSAPI()]);
    await server.unwatch();
    await sleep(50);
    assert.equal(pings, 2);
  });
});

describe('publicPluginConfig()', () => {
  let plugins;
  beforeEach(async () => {
    plugins = Object.values(await Plugins.getPlugins());
  });

  test('leaves out only securityToken of the included plugins', () => {
    assert.ok(plugins.length > 20);
    const removed = [];
    for (const Plugin of plugins) {
      const rawOptions = { plugin: Plugin.name, enabled: true };
      for (const [name, option] of Object.entries(Plugin.optionsSpecification))
        rawOptions[name] = option.example ?? option.default ?? '';
      const sent = publicPluginConfig({ constructor: Plugin, rawOptions });
      for (const name of Object.keys(rawOptions)) {
        if (name in sent) assert.deepEqual(sent[name], rawOptions[name]);
        else removed.push(`${Plugin.name}.${name}`);
      }
    }
    assert.deepEqual(removed, ['SocketIOAPI.securityToken']);
  });

  test('leaves out marked, undefined and nested secrets of custom plugins', () => {
    const plugin = new CustomPlugin(
      {},
      {
        plugin: 'CustomPlugin',
        enabled: true,
        channelID: '1',
        endpoint: 'made-up', // marked as secret
        endpiont: 'made-up', // not defined by the plugin
        apiKey: 'made-up',
        targets: [
          { name: 'one', key: 'made-up' },
          { name: 'two', auth: { user: 'made-up', pass: 'made-up' } },
          'https://user:made-up@host.invalid'
        ]
      },
      {}
    );
    const sent = publicPluginConfig(plugin);
    assert.ok(!JSON.stringify(sent).includes('made-up'));
    assert.deepEqual(sent, {
      plugin: 'CustomPlugin',
      enabled: true,
      channelID: '1',
      targets: [{ name: 'one' }, { name: 'two' }, null]
    });
  });

  // Whether the option of a plugin that defines only this one is sent.
  const isSent = (name, value) => {
    const plugin = { name: 'OneOption', optionsSpecification: { [name]: {} } };
    return name in publicPluginConfig({ constructor: plugin, rawOptions: { [name]: value } });
  };

  for (const name of [
    ...['password', 'smtpPass', 'dbPwd', 'clientSecret', 'botToken', 'creds', 'Authorization'],
    ...['bearer', 'cookie', 'sessionID', 'jwt', 'dsn', 'webhookURL', 'steamKey', 'connectionString']
  ])
    test(`leaves out ${name}`, () => assert.equal(isSent(name, 'made-up'), false));

  for (const [text, sent] of [
    ['mongodb://user:made-up@host.invalid/db', false],
    ['https://made-up@host.invalid/', false],
    ['https://discord.com/api/webhooks/1/made-up', false],
    ['https://discord.com/api/v10/webhooks/1/made-up', false],
    ['https://hooks.slack.com/services/1/2/made-up', false],
    ['https://api.telegram.org/bot1:made-up/sendMessage', false],
    ['https://host.invalid/?id=1&api_key=made-up', false],
    ['https://host.invalid/?session=made-up', false],
    ['https://host.invalid:8080/@path?id=1', true],
    ['Join us at discord.gg/example, mail: admin@host.invalid', true]
  ])
    test(`${sent ? 'sends' : 'leaves out'} the text ${text}`, () =>
      assert.equal(isSent('target', text), sent));

  test('is fast for a long text', WAITS, () => {
    assert.equal(isSent('target', '?key'.repeat(20000)), true);
  });

  test('works for a plugin without options', () => {
    assert.deepEqual(publicPluginConfig(new (class Bare {})()), { plugin: 'Bare' });
  });
});
