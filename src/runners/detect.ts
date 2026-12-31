import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { RunnerId } from '../types.js';

export function splitCommand(cmd: string): string[] {
  const args: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let has = false;
  const isEscaped = (next: string | undefined, inDoubleQuote: boolean): boolean => {
    if (next === undefined) return false;
    if (inDoubleQuote) return next === '"' || next === '\\';
    return next === '"' || next === "'" || /[\s;|&><]/.test(next);
  };
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && isEscaped(cmd[i + 1], true)) {
        cur += cmd[i + 1];
        i++;
        continue;
      }
      if (ch === '"') quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '\\' && isEscaped(cmd[i + 1], false)) {
      cur += cmd[i + 1];
      i++;
      has = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur !== '' || has) {
        args.push(cur);
        cur = '';
        has = false;
      }
    } else {
      cur += ch;
      has = true;
    }
  }
  if (cur !== '' || has) args.push(cur);
  return args;
}

const JS_RUNNER_NAMES = ['vitest', 'jest', 'mocha'] as const;
// Tokens are lowercased before runner detection, so short flags are lowercase here.
const ENV_VALUE_FLAGS = new Set(['-u', '--unset', '-c', '--chdir']);
const EXEC_VALUE_FLAGS = new Set(['-p', '--package', '--cache', '--userconfig', '--prefix', '--node-options']);
const PACKAGE_VALUE_FLAGS = new Set(['--filter', '-f', '--dir', '-c', '--cwd', '--package', '-p', '--workspace', '--workspace-dir']);
const RUN_WRAPPERS = new Set(['uv', 'poetry', 'pipenv', 'pdm', 'hatch', 'rye']);
const RUN_VALUE_FLAGS = new Set([
  '--with', '--with-editable', '--with-requirements', '--python', '-p', '--directory', '--project',
  '--env-file', '--config-file', '--group', '--only-group', '--extra', '--package', '--manifest-path',
  '-c',
]);
const CONDA_VALUE_FLAGS = new Set(['-n', '--name', '-p', '--prefix', '--cwd', '--target-prefix']);
const NODE_VALUE_FLAGS = new Set([
  '-r', '--require', '--import', '--loader', '--experimental-loader', '--conditions', '--input-type',
  '--es-module-specifier-resolution', '--experimental-specifier-resolution', '--experimental-default-type',
  '--test-reporter', '--test-reporter-destination', '--test-name-pattern', '--test-skip-pattern',
  '--test-shard', '--test-global-setup', '--test-concurrency', '--test-timeout', '--test-coverage-exclude',
  '--test-coverage-include', '--test-coverage-branches', '--test-coverage-functions', '--test-coverage-lines',
  '--watch-path', '--cpu-prof-name', '--cpu-prof-dir', '--heap-prof-name', '--heap-prof-dir',
  '--report-filename', '--report-dir', '--disable-warning', '--disable-warnings', '--redirect-warnings',
  '--diagnostic-dir', '--env-file', '--env-file-if-exists', '--title', '--max-old-space-size',
  '--max-semi-space-size', '--stack-size', '--v8-pool-size', '--inspect-port', '--debug-port',
  '--openssl-config', '--icu-data-dir',
]);
const PYTHON_VALUE_FLAGS = new Set(['-w', '-x', '--check-hash-based-pycs']);

function baseToken(token: string): string {
  return token.replace(/\\/g, '/').split('/').pop() ?? token;
}

function skipCommandOptions(tokens: string[], start: number, valueFlags: Set<string>): number {
  let i = start;
  while (i < tokens.length) {
    const token = tokens[i] ?? '';
    if (token === '--') return i + 1;
    if (!token.startsWith('-') || token === '-') return i;
    if (token.includes('=')) {
      i++;
      continue;
    }
    i += valueFlags.has(token) ? 2 : 1;
  }
  return i;
}

function jsRunnerToken(token: string): (typeof JS_RUNNER_NAMES)[number] | null {
  for (const name of JS_RUNNER_NAMES) {
    if (
      token === name
      || token.startsWith(name + '@')
      || token === `${name}.cmd`
      || token === `${name}.exe`
      || token === `${name}.js`
      || token === `${name}.mjs`
      || token === `${name}.cjs`
      || token === `${name}.ps1`
    ) return name;
  }
  return null;
}

function isNodeToken(token: string): boolean {
  return /^(?:node|nodejs)(?:[-_]?\d[\w.]*)?(?:\.(?:exe|cmd|ps1|js|mjs|cjs))?$/.test(token);
}

function pythonToken(token: string): boolean {
  return /^(?:python[\d.]*|py)(?:\.exe)?$/.test(token);
}

function pytestToken(token: string): boolean {
  return /^(?:pytest|py\.test)(?:[-_]\d[\w.]*)?(?:\.(?:cmd|exe|js|mjs|cjs|ps1))?$/.test(token);
}

// First positional argument to node, or null when node only runs inline code / no script.
function nodeScriptToken(tokens: string[], nodeIdx: number, rawTokens: string[]): string | null {
  for (let i = nodeIdx + 1; i < tokens.length; i++) {
    const token = tokens[i] ?? '';
    const raw = rawTokens[i] ?? token;
    if (token === '--') return tokens[i + 1] ?? null;
    if (
      token === '-e' || token === '--eval' || token === '-p' || token === '--print'
      || raw === '-c' || token === '--check' || token === '-i' || token === '--interactive'
      || token === '-v' || token === '--version' || token === '-h' || token === '--help'
    ) return null;
    if (token.startsWith('-')) {
      if (token.includes('=')) continue;
      if (NODE_VALUE_FLAGS.has(token) || raw === '-C') i++;
      continue;
    }
    return token;
  }
  return null;
}

function runnerFromPython(moduleToken: string): RunnerId | null {
  return pytestToken(moduleToken) ? 'pytest' : null;
}

export function runnerFromCommand(cmd: string): RunnerId | null {
  // Ignore env-assignment tokens (FOO=bar) so path-valued env vars don't get
  // misidentified as runner executables (e.g. PATH=/usr/bin/node --test).
  // Keep original case alongside lowercased tokens so short flags such as
  // node's value-taking `-C` (--conditions) stay distinct from boolean `-c`.
  const rawTokens = splitCommand(cmd).filter((t) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t));
  const tokens = rawTokens.map((t) => t.toLowerCase());
  const isRunnerCommand = (token: string) =>
    isNodeToken(token) || pythonToken(token) || pytestToken(token) || jsRunnerToken(token) !== null;

  // Resolve wrappers (env, npx, pnpm exec, yarn, uv run, ...) to the actual
  // command token; never scan later arguments for runner names.
  let idx = 0;
  while (idx < tokens.length) {
    const token = baseToken(tokens[idx] ?? '');
    if (token === 'env' || token === 'cross-env') {
      idx = skipCommandOptions(tokens, idx + 1, ENV_VALUE_FLAGS);
      continue;
    }
    if (token === 'npx' || token === 'pnpx' || token === 'bunx') {
      idx = skipCommandOptions(tokens, idx + 1, EXEC_VALUE_FLAGS);
      continue;
    }
    if (token === 'pnpm' || token === 'yarn' || token === 'bun') {
      idx = skipCommandOptions(tokens, idx + 1, PACKAGE_VALUE_FLAGS);
      const sub = baseToken(tokens[idx] ?? '');
      if (sub === 'exec' || sub === 'dlx' || (token === 'bun' && sub === 'x')) {
        idx = skipCommandOptions(tokens, idx + 1, token === 'bun' ? EXEC_VALUE_FLAGS : PACKAGE_VALUE_FLAGS);
        continue;
      }
      if (!isRunnerCommand(sub)) return null;
      continue;
    }
    if (token === 'conda') {
      idx = skipCommandOptions(tokens, idx + 1, CONDA_VALUE_FLAGS);
      if (baseToken(tokens[idx] ?? '') !== 'run') return null;
      idx = skipCommandOptions(tokens, idx + 1, CONDA_VALUE_FLAGS);
      continue;
    }
    if (RUN_WRAPPERS.has(token)) {
      idx = skipCommandOptions(tokens, idx + 1, RUN_VALUE_FLAGS);
      if (baseToken(tokens[idx] ?? '') !== 'run') return null;
      idx = skipCommandOptions(tokens, idx + 1, RUN_VALUE_FLAGS);
      continue;
    }
    break;
  }
  if (idx >= tokens.length) return null;

  const command = baseToken(tokens[idx] ?? '');
  if (isNodeToken(command)) {
    const testIdx = tokens.findIndex((t, i) => i > idx && (t === '--test' || t.startsWith('--test=')));
    if (testIdx > idx) {
      let isScriptMode = false;
      for (let i = idx + 1; i < testIdx; i++) {
        const t = tokens[i] ?? '';
        if (t === '') continue;
        if (t === '--') { isScriptMode = true; break; } // option terminator: following tokens are script args
        if (t === '-e' || t === '--eval' || t === '-p' || t === '--print' || t.startsWith('--eval=') || t.startsWith('--print=')) { isScriptMode = true; break; }
        if (t.startsWith('-')) {
          const eq = t.indexOf('=');
          const flag = eq >= 0 ? t.slice(0, eq) : t;
          if (eq < 0 && (NODE_VALUE_FLAGS.has(flag) || rawTokens[i] === '-C')) i++; // skip option value
          continue;
        }
        // positional arg before --test: script path or other program arg => not test-runner invocation
        isScriptMode = true;
        break;
      }
      if (!isScriptMode) return 'node-test';
    }
    const script = nodeScriptToken(tokens, idx, rawTokens);
    if (script) {
      const runner = jsRunnerToken(baseToken(script));
      if (runner) return runner;
    }
    return null;
  }
  const js = jsRunnerToken(command);
  if (js) return js;
  if (pytestToken(command)) return 'pytest';
  if (pythonToken(command)) {
    for (let i = idx + 1; i < tokens.length; i++) {
      const t = tokens[i] ?? '';
      if (t === '--' || t === '-c' || t === '-') return null;
      if (t === '-m') return runnerFromPython(baseToken(tokens[i + 1] ?? ''));
      if (t.startsWith('-')) {
        if (!t.includes('=') && PYTHON_VALUE_FLAGS.has(t)) {
          // `-x` collides with value flag `-X` after lowercasing. Python's
          // boolean `-x` is never followed by a dash-prefixed option value.
          const next = tokens[i + 1] ?? '';
          if (t !== '-x' || (next !== '' && !next.startsWith('-'))) i++;
        }
        continue;
      }
      return null; // script path before -m
    }
  }
  return null;
}

export interface DetectedRun {
  runner: RunnerId;
  command: string;
  /** Package directory (repo-relative) the runner must execute in; omitted for the repo root. */
  cwd?: string;
  testFiles: string[];
}

interface PackageJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

async function readPackageJson(dir: string): Promise<PackageJson | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    return parsed !== null && typeof parsed === 'object' ? (parsed as PackageJson) : null;
  } catch {
    return null;
  }
}

function runnerFromPackage(pkg: PackageJson): RunnerId | null {
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  if ('vitest' in deps) return 'vitest';
  if ('jest' in deps) return 'jest';
  if ('mocha' in deps) return 'mocha';
  return null;
}

function parentDir(dir: string): string | null {
  if (dir === '') return null;
  const parent = dirname(dir);
  return parent === '.' || parent === '' || parent === '/' ? '' : parent.replace(/\\/g, '/');
}

function packagePrefix(repoDir: string, runDir: string): string {
  for (let dir: string | null = runDir; dir !== null; dir = parentDir(dir)) {
    const base = join(repoDir, dir);
    if (existsSync(join(base, 'pnpm-lock.yaml'))) return 'pnpm exec';
    if (existsSync(join(base, 'yarn.lock'))) return 'yarn';
    if (existsSync(join(base, 'bun.lock')) || existsSync(join(base, 'bun.lockb'))) return 'bunx';
  }
  return 'npx';
}

function commandFor(runner: RunnerId, prefix: string): string {
  if (runner === 'vitest') return `${prefix} vitest run`;
  if (runner === 'mocha') return `${prefix} mocha`;
  return `${prefix} jest`;
}

// Use a repository virtualenv when present so projects that install pytest only
// into `.venv`/`venv` do not fall back to a system Python without pytest.
// Prefer repo-root venv (existing behavior), then fall back to a venv found by
// walking up from each test file's directory (monorepo package-local venv).
function pythonCommand(repoDir: string, testFiles: string[] = []): string {
  const candidates = ['.venv/bin/python', '.venv/Scripts/python.exe', 'venv/bin/python', 'venv/Scripts/python.exe'];
  for (const candidate of candidates) {
    if (existsSync(join(repoDir, candidate))) return candidate;
  }
  const found = new Set<string>();
  for (const file of testFiles) {
    const normalized = file.replace(/\\/g, '/');
    let dir = dirname(normalized);
    if (dir === '.' || dir === '/') dir = '';
    let hit: string | null = null;
    for (let cur: string | null = dir; cur !== null; cur = parentDir(cur)) {
      for (const candidate of candidates) {
        const rel = cur === '' ? candidate : `${cur}/${candidate}`;
        if (existsSync(join(repoDir, rel))) { hit = rel; break; }
      }
      if (hit) break;
      if (cur === '') break;
    }
    if (!hit) return 'python3';
    found.add(hit);
  }
  if (found.size === 1) return [...found][0]!;
  return 'python3';
}

// Nearest directory (repo-relative) that owns the test file's package.json.
async function packageDirFor(repoDir: string, testFile: string): Promise<string | null> {
  const normalized = testFile.replace(/\\/g, '/');
  let dir = dirname(normalized);
  if (dir === '.' || dir === '/') dir = '';
  while (dir !== '' && dir !== '.') {
    if (await readPackageJson(join(repoDir, dir))) return dir;
    const parent = parentDir(dir);
    if (parent === null) break;
    dir = parent;
  }
  return (await readPackageJson(repoDir)) ? '' : null;
}

// Directory whose package.json declares the runner, walking up from the test's package.
async function runnerDirFor(repoDir: string, startDir: string): Promise<{ runner: RunnerId; dir: string } | null> {
  for (let dir: string | null = startDir; dir !== null; dir = parentDir(dir)) {
    const pkg = await readPackageJson(join(repoDir, dir));
    if (!pkg) continue;
    const runner = runnerFromPackage(pkg);
    if (runner) return { runner, dir };
  }
  return null;
}

export async function detectRunnerPlan(repoDir: string, testFiles: string[]): Promise<DetectedRun[] | null> {
  if (testFiles.length === 0) return [];
  const py = testFiles.filter((p) => p.toLowerCase().endsWith('.py'));
  if (py.length === testFiles.length) {
    return [{ runner: 'pytest', command: `${pythonCommand(repoDir, py)} -m pytest`, testFiles }];
  }
  if (py.length > 0) return null;

  const groups = new Map<string, { runner: RunnerId; runDir: string; testFiles: string[] }>();
  for (const file of testFiles) {
    const pkgDir = await packageDirFor(repoDir, file);
    if (pkgDir === null) return null;
    const found = await runnerDirFor(repoDir, pkgDir);
    if (!found) return null;
    const key = `${found.runner}\0${found.dir}`;
    let group = groups.get(key);
    if (!group) {
      group = { runner: found.runner, runDir: found.dir, testFiles: [] };
      groups.set(key, group);
    }
    group.testFiles.push(file);
  }
  const runs: DetectedRun[] = [];
  for (const g of groups.values()) {
    const command = commandFor(g.runner, packagePrefix(repoDir, g.runDir));
    const run: DetectedRun = { runner: g.runner, command, testFiles: g.testFiles };
    if (g.runDir !== '') run.cwd = g.runDir;
    runs.push(run);
  }
  return runs;
}

export async function detectRunner(
  repoDir: string,
  testFiles: string[],
): Promise<{ runner: RunnerId; command: string; cwd?: string } | null> {
  const plan = await detectRunnerPlan(repoDir, testFiles);
  if (!plan || plan.length !== 1) return null;
  const { runner, command, cwd } = plan[0];
  return cwd === undefined ? { runner, command } : { runner, command, cwd };
}
