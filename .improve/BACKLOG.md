# Backlog

Scoring: Priority = (Impact*2) - Effort - Risk. Do P0 first.

## P0 (bugs/security/test failures)
- (none found in round 1 audit)

## Candidates
| ID | Item | Type | Impact | Effort | Risk | Score | Notes |
|---|---|---:|---:|---:|---:|---:|---|
| B1 | Add machine-readable JSON schema (`schema/v1.json`) for `--json` output | DX/docs | 3 | 2 | 1 | 3 | Helps integrators; add PROVEN contract test (file missing on base) |
| B2 | Add `firstfail schema`/`--print-schema` or document schema path clearly | DX | 2 | 2 | 2 | 0 | maybe later |
| B3 | Add README example of JSON output + schemaVersion | docs | 2 | 1 | 1 | 2 |  |
| B4 | Handle `--format` case-insensitively / alias `github-actions` | DX | 2 | 1 | 1 | 2 | needs PROVEN test |
| B5 | Add smoke test script for real CLI JSON schema fields on sample repo | test | 3 | 2 | 1 | 3 | careful dogfood VACUOUS |
| B6 | Improve action step summary to include base/head sha | DX | 2 | 1 | 1 | 2 | action-only |
| B7 | Add `.improve/` to `.gitignore`? (memory files) | DX | 1 | 1 | 1 | 0 | but instruction wants persistent memory; keep tracked |
| B8 | Validate `--timeout` accepts integer only? (currently Number allows floats) | bug | 2 | 1 | 1 | 2 | needs PROVEN test |
| B9 | Add `engines`/CI note for Node 20+ in README badges | docs | 1 | 1 | 1 | 0 |  |
| B10 | Add JSON output example file under docs/ | docs | 2 | 1 | 1 | 2 |  |
