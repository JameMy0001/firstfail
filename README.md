# firstfail

Prove the tests in your pull request actually test something.

[![npm version](https://img.shields.io/npm/v/firstfail.svg)](https://www.npmjs.com/package/firstfail)
[![CI](https://github.com/JameMy0001/firstfail/actions/workflows/ci.yml/badge.svg)](https://github.com/JameMy0001/firstfail/actions/workflows/ci.yml)
[![npm provenance](https://img.shields.io/badge/npm-provenance-brightgreen)](https://www.npmjs.com/package/firstfail)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

![firstfail demo](docs/demo.svg)

```text
$ firstfail check --base origin/main
firstfail: VACUOUS (exit 1) — 1 changed test(s): 1 VACUOUS
base 1ea965c → head 6c4e8a0
  VACUOUS           test/cart.test.js › total of one (base: PASS, head: PASS)

$ firstfail check --base origin/main
firstfail: PROVEN (exit 0) — 1 changed test(s): 1 PROVEN
base 3a1f6f2 → head 1ea965c
  PROVEN            test/cart.test.js › cart discounts two or more (base: RED, head: PASS)
```

## Why

AI coding agents write the fix and the tests together. A new test that passes on the first try, and would have passed on the old code too, proves nothing.

firstfail runs only the test cases a PR added or touched against two commits: the merge-base (`base`) and the PR head (`head`). A changed test case counts as proof only when it fails on base and passes on head.

- Not a linter.
- Not a security scanner.
- Not mutation testing.
- Deterministic: no LLM, no API key, no network calls.

## When to use it

Use firstfail when a PR adds or changes tests and you want evidence that those tests fail before the fix.

Do not use it as a replacement for your normal test suite, coverage, mutation testing, or security review. It answers one question: did the changed tests actually catch the old behavior?

## Quick start

```bash
npx firstfail check --base origin/main
```

| Flag | Default | What it does |
|---|---|---|
| `--base <ref>` | `origin/main`, then `main`, then `origin/master`, then `master` | Base ref; firstfail compares against the merge-base with head |
| `--head <ref>` | `HEAD` | Head ref |
| `--test-cmd <cmd>` | auto-detected | Runner-level command (e.g. `npx vitest run`); leading `KEY=VALUE` env prefixes are supported |
| `--allow-import` | off | Treat base load/import errors as proof (`DEPENDS_ON_CHANGE` becomes `PROVEN`) |
| `--if-no-tests pass\|fail` | `fail` | Exit code when no test files changed |
| `--timeout <ms>` | `300000` | Per-run timeout for each test command (milliseconds) |
| `--format <text\|json\|github>` | `text` | Output format. `github` adds workflow annotations (alias: `github-actions`); `json` prints machine-readable JSON to stdout |
| `--json` | off | Alias for `--format json`; if `--format` is set, it takes precedence (JSON includes `schemaVersion`, `version`, and `changedCaseCount`; JSON-mode errors go to stdout with quiet stderr) |
| `--cwd <dir>` | current directory | Repository directory |
| `-h`, `--help` |  | Show usage |
| `-V`, `--version` |  | Show version |

Requirements: git, Node.js ≥ 20, and your test runner already installed in the repo.

For Node's built-in test runner:

```bash
npx firstfail check --base origin/main --test-cmd "node --test"
```

Exit codes: `0` only for `PROVEN` (and for `NO_TESTS` with `--if-no-tests pass`, or `DEPENDS_ON_CHANGE` with `--allow-import`); `1` for the other non-passing verdicts; `2` for `ERROR`.

JSON output schema (v1): [`schema/firstfail.schema.json`](schema/firstfail.schema.json).

Example (`--format json`):

```json
{
  "schemaVersion": 1,
  "version": "0.3.0",
  "verdict": "PROVEN",
  "exitCode": 0,
  "reason": "1 changed test(s): 1 PROVEN",
  "baseSha": "<base>",
  "headSha": "<head>",
  "changedCaseCount": 1,
  "cases": [
    { "file": "test/cart.test.ts", "name": "cart total", "base": "RED", "head": "PASS", "status": "PROVEN" }
  ]
}
```

## Supported runners

| Runner | Example `--test-cmd` | Structured report |
|---|---|---|
| vitest | `npx vitest run` | `--reporter=json` |
| jest | `npx jest` | `--json` |
| mocha | `npx mocha` | `--reporter json` |
| node --test | `node --test` | `--test-reporter=junit` |
| pytest | `python3 -m pytest` | `--junitxml` |

`--test-cmd` must name the runner itself. firstfail appends the changed test files and the structured-output flags, so wrapper scripts such as `npm test` or `make test` are rejected with `ERROR`. Leading `KEY=VALUE` pairs before the runner command are passed to the runner process (for example `CI=1 npx vitest run`). Without `--test-cmd`, firstfail auto-detects: pytest when every changed test is a `.py` file; otherwise it finds the runner from the nearest `package.json` around each changed JS/TS test file (walking up to the repository root if a workspace package does not declare one). Each workspace package runs in the directory whose `package.json` declares vitest, jest, or mocha, and `pnpm exec` / `yarn` / `bunx` / `npx` is chosen from the nearest lockfile. Mocha suites may use `describe`/`context` and `it`/`specify`. The built-in `node --test` runner is supported via `--test-cmd` (auto-detection is not attempted).

## Verdicts

| Verdict | Meaning | Exit |
|---|---|---|
| `PROVEN` | Every changed test case that ran proves the change | 0 |
| `PARTIAL` | Some changed test cases prove the change, some do not (vacuous, skipped, added-without-proof, or only import-dependent) | 1 |
| `DEPENDS_ON_CHANGE` | Every changed test case is only import-dependent | 1 (0 with `--allow-import`) |
| `VACUOUS` | Changed tests pass on the old code too; nothing is proven | 1 |
| `BROKEN` | A changed test fails or fails to load on the head commit | 1 |
| `UNVERIFIED` | Changed tests exist but none of them actually ran on head | 1 |
| `ADDED` | Changed test cases are new (missing on base) and pass on head; not provable against base | 0 |
| `NO_TESTS` | No test file or test case changed in the diff | per `--if-no-tests` (default 1) |
| `ERROR` | Cannot decide because of tooling or environment | 2 |

Per changed test case:

| Status | Base | Head |
|---|---|---|
| `PROVEN` | assertion/runtime failure (`RED`) | `PASS` |
| `DEPENDS_ON_CHANGE` | load/import/hook failure (`LOAD_ERROR`) | `PASS` |
| `VACUOUS` | `PASS` | `PASS` |
| `BROKEN` | anything | `RED` or `LOAD_ERROR` |
| `ADDED` | missing (did not exist on base) | `PASS` |
| `UNVERIFIED` | anything | `SKIP` or missing |
| `ERROR` | `INFRA_ERROR` | `INFRA_ERROR` |

An assertion failure or exception thrown while the test body runs counts as `RED`. A file-level import/collection error or a hook/fixture setup error counts as `LOAD_ERROR`, which is never proof unless you pass `--allow-import`. Timeouts and runner crashes are `INFRA_ERROR`.

## GitHub Actions

```yaml
name: firstfail

on:
  pull_request:

permissions:
  contents: read
  pull-requests: write

jobs:
  firstfail:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          ref: ${{ github.event.pull_request.head.sha }}
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@v7
        with:
          node-version: 22
      - run: npm ci
      - uses: JameMy0001/firstfail@v0.3.0
        with:
          if-no-tests: pass
          comment: true
```

Action inputs: `base`, `test-cmd`, `allow-import`, `if-no-tests`, `timeout`, `comment`. Outputs: `verdict`, `exit-code`, `version`, `reason`, `schema-version`, `changed-count`, `base-sha`, `head-sha`. The result is always written to the job summary. Use `--format github` in your own scripts when you want inline workflow annotations.

- Install your dependencies before the action step (`npm ci` above). firstfail never installs dependencies; it only symlinks existing `node_modules`, `.venv`, and `venv` directories (at the repository root and in workspace packages) into its temporary worktrees.
- Trigger on `pull_request`. Never use `pull_request_target`: firstfail executes the PR's test code, and `pull_request_target` would run it with a writable token and access to secrets.
- Fork PRs receive a read-only `GITHUB_TOKEN`. The verdict, job summary, and exit code still work, but the PR comment cannot be posted (that step is non-fatal). This is expected; do not work around it with `pull_request_target`.
- `comment: true` posts a PR comment and updates it on later pushes (same-repo PRs with `pull-requests: write`).
- Docs-only PRs change no tests, so the default `if-no-tests: fail` fails them. Set `if-no-tests: pass` if you want those PRs to pass (this repository does that in its own workflow).

## How it works

1. Resolve `base` to the merge-base of base and head, diff base..head, and pick the added or modified test files. Test files are identified by name: `*.test.*` / `*.spec.*` JS/TS files, JS/TS files directly inside `__tests__`, and `test_*.py` / `*_test.py`. Other files under `tests/`, `test/`, `__tests__/` and `conftest.py` are treated as test-support files. Renamed test files are treated like modified; deleted files are ignored.
2. Identify the changed test cases: every case in a new test file, and only the test blocks that received added lines in a modified file. Untouched cases in the same file are ignored. Pytest class tests are matched as `Class::test` (including parametrized names by prefix).
3. Create temporary git worktrees at base and head. Overlay the changed test and support files from head onto the base worktree.
4. Run the same changed test files on both worktrees with your runner and parse the structured report from each.
5. Classify each changed test case and aggregate the verdict. Temporary worktrees are removed even on failure.

## Examples in practice

### A pytest bugfix PR

```text
$ firstfail check --base origin/main --format github
firstfail: PROVEN (exit 0) — 1 changed test(s): 1 PROVEN
base 4c1a9de → head 9b2f7aa
  PROVEN            tests/test_invoice.py › test_discount_applies_from_two_items (base: RED, head: PASS)
```

The changed test fails on `origin/main` (old total) and passes on the PR head, so the check exits `0`.

### A monorepo PR touching two packages

With a root `package.json` (`workspaces`), `packages/api` using vitest and `packages/legacy` using mocha, `firstfail check --base origin/main` runs each package with its own runner and reports repository-relative paths:

```text
$ firstfail check --base origin/main
firstfail: PROVEN (exit 0) — 2 changed test(s): 2 PROVEN
base 1a2b3c4 → head 5d6e7f8
  PROVEN            packages/api/test/cart.test.js › cart discounts two or more (base: RED, head: PASS)
  PROVEN            packages/legacy/test/billing.spec.js › billing totals include tax (base: RED, head: PASS)
```

### Gate a script on the JSON verdict

```bash
set +e
firstfail check --base origin/main --format json > firstfail.json
status=$?
set -e
jq -r '"\(.verdict) (\(.changedCaseCount) changed cases)"' firstfail.json
exit "$status"
```

### Use action outputs in later steps

```yaml
      - uses: JameMy0001/firstfail@v0.3.0
        id: firstfail
        with:
          if-no-tests: pass
      - if: steps.firstfail.outputs.verdict == 'PARTIAL'
        run: echo "::warning::${{ steps.firstfail.outputs.reason }}"
```

## Limitations

- Only added or modified test files are considered; renamed test files are treated like modified, and deleted test files are ignored.
- Dynamic test declarations in JS/TS (`it.each`, `test.for`, `describe.each`, and chained `.each`/`.for` forms such as `test.concurrent.each`) that are touched in a modified file cannot be matched back to the diff and produce `ERROR`. A modified test file with no identifiable changed test case also produces `ERROR` (vacuous changes must not count as proof). Parametrized pytest functions are matched by name prefix (`test_x` → `test_x[...]`).
- Hook/fixture/setup failures are classified as `LOAD_ERROR` (not proof). Pytest conftest/collection import failures with no JUnit report are surfaced as file-level `LOAD_ERROR`.
- Adding a new module that is imported only on head is `DEPENDS_ON_CHANGE` (proof only with `--allow-import`). Adding a new named export to an existing module can look like a test-body `RED` in some runners (for example vitest resolves the missing export to `undefined`, causing a runtime error in the test), so it may be reported as `PROVEN` without `--allow-import`.
- Monorepos are supported for JS/TS test files: each changed test file is mapped to the nearest `package.json` that declares vitest, jest, or mocha, and one runner process runs per package directory (package-level `node_modules` directories are symlinked into the temporary worktrees). A package with no supported runner in its own or an ancestor `package.json` produces `ERROR` unless you pass `--test-cmd`. Pytest runs from the repository root (or `--cwd`).
- firstfail does not install dependencies or provision services. Missing tools, databases, or environment variables surface as `LOAD_ERROR` or `ERROR`.
- Only committed changes between base and head are checked; uncommitted working-tree changes are ignored.
- If the base worktree lacks dependencies or config that only exist on head, the base run is a load error rather than proof.
- Wrappers like `npm test` / `yarn test` / `pnpm test` / `bun run test` / `make` / `just` are not supported as `--test-cmd`; pass the runner command itself. (`bun test` is bun's built-in runner and is not treated as a wrapper, but it is not a supported firstfail runner.) `--test-cmd` must be a single-line runner command: shell operators (`&&`, `||`, `|`, `;`), redirections (`>`, `>>`, `<`, `<<`), and multiline values are rejected.

## Security

`firstfail` executes repository tests on your machine / CI runner. Review untrusted pull requests before running their tests. See [SECURITY.md](SECURITY.md) for reporting.

## Development

```bash
npm test
npm run typecheck
npm run build
```

`npm run build` bundles the CLI to `dist/cli.js`; run it before invoking `dist/cli.js` or the action locally.

This repository runs firstfail on its own pull requests (`.github/workflows/firstfail.yml`). Releases are published to npm with provenance through Trusted Publishing when a GitHub release is published (`.github/workflows/release.yml`); no npm token is stored in the repository. See [CHANGELOG.md](CHANGELOG.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## FAQ

**Does it run the whole test suite?** No. It runs only changed test files, then reports changed test cases.

**Does it need an API key or network access?** No. It is deterministic and local/git-based.

**Why did a new passing test get `VACUOUS`?** Because it also passes on the base code, so it does not prove the old behavior was broken.

**Why `DEPENDS_ON_CHANGE`?** The test failed to load on base (often because the PR introduced a new import/module). Use `--allow-import` only when that is acceptable evidence.

## License

MIT
