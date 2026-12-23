import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Client as FTPClient } from 'basic-ftp';
import ssh2 from 'ssh2';
import WritableBuffer from './writable-buffer.js';

import axios from 'axios';
import Logger from 'core/logger';

const __dirname = fileURLToPath(import.meta.url);

// Replaces the password in a list address (ftp://user:password@host/...) with ***, so it is not logged.
function withoutPassword(source) {
  // An FTP password can contain unencoded special characters, so everything from the first : after
  // ftp:// up to the last @ is hidden. The user name can contain a / or @, and the slashes can be mistyped.
  const masked = source.replace(/^(s?ftp:[^:]*):.*@/is, '$1:***@');
  if (masked !== source) return masked;
  try {
    const url = new URL(source);
    if (url.password) {
      url.password = '***';
      return url.toString();
    }
  } catch {
    // Not a valid URL; the pattern below still applies.
  }
  // An address without a parsed password, for example an FTP address without "ftp://".
  return source.replace(/^([^:]+):.*@/s, '$1:***@');
}

// Splits ftp://<user>:<password>@<host>:<port>/<path>. Special characters in the user and password can
// be percent-encoded or written as they are. Like in any URL, the first / ends the host part, so a
// password that contains both / and @ must be percent-encoded.
function parseFTPSource(source) {
  const address = source.substring(source.indexOf('://') + '://'.length);
  const firstSlash = address.indexOf('/');
  let loginEnd = address.lastIndexOf('@', firstSlash === -1 ? address.length : firstSlash);
  // No @ before the first /: the / belongs to the password.
  if (loginEnd === -1) loginEnd = address.lastIndexOf('@');

  const login = address.substring(0, Math.max(loginEnd, 0));
  const passwordStart = login.indexOf(':');
  const [user, password] =
    passwordStart === -1
      ? [login]
      : [login.substring(0, passwordStart), login.substring(passwordStart + 1)];

  const hostPath = address.substring(loginEnd + 1);
  const pathStart = hostPath.indexOf('/');
  const [host, port = 21] = hostPath
    .substring(0, pathStart === -1 ? hostPath.length : pathStart)
    .split(':');

  return {
    host,
    port,
    user: decodeLogin(user),
    password: password === undefined ? undefined : decodeLogin(password),
    remoteFilePath: pathStart === -1 ? '/' : hostPath.substring(pathStart)
  };
}

function decodeLogin(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value; // a % that is not part of an encoded character
  }
}

// SquadJS waits for the admin lists at startup, so a slow remote list must not hold it for long.
const REMOTE_LIST_TIMEOUT = 10 * 1000;

// Uses ssh2 directly: ssh2-sftp-client does not reject when the connection just closes, and some of
// its errors are thrown outside the promise.
function fetchSFTPFile(source, timeout) {
  const url = new URL(source);
  // URL keeps the user, password and path percent-encoded, and an IPv6 address in brackets.
  const filePath = decodeURIComponent(url.pathname);
  const options = {
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(url.port) || 22,
    username: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    readyTimeout: 0 // the timer below covers the whole fetch
  };

  return new Promise((resolve, reject) => {
    const client = new ssh2.Client();
    let timer = null;
    // Only the first call counts. The listeners stay attached, because ssh2 can still emit errors
    // while the connection closes, and an error without a listener ends the process.
    const finish = (error, content) => {
      clearTimeout(timer);
      client.destroy();
      if (error) reject(error);
      else resolve(content.toString('utf8'));
    };
    timer = setTimeout(
      () => finish(new Error(`No complete response within ${timeout} ms`)),
      timeout
    );

    client.on('error', finish);
    client.on('close', () => finish(new Error('The server closed the connection')));
    client.on('ready', () => {
      client.sftp((error, sftp) => {
        if (error) return finish(error);
        sftp.on('error', finish);
        sftp.readFile(filePath, finish);
      });
    });
    try {
      client.connect(options);
    } catch (error) {
      finish(error);
    }
  });
}

// Last content that was fetched from each list. When a later fetch fails, this content is used, so
// the admins of that list do not disappear until the next successful fetch.
const lastFetchedLists = new Map();

export default async function fetchAdminLists(adminLists, timeout = REMOTE_LIST_TIMEOUT) {
  Logger.verbose('SquadServer', 1, `Fetching Admin Lists...`);

  const groups = {};
  const admins = {};

  for (const [idx, list] of adminLists.entries()) {
    const shownSource = withoutPassword(list.source);
    const listKey = `${list.type}:${list.source}`;
    let data = '';
    try {
      switch (list.type) {
        case 'remote': {
          const resp = await axios({
            method: 'GET',
            url: `${list.source}`,
            timeout
          });
          // axios parses a JSON body, for example an error message sent with status 200, into an object.
          if (typeof resp.data !== 'string') throw new Error('The response is not an admin list.');
          data = resp.data;
          break;
        }
        case 'local': {
          const listPath = path.resolve(__dirname, '../../../', list.source);
          if (!fs.existsSync(listPath)) throw new Error(`Could not find Admin List at ${listPath}`);
          data = fs.readFileSync(listPath, 'utf8');
          break;
        }
        case 'ftp': {
          // ex url: ftp//<user>:<password>@<host>:<port>/<url-path>
          if (!list.source.startsWith('ftp://')) {
            throw new Error(
              `Invalid FTP URI format of ${list.source}. The source must be a FTP URI starting with the protocol. Ex: ftp://username:password@host:21/some/file.txt`
            );
          }
          const { host, port, user, password, remoteFilePath } = parseFTPSource(list.source);

          const buffer = new WritableBuffer();
          // Some servers, for example behind NAT, announce another address for the transfer.
          // basic-ftp only accepts that with this option.
          const ftpClient = new FTPClient(undefined, { allowSeparateTransferHost: true });
          try {
            await ftpClient.access({ host, port, user, password });
            await ftpClient.downloadTo(buffer, remoteFilePath);
          } finally {
            // Without close(), every fetch leaves one FTP connection open.
            ftpClient.close();
          }
          data = buffer.toString('utf8');
          break;
        }
        case 'sftp': {
          // ex url: sftp://<user>:<password>@<host>:<port>/<url-path>
          if (!list.source.startsWith('sftp://')) {
            throw new Error(
              `Invalid SFTP URI format of ${list.source}. The source must be a SFTP URI starting with the protocol. Ex: sftp://username:password@host:22/some/file.txt`
            );
          }
          data = await fetchSFTPFile(list.source, timeout);
          break;
        }
        default:
          throw new Error(`Unsupported AdminList type:${list.type}`);
      }
      lastFetchedLists.set(listKey, data);
    } catch (error) {
      // Only the message is logged: request errors contain the full address, including a password.
      const reason = String(error?.message ?? error)
        .split(list.source)
        .join(shownSource);
      Logger.verbose(
        'SquadServer',
        1,
        `Error fetching ${list.type} admin list: ${shownSource}: ${reason}`
      );
      if (lastFetchedLists.has(listKey)) {
        data = lastFetchedLists.get(listKey);
        Logger.verbose('SquadServer', 1, `Using the last fetched ${list.type} admin list instead.`);
      }
    }

    const groupRgx = /(?<=^Group=)(?<groupID>.*?):(?<groupPerms>.*?)(?=(?:\r\n|\r|\n|\s+\/\/))/gm;
    const adminRgx = /(?<=^Admin=)(?<adminID>\d{17}|[a-f0-9]{32}):(?<groupID>\S+)/gm;

    for (const m of data.matchAll(groupRgx)) {
      groups[`${idx}-${m.groups.groupID}`] = m.groups.groupPerms.split(',');
    }
    for (const m of data.matchAll(adminRgx)) {
      try {
        const group = groups[`${idx}-${m.groups.groupID}`];
        const perms = {};
        for (const groupPerm of group) perms[groupPerm.toLowerCase()] = true;

        const adminID = m.groups.adminID;
        if (adminID in admins) {
          admins[adminID] = Object.assign(admins[adminID], perms);
          Logger.verbose(
            'SquadServer',
            3,
            `Merged duplicate Admin ${adminID} to ${Object.keys(admins[adminID])}`
          );
        } else {
          admins[adminID] = Object.assign(perms);
          Logger.verbose(
            'SquadServer',
            3,
            `Added Admin ${adminID} with ${Object.keys(admins[adminID])}`
          );
        }
      } catch (error) {
        Logger.verbose(
          'SquadServer',
          1,
          `Error parsing admin group ${m.groups.groupID} from admin list: ${shownSource}`,
          error
        );
      }
    }
  }
  Logger.verbose('SquadServer', 1, `${Object.keys(admins).length} admins loaded...`);
  return admins;
}
