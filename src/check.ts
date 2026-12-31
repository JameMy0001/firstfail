import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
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
import { detectRunnerPlan, runnerFromCommand, splitCommand } from './runners/detect.js';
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

// First unquoted shell metacharacter/operator in a command string. Catches
// both whitespace-separated (`cmd > out`) and attached (`cmd >out`, `cmd|cat`)
// forms, while ignoring quoted values like `--test-name-pattern "foo|bar"`.
function findShellOperator(cmd: string): string | null {
  let quote: string | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!;
    const next = cmd[i + 1];
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && (next === '"' || next === '\\')) { i++; continue; }
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === '\\' && next !== undefined && (next === '"' || next === "'" || /[\s;|&><]/.test(next))) {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (';|&><'.includes(ch)) {
      return next !== undefined && ';|&><'.includes(next) ? ch + next : ch;
    }
  }
  return null;
}

// Returns the quote character when a command string ends inside an unterminated
// quote. Uses the same escape rules as splitCommand/findShellOperator.
function findUnbalancedQuote(cmd: string): string | null {
  let quote: string | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!;
    const next = cmd[i + 1];
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && (next === '"' || next === '\\')) { i++; continue; }
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === '\\' && next !== undefined && (next === '"' || next === "'" || /[\s;|&><]/.test(next))) {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
  }
  return quote;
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
  // Resolve to an absolute path so relative --cwd values (e.g. `.`) still produce
  // valid symlinks and worktree paths.
  const cwd = resolve(opts.cwd.trim() || '.');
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
    interface PlannedRun {
      runner: keyof typeof adapters;
      command: string;
      cwd: string;
      testFiles: string[];
    }
    let runs: PlannedRun[];
    if (testCmdArg) {
      if (/[\r\n]/.test(testCmdArg)) {
        return fail(`unsupported test command "${testCmdArg}" (command must be a single line; pass a single runner command)`);
      }
      const unbalancedQuote = findUnbalancedQuote(testCmdArg);
      if (unbalancedQuote) {
        return fail(`unsupported test command "${testCmdArg}" (unbalanced quote (${unbalancedQuote === '"' ? 'double' : 'single'}); pass a single runner command)`);
      }
      const shellOp = findShellOperator(testCmdArg);
      if (shellOp) {
        return fail(`unsupported test command "${testCmdArg}" (shell operators/redirections like "${shellOp}" are not supported; pass a single runner command)`);
      }
      const runner = runnerFromCommand(testCmdArg);
      if (!runner) {
        const tokens = splitCommand(testCmdArg);
        let envPrefix = 0;
        while (envPrefix < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[envPrefix])) envPrefix++;
        let cmdStart = envPrefix;
        const first = (tokens[cmdStart] ?? '').replace(/\\/g, '/').split('/').pop() ?? '';
        if (first === 'env' || first === 'env.exe') {
          cmdStart++;
          while (cmdStart < tokens.length) {
            const t = tokens[cmdStart] ?? '';
            if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) { cmdStart++; continue; }
            if (t === '--') { cmdStart++; break; }
            if (t.startsWith('-')) {
              const takesValue = /^-(?:u|S|C)$/.test(t) || /^--(?:unset|split-string|chdir|argv0)$/.test(t);
              cmdStart++;
              if (takesValue && !t.includes('=')) cmdStart++;
              continue;
            }
            break;
          }
        }
        const cmdForWrapper = tokens.slice(cmdStart).join(' ');
        const wrapper = /^(?:npm|pnpm|yarn|make|just)(?:\s|$)|^bun\s+run(?:-script)?(?:\s|$)/.test(cmdForWrapper);
        if (wrapper) {
          return fail(`unsupported test command "${testCmdArg}" (pass the runner itself, e.g. vitest, jest, mocha, pytest, or node --test; wrapper scripts like npm test are not supported)`);
        }
        if (/^bun\s+test(?:\s|$)/.test(cmdForWrapper)) {
          return fail(`unsupported test command "${testCmdArg}" (bun test is not a supported runner; pass vitest, jest, mocha, pytest, or node --test directly)`);
        }
        const nodeLike = tokens.some((t) => /^(?:node|nodejs)(?:\.(?:exe|cmd|ps1|js|mjs|cjs))?$/.test(t.replace(/\\/g, '/').split('/').pop() ?? t));
        const hasTestFlag = tokens.some((t) => t === '--test' || t.startsWith('--test='));
        if (nodeLike && hasTestFlag) {
          return fail(`unsupported test command "${testCmdArg}" (to use the node test runner, pass \`node --test ...\` directly; \`--test\` as a script argument is not supported as a firstfail runner command)`);
        }
        return fail(`unsupported test command "${testCmdArg}" (supported: vitest, jest, mocha, pytest, or node --test)`);
      }
      // The runner appends the changed test files itself. An explicit path in
      // the command would run the same file twice and report duplicate cases.
      // Compare resolved paths so absolute repo paths and normalized relative
      // forms (e.g. `test/../test/cart.test.js`) are rejected too.
      // Also reject pytest node ids that target a changed file (file::test_name).
      const cmdTokens = splitCommand(testCmdArg);
      const norm = (s: string): string => s.replace(/\\/g, '/');
      const repoTestAbs = testPaths.map((p) => resolve(cwd, norm(p)));
      const explicitTestFile = cmdTokens.some((t) => {
        const n = norm(t);
        if (n === '') return false;
        const candidates = [n];
        const nodeIdIdx = n.indexOf('::');
        if (nodeIdIdx > 0) candidates.push(n.slice(0, nodeIdIdx));
        return candidates.some((c) => repoTestAbs.includes(resolve(cwd, c)));
      });
      if (explicitTestFile) {
        return fail(`unsupported test command "${testCmdArg}" (do not pass explicit test files; firstfail appends the changed test files automatically)`);
      }
      runs = [{ runner, command: testCmdArg, cwd: '', testFiles: testPaths }];
    } else {
      const plan = await detectRunnerPlan(cwd, testPaths);
      if (!plan || plan.length === 0) {
        const py = testPaths.filter((p) => p.toLowerCase().endsWith('.py'));
        if (py.length > 0 && py.length < testPaths.length) {
          return fail('mixed Python and JS changed test files are not supported; run them separately');
        }
        return fail('cannot determine a supported JS test runner (vitest, jest, or mocha) from package.json; pass --test-cmd');
      }
      runs = plan.map((p) => ({ runner: p.runner, command: p.command, cwd: p.cwd ?? '', testFiles: p.testFiles }));
    }

    // Node 20/22's JUnit reporter omits the `file` attribute on test cases, so a
    // multi-file run cannot attribute cases to files. Run each file separately;
    // the adapter then knows every case belongs to that single file.
    runs = runs.flatMap((r) =>
      r.runner === 'node-test' && r.testFiles.length > 1
        ? r.testFiles.map((f) => ({ ...r, testFiles: [f] }))
        : [r],
    );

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
      const packageDirs = [...new Set(runs.map((r) => r.cwd).filter((d) => d !== ''))];
      await linkEnvDirs(cwd, baseDir, packageDirs);
      await linkEnvDirs(cwd, headDir, packageDirs);

      for (const f of support) {
        const content = await readAt(cwd, headSha, f.path);
        const dest = join(baseDir, f.path);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, content);
      }

      const runSide = async (
        side: 'base' | 'head',
        sideDir: string,
      ): Promise<{ report: RunnerReport; infraError?: string }> => {
        const merged: RunnerReport = { cases: [], fileErrors: [] };
        for (let i = 0; i < runs.length; i++) {
          const run = runs[i];
          const runCwd = run.cwd ? join(sideDir, run.cwd) : sideDir;
          const runTestFiles = run.cwd
            ? run.testFiles.map((f) => relative(runCwd, join(sideDir, f)).replace(/\\/g, '/'))
            : run.testFiles;
          const res = await runTests({
            command: run.command,
            adapter: adapters[run.runner],
            testFiles: runTestFiles,
            reportTestFiles: run.testFiles,
            cwd: runCwd,
            reportRoot: sideDir,
            reportPath: join(tempRoot, `${side}-report-${i}.json`),
            timeoutMs: opts.timeoutMs,
          });
          if (res.infraError) return { report: merged, infraError: res.infraError };
          merged.cases.push(...res.report.cases);
          merged.fileErrors.push(...res.report.fileErrors);
        }
        return { report: merged };
      };

      const baseRun = await runSide('base', baseDir);
      if (baseRun.infraError) return fail(`base test run failed: ${baseRun.infraError}`);
      const headRun = await runSide('head', headDir);
      if (headRun.infraError) return fail(`head test run failed: ${headRun.infraError}`);
      const runnerId = runs[0].runner;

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
      for (const seed of seeds) {
        const countIn = (report: RunnerReport) =>
          report.cases.filter((c) => c.file === seed.file && c.name === seed.name).length;
        if (countIn(baseRun.report) > 1 || countIn(headRun.report) > 1) {
          return fail(`duplicate reported test case "${seed.name}" in ${seed.file} cannot be attributed uniquely`);
        }
      }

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
