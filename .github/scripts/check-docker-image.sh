#!/usr/bin/env bash
# Checks a built Docker image: ./check-docker-image.sh <image>
set -euo pipefail

image=$1
run() { docker run --rm --network none "$@"; }
platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")
echo "Checking $image ($platform)"

# Every plugin, database driver and the native SQLite module load, and SQLite can write to /data.
run --platform "$platform" --entrypoint node "$image" --input-type=module --eval "
  const { default: Plugins } = await import('/app/squad-server/plugins/index.js');
  const plugins = Object.keys(await Plugins.getPlugins());
  if (plugins.length < 20) throw new Error('Only ' + plugins.length + ' plugins load.');
  const { createRequire } = await import('node:module');
  const require = createRequire('/app/squad-server/index.js');
  for (const name of ['mysql2', 'mariadb', 'pg', 'tedious']) require(name);
  const { Sequelize } = require('sequelize');
  const db = new Sequelize('sqlite:check.sqlite', { logging: false });
  await db.query('CREATE TABLE t (id INTEGER)');
  await db.close();
  (await import('node:fs')).accessSync('/data/check.sqlite');
  console.log(plugins.length + ' plugins and all database drivers load.');
"

# Without a config it stops with a clear message.
output=$(run --platform "$platform" "$image" 2>&1) && { echo 'Started without a config.'; exit 1; }
grep -q 'Config file does not exist' <<<"$output" || { echo "$output"; exit 1; }
echo 'Stops with a clear message without a config.'

# It reads the config from /data: a broken one stops it with another message.
data=$(mktemp -d)
trap 'rm -rf "$data"' EXIT
chmod 755 "$data"
echo '{' >"$data/config.json"
chmod 644 "$data/config.json"
output=$(run --platform "$platform" --volume "$data:/data:ro" "$image" 2>&1) && { echo 'Started with a broken config.'; exit 1; }
grep -q 'Unable to parse config file' <<<"$output" || { echo "$output"; exit 1; }
echo 'Reads the config from /data.'

# The first process passes the stop signal on to Node.js.
[ "$(docker image inspect --format '{{index .Config.Entrypoint 0}}' "$image")" = tini ] || { echo 'Not started by tini.'; exit 1; }

# No config, secrets or development files are in the image, and it does not run as root.
run --platform "$platform" --entrypoint sh "$image" -exc '
  test "$(id -u)" != 0
  test ! -e /app/config.json
  test ! -e /app/.git
  test ! -e /app/tests
  test ! -e /app/node_modules/eslint
  test "$(readlink /node_modules)" = /packages/node_modules
'
echo 'Contains only what SquadJS needs.'
