import { describe, it, expect } from 'vitest';
import { isTestFile, isTestSupportFile } from '../src/files.js';

describe('isTestFile', () => {
  it('recognises test files by basename pattern', () => {
    for (const p of [
      'test/cart.test.ts', 'src/cart.spec.jsx', 'a/b/c.test.mjs', '__tests__/add.js',
      'tests/test_cart.py', 'tests/cart_test.py',
    ]) {
      expect(isTestFile(p), p).toBe(true);
    }
  });
  it('does not treat helpers, fixtures, snapshots, or plain files under tests/ as tests', () => {
    for (const p of [
      'tests/helpers.js', 'tests/fixtures/cart.json', 'test/data/items.ts',
      '__tests__/__snapshots__/add.test.js.snap', '__tests__/fixtures/data.json', 'tests/conftest.py',
      'src/cart.ts', 'tests/helpers_mod.py',
    ]) {
      expect(isTestFile(p), p).toBe(false);
    }
  });
});

describe('isTestSupportFile', () => {
  it('includes test files, helper directories, and conftest.py', () => {
    for (const p of [
      'test/cart.test.ts', 'tests/helpers.js', 'test/data/items.ts', '__tests__/utils.tsx',
      '__tests__/__snapshots__/add.test.js.snap', 'pkg/conftest.py',
    ]) {
      expect(isTestSupportFile(p), p).toBe(true);
    }
    expect(isTestSupportFile('src/cart.js')).toBe(false);
  });
});
