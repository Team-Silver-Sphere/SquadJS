import assert from 'node:assert/strict';
import { test } from 'node:test';

import BasePlugin from '../../../squad-server/plugins/base-plugin.js';

import { recordLogs } from '../../helpers/plugins.js';

class ExamplePlugin extends BasePlugin {
  static get optionsSpecification() {
    return {};
  }
}

test('catchErrors keeps this, the arguments and the result', async () => {
  const plugin = new ExamplePlugin({}, {}, {});
  const wrapped = plugin.catchErrors(async function (...args) {
    return [this, ...args];
  });
  assert.deepEqual(await wrapped(1, 2), [plugin, 1, 2]);
});

test('catchErrors calls the function straight away', () => {
  const plugin = new ExamplePlugin({}, {}, {});
  let called = false;
  plugin.catchErrors(() => (called = true))();
  assert.equal(called, true);
});

test('catchErrors logs rejections and thrown errors', async (t) => {
  const logs = recordLogs(t);
  const plugin = new ExamplePlugin({}, {}, {});
  const rejection = new Error('rejected');
  const thrown = new Error('thrown');

  await plugin.catchErrors(async function onEvent() {
    throw rejection;
  })();
  await plugin.catchErrors(function onTimer() {
    throw thrown;
  })();

  assert.deepEqual(
    logs.map(({ module, extras }) => [module, ...extras]),
    [
      ['ExamplePlugin', rejection],
      ['ExamplePlugin', thrown]
    ]
  );
  assert.match(logs[0].message, /onEvent/);
  assert.match(logs[1].message, /onTimer/);
});
