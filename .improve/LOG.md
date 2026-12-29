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
