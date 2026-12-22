import fs from 'fs';
import os from 'os';
import path from 'path';

import SquadServer from '../../squad-server/index.js';

import { attachFakeSocket, startFakeSquadServer } from './fake-rcon-server.js';

// A SquadServer without network or log file: every Rcon instance gets a fake Squad server and every
// LogParser a fake log reader. `sockets`, `squadServers` and `logReaders` list all of them, also after
// restarts. watch() does not ping the SquadJS API.
class TestSquadServer extends SquadServer {
  setupRCON() {
    super.setupRCON();
    const socket = attachFakeSocket(this.rcon);
    const squadServer = startFakeSquadServer(socket, { responses: this.options.responses });
    (this.sockets = this.sockets || []).push(socket);
    (this.squadServers = this.squadServers || []).push(squadServer);
  }

  async pingSquadJSAPI() {
    this.pings = (this.pings || 0) + 1;
  }

  setupLogParser() {
    super.setupLogParser();
    // The tail reader starts watching the file when it is created.
    this.logParser.logReader.unwatch();
    const reader = {
      watching: 0,
      async watch() {
        await new Promise((resolve) => setTimeout(resolve, 5)); // like an FTP login
        this.watching++;
      },
      async unwatch() {
        await new Promise((resolve) => setTimeout(resolve, 5));
        this.watching = 0;
      }
    };
    this.logParser.logReader = reader;
    (this.logReaders = this.logReaders || []).push(reader);
  }
}

// `responses` maps RCON commands to response texts and can be changed during the test.
export function createSquadServer(t, options = {}) {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'squadjs-test-'));
  fs.writeFileSync(path.join(logDir, 'SquadGame.log'), '');

  const server = new TestSquadServer({
    host: 'squad.invalid',
    rconPort: 21114,
    rconPassword: 'secret',
    rconAutoReconnectInterval: 20,
    logDir,
    adminLists: [],
    responses: {},
    ...options
  });

  t.after(async () => {
    await server.unwatch();
    fs.rmSync(logDir, { recursive: true, force: true });
  });
  return server;
}

// Records the events of a SquadServer as { name, data }, in order.
export function recordEvents(server, ...names) {
  const events = [];
  for (const name of names) server.on(name, (data) => events.push({ name, data }));
  return events;
}
