import { describe, it, expect } from 'vitest';
import { symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRepo, commitFiles } from './helpers/gitRepo.js';
import { runCheck } from '../src/check.js';

const projectRoot = resolve(import.meta.dirname, '..');
const testCmd = `node ${join(projectRoot, 'node_modules/vitest/vitest.mjs')} run`;
const baseCart = 'export function total(qty) { return qty * 100; }\n';
const fixedCart = 'export function total(qty) { return qty >= 2 ? qty * 90 : qty * 100; }\n';
const provenTest = "import { describe, it, expect } from 'vitest';\nimport { total } from '../src/cart.js';\ndescribe('cart', () => {\n  it('discounts two or more', () => {\n    expect(total(2)).toBe(180);\n  });\n});\n";

function fixture(initial: Record<string, string>, change: Record<string, string>): string {
  const dir = createRepo({ 'package.json': JSON.stringify({ type: 'module' }), '.gitignore': 'node_modules\n', ...initial });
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
