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
