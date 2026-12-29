import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJsReport, vitestAdapter, jestAdapter } from '../src/runners/js.js';
import { parsePytestJunit, pytestAdapter } from '../src/runners/pytest.js';
import { splitCommand, runnerFromCommand, detectRunner } from '../src/runners/detect.js';

const jsJson = JSON.stringify({
  testResults: [
    { name: '/repo/test/cart.test.ts', status: 'passed', message: '', assertionResults: [
      { fullName: 'cart discounts', ancestorTitles: ['cart'], title: 'discounts', status: 'passed', failureMessages: [] },
      { fullName: 'cart taxes', ancestorTitles: ['cart'], title: 'taxes', status: 'failed', failureMessages: ['expected 90 to be 100'] },
      { fullName: 'cart todo', ancestorTitles: ['cart'], title: 'todo', status: 'pending', failureMessages: [] },
    ] },
    { name: '/repo/test/broken.test.ts', status: 'failed', message: 'Cannot find module ../src/new.js', assertionResults: [] },
  ],
});

const junit = `<testsuites><testsuite name="pytest" tests="5">
  <testcase classname="tests.test_cart" name="test_discount" time="0.001"/>
  <testcase classname="tests.test_cart" name="test_broken" time="0.001"><failure message="assert 1 == 2">trace</failure></testcase>
  <testcase classname="tests.test_cart" name="test_skip" time="0.001"><skipped message="skip"/></testcase>
  <testcase classname="tests.test_cart" name="test_err" time="0.001"><error message="failed on setup with &quot;RuntimeError: boom&quot;">trace</error></testcase>
  <testcase classname="" name="tests.test_bad"><error message="collection failure">trace</error></testcase>
</testsuite></testsuites>`;

const temps: string[] = [];
function tempDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'firstfail-runner-'));
  temps.push(dir);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

describe('parseJsReport', () => {
  it('maps outcomes and suite errors', () => {
    const report = parseJsReport(jsJson, '/repo');
    expect(report.cases.map((c) => [c.name, c.outcome.kind])).toEqual([
      ['cart discounts', 'PASS'], ['cart taxes', 'RED'], ['cart todo', 'SKIP'],
    ]);
    expect(report.cases[1].outcome.message).toContain('expected 90 to be 100');
    expect(report.fileErrors).toEqual([{ file: 'test/broken.test.ts', message: 'Cannot find module ../src/new.js' }]);
  });
  it('does not treat a Jest suite message as a file error when an assertion failed', () => {
    const jestJson = JSON.stringify({
      testResults: [{
        name: '/repo/test/cart.test.js', status: 'failed',
        message: '  ● cart › wrong\n\n    Expected: 999',
        assertionResults: [
          { fullName: 'cart wrong', ancestorTitles: ['cart'], title: 'wrong', status: 'failed', failureMessages: ['Error: expect(received).toBe(expected)'] },
          { fullName: 'cart ok', ancestorTitles: ['cart'], title: 'ok', status: 'passed', failureMessages: [] },
        ],
      }],
    });
    const report = parseJsReport(jestJson, '/repo');
    expect(report.fileErrors).toEqual([]);
    expect(report.cases.map((c) => [c.name, c.outcome.kind])).toEqual([['cart wrong', 'RED'], ['cart ok', 'PASS']]);
  });
  it('treats a failed suite with no failed assertion as a file error (beforeAll abort)', () => {
    const json = JSON.stringify({
      testResults: [{
        name: '/repo/test/cart.test.js', status: 'failed', message: '',
        assertionResults: [{ fullName: 'cart x', ancestorTitles: ['cart'], title: 'x', status: 'skipped', failureMessages: [] }],
      }],
    });
    const report = parseJsReport(json, '/repo');
    expect(report.fileErrors).toEqual([{ file: 'test/cart.test.js', message: 'test suite failed to run' }]);
    expect(report.cases[0].outcome.kind).toBe('SKIP');
  });
  it('classifies failures whose first stack frame is inside a hook as LOAD_ERROR', () => {
    const dir = tempDir({
      'cart.test.js': [
        "function total(n) { return n * 10; }",
        "describe('cart', () => {",
        '  beforeEach(() => {',
        '    expect(total(3)).toBe(180);',
        '  });',
        "  it('body fails', () => { expect(total(2)).toBe(180); });",
        '});',
      ].join('\n') + '\n',
    });
    const json = JSON.stringify({
      testResults: [{
        name: join(dir, 'cart.test.js'), status: 'failed', message: '',
        assertionResults: [
          { fullName: 'cart body fails', ancestorTitles: ['cart'], title: 'body fails', status: 'failed',
            failureMessages: [`AssertionError\n    at ${join(dir, 'cart.test.js')}:4:24`] },
          { fullName: 'cart body ok', ancestorTitles: ['cart'], title: 'body ok', status: 'failed',
            failureMessages: [`TypeError\n    at ${join(dir, 'cart.test.js')}:6:40`] },
        ],
      }],
    });
    const report = parseJsReport(json, dir);
    expect(report.cases.map((c) => [c.name, c.outcome.kind])).toEqual([
      ['cart body fails', 'LOAD_ERROR'],
      ['cart body ok', 'RED'],
    ]);
  });
});

describe('parsePytestJunit', () => {
  it('maps failure, error, skip, pass and collection failures', () => {
    const report = parsePytestJunit(junit, '/repo');
    expect(report.cases.map((c) => [c.name, c.outcome.kind])).toEqual([
      ['test_discount', 'PASS'], ['test_broken', 'RED'], ['test_skip', 'SKIP'], ['test_err', 'LOAD_ERROR'],
    ]);
    expect(report.fileErrors.map((e) => e.file)).toEqual(['tests/test_bad.py']);
  });
  it('derives file path from classname and qualifies class methods', () => {
    const xml = '<testsuite><testcase classname="tests.test_cart.TestCart" name="test_x"/><testcase classname="tests.test_cart.TestCart" name="test_x" /><testcase classname="tests.test_cart" name="test_y"/></testsuite>';
    const report = parsePytestJunit(xml, '/repo');
    expect(report.cases.map((c) => [c.file, c.name])).toEqual([
      ['tests/test_cart.py', 'TestCart::test_x'],
      ['tests/test_cart.py', 'TestCart::test_x'],
      ['tests/test_cart.py', 'test_y'],
    ]);
  });
  it('synthesizes LOAD_ERROR file entries when pytest aborts on conftest', () => {
    const report = pytestAdapter.noReport?.({
      stderr: "ImportError while loading conftest '/repo/tests/conftest.py'.\nModuleNotFoundError: No module named 'src'",
      exitCode: 4, testFiles: ['tests/test_a.py'],
    });
    expect(report?.fileErrors.map((e) => e.file)).toEqual(['tests/test_a.py']);
    expect(pytestAdapter.noReport?.({ stderr: 'unrecognized arguments: --nope', exitCode: 4, testFiles: ['tests/test_a.py'] })).toBeNull();
  });
});

describe('adapters', () => {
  it('builds runner-specific args', () => {
    expect(vitestAdapter.buildArgs(['a.test.ts'], '/tmp/r.json')).toEqual(['a.test.ts', '--reporter=json', '--outputFile=/tmp/r.json']);
    expect(jestAdapter.buildArgs(['a.test.ts'], '/tmp/r.json')).toEqual(['--runTestsByPath', 'a.test.ts', '--json', '--outputFile=/tmp/r.json']);
    expect(pytestAdapter.buildArgs(['test_a.py'], '/tmp/r.xml')).toEqual(['test_a.py', '--junitxml=/tmp/r.xml', '-q']);
  });
  it('parses report files through the adapter', async () => {
    const dir = tempDir({ 'r.json': jsJson });
    const report = await vitestAdapter.parseReport(join(dir, 'r.json'), '/repo');
    expect(report.cases).toHaveLength(3);
  });
});

describe('detect', () => {
  it('splits quoted commands and identifies runners', () => {
    expect(splitCommand('npx vitest run --foo "bar baz"')).toEqual(['npx', 'vitest', 'run', '--foo', 'bar baz']);
    expect(runnerFromCommand('pnpm exec vitest run')).toBe('vitest');
    expect(runnerFromCommand('npx jest')).toBe('jest');
    expect(runnerFromCommand('python3 -m pytest')).toBe('pytest');
    expect(runnerFromCommand('npm test')).toBeNull();
  });
  it('detects runner and package manager', async () => {
    const a = tempDir({ 'package.json': JSON.stringify({ devDependencies: { vitest: '^3.0.0' } }), 'pnpm-lock.yaml': '' });
    expect(await detectRunner(a, ['test/a.test.ts'])).toEqual({ runner: 'vitest', command: 'pnpm exec vitest run' });
    const b = tempDir({ 'package.json': JSON.stringify({ devDependencies: { jest: '^29.0.0' } }), 'yarn.lock': '' });
    expect(await detectRunner(b, ['test/a.test.ts'])).toEqual({ runner: 'jest', command: 'yarn jest' });
    const bun = tempDir({ 'package.json': JSON.stringify({ devDependencies: { vitest: '^3.0.0' } }), 'bun.lockb': '' });
    expect(await detectRunner(bun, ['test/a.test.ts'])).toEqual({ runner: 'vitest', command: 'bunx vitest run' });
    const c = tempDir({});
    expect(await detectRunner(c, ['tests/test_a.py'])).toEqual({ runner: 'pytest', command: 'python3 -m pytest' });
    expect(await detectRunner(c, ['src/cart.test.ts'])).toBeNull();
    expect(await detectRunner(c, [])).toBeNull();
  });
});
