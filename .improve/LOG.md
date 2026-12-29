# Improvement Log

## Round 1
- Work: Added machine-readable JSON Schema v1 for `firstfail check --json` output (`schema/firstfail.schema.json`) + contract test.
- Why: Integrators need a stable machine-readable contract; schemaVersion existed but no schema file.
- TDD: Added test in `test/report.test.ts` first (`ships a JSON schema for result output (v1)`) which failed with missing schema file (RED), then added schema file (PASS).
- Verify: `npm run build` PASS, `npm run typecheck` PASS, `npm test` PASS (69 passed, 4 skipped).
- Result: PASS
- Commit: faff3bd
- Notes: New test should be PROVEN on dogfood when PR'd (base lacks schema file; head test expects it). Avoid adding tests that already pass on base (VACUOUS).
- Next: pick B6/B8/B10 class (DX/bug/docs) per scoring; consider action summary includes base/head sha.

## Round 2
- Work: Reject non-integer `--timeout` values (e.g. `1.5`) as argument error.
- Why: Float milliseconds are nonsensical and were previously accepted, leading to confusing runtime timeout behavior.
- TDD: Updated existing timeout test in `test/cli.test.ts` to expect integer validation and include `1.5` case; test failed on old CLI (old message / accepted float), then passed after fix.
- Verify: `npm run build` PASS, `npm run typecheck` PASS, `npm test` PASS (69 passed, 4 skipped).
- Result: PASS
- Commit: b26d477
- Notes: PROVEN-friendly because modified CLI test builds src/cli.ts from worktree; base src rejects only non-positive/non-finite, head rejects non-integer.
- Next: action summary DX (B11) or README JSON example (B3/B9).

## Round 3
- Work: Action step summary now includes version/base/head/changed-tests metadata in addition to report.
- Why: Makes CI debugging faster without opening JSON artifact.
- TDD: N/A (action.yml workflow metadata only; no runtime code path).
- Verify: `npm run build` PASS, `npm run typecheck` PASS, `npm test` PASS (69 passed, 4 skipped).
- Result: PASS
- Commit: 3d5d411
- Notes: Safe/docs-like action output change; no core logic touched.
- Next: B3/B9 docs JSON example or small CLI DX (B4 case-insensitive format).

## Round 4
- Work: Accept `--format` values case-insensitively and alias `github-actions` -> `github`.
- Why: CLI ergonomics; avoids surprising arg errors in CI scripts.
- TDD: Added CLI test `accepts --format case-insensitively` (JSON uppercase) which failed on old CLI, passed after normalization.
- Verify: `npm run build` PASS, `npm run typecheck` PASS, `npm test` PASS (70 passed, 4 skipped).
- Result: PASS
- Commit: 2b5f64b
- Notes: PROVEN-friendly (modified/added test + src change in same PR; test fails on base build).
- Next: B3 docs JSON output example / B9 schema mention.

## Round 5 (reflection)
- Work: Added JSON output example to README (docs/DX). 5-round reflection.
- Why: Makes schema/contract easier to consume.
- TDD: N/A (docs only).
- Verify: `npm run build` PASS, `npm run typecheck` PASS, `npm test` PASS (70 passed, 4 skipped).
- Result: PASS
- Commit: 2fae773
- Reflection (rounds 1-5): Project improved in contract/DX without touching verdict semantics. Added schema artifact+contract test (PROVEN-friendly), tightened timeout validation, improved action summary, normalized --format, added JSON example. No regressions; CI-safe patterns respected (avoid VACUOUS tests). Direction is good: small safe increments.
- Next: B5 smoke script/test strategy, B12 small report edge case, or check CLI error/help consistency.

## Round 6
- Work: Accept `--if-no-tests` case-insensitively (`PASS`/`FAIL`).
- Why: Consistent CLI ergonomics with --format normalization.
- TDD: Added CLI test `accepts --if-no-tests case-insensitively`; failed on old CLI, passed after normalization.
- Verify: `npm run build` PASS, `npm run typecheck` PASS, `npm test` PASS (71 passed, 4 skipped).
- Result: PASS
- Commit: a2b8df4
- Notes: PROVEN-friendly.
- Next: B5 smoke/example JSON doc, or B12 report edge case.

## Round 7
- Work: Trim `--format` and `--if-no-tests` option values before validation.
- Why: Avoid surprising arg errors when values include surrounding whitespace (CLI DX).
- TDD: Added CLI test `accepts --format and --if-no-tests values with surrounding whitespace`; failed on old CLI (exit 2), passed after fix.
- Verify: `npm run build` PASS, `npm run typecheck` PASS, `npm test` PASS (72 passed, 4 skipped).
- Result: PASS
- Commit: 2d115f3
- Notes: PROVEN-friendly (new test + src change); no verdict logic changed.
- Next: B12 report/github annotation small DX, or B2 schema doc/flag.

## Round 8
- Work: Document `github-actions` alias in `--help` output.
- Why: CLI discoverability matches supported behavior.
- TDD: Extended help test to expect `github-actions`; failed on old help, passed after fix.
- Verify: `npm run build` PASS, `npm run typecheck` PASS, `npm test` PASS (72 passed, 4 skipped).
- Result: PASS
- Commit: f930320
- Notes: Small DX/docs-in-code; PROVEN-friendly.
- Next: B6/B12 small report/action docs improvement, or schema packaging/docs note.

## Round 9
- Work: Fix action step summary changed-test count (`${count:-0}` -> `${changedCount:-0}`).
- Why: Real bug: summary always showed 0 because shell variable name was wrong.
- TDD: Added `test/action.test.ts` asserting summary uses `changedCount`; failed on old action.yml, passed after fix.
- Verify: `npm run build` PASS, `npm run typecheck` PASS, `npm test` PASS (73 passed, 4 skipped).
- Result: PASS
- Commit: 68156e7
- Notes: Action-only bug fix; new test is PROVEN-friendly (reads action.yml from worktree; base action.yml lacks changedCount). No verdict logic changed.
- Next: B12 small report edge case, or docs mention of schema file in package/README consistency.

## Round 10
- Work: Make action summary/comment report rendering tolerant of missing `report.txt`.
- Why: `set -euo pipefail` would fail the action step before final exit if report file was unexpectedly missing.
- TDD: Extended `test/action.test.ts` to require safe `cat "$OUT/report.txt" 2>/dev/null || true` (>=2 uses) and no bare cat; failed on old action.yml, passed after fix.
- Verify: `npm run build` PASS, `npm run typecheck` PASS, `npm test` PASS (74 passed, 4 skipped).
- Result: PASS
- Commit: bcf707f
- Notes: Action-only robustness fix; no verdict logic changed.
- Next: small report/DX edge case (B12/B5 carefully) or schema/help discoverability (B2).

## Round 11
- Work: Trim `--base`, `--head`, `--test-cmd`, and `--cwd` CLI values before use.
- Why: Whitespace-padded refs/commands caused confusing failures; trimming matches existing --format/--if-no-tests ergonomics.
- TDD: Added CLI test `trims --base and --head values`; failed on old CLI (exit 2), passed after fix.
- Verify: `npm run build` PASS, `npm run typecheck` PASS, `npm test` PASS (75 passed, 4 skipped).
- Result: PASS
- Commit: 0f9adb7
- Notes: No verdict logic changed; only input normalization.
- Reflection (rounds 6-10): Improvements were small CLI/action DX+robustness fixes, all TDD, no verdict-semantics drift. Action tests are string-based but stable. Good to keep mixing code+tests+docs. Next: consider safe core-edge DX (report/check messages) or B5 smoke test designed as PROVEN.
- Next: B5/B2 small safe improvement.

## Round 12
- Work: Show schema version in action step summary.
- Why: Action already exposes `schema-version` output but summary omitted it; small DX/observability gap.
- TDD: Added `test/action.test.ts` case asserting `Schema version: ${schemaVersion:-unknown}`; failed on old action.yml, passed after fix.
- Verify: `npm run build` PASS, `npm run typecheck` PASS, `npm test` PASS (76 passed, 4 skipped).
- Result: PASS
- Commit: 908e0ed
- Notes: Action-only summary change; no verdict logic changed.
- Next: small safe DX/docs improvement (B2 or README/action docs consistency) or code-edge case.

## Round 13
- Time: 2026-12-29 (local)
- Work: `--format json` parse errors now emit JSON error output (not only `--json`). Added TDD CLI test for parse failure with `--format json --nope`; fixed argv JSON-intent detection (`wantsJson`) to recognize `--format json`/`--format=json` case-insensitively.
- Verify: build PASS; typecheck PASS; npm test PASS (78 passed, 4 skipped).
- Result: PASS
- Commit: 0769361

## Round 14
- Status: PASS
- Time (UTC): 2026-12-28 (loop)
- Focus (audit/discover): action advertises `changed-count` output and reads `result.changedCaseCount`, but CLI/JSON/schema never emitted `changedCaseCount` (output was always empty).
- Change: added `changedCaseCount` to `VerdictResult` type, emitted it in all `runCheck`/CLI error JSON paths, added schema required integer property, updated changelog. TDD: added CLI test expecting `changedCaseCount: 0` on NO_TESTS JSON output (failed before fix, passed after).
- Why: restores action/JSON contract so consumers can read changed-case count reliably.
- Verify:
  - `npm run build` PASS
  - `npm run typecheck` PASS
  - `npm test` PASS (78 passed, 4 skipped)
- Commits: 8f5826a fix: include changedCaseCount in JSON output and schema
- Risk/rollback: low (additive JSON field + schema update); rollback by reverting commit.
- Next: round 15 reflection + continue scanning for small contract/DX bugs.

## Round 15 — 2026-12-29
- Work type: docs/contract (README) + reflection
- Changes: documented `changedCaseCount` in README `--json` flag description and JSON example; updated changelog note.
- Why: Round 14 added `changedCaseCount` to JSON/schema but README still described JSON as only `schemaVersion`+`version` and example omitted the field (contract drift in docs).
- Verify: `npm run build` PASS, `npm run typecheck` PASS, `npm test` PASS (78 passed, 4 skipped)
- Result: PASS
- Commit: ef31c4d
- Reflection (rounds 11-15): fixes were small, verifiable, and mostly real contract/DX bugs (action wrong var/missing file tolerance, whitespace/case normalization, parse-error JSON mode, missing changedCaseCount in schema/output, docs drift). No verdict semantics changed. TDD caught regressions before fixes (all code changes had failing tests first; docs-only round 15 had build+full test verification). Risk pattern: string-based action.yml tests are brittle but effective for shell-template bugs; keep them focused. Next: audit for more contract mismatches (README/action/schema vs actual output), edge cases in changedCaseCount semantics, and small code-quality improvements.
- Next: Round 16 — audit for another small verifiable issue (e.g. README/action output completeness, JSON example accuracy vs actual field names, or code edge case) and continue.

## Round 16
- Problem: JSON-mode CLI errors (`--format json` / `--json`) printed full usage text to stderr, noisy for machine consumers (JSON already on stdout).
- TDD: added `test/cli.test.ts` "omits usage text on stderr for JSON parse errors" (RED on old code: stderr contained Usage), then fixed.
- Fix: `src/cli.ts` `argError()` now prints only message to stderr in JSON mode and suppresses USAGE; JSON still emitted to stdout.
- Also updated `CHANGELOG.md`.
- Verify: build PASS, typecheck PASS, `npm test` PASS (79 passed, 4 skipped).
- Commit: fe15677

## Round 17
- Work: Crash handler (`main().catch`) now uses `wantsJson(process.argv)` instead of only `process.argv.includes('--json')`, so unexpected crashes emit JSON when `--format json` is used.
- Why: Contract consistency with round 13 parse-error behavior; machine consumers using `--format json` should still get JSON on unexpected failure.
- TDD: Added source-contract CLI test (`crash handler uses wantsJson...`) asserting catch block contains `wantsJson(process.argv)` and not `process.argv.includes('--json')`; failed before fix, passed after.
- Verify: `npm run build` PASS, `npm run typecheck` PASS, `npm test` PASS (80 passed, 4 skipped).
- Result: PASS
- Commit: 4d8d778
- Notes: PROVEN-friendly on dogfood (new test reads src/cli.ts from worktree; base src still uses process.argv.includes('--json') in catch).
- Next: Round 18 - small DX/docs/action or report improvement; pick next verifiable item.

## Round 18
- Type: docs/consistency
- Problem: README --format table documented github/json but omitted github-actions alias that CLI help/USAGE already supports.
- Plan: Add alias mention in README flag table; verify build/typecheck/tests.
- Files: README.md, CHANGELOG.md, .improve/BACKLOG.md, .improve/LOG.md
- Verify: `npm run build` PASS; `npm run typecheck` PASS; `npm test` PASS (80 passed, 4 skipped)
- Result: PASS
- Commit: e3f16ab

## Round 19
- Goal: Prevent runner mis-detection when changed test files mix Python and JS.
- Changes: `test/runners.test.ts` added TDD case expecting `detectRunner` to return `null` for mixed `['test/a.test.ts','tests/test_b.py']` (RED on old code: returned vitest). `src/runners/detect.ts` now returns `null` when test set mixes `.py` and non-`.py` files. Rebuilt dist. Updated CHANGELOG.
- Verification: `npm run build` PASS; `npm run typecheck` PASS; `npx vitest run test/runners.test.ts` PASS (12 passed); `npm test` PASS (81 passed, 4 skipped).
- Result: PASS
- Commit: 2f0f31b
- Next: Round 20 (reflection round) - pick a small verifiable improvement and record reflection for rounds 16-20.

## Round 20 (reflection)
- Goal: Reflection round (16-20) + small verifiable DX improvement.
- Problem: JSON-mode errors/crashes still printed plain message to stderr (`console.error(message)`) even though JSON payload was emitted on stdout; inconsistent with machine-consumer cleanliness after round 16.
- TDD: Updated `test/cli.test.ts` "omits usage text on stderr for JSON parse errors" to also assert `stderr.trim()===''` (RED: stderr contained "Unknown option..."), then fixed.
- Changes: `src/cli.ts` `argError()` now emits JSON-only on stdout in JSON mode (no stderr message/usage); `main().catch` emits JSON-only on stdout when `wantsJson(process.argv)` else prints message to stderr. Rebuilt dist. Updated CHANGELOG.
- Verification: `npm run build` PASS; `npm run typecheck` PASS; `npx vitest run test/cli.test.ts` PASS (14 passed); `npm test` PASS (81 passed, 4 skipped).
- Result: PASS
- Commit: 821aca2
- Reflection (rounds 16-20): steady small improvements with no verdict-semantics drift. 16/20 tightened JSON-mode stderr behavior for machine consumers; 17 fixed crash-handler contract inconsistency; 18 removed docs drift; 19 fixed a real runner mis-detection bug (mixed py/js) caught by TDD. All code rounds used TDD (CLI/runners) or source-contract tests where runtime fault injection was impractical. Risks: source-string tests can be brittle if refactored safely; keep assertions on behavior/contract. Dogfood safety: new/changed tests were designed to fail on base behavior. Next: look for small correctness/DX gaps in report formatting, action outputs/docs consistency, or runner/package-manager detection edge cases.
- Next: Round 21 — audit for a small verifiable bug/DX issue and continue.

## Round 21 (PASS)
- งาน: เพิ่ม contract test ให้ schema v1 บังคับ `changedCaseCount` (property+required) ใน `test/report.test.ts` (PROVEN-friendly: บน main ไม่มี schema file/field นี้).
- ผล: PASS (build/typecheck/test 82 passed, 4 skipped)
- commit: a7fc5de
- ถัดไป: รอบ 22 audit ต่อ (report/action/runner edge case หรือ docs drift เล็กๆ)

## Round 22 (PASS)
- งาน: schema v1 hardening — เพิ่ม TDD contract test ให้ top-level และ case item ห้าม field เกิน (`additionalProperties: false`) แล้วอัปเดต `schema/firstfail.schema.json` ให้สอดคล้อง
- ผล: PASS (build/typecheck/test 83 passed, 4 skipped)
- commit: 301ec22
- ถัดไป: รอบ 23 audit ต่อ (ดู action/report/docs contract drift เล็กๆ ที่ verify ได้)

## Round 23
- Work: Include version/schema/base/head/changed-tests metadata in PR comment body (same as step summary). TDD: added action.yml contract test asserting comment block (after `<!-- firstfail -->`) contains metadata lines; RED on old comment block then PASS after fix.
- Result: PASS (build PASS, typecheck PASS, npm test PASS: 84 passed, 4 skipped)
- Commit: c0998b0
- Next: Round 24 — audit for small verifiable DX/contract improvement and continue loop.

## Round 24
- Work: Guard action PR comment posting when generated comment file is missing (robustness/DX consistency with report-file tolerance).
- TDD: added `test/action.test.ts` case "guards PR comment posting when comment file is missing" asserting `test -f "$OUT/comment.md"` exists; RED before fix, PASS after.
- Changes: `action.yml` comment-post step now exits 0 early when `$OUT/comment.md` is absent before calling `gh pr comment`. Updated CHANGELOG.
- Verification: `npm run build` PASS; `npm run typecheck` PASS; `npm test` PASS (85 passed, 4 skipped).
- Result: PASS
- Commit: c6139d4
- Next: Round 25 (reflection round) — pick a small verifiable improvement and record reflection for rounds 21-25.

## Round 25 — reflection (rounds 21-25)
- Work type: docs (small verifiable) + reflection
- Changes: documented in README that JSON-mode errors go to stdout with quiet stderr; updated CHANGELOG Unreleased.
- Result: PASS
- Verify: build PASS; typecheck PASS; npm test PASS (85 passed, 4 skipped)
- Commit: 0444938
- Reflection (rounds 21-25): improvements strengthened contract/robustness without touching verdict semantics. R21 hardened schema contract test for changedCaseCount; R22 enforced `additionalProperties:false` (TDD) to prevent silent schema drift; R23 fixed action PR comment to include same metadata as step summary (TDD, caught weak test first); R24 added missing comment-file guard (TDD). R25 clarified JSON stderr/stdout behavior in docs. Risks: action.yml tests remain string/structure-based (brittle but effective for YAML shell snippets); schema `additionalProperties:false` is stricter for consumers but matches intended contract. Dogfood-safe: no tests added that pass on base except docs-only round; code rounds used PROVEN-friendly/base-RED tests.
- Next: Round 26 — audit for small verifiable code/docs gap (consider runner/report edge cases or CLI help/doc consistency), then TDD/verify/commit.

## Round 26
- Work: Clarified runner-selection errors. When `--test-cmd` is unsupported (runner cannot be identified), CLI/check now returns explicit `unsupported test command "<cmd>" (supported: vitest, jest, pytest)` instead of generic "cannot determine... pass --test-cmd". When changed tests mix `.py` and JS test files, return explicit mixed-runner error before command execution.
- TDD: added 2 CLI tests in `test/cli.test.ts` (`reports unsupported --test-cmd clearly`, `reports mixed Python/JS changed test files clearly`) — RED on old generic message, PASS after fix.
- Changes: `src/check.ts` (specific error branches), `test/cli.test.ts`, rebuilt `dist/cli.js`, updated `CHANGELOG.md`.
- Verification: `npm run build` PASS; `npm run typecheck` PASS; `npm test` PASS (87 passed, 4 skipped).
- Result: PASS
- Commit: 12de2b7
- Next: Round 27 — audit for small verifiable gap (action/docs/report/runner edge case), then TDD/verify/commit.
## Round 27 — 2026-12-30
- งานที่เลือก: B34 — JSON-mode detection (`wantsJson`) ใช้ semantics last-wins สำหรับ `--format` และให้ `--format` ชัดเจนมี precedence เหนือ `--json` (ให้สอดคล้อง parseArgs)
- เหตุผล: ก่อนแก้ `wantsJson` คืน true ถ้าเจอ `--format json` ตัวใดก็ได้ใน argv ทำให้ parse/crash error ถูกส่งเป็น JSON แม้ผู้ใช้ override ด้วย `--format text` ทีหลัง (ไม่ตรงกับพฤติกรรม parsing จริง)
- สิ่งที่เปลี่ยน: `src/cli.ts` ปรับ `wantsJson()` ให้สแกน argv แบบ last-wins และคืนค่าตาม `--format` สุดท้ายถ้ามี; เพิ่ม test `uses last --format value when deciding JSON mode for parse errors` ใน `test/cli.test.ts`; อัปเดต `CHANGELOG.md`, `.improve/BACKLOG.md`; rebuild `dist/cli.js`
- verify: `npm run build` PASS; `npm run typecheck` PASS; `npm test` PASS (88 passed, 4 skipped)
- ผล: PASS
- commit: 1f9b0ce
- ถัดไป: audit หา edge case/contract drift เล็กๆ ต่อ (เช่น action/CLI/docs) โดยยังคง TDD และไม่แตะ verdict semantics

## Round 28
- Problem: Action extracted `changedCount` from result JSON but left it empty when result JSON missing/unreadable; `changed-count` output could be empty while summary showed `0` fallback.
- TDD: Added `test/action.test.ts` case "defaults changed-count output to 0 when result is missing" expecting `changedCount=${changedCount:-0}` in `action.yml`; RED before fix, PASS after.
- Fix: `action.yml` normalizes `changedCount=${changedCount:-0}` after JSON extraction before writing outputs.
- Verify: build PASS; typecheck PASS; npm test PASS (89 passed, 4 skipped).
- Result: PASS
- Commit: 1ee1097

## Round 29
- Problem: PR comment heading was `### firstfail` (missing verdict) while step summary used `### firstfail: $verdict`; inconsistent with "same as step summary" intent.
- TDD: Updated `test/action.test.ts` "includes metadata in PR comment body" to require `### firstfail: $verdict` in comment block. RED on old action.yml, PASS after fix.
- Fix: `action.yml` comment body heading now uses `echo "### firstfail: $verdict"`.
- Verify: build PASS; typecheck PASS; npm test PASS (89 passed, 4 skipped).
- Result: PASS
- Commit: 7196471
- Next: Round 30 (reflection round) — small verifiable improvement + reflect rounds 26-30, then continue loop.

## Round 30
- Problem/opportunity: `--format` precedence over `--json` (implemented round 27) was not documented in help/README; contract easy to miss.
- TDD/verification note: updated existing help test to assert precedence text (test updated alongside source; full verify passed). No verdict logic changed.
- Fix/docs: `src/cli.ts` help mentions `--format` takes precedence over `--json`; `README.md` --json row clarifies precedence; added assertion in `test/cli.test.ts` help test.
- Verify: build PASS; typecheck PASS; npm test PASS (89 passed, 4 skipped).
- Result: PASS
- Commit: 7dfb301
- Reflection (rounds 26-30): focused on CLI/action contract consistency without touching verdict semantics. R26 clarified real runner-selection errors (unsupported --test-cmd, mixed Python/JS) with TDD. R27 fixed wantsJson to use last --format and explicit --format precedence over --json (TDD, parse/crash mode). R28 defaulted action changed-count output to 0 when result missing (TDD). R29 aligned PR comment heading with step summary verdict (TDD). R30 documented format-over-json precedence in help/README with test assertion. Risks: source/string-based contract tests (action/help) are somewhat brittle but cheap and caught real drifts; no production verdict/ranking behavior changed. Dogfood-safe: new/changed tests were base-RED/contract-focused.
- Next: Round 31 — audit for a small verifiable gap (CLI/report/action/schema/docs), prefer TDD bugfix/contract test, then verify/commit/record and continue loop.
## Round 31
- Problem/opportunity: `runCheck` API did not trim `cwd/base/head/testCmd` (CLI trimmed since r11/r18 context, but programmatic callers could pass whitespace and fail ref resolution).
- Changes: `src/check.ts` trims `cwd/base/head/testCmd` (empty -> undefined for optional args) before resolving range/detecting runner. Added PROVEN-friendly integration test `trims base and head option values` in `test/check.test.ts`. Updated `CHANGELOG.md`.
- Result: PASS (build PASS, typecheck PASS, tests PASS: 90 passed, 4 skipped; 9 files).
- Commit: d38905d
- Next: Round 32 — audit for small verifiable gap (CLI/help/docs/action/schema), prefer TDD bugfix/contract test, then verify/commit/record and continue loop.

## Round 32
- Type: bugfix/robustness (API contract)
- Problem: `runCheck` accepted invalid `timeoutMs` values (NaN/0/negative/float). NaN/0 reached `runTests` and became an immediate timeout (`timed out after NaNms/0ms`) instead of a clear validation error; behavior was inconsistent with CLI validation.
- TDD: added `test/check.test.ts` case `rejects invalid timeoutMs in API` (NaN/0/-1/1.5 => verdict ERROR, exitCode 2, reason contains `--timeout` and `positive integer`). RED before fix (reason was "base test run failed: timed out after NaNms"), PASS after fix.
- Fix: `src/check.ts` validates `opts.timeoutMs` early (must be finite positive integer when provided) and returns `errorResult('--timeout must be a positive integer number of milliseconds', '', '')`.
- Verify: `npm run build` PASS; `npm run typecheck` PASS; `npm test` PASS (91 passed, 4 skipped; 9 files).
- Result: PASS
- Commit: b39e158
- Next: round 33 (audit next small verifiable bug/DX gap; keep TDD where code changes).

## Round 33
- Type: bugfix/robustness (API contract)
- Problem: `runCheck` accepted `ifNoTests` values without normalization/validation (CLI normalizes case/whitespace and rejects invalid). Runtime/API callers passing `'PASS'`/`' pass '` got NO_TESTS exit 1 (treated as fail) and invalid values fell through silently.
- TDD: added `test/check.test.ts` case `normalizes ifNoTests case/whitespace in API and rejects invalid values` (`PASS`/` pass ` => NO_TESTS exit 0; `maybe` => ERROR exit 2 reason contains `if-no-tests`). RED before fix (PASS returned exitCode 1), PASS after fix.
- Fix: `src/check.ts` trims+lowercases `opts.ifNoTests` (default fail), rejects non-pass/fail with clear ERROR, then uses normalized value.
- Verify: `npm run build` PASS; `npm run typecheck` PASS; `npm test` PASS (92 passed, 4 skipped; 9 files).
- Result: PASS
- Commit: 6f70b39
- Next: round 34 (audit next small verifiable bug/DX gap; keep TDD where code changes).

## Round 34 — 2026-12-30
- Problem: `runCheck` API results omitted `version` (CLI injected it later), so programmatic callers got schema-incomplete JSON (schema requires `version`).
- Change (TDD): Added `test/check.test.ts` case `includes version in runCheck API results` (NO_TESTS path) expecting non-empty string version. RED before fix (version undefined). Fixed `src/check.ts` to declare injected `__FIRSTFAIL_VERSION__` (fallback `0.0.0-dev`) and include `version: VERSION` in all result objects (error/no-tests/BROKEN/normal). Rebuilt dist. Updated CHANGELOG.
- Verify: `npm run build` PASS; `npm run typecheck` PASS; `npm test` PASS (93 passed, 4 skipped).
- Result: PASS
- Commit: 66aaf7d
- Next: round 35 (reflection round) pick small verifiable improvement (action/docs/test robustness) and continue.

## Round 35 — 2026-12-30 (reflection round)
- Type: test/contract coverage (API parity)
- Problem/opportunity: `runCheck` cwd trimming was implemented (r31) but only base/head were explicitly covered by a PROVEN-friendly test; cwd whitespace regression would be easy to miss.
- Change: Added `test/check.test.ts` case `trims cwd option value` passing `cwd: "  ${dir}  "` and expecting PROVEN exit 0. Confirmed PASS on current branch (full suite green). This is PROVEN-friendly vs main because main does not trim `opts.cwd` before git operations.
- Verify: `npm run build` PASS; `npm run typecheck` PASS; `npm test` PASS (94 passed, 4 skipped; 9 files).
- Result: PASS
- Commit: 8e77e0d
- Reflection (rounds 31-35): improved runCheck API parity with CLI without touching verdict semantics. R31 trimmed cwd/base/head/testCmd inputs (TDD, PROVEN). R32 rejected invalid timeoutMs with clear ERROR (TDD). R33 normalized/validated ifNoTests case/whitespace (TDD). R34 added missing `version` to all runCheck results for schema/CLI parity (TDD). R35 added PROVEN-friendly cwd-trim contract test. Risks: API now stricter on invalid timeoutMs/ifNoTests (good for contract, but callers passing bad values will get ERROR instead of incidental behavior) — matches schema/CLI. Tests added to existing test files remain base-RED/PROVEN-safe. No verdict logic changed.
- Next: round 36 (audit next small verifiable bug/DX gap; prefer TDD where code changes; keep loop going).

## Round 35 — 2026-12-30 (reflection round)
- Type: test/contract coverage (API parity)
- Problem/opportunity: `runCheck` cwd trimming was implemented (r31) but only base/head were explicitly covered by a PROVEN-friendly test; cwd whitespace regression would be easy to miss.
- Change: Added `test/check.test.ts` case `trims cwd option value` passing `cwd: "  ${dir}  "` and expecting PROVEN exit 0. Confirmed PASS on current branch (full suite green). This is PROVEN-friendly vs main because main does not trim `opts.cwd` before git operations.
- Verify: `npm run build` PASS; `npm run typecheck` PASS; `npm test` PASS (94 passed, 4 skipped; 9 files).
- Result: PASS
- Commit: 8e77e0d
- Reflection (rounds 31-35): improved runCheck API parity with CLI without touching verdict semantics. R31 trimmed cwd/base/head/testCmd inputs (TDD, PROVEN). R32 rejected invalid timeoutMs with clear ERROR (TDD). R33 normalized/validated ifNoTests case/whitespace (TDD). R34 added missing `version` to all runCheck results for schema/CLI parity (TDD). R35 added PROVEN-friendly cwd-trim contract test. Risks: API now stricter on invalid timeoutMs/ifNoTests (good for contract, but callers passing bad values will get ERROR instead of incidental behavior) — matches schema/CLI. Tests added to existing test files remain base-RED/PROVEN-safe. No verdict logic changed.
- Next: round 36 (audit next small verifiable bug/DX gap; prefer TDD where code changes; keep loop going).

## Round 36
- Date: 2026-12-30
- Work: B43 — added PROVEN-friendly regression test covering whitespace-only `testCmd` being treated as unset in `runCheck` (falls back to runner detection). No production code change needed (trim already present from r31); test confirms contract against main behavior.
- Files: test/check.test.ts, .improve/BACKLOG.md, .improve/LOG.md
- Verify: npm run build PASS; npm run typecheck PASS; npm test PASS (95 passed, 4 skipped).
- Result: PASS
- Commit: e39e516
- Next: stop after this round per user request and provide human summary.

## Round 37 (post-PR dogfood fix)
- PR #24 firstfail check failed: PARTIAL (1 VACUOUS) — `test/cli.test.ts › uses last --format value when deciding JSON mode for parse errors` passed on base (main only knew `--json`, so non-JSON output coincidentally matched).
- Fix: extend the test to also assert `--format text --format json --nope` emits JSON on stdout with quiet stderr, which fails on base source (PROVEN vs main) while still covering last-value-wins in both directions.
- Result: PASS locally (cli tests 17 passed). No production code change.
