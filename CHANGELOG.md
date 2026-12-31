# Changelog

All notable changes to this project are documented here.

## Unreleased
- Reject `--test-cmd` pytest node ids that target a changed test file (for example `tests/test_cart.py::test_discount`), so firstfail does not run the file twice or accept an explicit test selection.
- Detect a package-local `.venv`/`venv` Python interpreter for pytest when the repository root has no virtualenv, so monorepo Python packages do not fall back to a system Python missing pytest.
- Stop scanning for `--json`/`--format` after `--` in CLI error formatting, so parse errors do not emit JSON just because `--json` appeared as a positional argument.
- Tolerate null PR comment bodies when scanning for the firstfail marker, so comment lookup does not fail with a jq type error.
- Update only the firstfail PR comment marker instead of the last comment by the workflow user, so a newer unrelated bot comment is not edited.
- Use a repository `.venv`/`venv` Python interpreter when auto-detecting pytest, so projects that only install pytest inside their virtualenv no longer fail with `python3: command not found` or missing pytest.
- Reject absolute and normalized changed-test paths in `--test-cmd` (for example `/repo/test/cart.test.js` or `test/../test/cart.test.js`), not only the exact repo-relative form.
- Reject `--test-cmd` values that name one of the changed test files explicitly; firstfail appends changed test files itself, and an explicit path would run the file twice and report duplicate cases.
- Reject `--test-cmd` values with unbalanced single or double quotes instead of silently treating the rest of the command as an unquoted token.
- Use a random heredoc delimiter when writing the multiline `reason` GitHub Action output, so a reason containing a fixed delimiter line cannot truncate it or inject later output keys.
- Fix character skipping around template literal `${...}` interpolations in call-end detection; a spaced interpolation could leave the template open and make every following `describe` run to the end of the file.
- Track template literal `${...}` interpolation when finding call end lines, so a backtick or parenthesis inside an interpolation can no longer end a `describe` block early and drop its ancestor title.
- Treat backtick test names containing `${` as dynamic rather than matching a bogus static name that stops at a backtick inside the interpolation.
- Track template literal `${...}` interpolation state while stripping comments, so a backtick inside a multiline template interpolation can no longer hide later test declarations or make their block boundaries wrong.
- Tokenize `--test-cmd` with the quote-aware command splitter when producing wrapper diagnostics, so quoted environment assignments such as `env FOO="a b" npm test` still get the wrapper-specific error message.
- Include all reported file cases conservatively when a changed describe contains reported tests that the block scanner cannot see (such as an inline `it` on the same line as its describe), preventing changed tests from being silently dropped from attribution.
- Match hook stack frames by the full repo-relative path instead of only the basename, so a failure frame from a same-named test file in another directory is no longer misclassified as a hook load error.
- Respect backslash-escaped whitespace, quotes, and shell metacharacters when splitting test commands and rejecting shell operators, while preserving Windows path separators.
- Ignore added content lines that begin with `+++ ` when parsing unified diff output, so an added line starting with `++ ` no longer looks like a file header and drops later hunks from changed-case attribution.
- Distinguish Node's boolean `-c`/`--check` script mode from the value-taking `-C`/`--conditions` option during runner detection, so `node -c script.js --test` is rejected as a script invocation while `node -C production --test` still selects the node test runner.
- Preserve the `.py` extension when deriving pytest file paths from file-like test names (for example `tests.test_x.py` now maps to `tests/test_x.py` instead of `tests/test_x/py`).
- Treat a whitespace-only `--cwd`/`cwd` option as the current directory instead of resolving to a directory literally named with spaces.
- Ignore comment markers (`/*`, `//`) inside JavaScript regex literals when stripping source, so tests following a regex such as `/[/*]/` are still detected as changed cases instead of producing false `ERROR` verdicts.
- Require a path boundary when matching hook stack frames, so a failure from a similarly named file (for example `mycart.test.js` for `cart.test.js`) is no longer misclassified as a hook load error.
- Run each changed test file in its own `node --test` invocation so Node 20/22 JUnit reports (which omit `file` attributes) keep per-file case attribution instead of failing with false `ERROR` verdicts.
- Fix Python runner detection for boolean flags such as `python -q -m pytest` and `python -x -m pytest` (previously the lowercased `-q`/`-x` flags were treated as taking a value and swallowed `-m`).
- Preserve duplicate Mocha test titles in JSON report parsing instead of dropping later duplicates; this restores duplicate-name detection and prevents a false `PROVEN` when a repeated title hides a failing changed test.
- Fix runner detection for wrapper options (`conda run -n/--name`, `poetry -C`, `uv run --with`, `env -C`, `pnpm -F`, `yarn -C`, `python -W/-X`) and match short flags case-insensitively after command lowercasing.
- Reject unexpected positional arguments after `check` (for example `firstfail check test/foo.test.js`) instead of silently ignoring them and running an unfiltered check.
- Report a clear `ERROR` instead of a false `PROVEN` when a test file contains duplicate reported test names (for example two `it('same', ...)` tests) and only the first case was checked; duplicate names cannot be attributed uniquely to changed test blocks.
- Parse `git diff` headers for files with spaces or quoted characters (and force explicit diff prefixes so `diff.noprefix`/`diff.mnemonicPrefix` config cannot hide added lines), restoring precise changed-case attribution for tests in such paths.
- Resolve wrapper prefixes to the actual command before identifying the test runner, so runner names passed as options or arguments (for example `pytest -k vitest`, `jest -t vitest`, `mocha -g vitest`, or `pytest tests/vitest`) no longer misdetect the runner and select the wrong reporter adapter.
- Parse nested `node --test` JUnit suites recursively and prefix case names with their `describe` ancestor names, matching changed-case attribution (fixes false `ERROR` verdicts for nested `describe` blocks and avoids dropping nested testcases).
- Ignore pytest test/class declarations and block boundaries inside Python comments and multi-line strings (triple-quoted docstrings, embedded code samples) when attributing changed tests.
- Ignore JS test-like declarations inside multi-line template literals when scanning test blocks (prevents false "cannot match changed test" errors on files that embed code samples in tests).
- Attribute `node --test` JUnit cases to the only test file when the reporter omits the `file` attribute (Node 22), fixing `node --test` runs on Node 22.
- Resolve relative `--cwd` values to an absolute path so `node_modules`/virtualenv symlinks in temp worktrees are valid.
- Detect shell operators/redirections in `--test-cmd` even without surrounding spaces (for example `vitest run|cat`, `vitest run>out.txt`, `2>/dev/null`), ignoring quoted values like `--test-name-pattern "foo|bar"`.
- Treat `node -- ...` option terminator correctly in runner detection so `node -- --test` / `node -- script.mjs --test` are not misdetected as the `node --test` runner.
- Reject multiline `--test-cmd` values with a clear single-line command error.
- Also reject shell redirection tokens (`>`, `2>&1`, etc.) in `--test-cmd` as unsupported shell syntax.
- Ignore leading env-assignment tokens during runner command detection so path-valued env vars (for example `PATH=/usr/bin/node --test`) are not misidentified as runner executables.
- Reject `--test-cmd` values containing shell operators (`&&`, `||`, `|`, `;`) with a clear error instead of mis-detecting/running them as a single runner command.
- Treat `--disable-warning` / `--disable-warnings` as value-taking node flags when detecting `node --test` commands (prevents false script-mode rejection when warning type values appear before `--test`).
- Treat `--experimental-default-type` as a value-taking node flag when detecting `node --test` commands (prevents false script-mode rejection when its value appears before `--test`).
- Clarify `--test-cmd` error for `bun test` (not a supported runner) instead of reporting it as a generic unsupported command.

- Clarify unsupported `--test-cmd` errors when a `node ... --test` command is a script invocation (advise passing `node --test ...` directly).- Treat node test coverage value flags (`--test-coverage-exclude/include/branches/functions/lines`) as value-taking when detecting `node --test` commands (prevents false script-mode rejection when these flags appear before `--test`).

- Treat `--test-shard` and `--test-global-setup` as value-taking node flags when detecting `node --test` commands (prevents false script-mode rejection when these flags appear before `--test`).

- Recognize Windows/shim node executable suffixes (for example `node.cmd --test`, `nodejs.exe --test`) when detecting `node --test` runner commands.
- Recognize versioned node executable names (for example `node20 --test`, `node-20 --test`, `nodejs18 --test`) when detecting `node --test` runner commands.

- Recognize versioned pytest executable names like `pytest-3` / `pytest-3.12` when detecting the test runner (without misdetecting plugin names like `pytest-cov`).
- Treat `env ...` command prefixes as part of the command when detecting wrapper `--test-cmd` usage (e.g. `env CI=1 npm test` now gets wrapper-specific guidance).
- Avoid misdetecting `node -e/--eval/-p` or `node <script.ts> --test` script execution as the built-in `node --test` runner when `--test` is passed to a script.

- Avoid misdetecting `node <script.js> --test` as the built-in `node --test` runner when `--test` is an argument to a script.
- Treat leading `KEY=VALUE` env prefixes as part of the command when detecting wrapper `--test-cmd` usage (e.g. `CI=1 npm test` now gets the wrapper-specific guidance).

- Recognize `py.test` / `py.test.exe` command forms as pytest when detecting the test runner.

- Detect JS/TS test and describe declarations when the call parenthesis/name is placed on the next line after the test keyword (e.g. `it` followed by `('name', ...)`).

- Avoid misdetecting the test runner when a file-path argument contains another runner name (e.g. `npx jest .../vitest-migration.test.ts` is detected as jest, not vitest).
- Avoid treating Playwright config/utility calls like `test.use(...)` / `test.slow(...)` as test-case blocks (prevents false changed-test attribution).
- When a modified/renamed JS/TS or pytest test file has no added diff lines, conservatively attribute all reported test cases in that file instead of reporting no changed test cases.

- Detect JS/TS test and describe declarations prefixed with `return`/`await`/`void`/`export` (e.g. `return it('name', ...)`) instead of silently skipping them.

- Flag JS/TS test declarations whose name is a multiline template literal without a closing backtick on the same line as dynamic/ambiguous, preventing silent misses during changed-test detection.
- Unescape JS/TS test and describe names when detecting changed test blocks, so escaped quotes (e.g. `it('it\\'s ok', ...)`) are matched correctly.
- Ignore JS/TS test/describe declarations inside `/* ... */` block comments when detecting changed test blocks (prevents fake block matches from commented-out tests).

- Avoid false dynamic-declaration warnings for JS/TS test-like syntax inside `/* ... */` block comments.
- Avoid treating hook/config utility calls like `describe.beforeEach('name', ...)` as describe scopes, so changed hook lines are attributed to real tests instead of producing ambiguous no-match results.
- Detect JS/TS test and describe declarations with empty string names (e.g. `it('', ...)`) instead of silently skipping them.

- Detect JS/TS test and describe declarations that use TypeScript generic type arguments (e.g. `it<Type>('name', ...)`) instead of silently skipping them.

- Avoid swallowing JS/TS test blocks when a regex literal follows a keyword like `return` (improves regex-vs-division scanning in test block boundary detection).

- When a changed JS/TS test file line is outside all test/describe blocks (for example a top-level import or helper), conservatively attribute all reported test cases in that file instead of reporting no changed test cases.
- When a changed pytest test file line is outside all test blocks (for example a top-level import), conservatively attribute all reported test cases in that file instead of reporting no changed test cases.

- When a JS/TS describe header changes, attribute only tests under the innermost changed describe (avoid over-including sibling describe tests).
- When multiple JS/TS describe headers change in the same file, attribute tests for each changed describe scope (not just one).

- Return a structured infra error (instead of throwing) when a runner adapter fails to build test arguments.
- Return a structured infra error when runner post-processing (no-report fallback or report parsing setup) throws unexpectedly.
- Attribute changed JS/TS describe declaration/header edits to the tests inside that describe scope (instead of reporting no changed test cases).

- Treat `test.describe(...)` / `test.describe.each(...)` as describe scopes (not test-case blocks) so nested JS/TS test names keep their full describe path.
- Recognize `fit`/`xit`/`xtest`/`xspecify` and `fdescribe`/`xdescribe` aliases when detecting changed JS/TS test blocks.

- Clarified the auto-detection error when a changed JS/TS test file has no vitest/jest/mocha dependency in `package.json`.
- Clarified the error when `--test-cmd` points to a wrapper script (for example `npm test`) instead of the runner command.
- Flag `describe.each`/`test.concurrent.each` (and other chained dynamic declarations) as ambiguous instead of misidentifying changed cases.
- Flag multiline chained `.each`/`.for` dynamic declarations (for example `.each(...)` on its own line) as ambiguous.
- Support the built-in `node --test` runner via `--test-cmd` (JUnit report parsing).
- Treat `node --test` runs that exit without a JUnit report as file-level test errors instead of infrastructure errors.
- Capture runner stdout and use it when `node --test` exits without a JUnit report, so module-load errors printed to stdout are surfaced.
- Fall back to runner stdout in the generic no-report infrastructure error when stderr is empty.
- Report a clear signal name when a runner is killed without writing a report (instead of `code null`).
- Do not misclassify `bun test` (bun's built-in test runner) as a package-script wrapper in `--test-cmd` validation.
- Include `node --test` in the unsupported `--test-cmd` error message for consistency with supported runners.
- Detect `node --test` commands before filename-based runner heuristics so file names containing `vitest`/`jest`/`mocha`/`pytest` do not misclassify the runner.
- Use runner stdout as a fallback in mocha and pytest no-report detection/messages when stderr is empty.
- Detect JS/TS test declarations when the test name is on the line after `it(`/`test(`/`describe(` (multiline call formatting).
- Flag JS/TS test declarations with interpolated template-literal names (e.g. `` it(`name ${x}`) ``) as dynamic/ambiguous so they are not misreported as missing.
- Avoid false dynamic-declaration warnings for commented-out JS/TS template-literal test names.
- Flag JS/TS test declarations with computed/variable names (e.g. `it(nameVar, ...)` or `it(buildName(), ...)`) as dynamic/ambiguous instead of silently ignoring them.
- Flag JS/TS test declarations whose string name is concatenated at runtime (e.g. `it('prefix ' + name, ...)`) as dynamic/ambiguous instead of treating the partial string as a static name.
- Flag JS/TS object-literal test names (e.g. `test({ name: 'foo' }, ...)`) as dynamic/ambiguous instead of silently ignoring them.
- Avoid false dynamic-declaration warnings for hook/step calls like `test.beforeEach(...)` / `test.step(...)` (prevents unnecessary ambiguous results when hook lines change).
- Avoid false dynamic-declaration warnings for Playwright config/utility calls like `test.describe.configure(...)`, `test.use(...)`, and `test.setTimeout(...)`.
- Avoid treating named hook calls like `test.beforeEach('setup', ...)` / `test.afterAll('cleanup', ...)` as test-case blocks (prevents false changed-test attribution).
- Detect JS/TS test declarations when a `/* ... */` comment line separates the opener (`it(`/`describe(` etc.) from the test name line.
- Detect JS/TS test declarations when the opener line contains a `/* ... */` block comment and the test name is on the next line.
- Detect JS/TS test declarations when multiple blank/comment separator lines appear between the opener and the test name line.
- Detect JS/TS test declarations when a blank line separates the opener (`it(`/`describe(` etc.) from the test name line.
- Detect JS/TS test declarations when a `//` comment line separates the opener (`it(`/`describe(` etc.) from the test name line.
- Detect JS/TS test declarations when an inline block comment appears before the test name (e.g. `it(/* name */ '...')`).
- Ignore `/* ... */` block comments when scanning JS/TS test block boundaries, preventing paren characters inside comments from swallowing following tests.
- Ignore regex literals when scanning JS/TS test block boundaries, preventing paren characters inside regexes from swallowing following tests.

## 0.2.0 - 2026-12-30

- Added mocha runner support: auto-detection from `package.json` and `--test-cmd`, JSON reporter parsing, hook-failure classification as `LOAD_ERROR`, and load-error fallback when mocha aborts without a report.
- Added monorepo package detection: each changed JS/TS test file runs with the runner and working directory from its nearest workspace `package.json` (walking up to the root), one runner process per package, with package-level `node_modules` linked into worktrees.
- Recognize `context` / `specify` test declarations (mocha aliases) when matching changed test blocks.
- Added real-world README examples: pytest bugfix PR, monorepo PR with two runners, JSON verdict gating in scripts, and consuming action outputs.
- Document JSON-mode stderr/stdout behavior in README.
- Reject mixed Python/JS changed test file sets during runner detection (return no runner instead of mis-detecting).
- Include `changedCaseCount` in JSON output and schema (and keep action `changed-count` output populated).
- Document `changedCaseCount` in README JSON flag description and example.
- Fix action step summary to show `changed-count` correctly.
- Make action report/log output tolerant of a missing report file.
- Trim `--base`, `--head`, `--test-cmd`, and `--cwd` values before use (CLI and `runCheck` API).
- Emit JSON error output for parse errors when `--format json` is used (not only `--json`).
- Omit usage text on stderr for JSON-mode CLI errors (JSON is still emitted on stdout).
- Emit JSON error output on unexpected crashes when `--format json` is used (not only `--json`).
- Suppress plain stderr message for JSON-mode CLI errors/crashes (JSON is emitted on stdout only).
- Reject invalid `timeoutMs` in `runCheck` API (positive integer milliseconds), matching CLI validation.
- Normalize and validate `ifNoTests` in `runCheck` API (case/whitespace accepted; invalid values rejected), matching CLI.
- Include `version` in `runCheck` API results (schema/contract parity with CLI JSON output).
- Report clearer errors for unsupported `--test-cmd` and mixed Python/JS changed test files.
- Use last `--format` value when deciding JSON mode for parse/crash errors (explicit `--format` takes precedence over `--json`).
- Guard PR comment posting when the generated comment file is missing.
- Default `changed-count` action output to `0` when result JSON is missing/has no count.
- Include verdict in PR comment heading (matches step summary).
- Document that explicit `--format` takes precedence over `--json` (help/README).
- Include version/schema/base/head/changed-tests metadata in PR comment body (same as step summary).
- Disallow unknown fields in JSON schema v1 (`additionalProperties: false`).
- Show schema version in the action step summary.
- Document `github-actions` format alias in README.
- Accept `--format` / `--if-no-tests` values with surrounding whitespace.
- Added `schemaVersion: 1` to JSON output (including CLI argument/error JSON). (#13, #14)
- Added machine-readable JSON Schema (`schema/firstfail.schema.json`).
- Exposed action outputs: `version`, `reason`, `schema-version`, `changed-count`, `base-sha`, `head-sha`. (#17, #19, #20, #21)
- Added community docs: Code of Conduct, PR template, contributing guide, FAQ. (#12, #15, #16)
- Added CODEOWNERS and Dependabot config.

## 0.1.3 - 2026-12-29

- Added `ADDED` verdict/status for a changed test case that is missing on base but passes on head (non-blocking, not proof). (#8)
- Bumped dogfood workflow to `JameMy0001/firstfail@v0.1.3`. (#10)

## 0.1.2 - 2026-12-28

- Added `--timeout <ms>` (default 300000) for per test-run timeout. (#3)
- Added `--format text|json|github` (`--json` remains an alias); JSON output includes `version`. (#6)
- Added GitHub Actions annotations and log output from the action/CLI. (#6)
- Hardened action base-ref fallback for non-PR events. (#3)
- Docs/templates: README refresh, CONTRIBUTING, issue template config, SECURITY. (#6, #7)

## 0.1.1 - 2026-12-28

- Fell back to `origin/master` / `master` when main refs are missing. (#1)
- Added dogfood workflow, release workflow with npm Trusted Publishing (OIDC provenance), demo, and issue templates. (#1, #2)
- Bumped actions to v7 and set dogfood `if-no-tests: pass`. (#2)

## 0.1.0 - 2026-12-27

- Initial release: `firstfail check` for vitest, jest, and pytest with deterministic verdicts (`PROVEN`, `PARTIAL`, `DEPENDS_ON_CHANGE`, `VACUOUS`, `BROKEN`, `UNVERIFIED`, `NO_TESTS`, `ERROR`).
- GitHub Action, README, CI, and npm package metadata.
