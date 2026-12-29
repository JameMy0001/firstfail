# Backlog

Scoring: Priority = (Impact*2) - Effort - Risk. Do P0 first.

## P0 (bugs/security/test failures)
- (none found)

## Candidates
| ID | Item | Type | Impact | Effort | Risk | Score | Notes |
|---|---|---:|---:|---:|---:|---:|---|
| B1 | Add machine-readable JSON schema (`schema/v1.json`) for `--json` output | DX/docs | 3 | 2 | 1 | 3 | DONE round 1 (faff3bd) |
| B2 | Add `firstfail schema`/`--print-schema` or document schema path clearly | DX | 2 | 2 | 2 | 0 | maybe later |
| B3 | Add README example of JSON output + schemaVersion | docs | 2 | 1 | 1 | 2 | DONE round 5 |
| B4 | Handle `--format` case-insensitively / alias `github-actions` | DX | 2 | 1 | 1 | 2 | DONE round 4 |
| B5 | Add smoke test script for real CLI JSON schema fields on sample repo | test | 3 | 2 | 1 | 3 | careful dogfood VACUOUS |
| B6 | Improve action step summary to include base/head sha | DX | 2 | 1 | 1 | 2 | action-only; safe |
| B7 | Keep `.improve/` tracked as persistent memory (no .gitignore) | DX | 1 | 1 | 1 | 0 | intentional |
| B8 | Validate `--timeout` accepts integer only? (currently Number allows floats) | bug/DX | 2 | 1 | 1 | 2 | DONE round 2 |
| B9 | Add JSON output example file under docs/ | docs | 2 | 1 | 1 | 2 | covered by README example round 5 |
| B10 | Consider including `schema` in npm package files | packaging | 2 | 1 | 1 | 2 | DONE round 1 |
| B11 | Add action summary lines for version/schema/base/head | DX | 2 | 1 | 1 | 2 | DONE round 3 |
| B12 | `formatGithub`/report: include reason when no cases and status context? | DX | 1 | 1 | 1 | 0 | already mostly there |
| B13 | `--if-no-tests` case-insensitive | DX | 2 | 1 | 1 | 2 | DONE round 6 |
| B14 | Trim whitespace for --format/--if-no-tests values | DX | 2 | 1 | 1 | 2 | DONE round 7 (2d115f3) |
| B15 | Mention github-actions alias in --help | docs/DX | 1 | 1 | 1 | 0 | DONE round 8 (f930320) |
| B16 | Action summary changed-count uses wrong var | bug/DX | 2 | 1 | 1 | 2 | DONE round 9 (68156e7) |
| B17 | Action summary/comment fail if report.txt missing | bug/DX | 2 | 1 | 1 | 2 | DONE round 10 (bcf707f) |
| B18 | Trim --base/--head/--test-cmd/--cwd values | DX/bug | 2 | 1 | 1 | 2 | DONE round 11 (0f9adb7) |
| B19 | Show schema version in action step summary | DX | 2 | 1 | 1 | 2 | DONE round 12 (908e0ed) |
| B20 | Emit JSON error for parse errors when --format json is used (not only --json) | bug/DX | 2 | 1 | 1 | 2 | DONE round 13 (0769361) |
| B21 | JSON/action contract missing changedCaseCount (changed-count output empty) | bug/contract | 3 | 1 | 1 | 4 | DONE round 14 |
| B22 | README JSON flag/example missing changedCaseCount mention | docs | 1 | 1 | 1 | 0 | DONE round 15 |
| B23 | Omit usage text on stderr for JSON-mode CLI errors (keep JSON stdout) | DX/bug | 2 | 1 | 1 | 2 | DONE round 16 (fe15677) |
| B24 | Crash handler should honor --format json (use wantsJson) | bug/contract | 2 | 1 | 1 | 2 | DONE round 17 |
- [x] B25 (r18, docs): README --format table mentions github-actions alias (matches CLI help/USAGE).
- [x] B26 (r19, bug/DX): `detectRunner` returns null for mixed Python+JS test file sets (avoid mis-detection).
- [x] B27 (r20, DX/contract): JSON-mode arg/crash errors emit JSON on stdout only (no plain stderr message).
- [x] B28 (r21, test/contract): schema contract test asserts changedCaseCount required+integer>=0.
- [x] B29 (r22, schema/contract): schema v1 disallows unknown top-level/case fields (`additionalProperties: false`) + contract test.
- [x] B30 (r23, action/DX): PR comment includes same metadata as step summary (version/schema/base/head/changed tests).
- [x] B31 (r24, action/robustness): guard PR comment posting when comment.md is missing.
- [x] B32 (r25, docs): document JSON-mode stderr/stdout behavior in README.
- [x] B33 (r26, DX/bug): clearer error for unsupported --test-cmd and mixed Python/JS changed test files.
- [x] B34 (r27, cli/contract): wantsJson uses last --format (explicit --format precedence over --json) for parse/crash JSON mode.
- [x] B35 (r28, action/robustness): default changed-count output to 0 when result JSON is missing/has no count.
- [x] B36 (r29, action/DX): PR comment heading includes verdict (matches step summary).
- [x] B37 (r30, docs/contract): document explicit --format precedence over --json (help/README/test).
- [x] B38 (r31, api/robustness): trim cwd/base/head/testCmd in runCheck API (not only CLI).
- [x] B39 (r32, api/robustness): validate timeoutMs in runCheck API (reject NaN/0/negative/float) with clear ERROR, matching CLI.
- [x] B40 (r33, api/robustness): normalize+validate ifNoTests in runCheck API (case/whitespace accepted; invalid rejected), matching CLI.
- [x] B41 (r34, api/contract): include version in runCheck API results for schema parity with CLI JSON output.
- [x] B42 (r35, api/test): cover runCheck cwd trimming with PROVEN-friendly test.
- [x] B43 (r36, api/test): cover whitespace-only testCmd treated as unset and falls back to runner detection (PROVEN-friendly vs main).
