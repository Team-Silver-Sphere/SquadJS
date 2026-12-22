// A small MySQL or MariaDB server on the local machine: enough of the protocol to log in and to answer
// statements with results from the test, as text and for prepared statements in the binary format.
import crypto from 'node:crypto';
import net from 'node:net';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

export const TYPE = {
  DOUBLE: 5,
  TIMESTAMP: 7,
  LONGLONG: 8,
  DATE: 10,
  DATETIME: 12,
  BIT: 16,
  NEWDECIMAL: 246,
  BLOB: 252,
  VAR_STRING: 253
};

const NONCE = Buffer.from('abcdefghijklmnopqrst');
const OK = [0, 0, 0, 2, 0, 0, 0];
const EOF = [0xfe, 0, 0, 2, 0];
const NULL = [0xfb];

const int = (value, bytes) => {
  const buf = Buffer.alloc(bytes);
  buf.writeUIntLE(value, 0, bytes);
  return buf;
};

// A value after its length.
const sized = (value) => {
  const content = Buffer.from(value);
  const size = content.length < 251 ? [content.length] : [0xfc, ...int(content.length, 2)];
  return Buffer.concat([Buffer.from(size), content]);
};

function binaryValue(value, type) {
  if (type === TYPE.LONGLONG) return int(Number(value), 6).toString('latin1') + '\0\0';
  if (type !== TYPE.DATE) return sized(value);
  const [year, month, day] = value.split('-').map(Number);
  return sized([...int(year, 2), month, day]);
}

async function* readPackets(socket) {
  let buffered = Buffer.alloc(0);
  for await (const chunk of socket) {
    buffered = Buffer.concat([buffered, chunk]);
    while (buffered.length >= 4 && buffered.length >= 4 + buffered.readUIntLE(0, 3)) {
      const end = 4 + buffered.readUIntLE(0, 3);
      yield buffered.subarray(0, end);
      buffered = buffered.subarray(end);
    }
  }
}

export default class FakeMySQLServer {
  // version: "MariaDB" in it makes this a MariaDB server.
  // password: asked for like by a MySQL 8 server that has just been started, which does not know the login
  //           yet: encrypted with the public key of the server. Without it, every login is accepted.
  // results: { 'SELECT ...': { columns: { name: { type, format } }, rows: [[value, ...]] } }
  // delay: milliseconds until the server answers a new connection.
  constructor({ version = '8.4.0', password, results = {}, delay = 0 }) {
    this.password = password;
    this.delay = delay;
    this.isMariaDB = version.includes('MariaDB');
    this.version = version;
    this.results = {
      // What Sequelize asks for first.
      'SELECT 1+1 AS result': { columns: { result: { type: TYPE.LONGLONG } }, rows: [['2']] },
      'SELECT VERSION() as `version`': {
        columns: { version: { type: TYPE.VAR_STRING } },
        rows: [[version]]
      },
      ...results
    };
    this.statements = [];
    this.parameterTypes = []; // of the last prepared statement that was executed
    this.connections = new Set();
    this.server = net.createServer((socket) => {
      this.connections.add(socket);
      this.serve(socket).catch(() => socket.destroy());
    });
  }

  async listen() {
    this.server.listen(0, '127.0.0.1');
    await once(this.server, 'listening');
    this.port = this.server.address().port;
  }

  async close() {
    this.server.close();
    for (const socket of this.connections) socket.destroy();
  }

  async serve(socket) {
    const packets = readPackets(socket);
    const prepared = [];
    let sequence = 0;
    const receive = async () => {
      const { value } = await packets.next();
      if (!value) throw new Error('Connection closed');
      sequence = value[3] + 1;
      return value.subarray(4);
    };
    const send = (...parts) => {
      const content = Buffer.concat(parts.map((part) => Buffer.from(part)));
      socket.write(Buffer.concat([int(content.length, 3), int(sequence++ % 256, 1), content]));
    };
    const fail = (code, message) => send([0xff], int(code, 2), `#HY000${message}`);

    await sleep(this.delay);
    send(...this.greeting());
    // A MariaDB client asks for the JSON marker with a flag at the end of the reserved bytes.
    const hasFormats = Boolean((await receive()).readUInt32LE(28) & 8);
    if (this.password && !(await this.checkPassword(receive, send))) {
      fail(1045, 'Access denied');
      return;
    }
    send(OK);

    const sendColumns = (columns) => {
      for (const [name, { type, format }] of Object.entries(columns)) {
        const charset = type >= TYPE.BLOB ? 45 : 63; // utf8mb4 or binary
        const length = type === TYPE.BIT ? 1 : 255;
        const marker = format ? Buffer.concat([Buffer.from([1]), sized(format)]) : '';
        send(
          ...['def', '', '', '', name, ''].map(sized),
          ...(this.isMariaDB && hasFormats ? [sized(marker)] : []),
          sized([...int(charset, 2), ...int(length, 4), type, 0, 0, 0, 0, 0])
        );
      }
      send(EOF);
    };
    const sendResult = (sql, isBinary) => {
      this.statements.push(sql);
      const result = this.results[sql];
      if (!result) return /^(SET|START|COMMIT) /.test(sql) ? send(OK) : fail(1064, `No ${sql}`);
      const types = Object.values(result.columns).map(({ type }) => type);
      send([types.length]);
      sendColumns(result.columns);
      for (const row of result.rows) {
        if (isBinary)
          send(
            [0, ...int(0, (types.length + 9) >> 3)],
            ...row.map((v, i) => binaryValue(v, types[i]))
          );
        else send(...row.map((value) => (value === null ? NULL : sized(value))));
      }
      send(EOF);
    };

    for (;;) {
      const packet = await receive();
      const text = packet.toString('utf8', 1);
      switch (packet[0]) {
        case 1: // quit
          socket.end();
          return;
        case 3: // query
          sendResult(text);
          break;
        case 22: {
          // prepare
          const columns = this.results[text]?.columns ?? {};
          const parameters = text.split('?').slice(1);
          const count = Object.keys(columns).length;
          prepared.push(text);
          send([0], int(prepared.length, 4), int(count, 2), int(parameters.length, 2), [0, 0, 0]);
          // MySQL 8 tells the client which types it expects, for calculations often integers.
          if (parameters.length) sendColumns(parameters.map(() => ({ type: TYPE.LONGLONG })));
          if (count) sendColumns(columns);
          break;
        }
        case 23: {
          // execute, with the types after a header, one bit for each parameter that is NULL and a flag
          const sql = prepared[packet.readUInt32LE(1) - 1];
          const count = sql.split('?').length - 1;
          const start = 11 + ((count + 7) >> 3);
          this.parameterTypes = Array.from({ length: count }, (_, i) => packet[start + 2 * i]);
          sendResult(sql, true);
          break;
        }
        case 25: // close a prepared statement, has no answer
          break;
        default:
          send(OK);
      }
    }
  }

  greeting() {
    // MariaDB servers leave out the first flag and list their own flags at the end of the reserved bytes.
    const flags = 0x8a20c | (this.isMariaDB ? 0 : 1);
    return [
      [10],
      `${this.version}\0`,
      int(1, 4),
      NONCE.subarray(0, 8),
      [0],
      int(flags & 0xffff, 2),
      [45, 2, 0],
      int(flags >>> 16, 2),
      [NONCE.length + 1],
      Buffer.alloc(6),
      int(this.isMariaDB ? 8 : 0, 4),
      NONCE.subarray(8),
      [0],
      'mysql_native_password\0'
    ];
  }

  async checkPassword(receive, send) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' }
    });
    send([0xfe], 'caching_sha2_password\0', NONCE, [0]); // the login method of this user
    await receive(); // a hash, which is only enough for users that the server has seen before
    send([1, 4]);
    const [request] = await receive();
    if (request !== 2) return false; // not a request for the public key
    send([1], publicKey);
    const padding = crypto.constants.RSA_PKCS1_OAEP_PADDING;
    const sent = crypto.privateDecrypt({ key: privateKey, padding }, await receive());
    const password = sent.map((byte, i) => byte ^ NONCE[i % NONCE.length]).toString();
    return password === `${this.password}\0`;
  }
}
