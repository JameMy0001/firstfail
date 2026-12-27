import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseJsReport, vitestAdapter, jestAdapter } from '../src/runners/js.js';
import { parsePytestJunit, pytestAdapter } from '../src/runners/pytest.js';
import { splitCommand, runnerFromCommand, detectRunner } from '../src/runners/detect.js';

const jsJson = JSON.stringify({
  testResults: [
    { name: '/repo/test/cart.test.ts', status: 'passed', message: '', assertionResults: [
      { fullName: 'cart discounts', status: 'passed', failureMessages: [] },
      { fullName: 'cart taxes', status: 'failed', failureMessages: ['expected 90 to be 100'] },
      { fullName: 'cart todo', status: 'pending', failureMessages: [] },
    ] },
    { name: '/repo/test/broken.test.ts', status: 'failed', message: 'Cannot find module ../src/new.js', assertionResults: [] },
  ],
});

const junit = `<testsuites><testsuite name="pytest" tests="5">
  <testcase classname="tests.test_cart" name="test_discount" file="tests/test_cart.py" line="3"/>
  <testcase classname="tests.test_cart" name="test_broken" file="tests/test_cart.py" line="7"><failure message="assert 1 == 2">trace</failure></testcase>
  <testcase classname="tests.test_cart" name="test_skip" file="tests/test_cart.py" line="10"><skipped message="skip"/></testcase>
  <testcase classname="tests.test_cart" name="test_err" file="tests/test_cart.py" line="12"><error message="fixture 'db' not found"/></testcase>
  <testcase classname="" name="tests.test_bad"><error message="collection failure">trace</error></testcase>
</testsuite></testsuites>`;

function tempDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'firstfail-runner-'));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}

describe('parseJsReport', () => {
  it('maps outcomes and suite errors', () => {
    const report = parseJsReport(jsJson, '/repo');
    expect(report.cases.map((c) => [c.name, c.outcome.kind])).toEqual([
      ['cart discounts', 'PASS'], ['cart taxes', 'RED'], ['cart todo', 'SKIP'],
    ]);
    expect(report.cases[1].outcome.message).toContain('expected 90 to be 100');
    expect(report.fileErrors).toEqual([{ file: 'test/broken.test.ts', message: 'Cannot find module ../src/new.js' }]);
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
  it('derives file path from classname when file attribute is missing', () => {
    const xml = '<testsuite><testcase classname="tests.test_cart.TestCart" name="test_x"/></testsuite>';
    expect(parsePytestJunit(xml, '/repo').cases[0].file).toBe('tests/test_cart.py');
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
    const c = tempDir({});
    expect(await detectRunner(c, ['tests/test_a.py'])).toEqual({ runner: 'pytest', command: 'python3 -m pytest' });
    expect(await detectRunner(c, ['src/cart.test.ts'])).toBeNull();
  });
});
