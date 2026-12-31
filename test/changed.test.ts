import { describe, it, expect } from 'vitest';
import { findTestBlocks, findDynamicDeclarations, identifyChangedCases } from '../src/changed.js';
import { callEndLine } from '../src/source.js';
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
    expect(blocks.map((b) => [b.name, b.startLine])).toEqual([['cart discounts', 3], ['cart legacy', 6]]);
    expect(blocks[0].endLine).toBe(5);
    expect(blocks[1].endLine).toBe(8);
  });
  it('qualifies JS blocks with their describe chain and stops one-line tests at their own line', () => {
    const src = [
      "it('top', () => { expect(1).toBe(1); });",
      "describe('grp', () => {",
      "  describe('inner', () => {",
      "    it('vac', () => {",
      '      expect(2).toBe(2);',
      '    });',
      '  });',
      '});',
    ].join('\n');
    const blocks = findTestBlocks('test/a.test.ts', src, 'vitest');
    expect(blocks).toEqual([
      { name: 'top', startLine: 1, endLine: 1 },
      { name: 'grp inner vac', startLine: 4, endLine: 6 },
    ]);
  });
  it('finds JS test blocks when the name is on the next line', () => {
    const src = [
      "describe('cart', () => {",
      "  it(",
      "    'discounts two or more',",
      "    () => {",
      "      expect(total(2)).toBe(180);",
      "    },",
      "  );",
      "});",
    ].join('\n');
    const blocks = findTestBlocks('test/cart.test.ts', src, 'vitest');
    expect(blocks).toEqual([
      { name: 'cart discounts two or more', startLine: 2, endLine: 7 },
    ]);
  });
  it('finds JS describe blocks when the name is on the next line', () => {
    const src = [
      "describe(",
      "  'cart',",
      "  () => {",
      "    it('discounts two or more', () => {",
      "      expect(total(2)).toBe(180);",
      "    });",
      "  },",
      ");",
    ].join('\n');
    const blocks = findTestBlocks('test/cart.test.ts', src, 'vitest');
    expect(blocks).toEqual([
      { name: 'cart discounts two or more', startLine: 4, endLine: 6 },
    ]);
  });
  it('finds JS test blocks when the name is after a blank line', () => {
    const src = [
      "describe('cart', () => {",
      "  it(",
      "",
      "    'discounts two or more',",
      "    () => {",
      "      expect(total(2)).toBe(180);",
      "    },",
      "  );",
      "});",
    ].join('\n');
    const blocks = findTestBlocks('test/cart.test.ts', src, 'vitest');
    expect(blocks).toEqual([
      { name: 'cart discounts two or more', startLine: 2, endLine: 8 },
    ]);
  });

  it('finds JS test blocks when a comment line separates opener and name', () => {
    const src = [
      "describe('cart', () => {",
      "  it(",
      "    // price rule",
      "    'discounts two or more',",
      "    () => {",
      "      expect(total(2)).toBe(180);",
      "    },",
      "  );",
      "});",
    ].join('\n');
    const blocks = findTestBlocks('test/cart.test.ts', src, 'vitest');
    expect(blocks).toEqual([
      { name: 'cart discounts two or more', startLine: 2, endLine: 8 },
    ]);
  });

  it('finds JS test blocks when an inline block comment precedes the name', () => {
    const src = [
      "describe('cart', () => {",
      "  it(/* name */ 'discounts two or more', () => {",
      "    expect(total(2)).toBe(180);",
      "  });",
      "});",
    ].join('\n');
    const blocks = findTestBlocks('test/cart.test.ts', src, 'vitest');
    expect(blocks).toEqual([
      { name: 'cart discounts two or more', startLine: 2, endLine: 4 },
    ]);
  });

  it('finds JS test blocks when a block comment line separates opener and name', () => {
    const src = [
      "describe('cart', () => {",
      "  it(",
      "    /* note */",
      "    'discounts two or more',",
      "    () => {",
      "      expect(total(2)).toBe(180);",
      "    },",
      "  );",
      "});",
    ].join('\n');
    const blocks = findTestBlocks('test/cart.test.ts', src, 'vitest');
    expect(blocks).toEqual([
      { name: 'cart discounts two or more', startLine: 2, endLine: 8 },
    ]);
  });
  it('finds pytest blocks including decorators', () => {
    const py = 'import pytest\n\ndef test_a():\n    assert 1 == 1\n\n@pytest.mark.parametrize("n", [1, 2])\ndef test_b(n):\n    assert n > 0\n';
    const blocks = findTestBlocks('tests/test_m.py', py, 'pytest');
    expect(blocks).toEqual([
      { name: 'test_a', startLine: 3, endLine: 4 },
      { name: 'test_b', startLine: 6, endLine: 8 },
    ]);
  });
  it('includes multi-line pytest decorators in the block and qualifies class methods', () => {
    const py = [
      'import pytest',
      '',
      'class TestA:',
      '    def test_same(self):',
      '        assert 1 == 1',
      '',
      'class TestB:',
      '    @pytest.mark.parametrize(',
      '        "n",',
      '        [1, 2],',
      '    )',
      '    def test_same(self, n):',
      '        assert n > 0',
    ].join('\n');
    const blocks = findTestBlocks('tests/test_m.py', py, 'pytest');
    expect(blocks).toEqual([
      { name: 'TestA::test_same', startLine: 4, endLine: 5 },
      { name: 'TestB::test_same', startLine: 8, endLine: 13 },
    ]);
  });

  it('finds async def pytest test blocks', () => {
    const py = [
      'async def test_async_case():',
      '    assert True',
      '',
      'def test_sync_case():',
      '    assert True',
    ].join('\n');
    expect(findTestBlocks('tests/test_m.py', py, 'pytest')).toEqual([
      { name: 'test_async_case', startLine: 1, endLine: 2 },
      { name: 'test_sync_case', startLine: 4, endLine: 5 },
    ]);
  });

  it('ignores pytest definitions inside triple-quoted strings and keeps docstrings inside blocks', () => {
    const py = [
      'def test_real():',
      '    """Example:',
      'def test_fake():',
      '    assert False',
      '"""',
      '    assert True',
      '',
      "SNIPPET = '''",
      'def test_also_fake():',
      '    pass',
      "'''",
    ].join('\n');
    expect(findTestBlocks('tests/test_x.py', py, 'pytest')).toEqual([
      { name: 'test_real', startLine: 1, endLine: 6 },
    ]);
  });

  it('ignores column-0 comments inside pytest classes and functions', () => {
    const py = [
      'class TestCart:',
      '    def test_one(self):',
      '        assert True',
      '# column-0 note inside class',
      '    def test_two(self):',
      '        assert True',
      '',
      'def test_three():',
      '    assert True',
      '# column-0 note inside function',
      '    assert True',
    ].join('\n');
    expect(findTestBlocks('tests/test_x.py', py, 'pytest')).toEqual([
      { name: 'TestCart::test_one', startLine: 2, endLine: 4 },
      { name: 'TestCart::test_two', startLine: 5, endLine: 6 },
      { name: 'test_three', startLine: 8, endLine: 11 },
    ]);
  });
  it('does not treat block-comment markers inside regex literals as comments', () => {
    const content = [
      'const re = /[/*]/;',
      "describe('cart', () => {",
      "  it('discounts', () => {",
      "    expect(re.test('*')).toBe(true);",
      '  });',
      '});',
    ].join('\n');
    expect(findTestBlocks('test/cart.test.ts', content, 'vitest')).toEqual([
      { name: 'cart discounts', startLine: 3, endLine: 5 },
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
  it('matches only the touched block when sibling describes share a test title', () => {
    const src = [
      "describe('A', () => {",
      "  it('works', () => {",
      '    expect(1).toBe(1);',
      '  });',
      '});',
      "describe('B', () => {",
      "  it('works', () => {",
      '    expect(2).toBe(2);',
      '  });',
      '});',
    ].join('\n');
    const res = identifyChangedCases({
      runner: 'vitest', testFiles: modified,
      addedLines: new Map([['test/cart.test.ts', new Set([8])]]),
      headContents: new Map([['test/cart.test.ts', src]]),
      headReport: report(['A works', 'B works']),
    });
    expect(res).toEqual({ cases: [{ file: 'test/cart.test.ts', name: 'B works' }], ambiguous: [] });
  });
  it('does not count a top-level test when a later describe is touched', () => {
    const src = [
      "it('top', () => { expect(1).toBe(1); });",
      "describe('grp', () => {",
      "  it('vac', () => {",
      '    expect(2).toBe(2);',
      '  });',
      '});',
    ].join('\n');
    const res = identifyChangedCases({
      runner: 'vitest', testFiles: modified,
      addedLines: new Map([['test/cart.test.ts', new Set([4])]]),
      headContents: new Map([['test/cart.test.ts', src]]),
      headReport: report(['top', 'grp vac']),
    });
    expect(res.cases.map((c) => c.name)).toEqual(['grp vac']);
    expect(res.ambiguous).toEqual([]);
  });
  it('includes tests under a changed describe name', () => {
    const src = [
      "describe('renamed', () => {",
      "  it('works', () => {",
      '    expect(1).toBe(1);',
      '  });',
      '});',
    ].join('\n');
    const res = identifyChangedCases({
      runner: 'vitest', testFiles: modified,
      addedLines: new Map([['test/cart.test.ts', new Set([1])]]),
      headContents: new Map([['test/cart.test.ts', src]]),
      headReport: report(['renamed works']),
    });
    expect(res).toEqual({ cases: [{ file: 'test/cart.test.ts', name: 'renamed works' }], ambiguous: [] });
  });

  it('includes only tests under the innermost changed describe name', () => {
    const src = [
      "describe('outer', () => {",
      "  describe('inner1', () => {",
      "    it('a', () => { expect(1).toBe(1); });",
      "  });",
      "  describe('inner2', () => {",
      "    it('b', () => { expect(1).toBe(1); });",
      "  });",
      "});",
    ].join('\n');
    const res = identifyChangedCases({
      runner: 'vitest', testFiles: modified,
      addedLines: new Map([['test/cart.test.ts', new Set([2])]]),
      headContents: new Map([['test/cart.test.ts', src]]),
      headReport: report(['outer inner1 a', 'outer inner2 b']),
    });
    expect(res).toEqual({ cases: [{ file: 'test/cart.test.ts', name: 'outer inner1 a' }], ambiguous: [] });
  });
  it('includes invisible inline tests when a describe is changed', () => {
    const src = [
      "describe('outer', () => {",
      "  it('a', () => { expect(1).toBe(1); });",
      "  describe('inner', () => { it('b', () => { expect(2).toBe(2); }); });",
      '});',
    ].join('\n');
    const res = identifyChangedCases({
      runner: 'vitest', testFiles: modified,
      addedLines: new Map([['test/cart.test.ts', new Set([3])]]),
      headContents: new Map([['test/cart.test.ts', src]]),
      headReport: report(['outer a', 'outer inner b']),
    });
    expect(res.ambiguous).toEqual([]);
    expect(res.cases.map((c) => c.name).sort()).toEqual(['outer a', 'outer inner b']);
  });
  it('includes tests under each changed sibling describe name', () => {
    const src = [
      "describe('a', () => {",
      "  it('one', () => { expect(1).toBe(1); });",
      "});",
      "describe('b', () => {",
      "  it('two', () => { expect(1).toBe(1); });",
      "});",
    ].join('\n');
    const res = identifyChangedCases({
      runner: 'vitest',
      testFiles: modified,
      addedLines: new Map([['test/cart.test.ts', new Set([1, 4])]]),
      headContents: new Map([['test/cart.test.ts', src]]),
      headReport: report(['a one', 'b two']),
    });
    expect(res).toEqual({
      cases: [
        { file: 'test/cart.test.ts', name: 'a one' },
        { file: 'test/cart.test.ts', name: 'b two' },
      ],
      ambiguous: [],
    });
  });
  it('matches parametrized pytest names by prefix and qualified class methods', () => {
    const py = 'class TestB:\n    def test_same(self, n):\n        assert n > 0\n';
    const res = identifyChangedCases({
      runner: 'pytest', testFiles: [{ path: 'tests/test_m.py', status: 'modified' }],
      addedLines: new Map([['tests/test_m.py', new Set([3])]]),
      headContents: new Map([['tests/test_m.py', py]]),
      headReport: report(['TestA::test_same', 'TestB::test_same[1]', 'TestB::test_same[2]'], 'tests/test_m.py'),
    });
    expect(res.cases.map((c) => c.name)).toEqual(['TestB::test_same[1]', 'TestB::test_same[2]']);
    expect(res.ambiguous).toEqual([]);
  });
  it('treats a renamed test file like a modified one', () => {
    const res = identifyChangedCases({
      runner: 'vitest', testFiles: [{ path: 'test/renamed.test.ts', status: 'renamed' }],
      addedLines: new Map([['test/renamed.test.ts', new Set([1, 2, 3, 4, 5, 6, 7, 8, 9])]]),
      headContents: new Map([['test/renamed.test.ts', jsFile]]),
      headReport: report(['cart discounts', 'cart legacy'], 'test/renamed.test.ts'),
    });
    expect(res.cases.map((c) => c.name)).toEqual(['cart discounts', 'cart legacy']);
  });
  it('flags it.each/test.for bodies edited without touching the declaration line', () => {
    const each = [
      "it.each([1, 2])('works %i', (n) => {",
      '  expect(double(n)).toBe(n * 2);',
      '});',
    ].join('\n');
    expect(findDynamicDeclarations('vitest', new Set([2]), each)).toHaveLength(1);
    const res = identifyChangedCases({
      runner: 'vitest', testFiles: modified,
      addedLines: new Map([['test/cart.test.ts', new Set([2])]]),
      headContents: new Map([['test/cart.test.ts', each]]),
      headReport: report(['works 1', 'works 2']),
    });
    expect(res.cases).toEqual([]);
    expect(res.ambiguous).toHaveLength(1);
    expect(findDynamicDeclarations('vitest', new Set([1]), each)).toHaveLength(1);
  });
  it('flags describe.each/test.concurrent.each as dynamic declarations', () => {
    const src = [
      "describe.each([1, 2])('n=%i', (n) => {",
      "  it('works', () => {",
      '    expect(n).toBe(n);',
      '  });',
      '});',
    ].join('\n');
    expect(findDynamicDeclarations('vitest', new Set([3]), src)).toHaveLength(1);
    const concurrent = [
      "test.concurrent.each([1, 2])('works %i', (n) => {",
      '  expect(n).toBe(n);',
      '});',
    ].join('\n');
    expect(findDynamicDeclarations('vitest', new Set([2]), concurrent)).toHaveLength(1);
  });
  it('flags multiline chained .each declarations', () => {
    const content = [
      "describe('d', () => {",
      '  test',
      '    .concurrent',
      "    .each([[1]])('adds %i', (n) => {",
      '      expect(n).toBe(n);',
      '    });',
      '});',
      '',
    ].join('\n');
    expect(findDynamicDeclarations('vitest', new Set([4, 5]), content).length).toBeGreaterThan(0);
  });
  it('flags template literal test names with interpolation as dynamic', () => {
    const src = [
      "const n = 1;",
      "it(`adds ${n}`, () => {",
      "  expect(n).toBe(1);",
      "});",
    ].join('\n');
    expect(findDynamicDeclarations('vitest', new Set([2]), src)).toHaveLength(1);
  });
  it('flags multiline template literal test names with interpolation as dynamic', () => {
    const src = [
      'const n = 1;',
      'it(',
      '  `adds ${n}`,',
      '  () => { expect(n).toBe(1); },',
      ');',
    ].join('\n');
    expect(findDynamicDeclarations('vitest', new Set([3]), src)).toHaveLength(1);
  });
  it('falls back to all file tests when a top-level import line changes', () => {
    const res = identifyChangedCases({
      runner: 'vitest', testFiles: modified,
      addedLines: new Map([['test/cart.test.ts', new Set([1])]]),
      headContents: new Map([['test/cart.test.ts', jsFile]]),
      headReport: report(['cart discounts', 'cart legacy']),
    });
    expect(res.ambiguous).toEqual([]);
    expect(res.cases.map((c) => c.name).sort()).toEqual(['cart discounts', 'cart legacy']);
  });
  it('flags unmatched blocks as ambiguous', () => {
    const res = identifyChangedCases({
      runner: 'vitest', testFiles: modified,
      addedLines: new Map([['test/cart.test.ts', new Set([3])]]),
      headContents: new Map([['test/cart.test.ts', jsFile]]),
      headReport: report(['legacy']),
    });
    expect(res.ambiguous).toHaveLength(1);
  });

  it('falls back to file cases when a changed top-level line has no matching test block', () => {
    const content = "import { test } from 'vitest';\n\ntest('existing', () => {\n  expect(1).toBe(1);\n});\n";
    const result = identifyChangedCases({
      runner: 'vitest',
      testFiles: [{ path: 'test/math.test.ts', status: 'modified' }],
      addedLines: new Map([['test/math.test.ts', new Set([1])]]),
      headContents: new Map([['test/math.test.ts', content]]),
      headReport: { cases: [{ file: 'test/math.test.ts', name: 'existing', outcome: { kind: 'PASS' } }], fileErrors: [] },
    });
    expect(result.ambiguous).toEqual([]);
    expect(result.cases.map((c) => c.name)).toEqual(['existing']);
  });

  it('falls back to all pytest file tests when a top-level import line changes', () => {
    const content = "import pytest\n\n\ndef test_one():\n    assert 1 == 1\n\n\ndef test_two():\n    assert 2 == 2\n";
    const result = identifyChangedCases({
      runner: 'pytest',
      testFiles: [{ path: 'tests/test_a.py', status: 'modified' }],
      addedLines: new Map([['tests/test_a.py', new Set([1])]]),
      headContents: new Map([['tests/test_a.py', content]]),
      headReport: { cases: [{ file: 'tests/test_a.py', name: 'test_one', outcome: { kind: 'PASS' } }, { file: 'tests/test_a.py', name: 'test_two', outcome: { kind: 'PASS' } }], fileErrors: [] },
    });
    expect(result.ambiguous).toEqual([]);
    expect(result.cases.map((c) => c.name).sort()).toEqual(['test_one', 'test_two']);
  });

  it('falls back to all file tests when a modified JS test file has no added lines', () => {
    const content = "describe('cart', () => {\n  it('a', () => { expect(1).toBe(1); });\n  it('b', () => { expect(2).toBe(2); });\n});\n";
    const result = identifyChangedCases({
      runner: 'vitest',
      testFiles: [{ path: 'test/cart.test.ts', status: 'modified' }],
      addedLines: new Map([['test/cart.test.ts', new Set<number>()]]),
      headContents: new Map([['test/cart.test.ts', content]]),
      headReport: { cases: [
        { file: 'test/cart.test.ts', name: 'cart a', outcome: { kind: 'PASS' } },
        { file: 'test/cart.test.ts', name: 'cart b', outcome: { kind: 'PASS' } },
      ], fileErrors: [] },
    });
    expect(result.ambiguous).toEqual([]);
    expect(result.cases.map((c) => c.name).sort()).toEqual(['cart a', 'cart b']);
  });

  it('does not flag parent describe when only child test name is a dynamic template literal', () => {
    const content = "describe('math', () => {\n  it(`adds ${n}`, () => { expect(1).toBe(1); });\n});\n";
    const msgs = findDynamicDeclarations('vitest', new Set([2]), content);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain('line 2');
  });

  it('keeps test blocks after a multiline template interpolation containing a quoted backtick', () => {
    const content = [
      'const x = `a ${',
      "  '`'",
      '} b`;',
      "describe('d', () => {",
      "  it('a', () => {",
      '    expect(1).toBe(1);',
      '  });',
      '});',
      '',
    ].join('\n');
    expect(findTestBlocks('x.test.ts', content, 'vitest')).toEqual([
      { name: 'd a', startLine: 5, endLine: 7 },
    ]);
  });

  it('flags computed variable test names as dynamic', () => {
    const content = "const name = 'x';\nit(name, () => { expect(1).toBe(1); });\n";
    const msgs = findDynamicDeclarations('vitest', new Set([2]), content);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain('line 2');
  });

  it('flags multiline computed variable test names as dynamic', () => {
    const content = "it(\n  nameVar,\n  () => { expect(1).toBe(1); }\n);\n";
    const msgs = findDynamicDeclarations('vitest', new Set([2]), content);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain('line 1');
  });

  it('keeps JS block boundaries when a block comment contains parens', () => {
    const content = `describe('d', () => {
  it('a', () => {
    /* ( */
    expect(1).toBe(1);
  });

  it('b', () => {
    expect(2).toBe(2);
  });
});
`;
    expect(findTestBlocks('x.test.ts', content, 'vitest')).toEqual([
      { name: 'd a', startLine: 2, endLine: 5 },
      { name: 'd b', startLine: 7, endLine: 9 },
    ]);
  });

  it('flags string-concatenated test names as dynamic', () => {
    const content = `describe('math', () => {
  it('adds ' + n, () => {
    expect(1).toBe(1);
  });
});
`;
    expect(findDynamicDeclarations('vitest', new Set([2]), content)).toEqual([
      'dynamic test declaration at line 2 cannot be matched from the diff',
    ]);
  });

  it('does not flag commented-out dynamic template-literal test names', () => {
    const content = [
      "describe('d', () => {",
      "  // it(`adds ${n}`, () => {});",
      "  it('real', () => {",
      "    expect(1).toBe(1);",
      "  });",
      "});",
    ].join('\n');
    expect(findDynamicDeclarations('vitest', new Set([2]), content)).toEqual([]);
  });

  it('does not flag dynamic-looking test syntax inside block comments', () => {
    const content = [
      "describe('d', () => {",
      '  /*',
      "    it.each([1,2])('adds %i', (n) => {});",
      "    it(nameVar, () => {});",
      '  */',
      "  it('real', () => { expect(1).toBe(1); });",
      '});',
      '',
    ].join('\n');
    const msgs = findDynamicDeclarations('vitest', new Set([3, 4, 6]), content);
    expect(msgs).toEqual([]);
  });

  it('keeps JS block boundaries when a regex literal contains a paren', () => {
    const content = [
      "describe('d', () => {",
      "  it('has regex', () => {",
      "    const re = /(/;",
      "    expect(true).toBe(true);",
      "  });",
      "",
      "  it('second', () => {",
      "    expect(1).toBe(1);",
      "  });",
      "});",
    ].join('\n');
    expect(findTestBlocks('x.test.ts', content, 'vitest')).toEqual([
      { name: 'd has regex', startLine: 2, endLine: 5 },
      { name: 'd second', startLine: 7, endLine: 9 },
    ]);
  });

  it('keeps JS block boundaries when division is not mistaken for a regex', () => {
    const content = [
      "describe('d', () => {",
      "  it('a', () => {",
      "    expect(10 / 2).toBe(5);",
      "  });",
      "  it('b', () => {",
      "    expect(6 / 3).toBe(2);",
      "  });",
      "});",
      '',
    ].join('\n');
    expect(findTestBlocks('x.test.ts', content, 'vitest')).toEqual([
      { name: 'd a', startLine: 2, endLine: 4 },
      { name: 'd b', startLine: 5, endLine: 7 },
    ]);
  });

  it('keeps JS block boundaries when a regex literal follows return', () => {
    const content = [
      "describe('d', () => {",
      "  it('a', () => {",
      "    const x = 'x';",
      "    return /(/.test(x);",
      "  });",
      "  it('b', () => {",
      "    expect(1).toBe(1);",
      "  });",
      "});",
      '',
    ].join('\n');
    expect(findTestBlocks('x.test.ts', content, 'vitest')).toEqual([
      { name: 'd a', startLine: 2, endLine: 5 },
      { name: 'd b', startLine: 6, endLine: 8 },
    ]);
  });

  it('finds fit/xit/fdescribe/xdescribe blocks', () => {
    const src = [
      "describe('d', () => {",
      "  fit('focused', () => { expect(1).toBe(1); });",
      "  xit('skipped', () => { expect(1).toBe(1); });",
      "  fdescribe('inner', () => {",
      "    it('works', () => {});",
      "  });",
      "  xdescribe('xinner', () => {",
      "    it('nope', () => {});",
      "  });",
      "});",
    ].join('\n');
    expect(findTestBlocks('x.test.ts', src, 'vitest')).toEqual([
      { name: 'd focused', startLine: 2, endLine: 2 },
      { name: 'd skipped', startLine: 3, endLine: 3 },
      { name: 'd inner works', startLine: 5, endLine: 5 },
      { name: 'd xinner nope', startLine: 8, endLine: 8 },
    ]);
  });

  it('flags object-literal test names as dynamic', () => {
    const content = "import test from 'node:test';\n\ntest({ name: 'object form' }, () => {\n  expect(1).toBe(1);\n});\n";
    const msgs = findDynamicDeclarations('vitest', new Set([3, 4]), content);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain('dynamic test declaration');
  });

  it('finds JS test blocks when opener line has a block comment before multiline name', () => {
    const content = [
      "describe('d', () => {",
      "  it(/* comment */",
      "    'name',",
      "    () => { expect(1).toBe(1); }",
      "  );",
      "});",
      '',
    ].join('\n');
    expect(findTestBlocks('x.test.ts', content, 'vitest')).toEqual([
      { name: 'd name', startLine: 2, endLine: 5 },
    ]);
  });

  it('treats test.describe as a describe scope, not a test case', () => {
    const content = [
      "test.describe('group', () => {",
      "  test('works', () => {",
      "    expect(1).toBe(1);",
      "  });",
      "});",
      '',
    ].join('\n');
    expect(findTestBlocks('x.test.ts', content, 'vitest')).toEqual([
      { name: 'group works', startLine: 2, endLine: 4 },
    ]);
  });

  it('treats test.describe.only/skip as describe scopes, not test cases', () => {
    const content = [
      "test.describe.only('group', () => {",
      "  test('works', () => {",
      "    expect(1).toBe(1);",
      "  });",
      "});",
      "test.describe.skip('other', () => {",
      "  test('nope', () => {",
      "    expect(1).toBe(1);",
      "  });",
      "});",
      '',
    ].join('\n');
    expect(findTestBlocks('x.test.ts', content, 'vitest')).toEqual([
      { name: 'group works', startLine: 2, endLine: 4 },
      { name: 'other nope', startLine: 7, endLine: 9 },
    ]);
  });

  it('treats describe.only/skip as describe scopes', () => {
    const content = [
      "describe.only('group', () => {",
      "  it('works', () => {",
      "    expect(1).toBe(1);",
      "  });",
      "});",
      "describe.skip('other', () => {",
      "  test('nope', () => {",
      "    expect(1).toBe(1);",
      "  });",
      "});",
      '',
    ].join('\n');
    expect(findTestBlocks('x.test.ts', content, 'vitest')).toEqual([
      { name: 'group works', startLine: 2, endLine: 4 },
      { name: 'other nope', startLine: 7, endLine: 9 },
    ]);
  });

  it('falls back to all file tests when a top-level line outside describes changes', () => {
    const content = [
      "const helper = () => 2;",
      "describe('d', () => {",
      "  it('works', () => { expect(helper()).toBe(2); });",
      "  it('also works', () => { expect(helper()).toBe(2); });",
      "});",
      "",
    ].join('\n');
    const result = identifyChangedCases({
      runner: 'vitest',
      testFiles: [{ path: 't.test.ts', status: 'modified' }],
      addedLines: new Map([['t.test.ts', new Set([1])]]),
      headContents: new Map([['t.test.ts', content]]),
      headReport: report(['d works', 'd also works'], 't.test.ts'),
    });
    expect(result.ambiguous).toEqual([]);
    expect(result.cases.map((c) => c.name).sort()).toEqual(['d also works', 'd works']);
  });

  it('does not flag Playwright-style hook calls as dynamic test declarations', () => {
    const content = [
      "describe('d', () => {",
      "  test.beforeEach(setupFn);",
      "  test.afterEach(() => { cleanup(); });",
      "  test.beforeAll(async () => { await init(); });",
      "  it('works', () => {",
      "    expect(1).toBe(1);",
      "  });",
      "});",
      '',
    ].join('\n');
    const result = identifyChangedCases({
      runner: 'vitest',
      addedLines: new Map([['test/x.test.ts', new Set([2, 3, 4])]]),
      testFiles: [{ path: 'test/x.test.ts', status: 'modified' }],
      headContents: new Map([['test/x.test.ts', content]]),
      headReport: report(['d works'], 'test/x.test.ts'),
    });
    expect(result.ambiguous).toEqual([]);
    expect(result.cases.map((c) => c.name)).toEqual(['d works']);
  });

  it('does not flag Playwright config/use calls as dynamic test declarations', () => {
    const content = [
      "describe('d', () => {",
      "  test.describe.configure({ mode: 'serial' });",
      "  test.use({ viewport: { width: 100 } });",
      "  test.setTimeout(5000);",
      "  it('works', () => {",
      "    expect(1).toBe(1);",
      "  });",
      "});",
      '',
    ].join('\n');
    const result = identifyChangedCases({
      runner: 'vitest',
      addedLines: new Map([['test/x.test.ts', new Set([2, 3, 4])]]),
      testFiles: [{ path: 'test/x.test.ts', status: 'modified' }],
      headContents: new Map([['test/x.test.ts', content]]),
      headReport: report(['d works'], 'test/x.test.ts'),
    });
    expect(result.ambiguous).toEqual([]);
    expect(result.cases.map((c) => c.name)).toEqual(['d works']);
  });

  it('does not treat named hook calls as test blocks', () => {
    const content = [
      "describe('d', () => {",
      "  test.beforeEach('setup', () => { doSetup(); });",
      "  test.afterAll('cleanup', () => { cleanup(); });",
      "  it('works', () => {",
      "    expect(1).toBe(1);",
      "  });",
      "});",
      '',
    ].join('\n');
    const blocks = findTestBlocks('test/x.test.ts', content, 'vitest').map((b) => b.name);
    expect(blocks).toEqual(['d works']);

    const result = identifyChangedCases({
      runner: 'vitest',
      addedLines: new Map([['test/x.test.ts', new Set([2, 3])]]),
      testFiles: [{ path: 'test/x.test.ts', status: 'modified' }],
      headContents: new Map([['test/x.test.ts', content]]),
      headReport: report(['d works'], 'test/x.test.ts'),
    });
    expect(result.ambiguous).toEqual([]);
    expect(result.cases.map((c) => c.name)).toEqual(['d works']);
  });

  it('finds JS test blocks when blank and comment lines separate opener and name', () => {
    const content = [
      "describe('d', () => {",
      "  it(",
      "",
      "    // comment",
      "    'name',",
      "    () => { expect(1).toBe(1); }",
      "  );",
      "});",
      '',
    ].join('\n');
    expect(findTestBlocks('x.test.ts', content, 'vitest')).toEqual([
      { name: 'd name', startLine: 2, endLine: 7 },
    ]);
  });

  it('finds JS test blocks with TypeScript generic type arguments', () => {
    const blocks = findTestBlocks('cart.test.ts', [
      "describe('d', () => {",
      "  it<string>('typed name', () => {",
      "    expect(1).toBe(1);",
      "  });",
      "  test<{ id: number }>('typed obj', () => {",
      "    expect(1).toBe(1);",
      "  });",
      "});",
      '',
    ].join('\n'), 'vitest');
    expect(blocks).toEqual([
      { name: 'd typed name', startLine: 2, endLine: 4 },
      { name: 'd typed obj', startLine: 5, endLine: 7 },
    ]);
  });

  it('finds JS test blocks with empty string names', () => {
    const content = [
      "describe('d', () => {",
      "  it('', () => {",
      "    expect(1).toBe(1);",
      "  });",
      "  test(\"\", () => {",
      "    expect(2).toBe(2);",
      "  });",
      "});",
      '',
    ].join('\n');
    const blocks = findTestBlocks('x.test.ts', content, 'vitest');
    expect(blocks).toEqual([
      { name: 'd ', startLine: 2, endLine: 4 },
      { name: 'd ', startLine: 5, endLine: 7 },
    ]);
  });

  it('does not treat named describe hooks as describe scopes', () => {
    const content = [
      "describe('d', () => {",
      "  describe.beforeEach('setup', () => {",
      '    doSetup();',
      '  });',
      "  it('works', () => {",
      '    expect(1).toBe(1);',
      '  });',
      '});',
    ].join('\n') + '\n';
    const r = report(['d works'], 'test/x.test.ts');
    const { cases, ambiguous } = identifyChangedCases({
      runner: 'vitest',
      testFiles: [{ path: 'test/x.test.ts', status: 'modified' }],
      addedLines: new Map([['test/x.test.ts', new Set([3])]]),
      headContents: new Map([['test/x.test.ts', content]]),
      headReport: r,
    });
    expect(ambiguous).toEqual([]);
    expect(cases.map((c) => c.name)).toEqual(['d works']);
  });

  it('ignores test-like declarations inside block comments', () => {
    const content = `describe('real', () => {
/*
  it('fake', () => {
    expect(1).toBe(1);
  });
*/
  it('real test', () => {
    expect(1).toBe(1);
  });
});`;
    const blocks = findTestBlocks('test/x.test.ts', content, 'vitest');
    expect(blocks.map((b) => b.name)).toEqual(['real real test']);
  });

  it('ignores test-like declarations inside multiline template literals', () => {
    const content = [
      "describe('real', () => {",
      'const sample = `',
      "  it('fake', () => {",
      '    expect(1).toBe(1);',
      '  });',
      '`;',
      "  it('real test', () => {",
      '    expect(1).toBe(1);',
      '  });',
      '});',
    ].join('\n');
    const blocks = findTestBlocks('test/x.test.ts', content, 'vitest');
    expect(blocks.map((b) => b.name)).toEqual(['real real test']);
  });

  it('does not create a bogus block from an interpolated describe template name', () => {
    const content = [
      "describe(`x ${ '`' } y`, () => {",
      "  it('a', () => { expect(1).toBe(1); });",
      '});',
    ].join('\n');
    expect(findTestBlocks('test/x.test.ts', content, 'vitest')).toEqual([
      { name: 'a', startLine: 2, endLine: 2 },
    ]);
  });

  it('keeps describe scope when a body template interpolation contains a closing paren', () => {
    const content = [
      "describe('d', () => {",
      "  const x = `foo ${ '`' + ')' }) bar`;",
      "  it('a', () => { expect(1).toBe(1); });",
      '});',
    ].join('\n');
    expect(findTestBlocks('test/x.test.ts', content, 'vitest')).toEqual([
      { name: 'd a', startLine: 3, endLine: 3 },
    ]);
  });

  it('callEndLine does not skip characters around spaced template interpolations', () => {
    const lines = [
      "describe('d', () => {",
      '  const x = `  ${b}  `;',
      '});',
      '',
      '',
      '',
    ];
    expect(callEndLine(lines, 0)).toBe(2);
  });

  it("finds JS test blocks with escaped quotes in names", () => {
    const content = "describe('d', () => {\n  it('it\\'s ok', () => {\n    expect(1).toBe(1);\n  });\n});";
    const blocks = findTestBlocks('test/x.test.ts', content, 'vitest');
    expect(blocks.map((b) => b.name)).toEqual(["d it's ok"]);
  });

  it('flags multiline template literal test names without interpolation as dynamic', () => {
    const content = [
      "describe('d', () => {",
      "  it(",
      "    `multi",
      "line name`,",
      "    () => {",
      "      expect(1).toBe(1);",
      "    }",
      "  );",
      "});",
    ].join('\n');
    expect(findDynamicDeclarations('vitest', new Set([3, 4]), content).length).toBeGreaterThan(0);
  });

  it('finds JS test blocks after return/void/await prefixes', () => {
    const content = [
      "describe('d', () => {",
      "  return it('returned', () => {",
      "    expect(1).toBe(1);",
      "  });",
      "  void test('voided', () => {",
      "    expect(2).toBe(2);",
      "  });",
      "});",
    ].join('\n');
    expect(findTestBlocks('x.test.ts', content, 'vitest').map((b) => b.name)).toEqual([
      'd returned',
      'd voided',
    ]);
  });

  it('does not treat Playwright config/utility calls as test blocks', () => {
    const content = [
      "describe('d', () => {",
      "  test.use('mobile');",
      "  test.slow('reason', () => {});",
      "  it('works', () => { expect(1).toBe(1); });",
      "});",
      '',
    ].join('\n');
    expect(findTestBlocks('x.test.ts', content, 'vitest').map((b) => b.name)).toEqual(['d works']);
    const cases = identifyChangedCases({
      runner: 'vitest',
      testFiles: [{ path: 'test/x.test.ts', status: 'modified' }],
      addedLines: new Map([['test/x.test.ts', new Set([2, 3])]]),
      headContents: new Map([['test/x.test.ts', content]]),
      headReport: report(['d works'], 'test/x.test.ts'),
    });
    expect(cases.ambiguous).toEqual([]);
    expect(cases.cases.map((c) => c.name)).toEqual(['d works']);
  });

  it('finds JS test blocks when the call paren is on the next line', () => {
    const content = [
      "describe('d', () => {",
      "  it",
      "    ('name',",
      "    () => { expect(1).toBe(1); });",
      "});",
      '',
    ].join('\n');
    expect(findTestBlocks('x.test.ts', content, 'vitest').map((b) => b.name)).toEqual(['d name']);
  });
});
