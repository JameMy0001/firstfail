# Contributing to firstfail

Thanks for helping make `firstfail` better.

## Development

```bash
npm ci
npm test
npm run typecheck
npm run build
```

The `dist/` bundle is committed and must match `src/`. CI fails if `npm run build` produces a diff.

## Pull requests

- Keep changes focused and deterministic.
- Add or update tests for behavior changes.
- Run `npx firstfail check --base main` before opening a PR.
- This repo dogfoods itself in `.github/workflows/firstfail.yml`.

## Reporting bugs

Please include:
- the command you ran
- the base/head refs
- the runner (`vitest`, `jest`, or `pytest`)
- the `firstfail` version (`firstfail --version`)
- the JSON output (`firstfail check --json ...`) when possible

## Release

Releases are published from GitHub Releases via Trusted Publishing (`.github/workflows/release.yml`) with npm provenance.
