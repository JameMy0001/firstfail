import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { rmSync, symlinkSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createRepo, commitFiles, cleanupTempRepos, gitOut } from './helpers/gitRepo.js';
import { runCheck } from '../src/check.js';

const projectRoot = resolve(import.meta.dirname, '..');
const testCmd = `node ${join(projectRoot, 'node_modules/vitest/vitest.mjs')} run`;
const jestCmd = `node ${join(projectRoot, 'node_modules/jest/bin/jest.js')}`;
const hasPytest = spawnSync('python3', ['-m', 'pytest', '--version']).status === 0;
const baseCart = 'export function total(qty) { return qty * 100; }\n';
const fixedCart = 'export function total(qty) { return qty >= 2 ? qty * 90 : qty * 100; }\n';
const provenTest = "import { describe, it, expect } from 'vitest';\nimport { total } from '../src/cart.js';\ndescribe('cart', () => {\n  it('discounts two or more', () => {\n    expect(total(2)).toBe(180);\n  });\n});\n";

afterAll(() => cleanupTempRepos());

function fixture(
  initial: Record<string, string>,
  change: Record<string, string>,
  pkg: Record<string, unknown> = { type: 'module' },
): string {
  const dir = createRepo({ 'package.json': JSON.stringify(pkg), '.gitignore': 'node_modules\n__pycache__\n.pytest_cache\n', ...initial });
  symlinkSync(join(projectRoot, 'node_modules'), join(dir, 'node_modules'), 'dir');
  commitFiles(dir, change, 'change');
  return dir;
}
const opts = (cwd: string) => ({ cwd, base: 'main~1', head: 'HEAD', testCmd, timeoutMs: 60000 });

describe('runCheck integration (vitest)', () => {
  it('trims base and head option values', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': provenTest });
    const res = await runCheck({ ...opts(dir), base: ' main~1 ', head: ' HEAD ' });
    expect(res.verdict).toBe('PROVEN');
    expect(res.exitCode).toBe(0);
  }, 90000);

  it('trims cwd option value', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': provenTest });
    const res = await runCheck({ ...opts(dir), cwd: `  ${dir}  ` });
    expect(res.verdict).toBe('PROVEN');
    expect(res.exitCode).toBe(0);
  }, 90000);

  it('uses the current directory for a whitespace-only cwd option', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': provenTest });
    const prev = process.cwd();
    process.chdir(dir);
    try {
      const res = await runCheck({ ...opts(dir), cwd: '   ' });
      expect(res.verdict).toBe('PROVEN');
      expect(res.exitCode).toBe(0);
    } finally {
      process.chdir(prev);
    }
  }, 90000);

  it('accepts a relative cwd option value', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': provenTest });
    const res = await runCheck({ ...opts(dir), cwd: relative(process.cwd(), dir) });
    expect(res.verdict).toBe('PROVEN');
    expect(res.exitCode).toBe(0);
  }, 90000);

  it('rejects invalid timeoutMs in API', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': provenTest });
    for (const timeoutMs of [Number.NaN, 0, -1, 1.5]) {
      const res = await runCheck({ ...opts(dir), timeoutMs });
      expect(res.verdict).toBe('ERROR');
      expect(res.exitCode).toBe(2);
      expect(res.reason).toContain('--timeout');
      expect(res.reason).toContain('positive integer');
    }
  }, 90000);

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

  it('PARTIAL when one changed test is proven and another is vacuous', async () => {
    const test = "import { it, expect } from 'vitest';\nimport { total } from '../src/cart.js';\nit('discounts two or more', () => { expect(total(2)).toBe(180); });\nit('no discount for one', () => { expect(total(1)).toBe(100); });\n";
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': test });
    const res = await runCheck(opts(dir));
    expect(res.verdict).toBe('PARTIAL');
    expect(res.exitCode).toBe(1);
    expect(res.cases.map((c) => [c.name, c.status])).toEqual([['discounts two or more', 'PROVEN'], ['no discount for one', 'VACUOUS']]);
  }, 90000);

  it('DEPENDS_ON_CHANGE for a missing module on base, PROVEN with allowImport', async () => {
    const test = "import { it, expect } from 'vitest';\nimport { discount } from '../src/discount.js';\nit('discounts', () => { expect(discount(2)).toBe(180); });\n";
    const newDiscount = 'export function discount(qty) { return qty * 90; }\n';
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/discount.js': newDiscount, 'test/cart.test.js': test });
    const strict = await runCheck(opts(dir));
    expect(strict.verdict).toBe('DEPENDS_ON_CHANGE');
    expect(strict.exitCode).toBe(1);
    const relaxed = await runCheck({ ...opts(dir), allowImport: true });
    expect(relaxed.verdict).toBe('PROVEN');
    expect(relaxed.exitCode).toBe(0);
    expect(relaxed.cases[0].status).toBe('PROVEN');
  }, 120000);

  it('DEPENDS_ON_CHANGE, not PROVEN, when a beforeEach hook fails on base', async () => {
    const test = "import { it, expect, beforeEach } from 'vitest';\nimport { total } from '../src/cart.js';\nbeforeEach(() => { expect(total(2)).toBe(180); });\nit('discounts two or more', () => { expect(total(2)).toBe(180); });\n";
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': test });
    const strict = await runCheck(opts(dir));
    expect(strict.verdict).toBe('DEPENDS_ON_CHANGE');
    expect(strict.cases[0]).toMatchObject({ base: 'LOAD_ERROR', head: 'PASS', status: 'DEPENDS_ON_CHANGE' });
    expect((await runCheck({ ...opts(dir), allowImport: true })).verdict).toBe('PROVEN');
  }, 120000);

  it('BROKEN when a hook inside the changed test fails on head', async () => {
    const test = "import { it, expect, beforeEach } from 'vitest';\nimport { total } from '../src/cart.js';\nbeforeEach(() => { expect(total(2)).toBe(200); });\nit('discounts two or more', () => { expect(total(2)).toBe(200); });\n";
    const next = "import { it, expect, beforeEach } from 'vitest';\nimport { total } from '../src/cart.js';\nbeforeEach(() => { expect(total(2)).toBe(999); });\nit('discounts two or more', () => { expect(total(2)).toBe(180); });\n";
    const dir = fixture({ 'src/cart.js': baseCart, 'test/cart.test.js': test }, { 'src/cart.js': fixedCart, 'test/cart.test.js': next });
    const res = await runCheck(opts(dir));
    expect(res.verdict).toBe('BROKEN');
    expect(res.exitCode).toBe(1);
    expect(res.cases[0]).toMatchObject({ base: 'LOAD_ERROR', head: 'LOAD_ERROR', status: 'BROKEN' });
  }, 90000);

  it('BROKEN when the changed test fails on head', async () => {
    const bad = "import { it, expect } from 'vitest';\nimport { total } from '../src/cart.js';\nit('wrong', () => { expect(total(2)).toBe(999); });\n";
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': bad });
    const res = await runCheck(opts(dir));
    expect(res.verdict).toBe('BROKEN');
    expect(res.exitCode).toBe(1);
    expect(res.cases[0]).toMatchObject({ base: 'RED', head: 'RED', status: 'BROKEN' });
  }, 90000);

  it('ERROR instead of false PROVEN when duplicate test names hide a failing changed test', async () => {
    const buggy = 'export function total(qty) { return qty * 100 + 1; }\n';
    const old = "import { it, expect } from 'vitest';\nimport { total } from '../src/cart.js';\nit('same', () => { expect(total(2)).toBe(180); });\nit('same', () => { expect(total(1)).toBe(98); });\n";
    const next = "import { it, expect } from 'vitest';\nimport { total } from '../src/cart.js';\nit('same', () => { expect(total(2)).toBe(180); });\nit('same', () => { expect(total(1)).toBe(99); });\n";
    const dir = fixture({ 'src/cart.js': buggy, 'test/cart.test.js': old }, { 'src/cart.js': fixedCart, 'test/cart.test.js': next });
    const res = await runCheck(opts(dir));
    expect(res.verdict).toBe('ERROR');
    expect(res.exitCode).toBe(2);
    expect(res.reason).toContain('duplicate');
  }, 90000);

  it('NO_TESTS when only source changes or only helpers/fixtures are added, honoring ifNoTests', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'tests/helpers.js': 'export const x = 1;\n' });
    expect((await runCheck(opts(dir))).verdict).toBe('NO_TESTS');
    expect(await runCheck({ ...opts(dir), ifNoTests: 'pass' })).toMatchObject({ verdict: 'NO_TESTS', exitCode: 0 });
  }, 90000);

  it('normalizes ifNoTests case/whitespace in API and rejects invalid values', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'tests/helpers.js': 'export const x = 1;\n' });
    expect(await runCheck({ ...opts(dir), ifNoTests: 'PASS' as any })).toMatchObject({ verdict: 'NO_TESTS', exitCode: 0 });
    expect(await runCheck({ ...opts(dir), ifNoTests: ' pass ' as any })).toMatchObject({ verdict: 'NO_TESTS', exitCode: 0 });
    const bad = await runCheck({ ...opts(dir), ifNoTests: 'maybe' as any });
    expect(bad.verdict).toBe('ERROR');
    expect(bad.exitCode).toBe(2);
    expect(bad.reason).toContain('if-no-tests');
  }, 90000);

  it('ignores a deleted test file when no runnable changed tests remain', async () => {
    const dir = createRepo({
      'package.json': JSON.stringify({ type: 'module' }),
      '.gitignore': 'node_modules\n',
      'src/cart.js': baseCart,
      'test/cart.test.js': provenTest,
    });
    symlinkSync(join(projectRoot, 'node_modules'), join(dir, 'node_modules'), 'dir');
    rmSync(join(dir, 'test/cart.test.js'));
    gitOut(dir, ['add', '-A']);
    gitOut(dir, ['commit', '-m', 'delete test']);
    const res = await runCheck(opts(dir));
    expect(res).toMatchObject({ verdict: 'NO_TESTS', exitCode: 1, reason: 'no test files changed' });
  }, 90000);

  it('includes version in runCheck API results', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'tests/helpers.js': 'export const x = 1;\n' });
    const r = await runCheck({ ...opts(dir), ifNoTests: 'pass' });
    expect(typeof r.version).toBe('string');
    expect((r.version ?? '').length).toBeGreaterThan(0);
  }, 90000);

  it('UNVERIFIED when every changed test is skipped on head', async () => {
    const skipped = "import { it, expect } from 'vitest';\nimport { total } from '../src/cart.js';\nit.skip('discounts', () => { expect(total(2)).toBe(180); });\n";
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': skipped });
    const res = await runCheck(opts(dir));
    expect(res.verdict).toBe('UNVERIFIED');
    expect(res.exitCode).toBe(1);
  }, 90000);

  it('ERROR for bad refs and unsupported commands, and cleans up worktrees', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': provenTest });
    expect(await runCheck({ ...opts(dir), base: 'does-not-exist' })).toMatchObject({ verdict: 'ERROR', exitCode: 2 });
    expect(await runCheck({ ...opts(dir), testCmd: 'npm test' })).toMatchObject({ verdict: 'ERROR', exitCode: 2 });
    expect(gitOut(dir, ['worktree', 'list']).split('\n').filter((l) => l.trim())).toHaveLength(1);
  }, 90000);

  it('rejects --test-cmd with explicit changed test files', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': provenTest });
    const res = await runCheck({ ...opts(dir), testCmd: 'node --test test/cart.test.js' });
    expect(res.verdict).toBe('ERROR');
    expect(res.reason).toContain('do not pass explicit test files');
    expect(gitOut(dir, ['worktree', 'list']).split('\n').filter((l) => l.trim())).toHaveLength(1);
  }, 90000);

  it('rejects --test-cmd with absolute or normalized changed test paths', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': provenTest });
    const abs = join(dir, 'test/cart.test.js');
    for (const cmd of [`node --test ${abs}`, 'node --test test/../test/cart.test.js', 'node --test ./test//cart.test.js']) {
      const res = await runCheck({ ...opts(dir), testCmd: cmd });
      expect(res.verdict, cmd).toBe('ERROR');
      expect(res.reason, cmd).toContain('do not pass explicit test files');
    }
    expect(gitOut(dir, ['worktree', 'list']).split('\n').filter((l) => l.trim())).toHaveLength(1);
  }, 90000);

  it('rejects --test-cmd with a changed pytest node id', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': provenTest });
    const res = await runCheck({ ...opts(dir), testCmd: 'python3 -m pytest test/cart.test.js::cart_discounts' });
    expect(res.verdict).toBe('ERROR');
    expect(res.reason).toContain('do not pass explicit test files');
    expect(gitOut(dir, ['worktree', 'list']).split('\n').filter((l) => l.trim())).toHaveLength(1);
  }, 90000);

  it('rejects --test-cmd with unbalanced quotes', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': provenTest });
    for (const cmd of ['ava "foo', "ava 'foo"]) {
      const res = await runCheck({ ...opts(dir), testCmd: cmd });
      expect(res.verdict).toBe('ERROR');
      expect(res.reason).toContain('unbalanced quote');
    }
    expect(gitOut(dir, ['worktree', 'list']).split('\n').filter((l) => l.trim())).toHaveLength(1);
  }, 90000);

  it('does not treat escaped shell metacharacters as unsupported operators', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': provenTest });
    for (const cmd of ['nope -k "a\\"|b"', 'nope -k a\\|b']) {
      const res = await runCheck({ ...opts(dir), testCmd: cmd });
      expect(res.verdict).toBe('ERROR');
      expect(res.reason).not.toContain('shell operators');
      expect(res.reason).toContain('unsupported test command');
    }
    expect(gitOut(dir, ['worktree', 'list']).split('\n').filter((l) => l.trim())).toHaveLength(1);
  }, 90000);

  it('rejects make/bun/pnpm/yarn wrapper --test-cmd with a runner-specific message', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': provenTest });
    for (const cmd of ['make test', 'bun run test', 'pnpm test', 'yarn test', 'CI=1 npm test', 'FOO=bar make test', 'env CI=1 npm test', 'env npm test', '/usr/bin/env FOO=bar pnpm test', 'env FOO="a b" npm test', "env 'FOO=a b' npm test"]) {
      const res = await runCheck({ ...opts(dir), testCmd: cmd });
      expect(res).toMatchObject({ verdict: 'ERROR', exitCode: 2 });
      expect(res.reason).toContain(`unsupported test command "${cmd}"`);
      expect(res.reason).toContain('pass the runner itself');
      expect(res.reason).toContain('wrapper scripts like npm test are not supported');
    }
    // `bun test` is bun's built-in test runner (not a package-script wrapper) — do not mislabel it.
    const bunTest = await runCheck({ ...opts(dir), testCmd: 'bun test' });
    expect(bunTest).toMatchObject({ verdict: 'ERROR', exitCode: 2 });
    expect(bunTest.reason).toContain('unsupported test command "bun test"');
    expect(bunTest.reason).toContain('not a supported runner');
    expect(bunTest.reason).not.toContain('wrapper scripts like npm test are not supported');
    expect(gitOut(dir, ['worktree', 'list']).split('\n').filter((l) => l.trim())).toHaveLength(1);
  }, 90000);

  it('ERROR with a clear message when no JS runner dependency is declared', async () => {
    const dir = fixture(
      { 'src/cart.js': baseCart },
      { 'src/cart.js': fixedCart, 'test/cart.test.js': provenTest },
      { type: 'module' },
    );
    const res = await runCheck({ cwd: dir, base: 'main~1', head: 'HEAD', timeoutMs: 60000 });
    expect(res.verdict).toBe('ERROR');
    expect(res.exitCode).toBe(2);
    expect(res.reason).toBe('cannot determine a supported JS test runner (vitest, jest, or mocha) from package.json; pass --test-cmd');
  }, 90000);

  it('ERROR when a touched test block cannot be matched to a reported case', async () => {
    const old = "import { it, expect } from 'vitest';\nimport { total } from '../src/cart.js';\nit('existing', () => { expect(total(1)).toBe(100); });\n";
    const each = old + "it.each([1])('single %i', (n) => {\n  expect(total(n)).toBe(n * 100);\n});\n";
    const dir = fixture({ 'src/cart.js': baseCart, 'test/cart.test.js': old }, { 'src/cart.js': fixedCart, 'test/cart.test.js': each });
    const res = await runCheck(opts(dir));
    expect(res.verdict).toBe('ERROR');
    expect(res.reason).toContain('dynamic test declaration');
  }, 90000);

  it('treats whitespace-only testCmd as unset and falls back to runner detection', async () => {
    const dir = fixture(
      { 'src/cart.js': baseCart },
      { 'src/cart.js': fixedCart, 'test/cart.test.js': provenTest },
      { type: 'module', devDependencies: { vitest: '^5.0.0' } },
    );
    const res = await runCheck({ cwd: dir, base: 'main~1', head: 'HEAD', testCmd: '   ', timeoutMs: 60000, ifNoTests: 'fail' });
    expect(res.verdict).toBe('PROVEN');
    expect(res.exitCode).toBe(0);
  }, 90000);
});

describe('runCheck integration (jest)', () => {
  const baseCjs = 'exports.total = function total(qty) { return qty * 100; };\n';
  const fixedCjs = 'exports.total = function total(qty) { return qty >= 2 ? qty * 90 : qty * 100; };\n';
  const jestProven = "const { total } = require('../src/cart.js');\ndescribe('cart', () => {\n  it('discounts two or more', () => {\n    expect(total(2)).toBe(180);\n  });\n});\n";
  const jopts = (cwd: string) => ({ cwd, base: 'main~1', head: 'HEAD', testCmd: jestCmd, timeoutMs: 60000, ifNoTests: 'pass' as const });

  it('PROVEN for a real Jest run', async () => {
    const dir = fixture({ 'src/cart.js': baseCjs }, { 'src/cart.js': fixedCjs, 'test/cart.test.js': jestProven }, { name: 'fixture', private: true });
    const res = await runCheck(jopts(dir));
    expect(res.verdict).toBe('PROVEN');
    expect(res.cases[0]).toMatchObject({ name: 'cart discounts two or more', base: 'RED', head: 'PASS', status: 'PROVEN' });
  }, 90000);

  it('BROKEN with the failing case (not a file error) when the changed Jest test fails on head', async () => {
    const bad = jestProven.replace('toBe(180)', 'toBe(999)');
    const dir = fixture({ 'src/cart.js': baseCjs }, { 'src/cart.js': fixedCjs, 'test/cart.test.js': bad }, { name: 'fixture', private: true });
    const res = await runCheck(jopts(dir));
    expect(res.verdict).toBe('BROKEN');
    expect(res.reason).not.toContain('failed to load');
    expect(res.cases[0]).toMatchObject({ base: 'RED', head: 'RED', status: 'BROKEN' });
  }, 90000);

  it('ignores Jest describe-level beforeAll hook failure as proof', async () => {
    const withHook = "const { total } = require('../src/cart.js');\ndescribe('cart', () => {\n  beforeAll(() => { expect(total(2)).toBe(180); });\n  it('discounts two or more', () => {\n    expect(total(2)).toBe(180);\n  });\n});\n";
    const dir = fixture({ 'src/cart.js': baseCjs }, { 'src/cart.js': fixedCjs, 'test/cart.test.js': withHook }, { name: 'fixture', private: true });
    const res = await runCheck(jopts(dir));
    expect(res.verdict).toBe('DEPENDS_ON_CHANGE');
  }, 90000);
});

describe('runCheck integration (mocha)', () => {
  const mochaPkg = { type: 'module', devDependencies: { mocha: '^12.0.0' } };
  const mochaProven = "import { describe, it } from 'mocha';\nimport assert from 'node:assert/strict';\nimport { total } from '../src/cart.js';\ndescribe('cart', () => {\n  it('discounts two or more', () => {\n    assert.equal(total(2), 180);\n  });\n});\n";
  const mopts = (cwd: string) => ({ cwd, base: 'main~1', head: 'HEAD', timeoutMs: 60000 });

  it('auto-detects mocha and proves a real change', async () => {
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': mochaProven }, mochaPkg);
    const res = await runCheck(mopts(dir));
    expect(res.verdict).toBe('PROVEN');
    expect(res.exitCode).toBe(0);
    expect(res.cases[0]).toMatchObject({ file: 'test/cart.test.js', name: 'cart discounts two or more', base: 'RED', head: 'PASS', status: 'PROVEN' });
  }, 90000);

  it('classifies a mocha beforeEach hook failure on base as LOAD_ERROR', async () => {
    const withHook = "import { describe, it, beforeEach } from 'mocha';\nimport assert from 'node:assert/strict';\nimport { total } from '../src/cart.js';\ndescribe('cart', () => {\n  beforeEach(() => {\n    assert.equal(total(2), 180);\n  });\n  it('discounts two or more', () => {\n    assert.equal(total(2), 180);\n  });\n});\n";
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': withHook }, mochaPkg);
    const strict = await runCheck(mopts(dir));
    expect(strict.verdict).toBe('DEPENDS_ON_CHANGE');
    expect(strict.cases[0]).toMatchObject({ name: 'cart discounts two or more', base: 'LOAD_ERROR', head: 'PASS', status: 'DEPENDS_ON_CHANGE' });
    expect((await runCheck({ ...mopts(dir), allowImport: true })).verdict).toBe('PROVEN');
  }, 120000);
});

describe('runCheck integration (mocha duplicate tests)', () => {
  const mochaPkg = { type: 'module', devDependencies: { mocha: '^12.0.0' } };
  it('ERROR instead of false PROVEN when duplicate mocha titles hide a failing changed test', async () => {
    const dup = "import { describe, it } from 'mocha';\nimport assert from 'node:assert/strict';\nimport { total } from '../src/cart.js';\ndescribe('cart', () => {\n  it('same', () => {\n    assert.equal(total(2), 180);\n  });\n  it('same', () => {\n    assert.equal(total(2), 200);\n  });\n});\n";
    const dir = fixture({ 'src/cart.js': baseCart }, { 'src/cart.js': fixedCart, 'test/cart.test.js': dup }, mochaPkg);
    const res = await runCheck({ cwd: dir, base: 'main~1', head: 'HEAD', timeoutMs: 60000 });
    expect(res.verdict).toBe('ERROR');
    expect(res.exitCode).toBe(2);
    expect(res.reason).toContain('duplicate');
  }, 120000);
});

describe('runCheck integration (monorepo)', () => {
  it('detects and runs a runner declared in a workspace package', async () => {
    const dir = fixture(
      {
        'packages/a/package.json': JSON.stringify({ name: 'a', type: 'module', devDependencies: { vitest: '^5.0.0' } }),
        'packages/a/src/cart.js': baseCart,
      },
      { 'packages/a/src/cart.js': fixedCart, 'packages/a/test/cart.test.js': provenTest },
      { name: 'root', private: true, type: 'module', workspaces: ['packages/*'] },
    );
    const res = await runCheck({ cwd: dir, base: 'main~1', head: 'HEAD', timeoutMs: 60000 });
    expect(res.verdict).toBe('PROVEN');
    expect(res.cases[0]).toMatchObject({ file: 'packages/a/test/cart.test.js', name: 'cart discounts two or more', base: 'RED', head: 'PASS', status: 'PROVEN' });
  }, 120000);

  it('runs each workspace package with its own runner in one check', async () => {
    const mochaTest = "import { describe, it } from 'mocha';\nimport assert from 'node:assert/strict';\nimport { total } from '../src/cart.js';\ndescribe('mocha cart', () => {\n  it('discounts two or more', () => {\n    assert.equal(total(2), 180);\n  });\n});\n";
    const dir = fixture(
      {
        'packages/a/package.json': JSON.stringify({ name: 'a', type: 'module', devDependencies: { vitest: '^5.0.0' } }),
        'packages/b/package.json': JSON.stringify({ name: 'b', type: 'module', devDependencies: { mocha: '^12.0.0' } }),
        'packages/a/src/cart.js': baseCart,
        'packages/b/src/cart.js': baseCart,
      },
      {
        'packages/a/src/cart.js': fixedCart,
        'packages/b/src/cart.js': fixedCart,
        'packages/a/test/cart.test.js': provenTest,
        'packages/b/test/cart.test.js': mochaTest,
      },
      { name: 'root', private: true, type: 'module', workspaces: ['packages/*'] },
    );
    const res = await runCheck({ cwd: dir, base: 'main~1', head: 'HEAD', timeoutMs: 60000 });
    expect(res.verdict).toBe('PROVEN');
    expect(res.cases.map((c) => [c.file, c.name, c.status])).toEqual([
      ['packages/a/test/cart.test.js', 'cart discounts two or more', 'PROVEN'],
      ['packages/b/test/cart.test.js', 'mocha cart discounts two or more', 'PROVEN'],
    ]);
  }, 120000);
});

describe.skipIf(!hasPytest)('runCheck integration (pytest)', () => {
  const pyopts = (cwd: string) => ({ cwd, base: 'main~1', head: 'HEAD', testCmd: 'python3 -m pytest', timeoutMs: 60000 });
  const basePy = 'def total(q):\n    return q * 100\n';
  const fixedPy = 'def total(q):\n    return q * 90 if q >= 2 else q * 100\n';

  it('ignores an untouched failing method in another class with the same name', async () => {
    const old = 'from src.cart import total\n\n\nclass TestA:\n    def test_same(self):\n        assert total(2) == 4\n\n\nclass TestB:\n    def test_same(self):\n        assert 1 == 2\n';
    const next = old.replace('        assert 1 == 2', '        assert 1 == 1');
    const dir = fixture(
      { 'src/__init__.py': '', 'src/cart.py': 'def total(q):\n    return q * 10\n', 'tests/test_cart.py': old },
      { 'src/cart.py': 'def total(q):\n    return q * 2\n', 'tests/test_cart.py': next },
    );
    const res = await runCheck(pyopts(dir));
    expect(res.verdict).toBe('VACUOUS');
    expect(res.cases).toHaveLength(1);
    expect(res.cases[0]).toMatchObject({ file: 'tests/test_cart.py', name: 'TestB::test_same', base: 'PASS', head: 'PASS', status: 'VACUOUS' });
  }, 90000);

  it('matches parametrized cases by prefix and reports PROVEN', async () => {
    const old = 'from src.cart import total\nimport pytest\n\n@pytest.mark.parametrize(\n    "q",\n    [2, 3],\n)\ndef test_bulk(q):\n    assert total(q) == q * 90\n';
    const next = old.replace('    [2, 3],', '    [2, 3, 4],');
    const dir = fixture(
      { 'src/__init__.py': '', 'src/cart.py': basePy, 'tests/test_cart.py': old },
      { 'src/cart.py': fixedPy, 'tests/test_cart.py': next },
    );
    const res = await runCheck(pyopts(dir));
    expect(res.verdict).toBe('PROVEN');
    expect(res.cases.map((c) => c.name)).toEqual(['test_bulk[2]', 'test_bulk[3]', 'test_bulk[4]']);
  }, 90000);

  it('treats a conftest import failure on base as DEPENDS_ON_CHANGE', async () => {
    const old = 'def test_x():\n    assert True\n';
    const next = 'from src.config import SETTINGS\n\n\ndef test_x():\n    assert SETTINGS == 1\n';
    const dir = fixture(
      { 'src/__init__.py': '', 'tests/test_cart.py': old },
      { 'src/config.py': 'SETTINGS = 1\n', 'tests/conftest.py': 'from src.config import SETTINGS\n', 'tests/test_cart.py': next },
    );
    const res = await runCheck(pyopts(dir));
    expect(res.verdict).toBe('DEPENDS_ON_CHANGE');
    expect(res.exitCode).toBe(1);
    expect(res.cases[0]).toMatchObject({ base: 'LOAD_ERROR', head: 'PASS', status: 'DEPENDS_ON_CHANGE' });
  }, 90000);

  it('treats a conftest import failure on head as BROKEN', async () => {
    const old = 'def test_x():\n    assert True\n';
    const next = old + '\n\ndef test_y():\n    assert True\n';
    const dir = fixture(
      { 'src/__init__.py': '', 'tests/test_cart.py': old },
      { 'tests/conftest.py': 'from src.missing import nope\n', 'tests/test_cart.py': next },
    );
    const res = await runCheck(pyopts(dir));
    expect(res.verdict).toBe('BROKEN');
    expect(res.exitCode).toBe(1);
  }, 90000);
});

describe('runCheck integration (node --test)', () => {
  const nodeTestCmd = `${process.execPath} --test`;

  it('PROVEN: node --test case fails on base and passes on head', async () => {
    const dir = fixture(
      { 'src/cart.js': 'export function total(qty) { return qty * 100; }\n' },
      {
        'src/cart.js': 'export function total(qty) { return qty >= 2 ? qty * 90 : qty * 100; }\n',
        'test/cart.test.mjs': [
          "import test from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { total } from '../src/cart.js';",
          "test('discounts two or more', () => { assert.equal(total(2), 180); });",
          '',
        ].join('\n'),
      },
    );
    const res = await runCheck({ cwd: dir, base: 'main~1', head: 'HEAD', testCmd: nodeTestCmd, timeoutMs: 60000 });
    expect(res.verdict).toBe('PROVEN');
    expect(res.exitCode).toBe(0);
    expect(res.cases).toHaveLength(1);
    expect(res.cases[0]).toMatchObject({ file: 'test/cart.test.mjs', name: 'discounts two or more', base: 'RED', head: 'PASS', status: 'PROVEN' });
  }, 90000);

  it('PROVEN: nested describe cases match their reported names', async () => {
    const dir = fixture(
      { 'src/cart.js': 'export function total(qty) { return qty * 100; }\n' },
      {
        'src/cart.js': 'export function total(qty) { return qty >= 2 ? qty * 90 : qty * 100; }\n',
        'test/cart.test.mjs': [
          "import { describe, it } from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { total } from '../src/cart.js';",
          "describe('cart', () => {",
          "  describe('discounts', () => {",
          "    it('two or more', () => { assert.equal(total(2), 180); });",
          '  });',
          '});',
          '',
        ].join('\n'),
      },
    );
    const res = await runCheck({ cwd: dir, base: 'main~1', head: 'HEAD', testCmd: nodeTestCmd, timeoutMs: 60000 });
    expect(res.verdict).toBe('PROVEN');
    expect(res.cases).toHaveLength(1);
    expect(res.cases[0]).toMatchObject({
      file: 'test/cart.test.mjs', name: 'cart discounts two or more', base: 'RED', head: 'PASS', status: 'PROVEN',
    });
  }, 90000);

  it('PROVEN: multiple changed test files keep per-file attribution', async () => {
    const testSource = (label: string, qty: number) => [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { total } from '../src/cart.js';",
      `test('${label}', () => { assert.equal(total(${qty}), ${qty * 90}); });`,
      '',
    ].join('\n');
    const dir = fixture(
      { 'src/cart.js': 'export function total(qty) { return qty * 100; }\n' },
      {
        'src/cart.js': 'export function total(qty) { return qty >= 2 ? qty * 90 : qty * 100; }\n',
        'test/a.test.mjs': testSource('first case', 2),
        'test/b.test.mjs': testSource('second case', 3),
      },
    );
    const res = await runCheck({ cwd: dir, base: 'main~1', head: 'HEAD', testCmd: nodeTestCmd, timeoutMs: 60000 });
    expect(res.verdict).toBe('PROVEN');
    expect(res.cases.map((c) => [c.file, c.name, c.status])).toEqual([
      ['test/a.test.mjs', 'first case', 'PROVEN'],
      ['test/b.test.mjs', 'second case', 'PROVEN'],
    ]);
  }, 90000);
});
