import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  addWorktree,
  addedLines,
  changedFiles,
  defaultBase,
  linkEnvDirs,
  readAt,
  removeWorktree,
  removeWorktreeSync,
  resolveRange,
} from './git.js';
import { isTestFile, isTestSupportFile } from './files.js';
import { identifyChangedCases } from './changed.js';
import { adapters } from './runners/index.js';
import { detectRunner, runnerFromCommand } from './runners/detect.js';
import { aggregateVerdict, classifyCase } from './verdict.js';
import { killActiveChildren, runTests } from './exec.js';
import type { CaseVerdict, OutcomeKind, RunnerReport, TestStatus, Verdict, VerdictResult } from './types.js';

// Injected at build time (scripts/build.mjs) from package.json. The typeof guard
// keeps unbundled/test runs from crashing with a ReferenceError.
declare const __FIRSTFAIL_VERSION__: string | undefined;
const VERSION: string = typeof __FIRSTFAIL_VERSION__ === 'string' ? __FIRSTFAIL_VERSION__ : '0.0.0-dev';

export interface CheckOptions {
  cwd: string;
  base?: string;
  head?: string;
  testCmd?: string;
  allowImport?: boolean;
  ifNoTests?: 'pass' | 'fail';
  timeoutMs?: number;
}

function errorResult(reason: string, baseSha: string, headSha: string): VerdictResult {
  return { schemaVersion: 1, version: VERSION, verdict: 'ERROR', exitCode: 2, reason, baseSha, headSha, changedCaseCount: 0, cases: [] };
}

function resolveOutcome(report: RunnerReport, file: string, name: string, side: 'base' | 'head'): OutcomeKind | 'MISSING' {
  const fileError = report.fileErrors.find((e) => e.file === file);
  if (side === 'head' && fileError) return 'LOAD_ERROR';
  const hit = report.cases.find((c) => c.file === file && c.name === name);
  if (hit) return hit.outcome.kind;
  if (fileError) return 'LOAD_ERROR';
  return 'MISSING';
}

function reasonFor(cases: CaseVerdict[]): string {
  if (cases.length === 0) return 'no changed test cases';
  const counts = new Map<TestStatus, number>();
  for (const c of cases) counts.set(c.status, (counts.get(c.status) ?? 0) + 1);
  const parts = [...counts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([status, n]) => `${n} ${status}`);
  return `${cases.length} changed test(s): ${parts.join(', ')}`;
}

export async function runCheck(opts: CheckOptions): Promise<VerdictResult> {
  const cwd = opts.cwd.trim() || opts.cwd;
  const baseArg = opts.base?.trim() || undefined;
  const headArg = opts.head?.trim() || undefined;
  const testCmdArg = opts.testCmd?.trim() || undefined;
  const allowImport = opts.allowImport ?? false;
  const ifNoTestsRaw = (opts.ifNoTests ?? 'fail').trim().toLowerCase();
  if (ifNoTestsRaw !== 'pass' && ifNoTestsRaw !== 'fail') {
    return errorResult('--if-no-tests must be "pass" or "fail"', '', '');
  }
  const ifNoTests = ifNoTestsRaw as 'pass' | 'fail';
  if (opts.timeoutMs !== undefined && (!Number.isFinite(opts.timeoutMs) || !Number.isInteger(opts.timeoutMs) || opts.timeoutMs <= 0)) {
    return errorResult('--timeout must be a positive integer number of milliseconds', '', '');
  }

  let baseSha: string;
  let headSha: string;
  try {
    const base = baseArg ?? (await defaultBase(cwd));
    const range = await resolveRange(cwd, base, headArg ?? 'HEAD');
    baseSha = range.baseSha;
    headSha = range.headSha;
  } catch (e) {
    return errorResult(e instanceof Error ? e.message : String(e), '', '');
  }

  const fail = (reason: string): VerdictResult => errorResult(reason, baseSha, headSha);

  try {
    const changed = await changedFiles(cwd, baseSha, headSha);
    const relevant = changed.filter((f) => f.status !== 'deleted');
    const testFiles = relevant.filter((f) => isTestFile(f.path));
    const support = relevant.filter((f) => isTestSupportFile(f.path));

    if (testFiles.length === 0) {
      const agg = aggregateVerdict([], { allowImport, ifNoTests });
      return { schemaVersion: 1, version: VERSION, ...agg, reason: 'no test files changed', baseSha, headSha, changedCaseCount: 0, cases: [] };
    }

    const testPaths = testFiles.map((f) => f.path);
    const command = testCmdArg ?? (await detectRunner(cwd, testPaths))?.command;
    const runnerId = command ? runnerFromCommand(command) : null;
    if (!command) {
      const py = testPaths.filter((p) => p.toLowerCase().endsWith('.py'));
      if (py.length > 0 && py.length < testPaths.length) {
        return fail('mixed Python and JS changed test files are not supported; run them separately');
      }
      return fail('cannot determine a supported test command (vitest, jest, pytest); pass --test-cmd');
    }
    if (!runnerId) {
      return fail(`unsupported test command "${command}" (supported: vitest, jest, pytest)`);
    }
    const adapter = adapters[runnerId];

    const tempRoot = mkdtempSync(join(tmpdir(), 'firstfail-'));
    const baseDir = join(tempRoot, 'base');
    const headDir = join(tempRoot, 'head');
    const cleanupSync = () => {
      killActiveChildren();
      removeWorktreeSync(cwd, baseDir);
      removeWorktreeSync(cwd, headDir);
      rmSync(tempRoot, { recursive: true, force: true });
    };
    const onSignal = (signal: NodeJS.Signals) => {
      cleanupSync();
      process.exit(signal === 'SIGINT' ? 130 : 143);
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    try {
      await addWorktree(cwd, baseSha, baseDir);
      await addWorktree(cwd, headSha, headDir);
      await linkEnvDirs(cwd, baseDir);
      await linkEnvDirs(cwd, headDir);

      for (const f of support) {
        const content = await readAt(cwd, headSha, f.path);
        const dest = join(baseDir, f.path);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, content);
      }

      const baseRun = await runTests({
        command, adapter, testFiles: testPaths, cwd: baseDir,
        reportPath: join(tempRoot, 'base-report.json'), timeoutMs: opts.timeoutMs,
      });
      const headRun = await runTests({
        command, adapter, testFiles: testPaths, cwd: headDir,
        reportPath: join(tempRoot, 'head-report.json'), timeoutMs: opts.timeoutMs,
      });
      if (baseRun.infraError) return fail(`base test run failed: ${baseRun.infraError}`);
      if (headRun.infraError) return fail(`head test run failed: ${headRun.infraError}`);

      const headFileError = headRun.report.fileErrors.find((e) => testPaths.includes(e.file));
      if (headFileError) {
        return {
          schemaVersion: 1, version: VERSION, verdict: 'BROKEN', exitCode: 1, reason: `head test suite failed to load: ${headFileError.file}: ${headFileError.message}`,
          baseSha, headSha, changedCaseCount: 0, cases: [],
        };
      }

      const adds = await addedLines(cwd, baseSha, headSha);
      const headContents = new Map<string, string>();
      for (const p of testPaths) headContents.set(p, await readAt(cwd, headSha, p));
      const { cases: seeds, ambiguous } = identifyChangedCases({
        runner: runnerId, testFiles, addedLines: adds, headContents, headReport: headRun.report,
      });
      if (ambiguous.length > 0) return fail(ambiguous.join('; '));

      const cases: CaseVerdict[] = seeds.map((seed) => {
        const base = resolveOutcome(baseRun.report, seed.file, seed.name, 'base');
        const head = resolveOutcome(headRun.report, seed.file, seed.name, 'head');
        let status = classifyCase(base, head);
        // A new test case that did not exist on base cannot be proven to fail before the fix.
        // Report it as ADDED (non-blocking) instead of UNVERIFIED so adding tests doesn't deadlock self-dogfooding.
        if (base === 'MISSING' && head === 'PASS') status = 'ADDED';
        if (allowImport && status === 'DEPENDS_ON_CHANGE') status = 'PROVEN';
        return { ...seed, base, head, status };
      });
      const agg: { verdict: Verdict; exitCode: 0 | 1 | 2 } = aggregateVerdict(cases.map((c) => c.status), { allowImport, ifNoTests });
      return { schemaVersion: 1, version: VERSION, ...agg, reason: reasonFor(cases), baseSha, headSha, changedCaseCount: cases.length, cases };
    } finally {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      await removeWorktree(cwd, baseDir);
      await removeWorktree(cwd, headDir);
      rmSync(tempRoot, { recursive: true, force: true });
    }
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}
