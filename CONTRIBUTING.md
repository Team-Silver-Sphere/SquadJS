# Contributing to SquadJS

Thanks for helping improve SquadJS. This guide covers setting up the project, the checks your
pull request has to pass, and how releases use your pull request title.

For setup or configuration questions, ask on the [SquadJS Discord](https://discord.gg/9F2Ng5C).
Report security problems privately as described in [SECURITY.md](./SECURITY.md).

## Setting up

You need:

- Git
- Node.js 24 or newer (26 recommended)
- npm 11 or newer, which comes with Node.js

```sh
git clone https://github.com/Team-Silver-Sphere/SquadJS.git
cd SquadJS
npm install
```

Use npm, not Yarn. SquadJS is an npm workspace: one install in the root folder covers `core` and
`squad-server` too. If you used Yarn in this folder before, delete `node_modules` and `yarn.lock`
first.

npm warns about an unsupported engine for `@azure/msal-node`. You can ignore it: the MSSQL driver
(`tedious`) needs that package, and it is only loaded when you use an MSSQL database.

In a Git clone, `npm install` also points Git at the hooks in `.husky/`. It leaves your Git config
alone in CI, outside a Git clone, and when you install with `--omit=dev`.

## Making a change

1. Fork the repository and create a branch from `master`.
2. Make your change. To write or change a plugin, see the
   [plugin guide](./squad-server/plugins/readme.md).
3. If you changed a plugin's options or description, run `npm run build-all` and commit the
   updated `README.md` and `config.json`. CI fails if they are out of date.

   Don't edit `README.md` or `config.json` by hand: both are generated, and `npm run build-all`
   overwrites them. Edit `squad-server/templates/readme-template.md`,
   `squad-server/templates/config-template.json` or the plugin definitions instead.

4. Run `npm run lint` to fix lint and formatting problems, and `npm test` to run the tests. Add or
   update tests for what you changed (see [Tests](#tests)).
5. Test your change, on a live Squad server if you can.
6. Open a pull request and fill in the template.

### Dependencies

`package-lock.json` is committed, so everyone installs the same dependency versions. If you add,
remove or update a dependency, commit the updated `package-lock.json` with your change. CI fails if
it doesn't match the `package.json` files. To add a dependency to one of the workspaces, name it:

```sh
npm install <package> --workspace squad-server
```

npm 12 only runs the install scripts of dependencies that `allowScripts` in the root `package.json`
allows, and otherwise skips them with just a warning. `sqlite3` is allowed because its script
downloads the prebuilt SQLite driver. The scripts of `ssh2` and `cpu-features` are off: they compile
optional speed-ups that SFTP works without, and would need a compiler. If you add a dependency that
needs its install script, add it to that list.

## Tests

Tests use Node.js's built-in test runner (`node:test`), so they need no extra packages. Run them
with `npm test`. They live in `tests/`, in files ending in `.test.js`:

- `tests/core/`: the ID parser and the RCON connection (packets, login, timeouts, reconnecting).
- `tests/squad-server/`: the log-parser rules and the Squad RCON responses (chat, `ListPlayers`,
  `ListSquads`, maps).
- `tests/fixtures/`: Squad log lines and RCON responses the tests use.
- `tests/helpers/`: a fake RCON server and a log-parser harness.

Tests never touch the network, a real Squad server, a database or Discord. The RCON tests use an
in-memory fake socket that answers like a Squad server.

Tests marked `todo` describe known bugs: they fail today and the runner reports them without
failing the run. When you fix one of those bugs, remove the `todo` option so the test guards the
fix.

When you fix a bug, add a test that fails without your fix. When Squad changes a log line or an
RCON response, add the new format to the fixtures, with names, IDs and IP addresses replaced by
made-up ones (the IPs in the fixtures are from the documentation range `192.0.2.0/24`).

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

- **Lint**: ESLint, a Prettier format check, and a check that `package-lock.json` matches
  the `package.json` files.
- **Generated files**: regenerates `README.md` and `config.json` and fails if they differ from
  what's committed. Fix it by running `npm run build-all` and committing the result. If you edited
  `README.md` directly, move that edit into `squad-server/templates/readme-template.md` first.
- **Test and build**: on Node.js 24 with npm 11 and Node.js 26 with npm 12, installs from
  `package-lock.json`, runs `npm test`, loads the SQLite driver, and loads every plugin, which
  catches syntax errors and broken imports. It then checks that an install without development
  dependencies (`npm ci --omit=dev`) works too.
- **Issue template plugin list**: the plugin dropdown in the plugin bug report must list every
  bundled plugin. If you add, rename or remove a plugin, update
  `.github/ISSUE_TEMPLATE/2-plugin-bug-report.yml`.
- **Pull request title**: must follow the format above.
- **CodeQL**: GitHub's security analysis for JavaScript.
