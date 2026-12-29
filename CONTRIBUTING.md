# Contributing

Thanks for helping improve firstfail.

## Before opening a PR

- Keep changes small and focused.
- Run the local checks:
  ```bash
  npm run typecheck
  npm run build
  npm test
  ```
- If you change behavior, update `README.md` (and `CHANGELOG.md` when relevant).

## Tests and firstfail

This repo dogfoods firstfail on pull requests. A PR that changes an existing test without making it fail on the base branch can be reported as `VACUOUS`. Prefer:

- a new test case that fails on base and passes on head (PROVEN), or
- code/docs changes that do not require a changed test.

## Reporting bugs / requesting features

Use the GitHub issue templates. For security issues, see [SECURITY.md](SECURITY.md).
