# Contributing to SquadJS

Thanks for helping improve SquadJS. This guide covers setting up the project, the checks your
pull request has to pass, and how releases use your pull request title.

For setup or configuration questions, ask on the [SquadJS Discord](https://discord.gg/9F2Ng5C).
Report security problems privately as described in [SECURITY.md](./SECURITY.md).

## Setting up

You need:

- Git
- Node.js 24 or newer (26 recommended)
- Yarn 1 (classic), version 1.22 or newer: `npm install --global yarn`

```sh
git clone https://github.com/Team-Silver-Sphere/SquadJS.git
cd SquadJS
yarn install --ignore-engines
```

Use Yarn, not npm. SquadJS is a Yarn workspace and npm will not install it correctly.
`--ignore-engines` is needed on Node.js 24.14 and older: `node-gyp`, which builds the SQLite driver
if there is no prebuilt one for your system, asks for 24.15 or newer. It works with all versions of
Node.js 24.

## Making a change

1. Fork the repository and create a branch from `master`.
2. Make your change. To write or change a plugin, see the
   [plugin guide](./squad-server/plugins/readme.md).
3. If you changed a plugin's options or description, run `yarn build-all` and commit the
   updated `README.md` and `config.json`. CI fails if they are out of date.

   Don't edit `README.md` or `config.json` by hand: both are generated, and `yarn build-all`
   overwrites them. Edit `squad-server/templates/readme-template.md`,
   `squad-server/templates/config-template.json` or the plugin definitions instead.

4. Run `yarn lint` to fix lint and formatting problems, and `yarn test` to run the tests. Add or
   update tests for what you changed (see [Tests](#tests)).
5. Test your change, on a live Squad server if you can.
6. Open a pull request and fill in the template.

### Dependencies

`yarn.lock` is committed, so everyone installs the same dependency versions. If you add, remove
or update a dependency, commit the updated `yarn.lock` with your change. CI fails if
`yarn.lock` doesn't match the `package.json` files.

`resolutions` in the root `package.json` replaces versions with known vulnerabilities that one of
our dependencies still asks for. Remove an entry when that dependency no longer needs it. Yarn
ignores these entries when you add a package with `yarn workspace squad-server add` or inside a
workspace folder, and installs the vulnerable versions again. Run `yarn install --ignore-engines`
in the root folder afterwards to undo that.

`mysql2` stays on 3.25 on purpose. By default, newer versions no longer ask a MySQL server for its
public key, so logins to MySQL 8 or newer without TLS would fail after a restart of the database.
Dependabot only proposes such a version if it fixes a vulnerability.

SquadJS itself no longer uses `node-fetch`, and `squad-server` does not use `chalk`. Both are listed in
`squad-server/package.json` because custom plugins import them, and can be removed there in the next
major version.

## Tests

Tests use Node.js's built-in test runner (`node:test`), so they need no extra packages. Run them
with `yarn test`. They live in `tests/`, in files ending in `.test.js`:

- `tests/core/`: the ID parser, the RCON connection (packets, login, timeouts, reconnecting) and
  the FTP log reader.
- `tests/squad-server/`: the log-parser rules, the Squad RCON responses (chat, `ListPlayers`,
  `ListSquads`, maps), the admin lists and the MySQL and MariaDB connectors.
- `tests/fixtures/`: Squad log lines and RCON responses the tests use.
- `tests/helpers/`: a fake RCON server, a fake FTP server, a fake MySQL and MariaDB server and a
  log-parser harness.

Tests never touch the network, a real Squad server, a database server or Discord. The RCON tests use
an in-memory fake socket that answers like a Squad server. The `DBLog` tests use SQLite, in memory
or in a temporary file that they delete. The FTP, SFTP, HTTP and database connector tests start
their own small server on the local machine.

Tests marked `todo` describe known bugs: they fail today and the runner reports them without
failing the run. When you fix one of those bugs, remove the `todo` option so the test guards the
fix.

When you fix a bug, add a test that fails without your fix. When Squad changes a log line or an
RCON response, add the new format to the fixtures, with names, IDs and IP addresses replaced by
made-up ones (the IPs in the fixtures are from the documentation range `192.0.2.0/24`).

## Docker image

`.github/workflows/docker.yml` builds the image for x64 and ARM, and checks it with
`.github/scripts/check-docker-image.sh`. When a release is published, it also uploads the image to
Docker Hub as `werewolfboy13/squadjs`, with the version numbers of the release as tags.

The secrets `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` belong in the environment `dockerhub`, not in
the repository secrets, which every workflow on every branch can read. The environment only accepts
tags that start with `v`, and a tag ruleset lets only admins create or change such tags. Before you
publish a draft release, check that its target is `master`, or the right branch for a fix of an older
version: everybody with write access can edit a draft.

New files in the root folder only get into the image when `.dockerignore` lists them.

## Pull request titles

Pull request titles follow [Conventional Commits](https://www.conventionalcommits.org/), and a
check enforces it. The scope is optional but helps: use the plugin or area you changed.

```
feat(chat-commands): add command aliases
fix(rcon): stop reconnecting after disconnect()
docs: explain FTP log setup
```

| Type                                                                  | Use it for                             | Version bump |
| --------------------------------------------------------------------- | -------------------------------------- | ------------ |
| `feat`                                                                | New features and plugins               | minor        |
| `fix`, `perf`                                                         | Bug fixes and performance improvements | patch        |
| `chore`, `docs`, `ci`, `build`, `refactor`, `test`, `style`, `revert` | Everything else                        | patch        |

Add `!` after the type or scope for a breaking change, e.g. `feat(config)!: rename option`. That
makes the next release a major one. The `!` in the title is what counts: a `BREAKING CHANGE:`
footer in the description, or the "Breaking change" checkbox in the template, does not change
the version on its own.

The draft release notes read the title of each merged pull request to work out the next version.
The highest bump across the release wins. Maintainers can raise it by adding a `major`, `minor`
or `patch` label. They also add a `core`/`plugin` label so the change is listed in the right
section of the release notes; `chore`, `docs`, `ci` and similar types go under Maintenance
automatically.

GitHub's Revert button creates a title like `Revert "fix(rcon): ..."`. Rename it to
`revert: fix(rcon): ...` so it passes the check.

## Checks on pull requests

Every pull request runs:

- **Lint**: ESLint, a Prettier format check, and a check that `yarn.lock` matches the
  `package.json` files.
- **Generated files**: regenerates `README.md` and `config.json` and fails if they differ from
  what's committed. Fix it by running `yarn build-all` and committing the result. If you edited
  `README.md` directly, move that edit into `squad-server/templates/readme-template.md` first.
- **Test and build**: on Node.js 24 and 26, installs from `yarn.lock`, runs `yarn test`, loads
  the SQLite driver and every plugin, which catches syntax errors and broken imports.
- **Issue template plugin list**: the plugin dropdown in the plugin bug report must list every
  bundled plugin. If you add, rename or remove a plugin, update
  `.github/ISSUE_TEMPLATE/2-plugin-bug-report.yml`.
- **Pull request title**: must follow the format above.
- **CodeQL**: GitHub's security analysis for JavaScript.
