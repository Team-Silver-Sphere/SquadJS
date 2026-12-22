<!--
Title your pull request in the Conventional Commits style. A check enforces this, and the
type sets the version bump in the release notes:
  feat(plugin-name): add ...       -> minor
  fix(rcon): stop ...              -> patch
  chore / docs / ci / refactor ... -> patch (listed under Maintenance)
Add "!" after the type or scope for a breaking change, e.g. feat(config)!: rename ...
The "!" is what makes a release major; the checkbox below does not.
-->

## What does this change?

<!-- What changed and why. Link the issue it fixes, e.g. "Fixes #123". -->

## Type of change

- [ ] Core bug fix
- [ ] Core feature
- [ ] Plugin bug fix
- [ ] Plugin feature or new plugin
- [ ] Maintenance (docs, CI, dependencies, refactoring)
- [ ] Breaking change (server owners must change their config or setup)

## How was this tested?

<!-- What you ran and what you checked. -->

- [ ] Tested on a live Squad server
- [ ] Tested without a live server (explain above)

## Checklist

- [ ] `npm run lint` and `npm test` pass.
- [ ] I ran `npm run build-all` and committed the updated `README.md` and `config.json` (needed when plugin options or descriptions change).
- [ ] No secrets, server IPs or personal config are included.
