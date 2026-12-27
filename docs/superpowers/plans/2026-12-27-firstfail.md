# firstfail Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `firstfail` v0.1 — a CLI + GitHub Action that proves whether a PR's changed tests fail on the base commit and pass on the head commit, with an honest verdict.

**Architecture:** Single TypeScript ESM npm package. Pure functions for diff parsing, changed-test-case identification, runner report parsing, and verdict logic. An orchestrator (`runCheck`) creates git worktrees of base and head, overlays only changed test/support files onto base, runs the changed test files with a runner adapter (vitest, jest, pytest), classifies each changed test case, and aggregates a verdict. A composite GitHub Action wraps the bundled CLI for CI use.

**Tech Stack:** Node ≥ 20, TypeScript (strict, `NodeNext`), npm, vitest (tests), esbuild (bundle CLI), fast-xml-parser (pytest JUnit XML). No runtime services, no LLM.

**Spec:** `docs/superpowers/specs/2026-12-27-firstfail-design.md`

## Global Constraints

- Project root: `/Users/mac/Desktop/test/firstfail` (already contains `docs/`; not a git repo yet — Task 1 runs `git init -b main`). Local commits only; never push or publish.
- Package name `firstfail`, version `0.1.0`, ESM (`"type": "module"`), `engines.node >= 20`, MIT license, single package.
- Verdicts exactly: `PROVEN`, `PARTIAL`, `DEPENDS_ON_CHANGE`, `VACUOUS`, `BROKEN`, `UNVERIFIED`, `NO_TESTS`, `ERROR`.
- Exit codes: `0` only for `PROVEN` (plus `NO_TESTS` with `--if-no-tests pass`, and `DEPENDS_ON_CHANGE` promoted by `--allow-import`); `1` for other non-passing verdicts; `2` for `ERROR`.
- CLI: `firstfail check [--base ref] [--head ref] [--test-cmd cmd] [--allow-import] [--if-no-tests pass|fail] [--json] [--cwd dir]`. `--test-cmd` is a runner-level command only (vitest/jest/pytest). With `--json`, stdout is JSON and the human report goes to stderr.
- v0.1 runners only: vitest, jest, pytest. No security scanning, LLM, hosting, badge endpoint, or dependency installation.
- Never use `pull_request_target`; the Action runs on `pull_request`.
- Never count an untouched test case; never count base `LOAD_ERROR` as proof; any head suite error or failing head test is `BROKEN`.

## Review Focus

1. A modified test file where an untouched test fails on base: only the changed test case counts (so a vacuous new test next to it yields `VACUOUS`/`UNVERIFIED`, never `PROVEN`).
2. New module/import absent on base: base run is `LOAD_ERROR` → `DEPENDS_ON_CHANGE` (and only becomes `PROVEN` when `--allow-import` is set).
3. Head-side suite load/hook error → `BROKEN`; runner crash/timeout/unknown command → `ERROR` exit 2; `BROKEN` outranks `ERROR` when both appear.
4. Mixed changed cases (one `PROVEN` + one `VACUOUS`, or `PROVEN` + skipped) → `PARTIAL` exit 1.
5. No test file changed → `NO_TESTS` honoring `--if-no-tests`; changed tests all skipped on head → `UNVERIFIED` (not `NO_TESTS`, flag ignored).

---

### Task 1: Scaffold + verdict engine

**Files:**
- Create: `package.json`, `tsconfig.json`, `.gitignore`, `src/types.ts`, `src/verdict.ts`
- Test: `test/verdict.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces (`src/types.ts`):
```ts
export type OutcomeKind = 'PASS' | 'RED' | 'LOAD_ERROR' | 'SKIP' | 'INFRA_ERROR';
export interface Outcome { kind: OutcomeKind; message?: string }
export interface CaseResult { file: string; name: string; outcome: Outcome }
export interface FileError { file: string; message: string }
export interface RunnerReport { cases: CaseResult[]; fileErrors: FileError[] }
export interface ChangedFile { path: string; status: 'added' | 'modified' | 'deleted' | 'renamed' }
export type RunnerId = 'vitest' | 'jest' | 'pytest';
export type TestStatus = 'PROVEN' | 'DEPENDS_ON_CHANGE' | 'VACUOUS' | 'BROKEN' | 'UNVERIFIED' | 'ERROR';
export type Verdict = 'PROVEN' | 'PARTIAL' | 'DEPENDS_ON_CHANGE' | 'VACUOUS' | 'BROKEN' | 'UNVERIFIED' | 'NO_TESTS' | 'ERROR';
export interface CaseVerdict { file: string; name: string; base: OutcomeKind | 'MISSING'; head: OutcomeKind | 'MISSING'; status: TestStatus }
export interface VerdictResult { verdict: Verdict; exitCode: 0 | 1 | 2; reason: string; baseSha: string; headSha: string; cases: CaseVerdict[] }
```
- Produces (`src/verdict.ts`):
```ts
export function classifyCase(base: OutcomeKind | 'MISSING', head: OutcomeKind | 'MISSING'): TestStatus;
export function aggregateVerdict(statuses: TestStatus[], opts: { allowImport: boolean; ifNoTests: 'pass' | 'fail' }): { verdict: Verdict; exitCode: 0 | 1 | 2 };
```

- [ ] **Step 1: Init repo and scaffold config**

Commit the existing docs first, then write `package.json` (no deps yet), `tsconfig.json` (`target: ES2022`, `module: NodeNext`, `moduleResolution: NodeNext`, `strict: true`, `noEmit: true`, `skipLibCheck: true`, `include: ["src", "test"]`), `.gitignore` (`node_modules/`, `coverage/`, `.DS_Store`; do NOT ignore `dist/`).

```bash
cd /Users/mac/Desktop/test/firstfail
git init -b main
git add docs && git commit -m "docs: add firstfail design spec and plan"
npm install -D typescript vitest @types/node
```
Add scripts: `"test": "vitest run"`, `"typecheck": "tsc --noEmit"`.

- [ ] **Step 2: Write failing verdict tests** in `test/verdict.test.ts`

```ts
import { describe, it, expect } from 'vitest';
import { classifyCase, aggregateVerdict } from '../src/verdict.js';

describe('classifyCase', () => {
  it('PROVEN when base fails and head passes', () => {
    expect(classifyCase('RED', 'PASS')).toBe('PROVEN');
  });
  it('VACUOUS when passes on both', () => {
    expect(classifyCase('PASS', 'PASS')).toBe('VACUOUS');
  });
  it('DEPENDS_ON_CHANGE when base is load error and head passes', () => {
    expect(classifyCase('LOAD_ERROR', 'PASS')).toBe('DEPENDS_ON_CHANGE');
  });
  it('BROKEN when head fails or fails to load', () => {
    expect(classifyCase('RED', 'RED')).toBe('BROKEN');
    expect(classifyCase('RED', 'LOAD_ERROR')).toBe('BROKEN');
    expect(classifyCase('PASS', 'RED')).toBe('BROKEN');
  });
  it('UNVERIFIED when head skips or base missing/skipped', () => {
    expect(classifyCase('RED', 'SKIP')).toBe('UNVERIFIED');
    expect(classifyCase('SKIP', 'PASS')).toBe('UNVERIFIED');
    expect(classifyCase('MISSING', 'PASS')).toBe('UNVERIFIED');
    expect(classifyCase('RED', 'MISSING')).toBe('UNVERIFIED');
  });
  it('ERROR on infra problems', () => {
    expect(classifyCase('RED', 'INFRA_ERROR')).toBe('ERROR');
    expect(classifyCase('INFRA_ERROR', 'PASS')).toBe('ERROR');
  });
});

describe('aggregateVerdict', () => {
  const opts = { allowImport: false, ifNoTests: 'fail' as const };
  it('NO_TESTS respects if-no-tests', () => {
    expect(aggregateVerdict([], opts)).toEqual({ verdict: 'NO_TESTS', exitCode: 1 });
    expect(aggregateVerdict([], { ...opts, ifNoTests: 'pass' })).toEqual({ verdict: 'NO_TESTS', exitCode: 0 });
  });
  it('PROVEN only when every changed case is PROVEN', () => {
    expect(aggregateVerdict(['PROVEN', 'PROVEN'], opts)).toEqual({ verdict: 'PROVEN', exitCode: 0 });
    expect(aggregateVerdict(['PROVEN', 'VACUOUS'], opts)).toEqual({ verdict: 'PARTIAL', exitCode: 1 });
    expect(aggregateVerdict(['PROVEN', 'UNVERIFIED'], opts)).toEqual({ verdict: 'PARTIAL', exitCode: 1 });
  });
  it('BROKEN beats everything, ERROR beats non-BROKEN', () => {
    expect(aggregateVerdict(['ERROR', 'BROKEN'], opts)).toEqual({ verdict: 'BROKEN', exitCode: 1 });
    expect(aggregateVerdict(['PROVEN', 'ERROR'], opts)).toEqual({ verdict: 'ERROR', exitCode: 2 });
  });
  it('allowImport promotes only DEPENDS_ON_CHANGE', () => {
    expect(aggregateVerdict(['DEPENDS_ON_CHANGE'], opts)).toEqual({ verdict: 'DEPENDS_ON_CHANGE', exitCode: 1 });
    expect(aggregateVerdict(['DEPENDS_ON_CHANGE'], { ...opts, allowImport: true })).toEqual({ verdict: 'PROVEN', exitCode: 0 });
    expect(aggregateVerdict(['DEPENDS_ON_CHANGE', 'VACUOUS'], { ...opts, allowImport: true })).toEqual({ verdict: 'PARTIAL', exitCode: 1 });
  });
  it('all vacuous/unverified and mixed without proven', () => {
    expect(aggregateVerdict(['VACUOUS'], opts)).toEqual({ verdict: 'VACUOUS', exitCode: 1 });
    expect(aggregateVerdict(['UNVERIFIED', 'UNVERIFIED'], opts)).toEqual({ verdict: 'UNVERIFIED', exitCode: 1 });
    expect(aggregateVerdict(['VACUOUS', 'UNVERIFIED'], opts)).toEqual({ verdict: 'VACUOUS', exitCode: 1 });
    expect(aggregateVerdict(['DEPENDS_ON_CHANGE', 'VACUOUS'], opts)).toEqual({ verdict: 'PARTIAL', exitCode: 1 });
  });
});
```

- [ ] **Step 3: Run it and confirm failure**

Run: `npx vitest run test/verdict.test.ts`
Expected: FAIL — cannot resolve `../src/verdict.js`.

- [ ] **Step 4: Implement `src/types.ts` and `src/verdict.ts`**

`classifyCase` rules, in order: head in `RED | LOAD_ERROR` → `BROKEN`; head `INFRA_ERROR` → `ERROR`; head in `SKIP | MISSING` → `UNVERIFIED`; head `PASS`: base `RED` → `PROVEN`, base `LOAD_ERROR` → `DEPENDS_ON_CHANGE`, base `PASS` → `VACUOUS`, base `INFRA_ERROR` → `ERROR`, base in `SKIP | MISSING` → `UNVERIFIED`.

`aggregateVerdict` rules, in order: empty → `NO_TESTS` (exit 0 iff `ifNoTests === 'pass'`, else 1); any `BROKEN` → `BROKEN`/1; any `ERROR` → `ERROR`/2; if `allowImport`, map `DEPENDS_ON_CHANGE` → `PROVEN`; all `PROVEN` → `PROVEN`/0; any `PROVEN` → `PARTIAL`/1; all `DEPENDS_ON_CHANGE` → `DEPENDS_ON_CHANGE`/1; all in `VACUOUS | UNVERIFIED` → `VACUOUS` if any `VACUOUS` else `UNVERIFIED`, exit 1; otherwise `PARTIAL`/1.

- [ ] **Step 5: Run tests + typecheck**

Run: `npm test && npm run typecheck` — Expected: all tests pass, no type errors.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json tsconfig.json .gitignore src/types.ts src/verdict.ts test/verdict.test.ts
git commit -m "feat: scaffold firstfail and verdict engine"
```

---

### Task 2: Git/diff utilities + changed test case identification

**Files:**
- Create: `src/git.ts`, `src/files.ts`, `src/changed.ts`
- Test: `test/helpers/gitRepo.ts`, `test/git.test.ts`, `test/changed.test.ts`

**Interfaces:**
- Consumes: `ChangedFile`, `RunnerId`, `RunnerReport` from `src/types.ts`.
- Produces (`src/git.ts`):
```ts
export class ToolError extends Error {}
export function git(cwd: string, args: string[]): Promise<{ stdout: string; stderr: string; code: number }>;
export async function defaultBase(cwd: string): Promise<string>;
export async function resolveRange(cwd: string, base: string, head: string): Promise<{ baseSha: string; headSha: string }>;
export async function changedFiles(cwd: string, baseSha: string, headSha: string): Promise<ChangedFile[]>;
export async function addedLines(cwd: string, baseSha: string, headSha: string): Promise<Map<string, Set<number>>>;
export async function readAt(cwd: string, sha: string, path: string): Promise<string>;
export async function addWorktree(cwd: string, sha: string, dir: string): Promise<void>;
export async function removeWorktree(cwd: string, dir: string): Promise<void>;
export async function linkEnvDirs(cwd: string, worktreeDir: string): Promise<void>;
```
- Produces (`src/files.ts`):
```ts
export function isTestFile(path: string): boolean;
export function isTestSupportFile(path: string): boolean;
```
- Produces (`src/changed.ts`):
```ts
export interface TestBlock { name: string; startLine: number; endLine: number }
export interface ChangedCase { file: string; name: string }
export function findTestBlocks(filePath: string, content: string, runner: RunnerId): TestBlock[];
export function findDynamicDeclarations(runner: RunnerId, added: Set<number>, content: string): string[];
export interface IdentifyInput { runner: RunnerId; testFiles: ChangedFile[]; addedLines: Map<string, Set<number>>; headContents: Map<string, string>; headReport: RunnerReport }
export function identifyChangedCases(input: IdentifyInput): { cases: ChangedCase[]; ambiguous: string[] };
```

- [ ] **Step 1: Write the git test helper and failing tests**

`test/helpers/gitRepo.ts`:
```ts
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}
export function gitOut(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}
export function createRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'firstfail-test-'));
  gitOut(dir, ['init', '-b', 'main']);
  gitOut(dir, ['config', 'user.email', 'test@example.com']);
  gitOut(dir, ['config', 'user.name', 'Test']);
  writeFiles(dir, files);
  gitOut(dir, ['add', '-A']);
  gitOut(dir, ['commit', '-m', 'init']);
  return dir;
}
export function commitFiles(dir: string, files: Record<string, string>, message = 'change'): string {
  writeFiles(dir, files);
  gitOut(dir, ['add', '-A']);
  gitOut(dir, ['commit', '-m', message]);
  return gitOut(dir, ['rev-parse', 'HEAD']);
}
```

`test/git.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRepo, commitFiles, gitOut } from './helpers/gitRepo.js';
import { resolveRange, changedFiles, addedLines, readAt, addWorktree, removeWorktree, linkEnvDirs, defaultBase, ToolError } from '../src/git.js';

describe('git utilities', () => {
  it('resolveRange returns base and head sha, defaultBase finds main', async () => {
    const dir = createRepo({ 'a.txt': 'a\nb\nc\n' });
    const base = gitOut(dir, ['rev-parse', 'HEAD']);
    commitFiles(dir, { 'a.txt': 'a\nb\nNEW\nc\n' });
    const head = gitOut(dir, ['rev-parse', 'main']);
    expect(await resolveRange(dir, 'main~1', 'main')).toEqual({ baseSha: base, headSha: head });
    expect(await defaultBase(dir)).toBe('main');
    await expect(resolveRange(dir, 'nope', 'main')).rejects.toBeInstanceOf(ToolError);
  });
  it('changedFiles maps added, modified, deleted, renamed', async () => {
    const dir = createRepo({ 'a.txt': 'one\n', 'old.txt': 'same\n', 'gone.txt': 'x\n' });
    const base = gitOut(dir, ['rev-parse', 'HEAD']);
    gitOut(dir, ['mv', 'old.txt', 'new.txt']);
    rmSync(join(dir, 'gone.txt'));
    commitFiles(dir, { 'a.txt': 'two\n', 'b.txt': 'new\n' });
    const files = await changedFiles(dir, base, gitOut(dir, ['rev-parse', 'HEAD']));
    expect(files).toEqual([
      { path: 'a.txt', status: 'modified' },
      { path: 'b.txt', status: 'added' },
      { path: 'gone.txt', status: 'deleted' },
      { path: 'new.txt', status: 'renamed' },
    ]);
  });
  it('addedLines returns new line numbers and readAt returns base content', async () => {
    const dir = createRepo({ 'a.txt': 'a\nb\nc\n' });
    const base = gitOut(dir, ['rev-parse', 'HEAD']);
    const head = commitFiles(dir, { 'a.txt': 'a\nb\nNEW\nc\n' });
    expect((await addedLines(dir, base, head)).get('a.txt')).toEqual(new Set([3]));
    expect(await readAt(dir, base, 'a.txt')).toBe('a\nb\nc\n');
  });
  it('worktrees check out a sha, link node_modules, and clean up', async () => {
    const dir = createRepo({ 'a.txt': 'old\n' });
    const base = gitOut(dir, ['rev-parse', 'HEAD']);
    commitFiles(dir, { 'a.txt': 'new\n' });
    mkdirSync(join(dir, 'node_modules'));
    const wt = join(mkdtempSync(join(tmpdir(), 'firstfail-wt-')), 'base');
    await addWorktree(dir, base, wt);
    expect(readFileSync(join(wt, 'a.txt'), 'utf8')).toBe('old\n');
    await linkEnvDirs(dir, wt);
    expect(lstatSync(join(wt, 'node_modules')).isSymbolicLink()).toBe(true);
    await removeWorktree(dir, wt);
    expect(existsSync(wt)).toBe(false);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('new\n');
  });
}, 30000);
```

`test/changed.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { findTestBlocks, findDynamicDeclarations, identifyChangedCases } from '../src/changed.js';
import type { RunnerReport } from '../src/types.js';

const jsFile = [
  "import { it, expect } from 'vitest';",
  "describe('cart', () => {",
  "  it('discounts', () => {",
  '    expect(total()).toBe(90);',
  '  });',
  "  it('legacy', () => {",
  '    expect(1).toBe(2);',
  '  });',
  '});',
].join('\n');

const report = (names: string[], file = 'test/cart.test.ts'): RunnerReport => ({
  cases: names.map((name) => ({ file, name, outcome: { kind: 'PASS' as const } })),
  fileErrors: [],
});
const modified = [{ path: 'test/cart.test.ts', status: 'modified' as const }];

describe('findTestBlocks', () => {
  it('finds JS test blocks with line ranges', () => {
    const blocks = findTestBlocks('test/cart.test.ts', jsFile, 'vitest');
    expect(blocks.map((b) => [b.name, b.startLine])).toEqual([['discounts', 3], ['legacy', 6]]);
    expect(blocks[0].endLine).toBe(5);
    expect(blocks[1].endLine).toBe(9);
  });
  it('finds pytest blocks including decorators', () => {
    const py = 'import pytest\n\ndef test_a():\n    assert 1 == 1\n\n@pytest.mark.parametrize("n", [1, 2])\ndef test_b(n):\n    assert n > 0\n';
    const blocks = findTestBlocks('tests/test_m.py', py, 'pytest');
    expect(blocks).toEqual([
      { name: 'test_a', startLine: 3, endLine: 4 },
      { name: 'test_b', startLine: 6, endLine: 8 },
    ]);
  });
});

describe('identifyChangedCases', () => {
  it('includes only changed test cases in a modified file', () => {
    const res = identifyChangedCases({
      runner: 'vitest', testFiles: modified,
      addedLines: new Map([['test/cart.test.ts', new Set([4])]]),
      headContents: new Map([['test/cart.test.ts', jsFile]]),
      headReport: report(['cart discounts', 'cart legacy']),
    });
    expect(res).toEqual({ cases: [{ file: 'test/cart.test.ts', name: 'cart discounts' }], ambiguous: [] });
  });
  it('treats a new test file as all of its cases', () => {
    const res = identifyChangedCases({
      runner: 'vitest', testFiles: [{ path: 'test/cart.test.ts', status: 'added' }],
      addedLines: new Map(), headContents: new Map(),
      headReport: report(['cart discounts', 'cart legacy']),
    });
    expect(res.cases.map((c) => c.name)).toEqual(['cart discounts', 'cart legacy']);
  });
  it('matches parametrized pytest names by prefix', () => {
    const py = 'def test_b(n):\n    assert n > 0\n';
    const res = identifyChangedCases({
      runner: 'pytest', testFiles: [{ path: 'tests/test_m.py', status: 'modified' }],
      addedLines: new Map([['tests/test_m.py', new Set([2])]]),
      headContents: new Map([['tests/test_m.py', py]]),
      headReport: report(['test_b[1]', 'test_b[2]'], 'tests/test_m.py'),
    });
    expect(res.cases.map((c) => c.name)).toEqual(['test_b[1]', 'test_b[2]']);
    expect(res.ambiguous).toEqual([]);
  });
  it('flags it.each/test.for added lines and unmatched blocks as ambiguous', () => {
    const each = "it.each([1, 2])('works %i', (n) => { expect(n).toBe(n); });";
    expect(findDynamicDeclarations('vitest', new Set([1]), each)).toHaveLength(1);
    const res = identifyChangedCases({
      runner: 'vitest', testFiles: modified,
      addedLines: new Map([['test/cart.test.ts', new Set([3])]]),
      headContents: new Map([['test/cart.test.ts', jsFile]]),
      headReport: report(['legacy']),
    });
    expect(res.ambiguous).toHaveLength(1);
  });
});
```

- [ ] **Step 2: Run tests and confirm failure**

Run: `npx vitest run test/git.test.ts test/changed.test.ts` — Expected: FAIL (modules not found).

- [ ] **Step 3: Implement `src/git.ts`, `src/files.ts`, `src/changed.ts`**

- `git.ts`: wrap `execFile('git', args, { cwd })` in a promise; never throw on non-zero exit (return `{stdout, stderr, code}`). `defaultBase` tries `origin/main` then `main` via `git rev-parse --verify --quiet <ref>^{commit}` and throws `ToolError('no base branch found; pass --base')` if neither exists. `resolveRange` verifies both refs exist, runs `git merge-base <base> <head>`, throws `ToolError` on failure, returns `baseSha` (merge-base) and `headSha` (`rev-parse head`). `changedFiles` parses `git diff --name-status -M <baseSha> <headSha>`: `A`→added, `M`/`T`→modified, `D`→deleted, `R*`→renamed using the destination path (third tab field). `addedLines` parses `git diff -U0 --no-color --no-renames <baseSha> <headSha>`: current path comes from `+++ b/<path>` lines (skip `+++ /dev/null`); hunk header `@@ -a[,b] +c[,d] @@` adds lines `c..c+d-1` to the map (d defaults to 1; skip when d is 0). `readAt` returns `git show <sha>:<path>` stdout. `addWorktree` runs `git worktree add --detach <dir> <sha>`; `removeWorktree` runs `git worktree remove --force <dir>` then `git worktree prune` (ignore failures); `linkEnvDirs` symlinks each of `node_modules`, `.venv`, `venv` from `cwd` into `worktreeDir` (type `'dir'`) when present in `cwd` and absent in `worktreeDir`.
- `files.ts`: `isTestFile` true when path segments include `tests` or `__tests__`, or basename matches `/\.(test|spec)\.[cm]?[jt]sx?$/i`, or basename matches `/^test_.*\.py$/`, or `/^.*_test\.py$/`. `isTestSupportFile` true for `isTestFile(path)`, or segments include `tests`, `test`, `__tests__`, or basename is `conftest.py`.
- `changed.ts`: 1-based line numbers, split content on `\n`. JS/TS blocks: declaration regex `/^(\s*)(?:it|test)(?:\.\w+)*\s*\(\s*(['"`])(.+?)\2/`; block ends on the line before the next declaration with indent length ≤ its own indent, otherwise at the last line. Pytest blocks: def regex `/^(\s*)(?:async\s+)?def\s+(test_\w+)\s*\(/`; startLine walks upward over immediately preceding `@` decorator lines; endLine is the line before the next non-blank line with indent ≤ def indent (or the last line), then trim trailing blank lines. `findDynamicDeclarations` returns a message for each added JS line matching `/\b(?:it|test)\.(?:each|for)\b/`; returns `[]` for pytest. `identifyChangedCases`: added test file → all `headReport.cases` for that file; modified file → for each block with at least one added line in `[startLine, endLine]`, match report cases in the same file where `reportName === title || reportName.endsWith(' ' + title) || reportName.startsWith(title + '[')`; zero matches pushes an `ambiguous` message; dedupe cases by `file + name` preserving order.

- [ ] **Step 4: Run tests + typecheck**

Run: `npm test && npm run typecheck` — Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/git.ts src/files.ts src/changed.ts test/helpers/gitRepo.ts test/git.test.ts test/changed.test.ts
git commit -m "feat: add git diff utilities and changed test case identification"
```

---

### Task 3: Runner adapters and detection

**Files:**
- Create: `src/runners/types.ts`, `src/runners/js.ts`, `src/runners/pytest.ts`, `src/runners/detect.ts`, `src/runners/index.ts`
- Test: `test/runners.test.ts`

**Interfaces:**
- Consumes: `RunnerId`, `RunnerReport`, `CaseResult`, `FileError` from `src/types.ts`; `ToolError` not needed here.
- Produces:
```ts
// src/runners/types.ts
export interface RunnerAdapter {
  id: RunnerId;
  buildArgs(testFiles: string[], reportPath: string): string[];
  parseReport(reportPath: string, repoDir: string): Promise<RunnerReport>;
}
// src/runners/js.ts
export function parseJsReport(jsonText: string, repoDir: string): RunnerReport;
export const vitestAdapter: RunnerAdapter;
export const jestAdapter: RunnerAdapter;
// src/runners/pytest.ts
export function parsePytestJunit(xml: string, repoDir: string): RunnerReport;
export const pytestAdapter: RunnerAdapter;
// src/runners/detect.ts
export function splitCommand(cmd: string): string[];
export function runnerFromCommand(cmd: string): RunnerId | null;
export function detectRunner(repoDir: string, testFiles: string[]): Promise<{ runner: RunnerId; command: string } | null>;
// src/runners/index.ts
export const adapters: Record<RunnerId, RunnerAdapter>;
```

- [ ] **Step 1: Install the XML dependency and write failing tests**

Run: `npm install fast-xml-parser`

`test/runners.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJsReport, vitestAdapter, jestAdapter } from '../src/runners/js.js';
import { parsePytestJunit, pytestAdapter } from '../src/runners/pytest.js';
import { splitCommand, runnerFromCommand, detectRunner } from '../src/runners/detect.js';

const jsJson = JSON.stringify({
  testResults: [
    { name: '/repo/test/cart.test.ts', status: 'passed', message: '', assertionResults: [
      { fullName: 'cart discounts', status: 'passed', failureMessages: [] },
      { fullName: 'cart taxes', status: 'failed', failureMessages: ['expected 90 to be 100'] },
      { fullName: 'cart todo', status: 'pending', failureMessages: [] },
    ] },
    { name: '/repo/test/broken.test.ts', status: 'failed', message: 'Cannot find module ../src/new.js', assertionResults: [] },
  ],
});

const junit = `<testsuites><testsuite name="pytest" tests="5">
  <testcase classname="tests.test_cart" name="test_discount" file="tests/test_cart.py" line="3"/>
  <testcase classname="tests.test_cart" name="test_broken" file="tests/test_cart.py" line="7"><failure message="assert 1 == 2">trace</failure></testcase>
  <testcase classname="tests.test_cart" name="test_skip" file="tests/test_cart.py" line="10"><skipped message="skip"/></testcase>
  <testcase classname="tests.test_cart" name="test_err" file="tests/test_cart.py" line="12"><error message="fixture 'db' not found"/></testcase>
  <testcase classname="" name="tests.test_bad"><error message="collection failure">trace</error></testcase>
</testsuite></testsuites>`;

function tempDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'firstfail-runner-'));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}

describe('parseJsReport', () => {
  it('maps outcomes and suite errors', () => {
    const report = parseJsReport(jsJson, '/repo');
    expect(report.cases.map((c) => [c.name, c.outcome.kind])).toEqual([
      ['cart discounts', 'PASS'], ['cart taxes', 'RED'], ['cart todo', 'SKIP'],
    ]);
    expect(report.cases[1].outcome.message).toContain('expected 90 to be 100');
    expect(report.fileErrors).toEqual([{ file: 'test/broken.test.ts', message: 'Cannot find module ../src/new.js' }]);
  });
});

describe('parsePytestJunit', () => {
  it('maps failure, error, skip, pass and collection failures', () => {
    const report = parsePytestJunit(junit, '/repo');
    expect(report.cases.map((c) => [c.name, c.outcome.kind])).toEqual([
      ['test_discount', 'PASS'], ['test_broken', 'RED'], ['test_skip', 'SKIP'], ['test_err', 'LOAD_ERROR'],
    ]);
    expect(report.fileErrors.map((e) => e.file)).toEqual(['tests/test_bad.py']);
  });
  it('derives file path from classname when file attribute is missing', () => {
    const xml = '<testsuite><testcase classname="tests.test_cart.TestCart" name="test_x"/></testsuite>';
    expect(parsePytestJunit(xml, '/repo').cases[0].file).toBe('tests/test_cart.py');
  });
});

describe('adapters', () => {
  it('builds runner-specific args', () => {
    expect(vitestAdapter.buildArgs(['a.test.ts'], '/tmp/r.json')).toEqual(['a.test.ts', '--reporter=json', '--outputFile=/tmp/r.json']);
    expect(jestAdapter.buildArgs(['a.test.ts'], '/tmp/r.json')).toEqual(['--runTestsByPath', 'a.test.ts', '--json', '--outputFile=/tmp/r.json']);
    expect(pytestAdapter.buildArgs(['test_a.py'], '/tmp/r.xml')).toEqual(['test_a.py', '--junitxml=/tmp/r.xml', '-q']);
  });
  it('parses report files through the adapter', async () => {
    const dir = tempDir({ 'r.json': jsJson });
    const report = await vitestAdapter.parseReport(join(dir, 'r.json'), '/repo');
    expect(report.cases).toHaveLength(3);
  });
});

describe('detect', () => {
  it('splits quoted commands and identifies runners', () => {
    expect(splitCommand('npx vitest run --foo "bar baz"')).toEqual(['npx', 'vitest', 'run', '--foo', 'bar baz']);
    expect(runnerFromCommand('pnpm exec vitest run')).toBe('vitest');
    expect(runnerFromCommand('npx jest')).toBe('jest');
    expect(runnerFromCommand('python3 -m pytest')).toBe('pytest');
    expect(runnerFromCommand('npm test')).toBeNull();
  });
  it('detects runner and package manager', async () => {
    const a = tempDir({ 'package.json': JSON.stringify({ devDependencies: { vitest: '^3.0.0' } }), 'pnpm-lock.yaml': '' });
    expect(await detectRunner(a, ['test/a.test.ts'])).toEqual({ runner: 'vitest', command: 'pnpm exec vitest run' });
    const b = tempDir({ 'package.json': JSON.stringify({ devDependencies: { jest: '^29.0.0' } }), 'yarn.lock': '' });
    expect(await detectRunner(b, ['test/a.test.ts'])).toEqual({ runner: 'jest', command: 'yarn jest' });
    const c = tempDir({});
    expect(await detectRunner(c, ['tests/test_a.py'])).toEqual({ runner: 'pytest', command: 'python3 -m pytest' });
    expect(await detectRunner(c, ['src/cart.test.ts'])).toBeNull();
  });
});
```

- [ ] **Step 2: Run tests and confirm failure**

Run: `npx vitest run test/runners.test.ts` — Expected: FAIL (modules not found).

- [ ] **Step 3: Implement the adapters and detection**

- `js.ts`: shared `parseJsReport` for the vitest/jest JSON shape (`testResults[]` → `name` absolute path, `status`, `message`, `assertionResults[]` with `fullName`, `status`, `failureMessages`). File = path relative to `repoDir` with `\` → `/`. If `status === 'failed'` and `message` is non-empty → push `fileErrors` entry (keep parsing its assertions). Assertion status: `passed`→`PASS`; `failed`→`RED` (message = `failureMessages.join('\n')`); `pending`/`skipped`/`todo`/`disabled`→`SKIP`; anything else→`SKIP`. Names fall back to `title` when `fullName` is empty. `vitestAdapter.parseReport`/`jestAdapter.parseReport` read the file as UTF-8 and delegate.
- `pytest.ts`: parse with `new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' }).parse(xml)`. Collect testcase nodes from `testsuites.testsuite` or top-level `testsuite` (normalize single object to array). Resolve file: `@file` attribute (relative to `repoDir` if absolute), else derive from `@classname`: split on `.`, drop trailing segment if it starts with an uppercase letter or equals `__init__`, join remaining segments with `/`, append `.py`. If `@classname` is empty, derive the file from `@name` the same way (dots → slashes, append `.py` unless it already ends with `.py`). Outcome: has `failure` → `RED` (`@message`); has `error` → if message contains `collection failure` push `fileErrors` for the file and skip the case, otherwise `LOAD_ERROR`; has `skipped` → `SKIP`; else `PASS`. Name = String(`@name`).
- `detect.ts`: `splitCommand` splits on whitespace while honoring single/double quotes (quotes stripped). `runnerFromCommand` lowercases and returns `'vitest'` if it contains `vitest`, else `'jest'` if it contains `jest`, else `'pytest'` if it contains `pytest`, else `null`. `detectRunner`: if `testFiles` is non-empty and every path ends with `.py` → `{ runner: 'pytest', command: 'python3 -m pytest' }`. Otherwise read `package.json` in `repoDir` (missing → `null`), find `vitest` or `jest` in `dependencies`/`devDependencies` (vitest wins); package-manager prefix: `pnpm-lock.yaml` → `pnpm exec`, `yarn.lock` → `yarn`, `bun.lock` or `bun.lockb` → `bunx`, otherwise `npx`; command = prefix + `' '` + (`vitest run` or `jest`).
- `index.ts`: `adapters = { vitest: vitestAdapter, jest: jestAdapter, pytest: pytestAdapter }`.

- [ ] **Step 4: Run tests + typecheck**

Run: `npm test && npm run typecheck` — Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json src/runners test/runners.test.ts
git commit -m "feat: add vitest, jest, and pytest runner adapters with detection"
```

---

### Task 4: Orchestration, report, CLI, and integration tests

**Files:**
- Create: `src/exec.ts`, `src/check.ts`, `src/report.ts`, `src/cli.ts`, `scripts/build.mjs`
- Modify: `package.json`, `tsconfig.json` (add `"types": ["node"]` only if needed)
- Test: `test/report.test.ts`, `test/check.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1–3 (`types`, `verdict`, `git`, `files`, `changed`, `runners/*`).
- Produces:
```ts
// src/exec.ts
export interface RunTestsOptions { command: string; adapter: RunnerAdapter; testFiles: string[]; cwd: string; reportPath: string; timeoutMs?: number }
export async function runTests(opts: RunTestsOptions): Promise<{ report: RunnerReport; infraError?: string }>;
// src/check.ts
export interface CheckOptions { cwd: string; base?: string; head?: string; testCmd?: string; allowImport?: boolean; ifNoTests?: 'pass' | 'fail'; timeoutMs?: number }
export async function runCheck(opts: CheckOptions): Promise<VerdictResult>;
// src/report.ts
export function formatText(result: VerdictResult): string;
```

- [ ] **Step 1: Add esbuild and write the failing tests**

Run: `npm install -D esbuild`

`test/report.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { formatText } from '../src/report.js';

describe('formatText', () => {
  it('prints verdict, range, and one line per case', () => {
    const text = formatText({
      verdict: 'PROVEN', exitCode: 0, reason: '1 changed test: 1 proven',
      baseSha: '1a2b3c4aaaa', headSha: '5d6e7f8bbbb',
      cases: [{ file: 'test/cart.test.ts', name: 'cart discounts', base: 'RED', head: 'PASS', status: 'PROVEN' }],
    });
    const lines = text.split('\n');
    expect(lines[0]).toBe('firstfail: PROVEN (exit 0) — 1 changed test: 1 proven');
    expect(lines[1]).toBe('base 1a2b3c4 → head 5d6e7f8');
    expect(lines[2]).toMatch(/PROVEN\s+test\/cart\.test\.ts › cart discounts \(base: RED, head: PASS\)/);
  });
});
```

`test/check.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRepo, commitFiles, writeFiles } from './helpers/gitRepo.js';
import { runCheck } from '../src/check.js';

const projectRoot = resolve(import.meta.dirname, '..');
const testCmd = `node ${join(projectRoot, 'node_modules/vitest/vitest.mjs')} run`;
const baseCart = 'export function total(qty) { return qty * 100; }\n';
const fixedCart = 'export function total(qty) { return qty >= 2 ? qty * 90 : qty * 100; }\n';
const newCart = `${fixedCart}export function discount(qty) { return total(qty) * 0.9; }\n`;
const provenTest = "import { describe, it, expect } from 'vitest';\nimport { total } from '../src/cart.js';\ndescribe('cart', () => {\n  it('discounts two or more', () => {\n    expect(total(2)).toBe(180);\n  });\n});\n";

function fixture(initial: Record<string, string>, change: Record<string, string>): string {
  const dir = createRepo({ 'package.json': JSON.stringify({ type: 'module' }), ...initial });
  symlinkSync(join(projectRoot, 'node_modules'), join(dir, 'node_modules'), 'dir');
  commitFiles(dir, change, 'change');
  return dir;
}
const opts = (cwd: string) => ({ cwd, base: 'main~1', head: 'HEAD', testCmd, timeoutMs: 60000 });

describe('runCheck integration', () => {
  it('PROVEN when a changed test fails on base and passes on head', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': provenTest });
    const res = await runCheck(opts(dir));
    expect(res.verdict).toBe('PROVEN');
    expect(res.exitCode).toBe(0);
    expect(res.cases[0]).toMatchObject({ file: 'test/cart.test.js', base: 'RED', head: 'PASS', status: 'PROVEN' });
  }, 90000);

  it('VACUOUS even when an untouched test in the same file fails on base', async () => {
    const old = "import { it, expect } from 'vitest';\nimport { total } from '../src/cart.js';\nit('legacy always fails', () => { expect(1).toBe(2); });\n";
    const next = old + "it('new vacuous', () => { expect(total(1)).toBe(100); });\n";
    const dir = fixture({ 'src/cart.js': baseCart, 'test/cart.test.js': old }, { 'test/cart.test.js': next });
    const res = await runCheck(opts(dir));
    expect(res.verdict).toBe('VACUOUS');
    expect(res.cases.map((c) => c.name)).toEqual(['new vacuous']);
  }, 90000);

  it('DEPENDS_ON_CHANGE for a missing export on base, PROVEN with allowImport', async () => {
    const test = "import { it, expect } from 'vitest';\nimport { discount } from '../src/cart.js';\nit('discounts', () => { expect(discount(2)).toBe(162); });\n";
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': newCart, 'test/cart.test.js': test });
    const strict = await runCheck(opts(dir));
    expect(strict.verdict).toBe('DEPENDS_ON_CHANGE');
    expect(strict.exitCode).toBe(1);
    const relaxed = await runCheck({ ...opts(dir), allowImport: true });
    expect(relaxed.verdict).toBe('PROVEN');
    expect(relaxed.exitCode).toBe(0);
  }, 120000);

  it('BROKEN when the changed test fails on head', async () => {
    const bad = "import { it, expect } from 'vitest';\nimport { total } from '../src/cart.js';\nit('wrong', () => { expect(total(2)).toBe(999); });\n";
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': bad });
    const res = await runCheck(opts(dir));
    expect(res.verdict).toBe('BROKEN');
    expect(res.exitCode).toBe(1);
  }, 90000);

  it('NO_TESTS when only source changes, honoring ifNoTests', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart });
    expect((await runCheck(opts(dir))).verdict).toBe('NO_TESTS');
    expect(await runCheck({ ...opts(dir), ifNoTests: 'pass' })).toMatchObject({ verdict: 'NO_TESTS', exitCode: 0 });
  }, 90000);

  it('UNVERIFIED when every changed test is skipped on head', async () => {
    const skipped = "import { it, expect } from 'vitest';\nimport { total } from '../src/cart.js';\nit.skip('discounts', () => { expect(total(2)).toBe(180); });\n";
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': skipped });
    const res = await runCheck(opts(dir));
    expect(res.verdict).toBe('UNVERIFIED');
    expect(res.exitCode).toBe(1);
  }, 90000);

  it('ERROR for bad refs and unsupported commands', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': provenTest });
    expect(await runCheck({ ...opts(dir), base: 'does-not-exist' })).toMatchObject({ verdict: 'ERROR', exitCode: 2 });
    expect(await runCheck({ ...opts(dir), testCmd: 'npm test' })).toMatchObject({ verdict: 'ERROR', exitCode: 2 });
  }, 90000);
});
```

- [ ] **Step 2: Run tests and confirm failure**

Run: `npx vitest run test/report.test.ts test/check.test.ts` — Expected: FAIL (modules not found).

- [ ] **Step 3: Implement**

- `src/exec.ts`: argv = `[...splitCommand(command), ...adapter.buildArgs(testFiles, reportPath)]`; spawn with `cwd`, capture stdout/stderr, default `timeoutMs` 300000, kill with SIGKILL on timeout. Return `{report, infraError}` where `infraError` is set (and report is `{cases: [], fileErrors: []}`) on spawn error, timeout, missing/unparseable report, or `parseReport` throw; otherwise parse the report and discard the exit code (test failures normally exit non-zero).
- `src/report.ts`: `formatText` produces exactly: line 1 `firstfail: ${verdict} (exit ${exitCode}) — ${reason}`; line 2 `base ${baseSha.slice(0, 7) || 'unknown'} → head ${headSha.slice(0, 7) || 'unknown'}`; then one line per case: two spaces, `status.padEnd(17)`, `${file} › ${name} (base: ${base}, head: ${head})`. No trailing newline.
- `src/check.ts` `runCheck`, in order:
  1. `try` resolveRange with `base = opts.base ?? await defaultBase(cwd)`, `head = opts.head ?? 'HEAD'`; on `ToolError`/error return `{ verdict: 'ERROR', exitCode: 2, reason: message, baseSha: '', headSha: '', cases: [] }`.
  2. `changedFiles`; `relevant` = added|modified; `testFiles` = relevant where `isTestFile`; `support` = relevant where `isTestSupportFile`.
  3. If `testFiles` is empty → `aggregateVerdict([], { allowImport, ifNoTests })` with `reason: 'no test files changed'` and empty cases.
  4. `command = opts.testCmd ?? (await detectRunner(cwd, testFiles.map(f => f.path)))?.command`; `runner = command ? runnerFromCommand(command) : null`; if missing → `ERROR` exit 2 reason `'cannot determine a supported test command (vitest, jest, pytest); pass --test-cmd'`.
  5. Create temp root with `mkdtemp`, worktrees `base` and `head` via `addWorktree`, `linkEnvDirs` for both. Wrap the rest in `try/finally` that calls `removeWorktree` for both and `rmSync(tempRoot, { recursive: true, force: true })`.
  6. Overlay every `support` path from `readAt(cwd, headSha, path)` into the base worktree (mkdir parents).
  7. `baseRun = runTests({ command, adapter, testFiles: paths, cwd: baseDir, reportPath, timeoutMs })`, `headRun` likewise in `headDir`.
  8. If either has `infraError` → `ERROR` exit 2, reason includes the message.
  9. If `headRun.report.fileErrors` contains an error for any changed test file → `BROKEN` exit 1, cases `[]`, reason `head test suite failed to load: <file>: <message>`.
  10. `identifyChangedCases({ runner: runnerId, testFiles, addedLines: await addedLines(cwd, baseSha, headSha), headContents, headReport: headRun.report })` (with `adapter = adapters[runnerId]`) where `headContents` maps each changed test path to `readAt(cwd, headSha, path)`. If `ambiguous.length > 0` → `ERROR` exit 2, reason `ambiguous.join('; ')`.
  11. Per changed case resolve outcomes with this helper: `resolveOutcome(report, file, name, side)`: if `side === 'head'` and file has a `fileError` → `'LOAD_ERROR'`; else if a case matches `file` and `name` exactly → its `outcome.kind`; else if file has a `fileError` → `'LOAD_ERROR'`; else `'MISSING'`.
  12. `cases = seeds.map(seed => ({ ...seed, base, head, status: classifyCase(base, head) }))`; `agg = aggregateVerdict(cases.map(c => c.status), { allowImport, ifNoTests })`; `reason` = `'no changed test cases'` when `cases` is empty, otherwise `${cases.length} changed test(s): ` + counts sorted by status name like `2 PROVEN, 1 VACUOUS`. Return `{ ...agg, reason, baseSha, headSha, cases }`.
- `src/cli.ts`: `#!/usr/bin/env node` not needed in source (esbuild banner adds it). Use `parseArgs` with `allowPositionals: true`; first positional must be `check`, else print usage to stderr and exit 2. Options: `base`, `head`, `test-cmd`, `json` (boolean), `allow-import` (boolean), `if-no-tests` (string, default `fail`), `cwd` (string, default `process.cwd()`). Reject `if-no-tests` values other than `pass`/`fail` with exit 2. Call `runCheck`; always print `formatText(result)` (stdout normally, stderr when `--json`); when `--json` also print `JSON.stringify(result)` to stdout. Set `process.exitCode = result.exitCode`.
- `scripts/build.mjs`: esbuild bundle `src/cli.ts` → `dist/cli.js`, `bundle: true`, `platform: 'node'`, `format: 'esm'`, `target: 'node20'`, `banner: { js: '#!/usr/bin/env node' }`, then `chmodSync('dist/cli.js', 0o755)`.
- `package.json`: add `"build": "node scripts/build.mjs"`, `"bin": { "firstfail": "dist/cli.js" }`, `"files": ["dist", "action.yml", "README.md", "LICENSE"]`.

- [ ] **Step 4: Run tests + typecheck**

Run: `npm test && npm run typecheck` — Expected: PASS (integration tests take roughly 1–3 s each).

- [ ] **Step 5: Build and smoke-test the CLI**

Run: `npm run build && node dist/cli.js check --base HEAD; echo "exit=$?"` — Expected: `firstfail: NO_TESTS (exit 1) — no test files changed`, `exit=1`. Also `node dist/cli.js; echo "exit=$?"` — Expected: usage text, `exit=2`.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json scripts/build.mjs src/exec.ts src/check.ts src/report.ts src/cli.ts test/report.test.ts test/check.test.ts
git commit -m "feat: add check orchestrator, text report, and CLI"
```

---

### Task 5: GitHub Action, README, LICENSE, CI, publish prep

**Files:**
- Create: `action.yml`, `README.md`, `LICENSE`, `.github/workflows/ci.yml`
- Modify: `package.json` (add `keywords`)

**Interfaces:**
- Consumes: bundled CLI at `dist/cli.js` with `check --json` writing JSON to stdout and human report to stderr; outputs `verdict`, `exit-code`.
- Produces: composite Action `firstfail` with inputs `base`, `test-cmd`, `allow-import`, `if-no-tests`, `comment`.

- [ ] **Step 1: Write `action.yml`**

```yaml
name: firstfail
description: Prove a PR's changed tests fail before the change and pass after it.
branding:
  icon: check-circle
  color: red
inputs:
  base:
    description: Base git ref. Defaults to origin/<PR base branch>.
    required: false
    default: ''
  test-cmd:
    description: Runner-level test command (vitest, jest, or pytest).
    required: false
    default: ''
  allow-import:
    description: Treat import/load failures on base as proof.
    required: false
    default: 'false'
  if-no-tests:
    description: Exit behavior when no test files changed (pass or fail).
    required: false
    default: 'fail'
  comment:
    description: Post or update a PR comment (same-repo PRs with pull-requests write only).
    required: false
    default: 'false'
outputs:
  verdict:
    description: The firstfail verdict.
    value: ${{ steps.run.outputs.verdict }}
  exit-code:
    description: The firstfail exit code (0, 1, or 2).
    value: ${{ steps.run.outputs.exit-code }}
runs:
  using: composite
  steps:
    - id: run
      shell: bash
      run: |
        set +e
        OUT="$RUNNER_TEMP/firstfail"
        mkdir -p "$OUT"
        BASE="${{ inputs.base }}"
        if [ -z "$BASE" ]; then BASE="origin/${{ github.base_ref }}"; fi
        ARGS=(check --cwd "$GITHUB_WORKSPACE" --base "$BASE" --head HEAD --if-no-tests "${{ inputs.if-no-tests }}" --json)
        if [ "${{ inputs.allow-import }}" = "true" ]; then ARGS+=(--allow-import); fi
        if [ -n "${{ inputs.test-cmd }}" ]; then ARGS+=(--test-cmd "${{ inputs.test-cmd }}"); fi
        node "$GITHUB_ACTION_PATH/dist/cli.js" "${ARGS[@]}" > "$OUT/result.json" 2> "$OUT/report.txt"
        code=$?
        verdict=$(node -e "try{console.log(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).verdict)}catch{console.log('ERROR')}" "$OUT/result.json")
        echo "exit-code=$code" >> "$GITHUB_OUTPUT"
        echo "verdict=$verdict" >> "$GITHUB_OUTPUT"
        { echo "### firstfail: $verdict"; echo '```'; cat "$OUT/report.txt"; echo '```'; } >> "$GITHUB_STEP_SUMMARY"
        exit 0
    - if: ${{ inputs.comment == 'true' && github.event_name == 'pull_request' }}
      shell: bash
      env:
        GH_TOKEN: ${{ github.token }}
      run: |
        OUT="$RUNNER_TEMP/firstfail"
        { echo '<!-- firstfail -->'; echo '### firstfail'; echo '```'; cat "$OUT/report.txt"; echo '```'; } > "$OUT/comment.md"
        gh pr comment "${{ github.event.pull_request.number }}" --edit-last --body-file "$OUT/comment.md" \
          || gh pr comment "${{ github.event.pull_request.number }}" --body-file "$OUT/comment.md"
    - if: ${{ steps.run.outputs.exit-code != '0' }}
      shell: bash
      run: exit ${{ steps.run.outputs.exit-code }}
```

- [ ] **Step 2: Validate the YAML**

Run: `ruby -ryaml -e 'YAML.load_file("action.yml"); YAML.load_file(".github/workflows/ci.yml"); puts "ok"'` after writing CI (Step 3) — Expected: `ok`.

- [ ] **Step 3: Write `LICENSE`, `.github/workflows/ci.yml`, README, and package keywords**

- `LICENSE`: standard MIT text, `Copyright (c) 2026 firstfail contributors`.
- `.github/workflows/ci.yml`: triggers `push` on `main` and `pull_request`; job `test` on `ubuntu-latest`, matrix `node: [20, 22, 24]`; steps: `actions/checkout@v4`, `actions/setup-node@v4` with `node-version: ${{ matrix.node }}` and `cache: npm`, `npm ci`, `npm test`, `npm run typecheck`, `npm run build`.
- `package.json`: add `"keywords": ["testing", "ai", "ai-agents", "pull-request", "github-action", "tdd", "vitest", "jest", "pytest"]`; keep version `0.1.0`, license `MIT`.
- `README.md` sections, in order (English, audience = OSS maintainers and devs using coding agents):
  1. `# firstfail` + one-line pitch: "Prove the tests in your pull request actually test something." + badges for npm version and MIT license only (no repo-URL badges yet).
  2. Fenced terminal demo built from the real CLI output shape: a `VACUOUS` run next to a `PROVEN` run (use the exact `firstfail: …` / case-line format from `formatText`; do not invent numbers or statistics).
  3. **Why** — AI agents write code and tests together; a green test that already passes on the old code proves nothing; firstfail runs only changed tests against base and head. One line each: not a linter, not a security scanner, not mutation testing.
  4. **Quick start** — `npx firstfail check --base origin/main`; flags table for `--base`, `--head`, `--test-cmd`, `--allow-import`, `--if-no-tests`, `--json`, `--cwd`; requirements: git, Node ≥ 20, your test runner already installed.
  5. **Supported runners** table: vitest (`npx vitest run`), jest (`npx jest`), pytest (`python3 -m pytest`); note that `--test-cmd` must name the runner itself, not `npm test`/`make test`.
  6. **Verdicts** table with all 8 verdicts, meanings, and exit codes (copy from the spec §4.4).
  7. **GitHub Actions** example: `on: pull_request`, `permissions: contents: read, pull-requests: write`, `actions/checkout@v4` with `ref: ${{ github.event.pull_request.head.sha }}` and `fetch-depth: 0`, `actions/setup-node@v4`, install deps (`npm ci`) BEFORE the action step, then `uses: YOUR_GITHUB_USER/firstfail@v0.1.0` with `comment: true`. State explicitly: install dependencies before the action (firstfail never installs them); never use `pull_request_target`; fork PRs get read-only tokens so the comment step is skipped on forks.
  8. **How it works** — 5 numbered steps: merge-base diff → identify changed test cases → overlay changed test/support files onto base worktree → run the same test files on base and head → classify each changed case (RED = assertion/exception in the test body; load/hook errors are not proof) and aggregate.
  9. **Limitations** — added/modified files only (deleted test files ignored); dynamic JS tests (`it.each`/`test.for`) produce `ERROR`; root-level runs only; no dependency installation; committed base..head only (no uncommitted changes); base run may legitimately show `DEPENDS_ON_CHANGE` when a new module/export is imported.
  10. **Development** — `npm test`, `npm run typecheck`, `npm run build`; `npm run build` must run before invoking `dist/cli.js`.
  11. **License** — MIT.

- [ ] **Step 4: Verify packaging and the full suite**

Run: `npm test && npm run typecheck && npm run build && npm pack --dry-run`
Expected: tests pass, build succeeds, pack lists `dist/cli.js`, `action.yml`, `README.md`, `LICENSE`, `package.json` and nothing from `test/` or `docs/`.

- [ ] **Step 5: Commit**

```bash
git add action.yml README.md LICENSE .github/workflows/ci.yml package.json
git commit -m "feat: add GitHub Action, README, MIT license, and CI"
```

---

## Out of scope for execution (owner-only, needs credentials)

Do not do these during plan execution. After the user creates the GitHub repository and decides to release:

1. `git remote add origin <repo-url> && git push -u origin main`
2. Set GitHub repo description, topics (`testing`, `ai-agents`, `pull-request`, `github-actions`, `tdd`, `firstfail`), and replace `YOUR_GITHUB_USER` in the README Action example with the real owner.
3. `npm publish --access public` (npm name `firstfail` was free on 2026-12-27; re-check with `npm view firstfail` first), then `git tag v0.1.0 && git push --tags` and create a GitHub Release so the `@v0.1.0` Action reference works.
4. Launch work from the spec §6: record a 10-second terminal GIF, run `firstfail` on a batch of real bug-fix PRs and publish only real measured numbers, post Show HN / X / r/ClaudeAI, and ask 5–10 maintainers for feedback.

