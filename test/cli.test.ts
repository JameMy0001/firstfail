import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { createRepo, commitFiles, cleanupTempRepos } from './helpers/gitRepo.js';

const projectRoot = resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8')) as { version: string };
const vitestCmd = `node ${join(projectRoot, 'node_modules/vitest/vitest.mjs')} run`;
let outDir: string;
let cli: string;

beforeAll(async () => {
  outDir = mkdtempSync(join(tmpdir(), 'firstfail-cli-'));
  cli = join(outDir, 'cli.js');
  await build({
    entryPoints: [join(projectRoot, 'src/cli.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    banner: { js: '#!/usr/bin/env node' },
    outfile: cli,
    define: { __FIRSTFAIL_VERSION__: JSON.stringify(pkg.version) },
    logLevel: 'silent',
  });
});

afterAll(() => {
  cleanupTempRepos();
  rmSync(outDir, { recursive: true, force: true });
});

function run(cwd: string, args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
}

describe('CLI', () => {
  it('prints help and version with exit 0, and usage with exit 2 when no command is given', () => {
    const help = run(projectRoot, ['--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('Usage: firstfail check');
    expect(help.stdout).toContain('github-actions');
    expect(help.stdout).toContain('--format takes precedence over --json');
    const version = run(projectRoot, ['--version']);
    expect(version.status).toBe(0);
    expect(version.stdout.trim()).toBe(pkg.version);
    const none = run(projectRoot, []);
    expect(none.status).toBe(2);
    expect(none.stderr).toContain('Usage: firstfail check');
  });

  it('writes JSON to stdout and the human report to stderr in --json mode', () => {
    const dir = createRepo({ 'src/cart.js': 'export const x = 1;\n' });
    commitFiles(dir, { 'src/cart.js': 'export const x = 2;\n' });
    const res = run(dir, ['check', '--base', 'main~1', '--json', '--test-cmd', vitestCmd]);
    expect(res.status).toBe(1);
    expect(JSON.parse(res.stdout)).toMatchObject({ verdict: 'NO_TESTS', exitCode: 1 });
    expect(res.stderr).toContain('firstfail: NO_TESTS (exit 1)');
  });

  it('emits a JSON error object for argument errors when --json is passed', () => {
    const res = run(projectRoot, ['check', '--nope', '--json']);
    expect(res.status).toBe(2);
    expect(JSON.parse(res.stdout)).toMatchObject({ verdict: 'ERROR', exitCode: 2 });
  });

  it('emits a JSON error object for parse errors when --format json is passed', () => {
    const res = run(projectRoot, ['check', '--format', 'json', '--nope']);
    expect(res.status).toBe(2);
    expect(JSON.parse(res.stdout)).toMatchObject({ verdict: 'ERROR', exitCode: 2, schemaVersion: 1 });
  });

  it('omits usage text on stderr for JSON parse errors', () => {
    const res = run(projectRoot, ['check', '--format', 'json', '--nope']);
    expect(res.status).toBe(2);
    expect(res.stderr).not.toContain('Usage:');
    expect(res.stderr.trim()).toBe('');
    expect(JSON.parse(res.stdout)).toMatchObject({ verdict: 'ERROR', exitCode: 2, schemaVersion: 1 });
  });

  it('uses last --format value when deciding JSON mode for parse errors', () => {
    const jsonLast = run(projectRoot, ['check', '--format', 'text', '--format', 'json', '--nope']);
    expect(jsonLast.status).toBe(2);
    expect(jsonLast.stderr.trim()).toBe('');
    expect(JSON.parse(jsonLast.stdout)).toMatchObject({ verdict: 'ERROR', exitCode: 2 });

    const textLast = run(projectRoot, ['check', '--format', 'json', '--format', 'text', '--nope']);
    expect(textLast.status).toBe(2);
    expect(textLast.stderr).toContain('Usage:');
    expect(textLast.stdout.trim()).toBe('');
  });

  it('uses wantsJson in crash handler so --format json emits JSON on unexpected errors', () => {
    const src = readFileSync(join(projectRoot, 'src', 'cli.ts'), 'utf8');
    const catchBlock = src.slice(src.indexOf('main().catch'));
    expect(catchBlock).toContain('wantsJson(process.argv)');
    expect(catchBlock).not.toContain("process.argv.includes('--json')");
  });

  it('does not treat --json after -- as a format flag for parse errors', () => {
    const res = run(projectRoot, ['check', '--bad', '--', '--json']);
    expect(res.status).toBe(2);
    expect(res.stdout.trim()).toBe('');
    expect(res.stderr).toContain("Unknown option '--bad'");
    expect(res.stderr).toContain('Usage:');
  });

  it('reports unsupported --test-cmd clearly', () => {
    const dir = createRepo({
      'test/math.test.js': "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\n",
    });
    commitFiles(dir, {
      'test/math.test.js': "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\nit('adds more', () => { expect(2 + 2).toBe(4); });\n",
    });
    const res = run(dir, ['check', '--base', 'main~1', '--test-cmd', 'ava', '--json']);
    expect(res.status).toBe(2);
    expect(JSON.parse(res.stdout)).toMatchObject({
      verdict: 'ERROR',
      exitCode: 2,
      reason: 'unsupported test command "ava" (supported: vitest, jest, mocha, pytest, or node --test)',
    });
  });

  it('reports wrapper --test-cmd clearly', () => {
    const dir = createRepo({
      'test/math.test.js': "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\n",
    });
    commitFiles(dir, {
      'test/math.test.js': "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\nit('adds more', () => { expect(2 + 2).toBe(4); });\n",
    });
    const res = run(dir, ['check', '--base', 'main~1', '--test-cmd', 'npm test', '--json']);
    expect(res.status).toBe(2);
    expect(JSON.parse(res.stdout)).toMatchObject({
      verdict: 'ERROR',
      exitCode: 2,
      reason: 'unsupported test command "npm test" (pass the runner itself, e.g. vitest, jest, mocha, pytest, or node --test; wrapper scripts like npm test are not supported)',
    });
  });

  it('explains node script commands that include --test', () => {
    const dir = createRepo({
      'test/math.test.js': "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\n",
    });
    commitFiles(dir, {
      'test/math.test.js': "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\nit('adds more', () => { expect(2 + 2).toBe(4); });\n",
    });
    const res = run(dir, ['check', '--base', 'main~1', '--test-cmd', 'node script.js --test', '--json']);
    expect(res.status).toBe(2);
    expect(JSON.parse(res.stdout)).toMatchObject({
      verdict: 'ERROR',
      exitCode: 2,
    });
    expect(JSON.parse(res.stdout).reason).toMatch('pass `node --test ...` directly');
  });

  it('rejects shell-operator --test-cmd clearly', () => {
    const dir = createRepo({
      'test/math.test.js': "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\n",
    });
    commitFiles(dir, {
      'test/math.test.js': "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\nit('adds more', () => { expect(2 + 2).toBe(4); });\n",
    });
    const res = run(dir, ['check', '--base', 'main~1', '--test-cmd', 'node --test && echo hi', '--json']);
    expect(res.status).toBe(2);
    expect(JSON.parse(res.stdout)).toMatchObject({
      verdict: 'ERROR',
      exitCode: 2,
    });
    expect(JSON.parse(res.stdout).reason).toMatch('shell operators');
    expect(JSON.parse(res.stdout).reason).toMatch('single runner command');
  });

  it('rejects redirected --test-cmd clearly', () => {
    const dir = createRepo({
      'test/math.test.js': "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\n",
    });
    commitFiles(dir, {
      'test/math.test.js': "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\nit('adds more', () => { expect(2 + 2).toBe(4); });\n",
    });
    const res = run(dir, ['check', '--base', 'main~1', '--test-cmd', 'node --test > out.txt', '--json']);
    expect(res.status).toBe(2);
    expect(JSON.parse(res.stdout)).toMatchObject({
      verdict: 'ERROR',
      exitCode: 2,
    });
    expect(JSON.parse(res.stdout).reason).toMatch('shell operators');
  });

  it('rejects shell operators without surrounding spaces in --test-cmd', () => {
    const dir = createRepo({
      'test/math.test.js': "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\n",
    });
    commitFiles(dir, {
      'test/math.test.js': "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\nit('adds more', () => { expect(2 + 2).toBe(4); });\n",
    });
    for (const cmd of ['vitest run|cat', 'vitest run>out.txt', 'vitest run; echo hi', 'vitest run 2>/dev/null']) {
      const res = run(dir, ['check', '--base', 'main~1', '--test-cmd', cmd, '--json']);
      expect(res.status, cmd).toBe(2);
      expect(JSON.parse(res.stdout).reason, cmd).toMatch('shell operators');
    }
  });

  it('rejects multiline --test-cmd clearly', () => {
    const dir = createRepo({
      'test/math.test.js': "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\n",
    });
    commitFiles(dir, {
      'test/math.test.js': "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\nit('adds more', () => { expect(2 + 2).toBe(4); });\n",
    });
    const res = run(dir, ['check', '--base', 'main~1', '--test-cmd', 'node --test\nrm -rf /', '--json']);
    expect(res.status).toBe(2);
    expect(JSON.parse(res.stdout)).toMatchObject({
      verdict: 'ERROR',
      exitCode: 2,
    });
    expect(JSON.parse(res.stdout).reason).toMatch(/single line|newline|control character/i);
  });

  it('reports mixed Python/JS changed test files clearly', () => {
    const dir = createRepo({
      'test/math.test.js': "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\n",
      'tests/test_math.py': 'def test_add():\n    assert 1 + 1 == 2\n',
    });
    commitFiles(dir, {
      'test/math.test.js': "import { it, expect } from 'vitest';\nit('adds', () => { expect(1 + 1).toBe(2); });\nit('more', () => { expect(2+2).toBe(4); });\n",
      'tests/test_math.py': 'def test_add():\n    assert 1 + 1 == 2\n\ndef test_more():\n    assert 2 + 2 == 4\n',
    });
    const res = run(dir, ['check', '--base', 'main~1', '--json']);
    expect(res.status).toBe(2);
    expect(JSON.parse(res.stdout)).toMatchObject({
      verdict: 'ERROR',
      exitCode: 2,
      reason: 'mixed Python and JS changed test files are not supported; run them separately',
    });
  });

  it('rejects unexpected positional arguments after check', () => {
    const dir = createRepo({ 'src/cart.js': 'export const x = 1;\n' });
    commitFiles(dir, { 'src/cart.js': 'export const x = 2;\n' });
    const res = run(dir, ['check', 'test/foo.test.js', '--json']);
    expect(res.status).toBe(2);
    expect(JSON.parse(res.stdout)).toMatchObject({
      verdict: 'ERROR',
      exitCode: 2,
      reason: 'unexpected argument: test/foo.test.js',
    });
  });

  it('rejects an invalid --timeout', () => {
    const bad = run(projectRoot, ['check', '--timeout', 'nope', '--json']);
    expect(bad.status).toBe(2);
    expect(JSON.parse(bad.stdout)).toMatchObject({ verdict: 'ERROR', exitCode: 2, reason: '--timeout must be a positive integer number of milliseconds' });
    const zero = run(projectRoot, ['check', '--timeout', '0', '--json']);
    expect(zero.status).toBe(2);
    expect(JSON.parse(zero.stdout)).toMatchObject({ verdict: 'ERROR', exitCode: 2, reason: '--timeout must be a positive integer number of milliseconds' });
    const fractional = run(projectRoot, ['check', '--timeout', '1.5', '--json']);
    expect(fractional.status).toBe(2);
    expect(JSON.parse(fractional.stdout)).toMatchObject({ verdict: 'ERROR', exitCode: 2, reason: '--timeout must be a positive integer number of milliseconds' });
  });

  it('includes schemaVersion in JSON error output', () => {
    const bad = run(projectRoot, ['check', '--timeout', 'nope', '--json']);
    expect(bad.status).toBe(2);
    const payload = JSON.parse(bad.stdout);
    expect(payload.verdict).toBe('ERROR');
    expect(payload.exitCode).toBe(2);
    expect(payload.schemaVersion).toBe(1);
    expect(typeof payload.version).toBe('string');
  });

  it('accepts --format case-insensitively', () => {
    const dir = createRepo({ 'src/cart.js': 'export const x = 1;\n' });
    commitFiles(dir, { 'src/cart.js': 'export const x = 2;\n' });
    const res = run(dir, ['check', '--base', 'main~1', '--format', 'JSON', '--if-no-tests', 'pass']);
    expect(res.status).toBe(0);
    expect(JSON.parse(res.stdout)).toMatchObject({ verdict: 'NO_TESTS', exitCode: 0 });
  });

  it('accepts --if-no-tests case-insensitively', () => {
    const dir = createRepo({ 'src/cart.js': 'export const x = 1;\n' });
    commitFiles(dir, { 'src/cart.js': 'export const x = 2;\n' });
    const res = run(dir, ['check', '--base', 'main~1', '--json', '--if-no-tests', 'PASS']);
    expect(res.status).toBe(0);
    expect(JSON.parse(res.stdout)).toMatchObject({ verdict: 'NO_TESTS', exitCode: 0 });
  });

  it('accepts --format and --if-no-tests values with surrounding whitespace', () => {
    const dir = createRepo({ 'src/cart.js': 'export const x = 1;\n' });
    commitFiles(dir, { 'src/cart.js': 'export const x = 2;\n' });
    const res = run(dir, ['check', '--base', 'main~1', '--json', '--format', ' JSON ', '--if-no-tests', ' PASS ']);
    expect(res.status).toBe(0);
    expect(JSON.parse(res.stdout)).toMatchObject({ verdict: 'NO_TESTS', exitCode: 0 });
  });

  it('trims --base and --head values', () => {
    const dir = createRepo({ 'src/cart.js': 'export const x = 1;\n' });
    commitFiles(dir, { 'src/cart.js': 'export const x = 2;\n' });
    const res = run(dir, ['check', '--base', ' main~1 ', '--head', ' HEAD ', '--json', '--if-no-tests', 'pass']);
    expect(res.status).toBe(0);
    expect(JSON.parse(res.stdout)).toMatchObject({ verdict: 'NO_TESTS', exitCode: 0 });
  });

  it('includes changedCaseCount in JSON output', () => {
    const dir = createRepo({ 'src/cart.js': 'export const x = 1;\n' });
    commitFiles(dir, { 'src/cart.js': 'export const x = 2;\n' });
    const res = run(dir, ['check', '--base', 'main~1', '--json', '--if-no-tests', 'pass']);
    expect(res.status).toBe(0);
    expect(JSON.parse(res.stdout)).toMatchObject({ verdict: 'NO_TESTS', exitCode: 0, changedCaseCount: 0 });
  });

  it('runs a check end to end, including KEY=VALUE prefixes in --test-cmd', () => {
    const dir = createRepo({
      'package.json': JSON.stringify({ type: 'module' }),
      '.gitignore': 'node_modules\n',
      'src/cart.js': 'export function total(qty) { return qty * 100; }\n',
    });
    symlinkSync(join(projectRoot, 'node_modules'), join(dir, 'node_modules'), 'dir');
    commitFiles(dir, {
      'src/cart.js': 'export function total(qty) { return qty >= 2 ? qty * 90 : qty * 100; }\n',
      'test/cart.test.js': "import { it, expect } from 'vitest';\nimport { total } from '../src/cart.js';\nit('discounts', () => { expect(total(2)).toBe(180); });\n",
    });
    const res = run(dir, ['check', '--base', 'main~1', '--test-cmd', `FIRSTFAIL_ENV_PROBE=1 ${vitestCmd}`]);
    expect(res.stdout).toContain('firstfail: PROVEN (exit 0)');
    expect(res.status).toBe(0);
  }, 90000);
});
