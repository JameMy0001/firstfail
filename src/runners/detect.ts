import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { RunnerId } from '../types.js';

export function splitCommand(cmd: string): string[] {
  const args: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let has = false;
  for (const ch of cmd) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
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

export function runnerFromCommand(cmd: string): RunnerId | null {
  const lower = cmd.toLowerCase();
  const rawTokens = splitCommand(lower);
  // Ignore env-assignment tokens (FOO=bar) so path-valued env vars don't get
  // misidentified as runner executables (e.g. PATH=/usr/bin/node --test).
  const tokens = rawTokens
    .filter((t) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t))
    .map((t) => t.replace(/\\/g, '/').split('/').pop() ?? t);
  const nodeIdx = tokens.findIndex((t) => /^(?:node|nodejs)(?:[-_]?\d[\w.]*)?(?:\.(?:exe|cmd|ps1|js|mjs|cjs))?$/.test(t));
  if (nodeIdx >= 0) {
    const testIdx = tokens.findIndex((t, i) => i > nodeIdx && (t === '--test' || t.startsWith('--test=')));
    if (testIdx > nodeIdx) {
      const valueFlags = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '-c', '--conditions', '--input-type', '--es-module-specifier-resolution', '--experimental-specifier-resolution', '--experimental-default-type', '--test-reporter', '--test-reporter-destination', '--test-name-pattern', '--test-skip-pattern', '--test-shard', '--test-global-setup', '--test-concurrency', '--test-timeout', '--test-coverage-exclude', '--test-coverage-include', '--test-coverage-branches', '--test-coverage-functions', '--test-coverage-lines', '--watch-path', '--cpu-prof-name', '--cpu-prof-dir', '--heap-prof-name', '--heap-prof-dir', '--report-filename', '--disable-warning', '--disable-warnings', '--redirect-warnings', '--diagnostic-dir', '--env-file', '--env-file-if-exists']);
      let isScriptMode = false;
      for (let i = nodeIdx + 1; i < testIdx; i++) {
        const t = tokens[i] ?? '';
        if (t === '') continue;
        if (t === '--') { isScriptMode = true; break; } // option terminator: following tokens are script args
        if (t === '-e' || t === '--eval' || t === '-p' || t === '--print' || t.startsWith('--eval=') || t.startsWith('--print=')) { isScriptMode = true; break; }
        if (t.startsWith('-')) {
          const eq = t.indexOf('=');
          const flag = eq >= 0 ? t.slice(0, eq) : t;
          if (eq < 0 && valueFlags.has(flag)) i++; // skip option value
          continue;
        }
        // positional arg before --test: script path or other program arg => not test-runner invocation
        isScriptMode = true;
        break;
      }
      if (!isScriptMode) return 'node-test';
    }
  }
  const has = (name: string) => tokens.some((t) =>
    t === name
    || t.startsWith(name + '@')
    || t === `${name}.cmd`
    || t === `${name}.exe`
    || t === `${name}.js`
    || t === `${name}.mjs`
    || t === `${name}.cjs`
    || t === `${name}.ps1`,
  );
  if (has('vitest')) return 'vitest';
  if (has('jest')) return 'jest';
  if (has('mocha')) return 'mocha';
  const base = (t: string) => t.replace(/\\/g, '/').split('/').pop() ?? t;
  if (tokens.some((t) => /^(?:pytest|py\.test)(?:[-_]\d[\w.]*)?(?:\.(?:cmd|exe|js|mjs|cjs|ps1))?$/.test(base(t)))) return 'pytest';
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
    return [{ runner: 'pytest', command: 'python3 -m pytest', testFiles }];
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
