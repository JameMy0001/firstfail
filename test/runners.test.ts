import { describe, it, expect, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseJsReport, vitestAdapter, jestAdapter } from '../src/runners/js.js';
import { parsePytestJunit, pytestAdapter } from '../src/runners/pytest.js';
import { splitCommand, runnerFromCommand, detectRunner } from '../src/runners/detect.js';
import { runTests } from '../src/exec.js';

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
function tempTree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'firstfail-runner-'));
  temps.push(dir);
  for (const [name, content] of Object.entries(files)) {
    const full = join(dir, name);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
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
  it('does not classify a frame from a similarly named file as a hook in this file', () => {
    const dir = tempDir({
      'cart.test.js': [
        'function total(n) { return n * 10; }',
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
            failureMessages: [`Error\n    at Object.<anonymous> (${join(dir, 'mycart.test.js')}:4:24)`] },
        ],
      }],
    });
    const report = parseJsReport(json, dir);
    expect(report.cases.map((c) => [c.name, c.outcome.kind])).toEqual([['cart body fails', 'RED']]);
  });
  it('does not match a hook frame from the same basename in another directory', () => {
    const dir = tempTree({
      'packages/b/test/cart.test.js': [
        'function total(n) { return n * 10; }',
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
        name: join(dir, 'packages/b/test/cart.test.js'), status: 'failed', message: '',
        assertionResults: [
          { fullName: 'cart body fails', ancestorTitles: ['cart'], title: 'body fails', status: 'failed',
            failureMessages: [`Error\n    at Object.<anonymous> (${join(dir, 'packages/a/test/cart.test.js')}:4:24)`] },
        ],
      }],
    });
    const report = parseJsReport(json, dir);
    expect(report.cases.map((c) => [c.name, c.outcome.kind])).toEqual([['cart body fails', 'RED']]);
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
  it('keeps the .py extension when deriving paths from file-like test names', () => {
    const xml = '<testsuite><testcase classname="" name="tests.test_x.py"/><testcase classname="" name="test_y.py"/><testcase classname="" name="tests/test_z.py"/></testsuite>';
    const report = parsePytestJunit(xml, '/repo');
    expect(report.cases.map((c) => [c.file, c.name])).toEqual([
      ['tests/test_x.py', 'tests.test_x.py'],
      ['test_y.py', 'test_y.py'],
      ['tests/test_z.py', 'tests/test_z.py'],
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
  it('uses stdout when pytest collection failure has no stderr', () => {
    const report = pytestAdapter.noReport?.({
      stderr: '',
      stdout: "ERROR collecting tests/test_a.py\nE   ModuleNotFoundError: No module named 'src'",
      exitCode: 2,
      testFiles: ['tests/test_a.py'],
    });
    expect(report?.fileErrors.map((e) => e.file)).toEqual(['tests/test_a.py']);
    expect(report?.fileErrors[0]?.message).toContain('ERROR collecting');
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

describe('mocha adapter', () => {
  it('builds reporter args and parses pass/fail/skip and hook failures', async () => {
    const { mochaAdapter, parseMochaReport } = await import('../src/runners/mocha.js');
    expect(mochaAdapter.buildArgs(['test/a.test.js'], '/tmp/r.json')).toEqual([
      'test/a.test.js', '--reporter', 'json', '--reporter-option', 'output=/tmp/r.json',
    ]);
    const report = parseMochaReport(JSON.stringify({
      tests: [
        { fullTitle: 'cart discounts two or more', file: '/repo/test/cart.test.js', err: { message: 'expected 200 to equal 180' } },
        { fullTitle: 'cart no discount for one', file: '/repo/test/cart.test.js', err: {} },
        { fullTitle: 'cart skipped one', file: '/repo/test/cart.test.js', err: {} },
      ],
      pending: [{ fullTitle: 'cart skipped one', file: '/repo/test/cart.test.js' }],
      failures: [
        { fullTitle: 'cart discounts two or more', file: '/repo/test/cart.test.js', err: { message: 'expected 200 to equal 180' } },
        { fullTitle: 'hook suite "before each" hook for "does a thing"', file: '/repo/test/hook.test.js', err: { message: '1 !== 2' } },
        { fullTitle: 'boot "before all" hook', file: '/repo/test/boot.test.js', err: { message: 'setup exploded' } },
      ],
    }), '/repo');
    expect(report.cases.map((c) => [c.file, c.name, c.outcome.kind])).toEqual([
      ['test/hook.test.js', 'hook suite does a thing', 'LOAD_ERROR'],
      ['test/cart.test.js', 'cart discounts two or more', 'RED'],
      ['test/cart.test.js', 'cart no discount for one', 'PASS'],
      ['test/cart.test.js', 'cart skipped one', 'SKIP'],
    ]);
    expect(report.cases[0].outcome.message).toBe('1 !== 2');
    expect(report.fileErrors).toEqual([{ file: 'test/boot.test.js', message: 'boot "before all" hook: setup exploded' }]);
  });
  it('preserves duplicate test titles instead of dropping later cases', async () => {
    const { parseMochaReport } = await import('../src/runners/mocha.js');
    const report = parseMochaReport(JSON.stringify({
      tests: [
        { fullTitle: 'cart same', file: '/repo/test/cart.test.js', err: {} },
        { fullTitle: 'cart same', file: '/repo/test/cart.test.js', err: { message: 'boom' } },
      ],
      pending: [],
      failures: [
        { fullTitle: 'cart same', file: '/repo/test/cart.test.js', err: { message: 'boom' } },
      ],
    }), '/repo');
    expect(report.cases.map((c) => [c.file, c.name, c.outcome.kind])).toEqual([
      ['test/cart.test.js', 'cart same', 'PASS'],
      ['test/cart.test.js', 'cart same', 'RED'],
    ]);
  });
  it('maps a missing report after a load error to file errors', async () => {
    const { mochaAdapter } = await import('../src/runners/mocha.js');
    const fallback = mochaAdapter.noReport?.({
      stderr: "Exception during run: Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/repo/src/nope.js'",
      exitCode: 1,
      testFiles: ['test/a.test.js'],
    });
    expect(fallback?.cases).toEqual([]);
    expect(fallback?.fileErrors).toHaveLength(1);
    expect(fallback?.fileErrors[0].file).toBe('test/a.test.js');
    expect(fallback?.fileErrors[0].message).toContain('ERR_MODULE_NOT_FOUND');
    expect(mochaAdapter.noReport?.({ stderr: 'something else', exitCode: 1, testFiles: ['test/a.test.js'] })).toBeNull();
  });
  it('uses stdout when mocha load failure has no stderr', async () => {
    const { mochaAdapter } = await import('../src/runners/mocha.js');
    const fallback = mochaAdapter.noReport?.({
      stderr: '',
      stdout: "Error [ERR_MODULE_NOT_FOUND]: Cannot find module './missing.js'\n    at import",
      exitCode: 1,
      testFiles: ['test/a.test.js'],
    });
    expect(fallback?.fileErrors.map((e) => e.file)).toEqual(['test/a.test.js']);
    expect(fallback?.fileErrors[0]?.message).toContain('ERR_MODULE_NOT_FOUND');
  });
});

describe('detect', () => {
  it('detects mocha and monorepo workspace runners', async () => {
    expect(runnerFromCommand('npx mocha')).toBe('mocha');
    const mocha = tempTree({ 'package.json': JSON.stringify({ devDependencies: { mocha: '^12.0.0' } }) });
    expect(await detectRunner(mocha, ['test/a.test.js'])).toEqual({ runner: 'mocha', command: 'npx mocha' });
    const mono = tempTree({
      'package.json': JSON.stringify({ private: true, workspaces: ['packages/*'] }),
      'pnpm-lock.yaml': '',
      'packages/a/package.json': JSON.stringify({ name: 'a', devDependencies: { vitest: '^5.0.0' } }),
      'packages/a/test/a.test.ts': '',
    });
    expect(await detectRunner(mono, ['packages/a/test/a.test.ts'])).toEqual({
      runner: 'vitest', command: 'pnpm exec vitest run', cwd: 'packages/a',
    });
    const hoisted = tempTree({
      'package.json': JSON.stringify({ workspaces: ['packages/*'], devDependencies: { jest: '^29.0.0' } }),
      'packages/a/package.json': JSON.stringify({ name: 'a' }),
      'packages/a/test/a.test.js': '',
    });
    expect(await detectRunner(hoisted, ['packages/a/test/a.test.js'])).toEqual({ runner: 'jest', command: 'npx jest' });
  });
  it('splits quoted commands and identifies runners', () => {
    expect(splitCommand('npx vitest run --foo "bar baz"')).toEqual(['npx', 'vitest', 'run', '--foo', 'bar baz']);
    expect(splitCommand('node --test /tmp/my\\ dir/a.test.mjs')).toEqual(['node', '--test', '/tmp/my dir/a.test.mjs']);
    expect(splitCommand('pytest -k "a\\" b"')).toEqual(['pytest', '-k', 'a" b']);
    expect(splitCommand('node C:\\repo\\test\\a.test.js')).toEqual(['node', 'C:\\repo\\test\\a.test.js']);
    expect(runnerFromCommand('pnpm exec vitest run')).toBe('vitest');
    expect(runnerFromCommand('npx jest')).toBe('jest');
    expect(runnerFromCommand('python3 -m pytest')).toBe('pytest');
    expect(runnerFromCommand('npm test')).toBeNull();
  });

  it('recognizes python and pytest command variants', () => {
    expect(runnerFromCommand('python -m pytest -q')).toBe('pytest');
    expect(runnerFromCommand('python3.12 -m pytest')).toBe('pytest');
    expect(runnerFromCommand('py -3 -m pytest')).toBe('pytest');
    expect(runnerFromCommand('C:\\\\Python312\\\\python.exe -m pytest')).toBe('pytest');
    expect(runnerFromCommand('/usr/bin/pytest')).toBe('pytest');
    expect(runnerFromCommand('pytest-3')).toBe('pytest');
    expect(runnerFromCommand('pytest-3.12 -q')).toBe('pytest');
    expect(runnerFromCommand('pytest-cov')).toBeNull();
    expect(runnerFromCommand('env CI=1 npx vitest run')).toBe('vitest');
    expect(runnerFromCommand('FOO=bar pnpm exec jest')).toBe('jest');
    expect(runnerFromCommand('py.test -q')).toBe('pytest');
    expect(runnerFromCommand('python -m py.test')).toBe('pytest');
    expect(runnerFromCommand('py.test-3.12 -q')).toBe('pytest');
    expect(runnerFromCommand('python3 -m pytest -k smoke')).toBe('pytest');

    expect(runnerFromCommand('uv run pytest -q')).toBe('pytest');
    expect(runnerFromCommand('poetry run pytest')).toBe('pytest');
    expect(runnerFromCommand('conda run -n myenv pytest -q')).toBe('pytest');
    expect(runnerFromCommand('conda run --name myenv python -m pytest')).toBe('pytest');
    expect(runnerFromCommand('conda run -n vitest pytest -q')).toBe('pytest');
    expect(runnerFromCommand('conda -n myenv run pytest -q')).toBe('pytest');
    expect(runnerFromCommand('poetry -C backend run pytest')).toBe('pytest');
    expect(runnerFromCommand('poetry -n run pytest')).toBe('pytest');
    expect(runnerFromCommand('uv run --with pytest pytest -q')).toBe('pytest');
    expect(runnerFromCommand('env -C backend pytest -q')).toBe('pytest');
    expect(runnerFromCommand('pnpm -F pkg exec vitest run')).toBe('vitest');
    expect(runnerFromCommand('yarn -C pkg jest')).toBe('jest');
    expect(runnerFromCommand('python -W ignore -m pytest')).toBe('pytest');
    expect(runnerFromCommand('python3 -X dev -m pytest')).toBe('pytest');
    expect(runnerFromCommand('python -q -m pytest')).toBe('pytest');
    expect(runnerFromCommand('python -x -m pytest')).toBe('pytest');
    expect(runnerFromCommand('python -B -m pytest')).toBe('pytest');
    expect(runnerFromCommand('python -x script.py')).toBeNull();
  });

  it('recognizes node --test command shim suffix variants', () => {
    expect(runnerFromCommand('node.cmd --test')).toBe('node-test');
    expect(runnerFromCommand('node.ps1 --test')).toBe('node-test');
    expect(runnerFromCommand('nodejs.exe --test')).toBe('node-test');
    expect(runnerFromCommand('node20 --test')).toBe('node-test');
    expect(runnerFromCommand('node-20 --test test/foo.mjs')).toBe('node-test');
    expect(runnerFromCommand('nodejs18 --test')).toBe('node-test');
  });

  it('recognizes node --test with value-taking node flags before --test', () => {
    expect(runnerFromCommand('node --test-shard 1/2 --test test/foo.mjs')).toBe('node-test');
    expect(runnerFromCommand('node --test-concurrency 2 --test test/foo.mjs')).toBe('node-test');
    expect(runnerFromCommand('node --test-skip-pattern "slow" --test test/foo.mjs')).toBe('node-test');
    expect(runnerFromCommand('node --test-timeout 5000 --test test/foo.mjs')).toBe('node-test');
    expect(runnerFromCommand('node --test-global-setup ./setup.mjs --test test/foo.mjs')).toBe('node-test');
    expect(runnerFromCommand('node --require ./setup.cjs --test test/foo.cjs')).toBe('node-test');
    expect(runnerFromCommand('node --import ./register.mjs --test test/foo.mjs')).toBe('node-test');
    expect(runnerFromCommand('node --experimental-loader ts-node/esm --test test/foo.mjs')).toBe('node-test');
    expect(runnerFromCommand('node --experimental-default-type module --test test/foo.mjs')).toBe('node-test');
    expect(runnerFromCommand('node --disable-warning ExperimentalWarning --test test/foo.mjs')).toBe('node-test');
    expect(runnerFromCommand('node --redirect-warnings warnings.log --test test/foo.mjs')).toBe('node-test');
    expect(runnerFromCommand('node --test-coverage-exclude "dist/**" --test test/foo.mjs')).toBe('node-test');
    expect(runnerFromCommand('node --test-coverage-include src --test test/foo.mjs')).toBe('node-test');
    expect(runnerFromCommand('node --test-coverage-lines 80 --test test/foo.mjs')).toBe('node-test');
    expect(runnerFromCommand('node --env-file .env --test test/foo.mjs')).toBe('node-test');
    expect(runnerFromCommand('node --env-file-if-exists .env.local --test test/foo.mjs')).toBe('node-test');
    // env-assignment token whose basename looks like a runner must not be misdetected
    expect(runnerFromCommand('PATH=/usr/bin/node --test test/foo.mjs')).toBeNull();
    expect(runnerFromCommand('TOOL=/opt/vitest something')).toBeNull();
  });

  it('recognizes node --test commands', () => {
    expect(runnerFromCommand('node --test')).toBe('node-test');
    expect(runnerFromCommand('/usr/bin/node --test --test-reporter=junit')).toBe('node-test');
    expect(runnerFromCommand('node --loader tsx --test')).toBe('node-test');
    expect(runnerFromCommand('node --import tsx --test test/foo.test.ts')).toBe('node-test');
    expect(runnerFromCommand('node.exe --test test/foo.test.mjs')).toBe('node-test');
    expect(runnerFromCommand('NODE_OPTIONS=--trace-warnings node --test')).toBe('node-test');
    expect(runnerFromCommand('env CI=1 node --test --test-reporter=spec')).toBe('node-test');
    expect(runnerFromCommand('npx --no-install node --test')).toBe('node-test');
  });

  it('does not treat node script execution with --test flag as node --test runner', () => {
    expect(runnerFromCommand('node script.js --test')).toBeNull();
    expect(runnerFromCommand('node mytest.mjs --test --reporter=spec')).toBeNull();
    expect(runnerFromCommand('node -e "console.log(1)" --test')).toBeNull();
    expect(runnerFromCommand('node --eval "x()" --test')).toBeNull();
    expect(runnerFromCommand('node -p "1" --test')).toBeNull();
    expect(runnerFromCommand('node --loader tsx script.ts --test')).toBeNull();
    expect(runnerFromCommand('node --experimental-strip-types script.ts --test')).toBeNull();
    expect(runnerFromCommand('node -- --test')).toBeNull();
    expect(runnerFromCommand('node -- script.mjs --test')).toBeNull();
  });

  it('does not treat node --check script mode as node --test', () => {
    expect(runnerFromCommand('node -c script.js --test')).toBeNull();
    expect(runnerFromCommand('node -c script.js')).toBeNull();
    expect(runnerFromCommand('node --check script.js --test')).toBeNull();
    expect(runnerFromCommand('node -C production --test')).toBe('node-test');
    expect(runnerFromCommand('node -C=production --test')).toBe('node-test');
    expect(runnerFromCommand('node -C production script.js')).toBeNull();
    expect(runnerFromCommand('node -C production vitest.mjs')).toBe('vitest');
  });

  it('does not confuse node --test with runner names inside file paths', () => {
    expect(runnerFromCommand('node --test test/cart.vitest.test.mjs')).toBe('node-test');
    expect(runnerFromCommand('node --test test/cart.mocha.test.mjs')).toBe('node-test');
    expect(runnerFromCommand('node --test test/cart.jest.test.mjs')).toBe('node-test');
    expect(runnerFromCommand('node --test test/cart.pytest.test.mjs')).toBe('node-test');
  });

  it('does not confuse runner names inside file path arguments', () => {
    expect(runnerFromCommand('npx jest --runTestsByPath test/vitest-migration.test.ts')).toBe('jest');
    expect(runnerFromCommand('pnpm exec mocha test/jest-helper.test.js')).toBe('mocha');
    expect(runnerFromCommand('npx vitest run test/jest-compat.test.ts')).toBe('vitest');
  });

  it('does not misidentify runner names passed as options or positional arguments', () => {
    expect(runnerFromCommand('pytest -k vitest')).toBe('pytest');
    expect(runnerFromCommand('pytest -k jest')).toBe('pytest');
    expect(runnerFromCommand('pytest -k mocha')).toBe('pytest');
    expect(runnerFromCommand('pytest tests/vitest')).toBe('pytest');
    expect(runnerFromCommand('python3 -m pytest -k vitest')).toBe('pytest');
    expect(runnerFromCommand('jest -t vitest')).toBe('jest');
    expect(runnerFromCommand('mocha -g vitest')).toBe('mocha');
    expect(runnerFromCommand('node --test --test-name-pattern vitest')).toBe('node-test');
  });

  it('parses node --test junit output', async () => {
    const { nodeTestAdapter } = await import('../src/runners/node-test.js');
    const dir = tempDir({});
    const reportPath = join(dir, 'node-report.xml');
    writeFileSync(reportPath, `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
	<testcase name="passes" time="0.001" classname="test" file="${join(dir, 'a.test.mjs')}"/>
	<testcase name="fails" time="0.001" classname="test" file="${join(dir, 'a.test.mjs')}">
		<failure type="testCodeFailure" message="boom">boom</failure>
	</testcase>
	<testcase name="skipped" time="0.000" classname="test" file="${join(dir, 'a.test.mjs')}">
		<skipped type="skipped" message="true"/>
	</testcase>
</testsuites>`);
    const report = await nodeTestAdapter.parseReport(reportPath, dir);
    expect(report.cases.map((c) => [c.name, c.outcome.kind])).toEqual([
      ['passes', 'PASS'],
      ['fails', 'RED'],
      ['skipped', 'SKIP'],
    ]);
    expect(report.cases[1].outcome.message).toContain('boom');
  });

  it('attributes node --test junit cases to the only test file when file attribute is missing', async () => {
    const { nodeTestAdapter } = await import('../src/runners/node-test.js');
    const dir = tempDir({});
    const reportPath = join(dir, 'node-report.xml');
    writeFileSync(reportPath, `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
	<testcase name="passes" time="0.001" classname="test"/>
	<testcase name="fails" time="0.001" classname="test">
		<failure type="testCodeFailure" message="boom">boom</failure>
	</testcase>
</testsuites>`);
    const report = await nodeTestAdapter.parseReport(reportPath, dir, ['test/cart.test.mjs']);
    expect(report.cases.map((c) => [c.file, c.name, c.outcome.kind])).toEqual([
      ['test/cart.test.mjs', 'passes', 'PASS'],
      ['test/cart.test.mjs', 'fails', 'RED'],
    ]);
  });

  it('parses nested node --test suites into describe-qualified names', async () => {
    const { nodeTestAdapter } = await import('../src/runners/node-test.js');
    const dir = tempDir({});
    const reportPath = join(dir, 'node-report.xml');
    writeFileSync(reportPath, `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
	<testcase name="top level" time="0.001" classname="test" file="${join(dir, 'test/cart.test.mjs')}"/>
	<testsuite name="Cart" time="0.002" tests="2">
		<testcase name="pays" time="0.001" classname="Cart" file="${join(dir, 'test/cart.test.mjs')}"/>
		<testsuite name="inner suite" time="0.001" tests="1">
			<testcase name="fails" time="0.001" classname="Cart.inner suite" file="${join(dir, 'test/cart.test.mjs')}">
				<failure type="testCodeFailure" message="boom">boom</failure>
			</testcase>
		</testsuite>
	</testsuite>
</testsuites>`);
    const report = await nodeTestAdapter.parseReport(reportPath, dir);
    expect(report.cases.map((c) => [c.file, c.name, c.outcome.kind])).toEqual([
      ['test/cart.test.mjs', 'top level', 'PASS'],
      ['test/cart.test.mjs', 'Cart pays', 'PASS'],
      ['test/cart.test.mjs', 'Cart inner suite fails', 'RED'],
    ]);
  });

  it('qualifies nested node --test cases when file attributes are missing', async () => {
    const { nodeTestAdapter } = await import('../src/runners/node-test.js');
    const dir = tempDir({});
    const reportPath = join(dir, 'node-report.xml');
    writeFileSync(reportPath, `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
	<testsuite name="suite one" tests="1">
		<testcase name="direct case" time="0.001" classname="test"/>
		<testsuite name="inner suite" tests="1">
			<testcase name="deep case" time="0.001" classname="test"/>
		</testsuite>
	</testsuite>
</testsuites>`);
    const report = await nodeTestAdapter.parseReport(reportPath, dir, ['test/cart.test.mjs']);
    expect(report.cases.map((c) => [c.file, c.name, c.outcome.kind])).toEqual([
      ['test/cart.test.mjs', 'suite one direct case', 'PASS'],
      ['test/cart.test.mjs', 'suite one inner suite deep case', 'PASS'],
    ]);
  });

  it('builds node --test args with junit reporter', async () => {
    const { nodeTestAdapter } = await import('../src/runners/node-test.js');
    expect(nodeTestAdapter.buildArgs(['test/a.test.mjs'], '/tmp/r.xml')).toEqual([
      '--test-reporter=junit',
      '--test-reporter-destination=/tmp/r.xml',
      'test/a.test.mjs',
    ]);
  });

  it('reports node --test module load failures as file errors', async () => {
    const { nodeTestAdapter } = await import('../src/runners/node-test.js');
    const report = nodeTestAdapter.noReport?.({
      stderr: "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/repo/test/nope.mjs' imported from /repo/test/broken.test.mjs",
      exitCode: 1,
      testFiles: ['test/broken.test.mjs'],
    });
    expect(report).not.toBeNull();
    expect(report?.cases).toEqual([]);
    expect(report?.fileErrors).toEqual([
      { file: 'test/broken.test.mjs', message: expect.stringContaining('ERR_MODULE_NOT_FOUND') },
    ]);
  });

  it('uses stdout when node --test load failure has no stderr', async () => {
    const { nodeTestAdapter } = await import('../src/runners/node-test.js');
    const report = nodeTestAdapter.noReport?.({
      stderr: '',
      stdout: "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/repo/test/nope.mjs'",
      exitCode: 1,
      testFiles: ['test/broken.test.mjs'],
    });
    expect(report?.fileErrors).toEqual([
      { file: 'test/broken.test.mjs', message: expect.stringContaining('ERR_MODULE_NOT_FOUND') },
    ]);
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
  it('uses a repository virtualenv python for pytest detection', async () => {
    const dir = tempTree({ 'tests/test_a.py': '', '.venv/bin/python': '' });
    expect(await detectRunner(dir, ['tests/test_a.py'])).toEqual({ runner: 'pytest', command: '.venv/bin/python -m pytest' });
  });
  it('uses a package-local virtualenv python when repo root has none', async () => {
    const dir = tempTree({ 'services/api/tests/test_a.py': '', 'services/api/.venv/bin/python': '' });
    expect(await detectRunner(dir, ['services/api/tests/test_a.py'])).toEqual({
      runner: 'pytest',
      command: 'services/api/.venv/bin/python -m pytest',
    });
  });
  it('prefers repository-root virtualenv over package-local virtualenv', async () => {
    const dir = tempTree({
      'services/api/tests/test_a.py': '',
      'services/api/.venv/bin/python': '',
      '.venv/bin/python': '',
    });
    expect(await detectRunner(dir, ['services/api/tests/test_a.py'])).toEqual({
      runner: 'pytest',
      command: '.venv/bin/python -m pytest',
    });
  });
  it('falls back to python3 when python test files resolve to different local venvs', async () => {
    const dir = tempTree({
      'services/api/tests/test_a.py': '',
      'services/api/.venv/bin/python': '',
      'services/worker/tests/test_b.py': '',
      'services/worker/.venv/bin/python': '',
    });
    expect(await detectRunner(dir, ['services/api/tests/test_a.py', 'services/worker/tests/test_b.py'])).toEqual({
      runner: 'pytest',
      command: 'python3 -m pytest',
    });
  });
  it('returns null for mixed python and js test files', async () => {
    const dir = tempDir({ 'package.json': JSON.stringify({ devDependencies: { vitest: '^3.0.0' } }) });
    expect(await detectRunner(dir, ['test/a.test.ts', 'tests/test_b.py'])).toBeNull();
  });
});

describe('runTests infra errors', () => {
  it('includes stdout in infra error when no report is written', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'firstfail-exec-'));
    writeFileSync(join(dir, 'boom.mjs'), "console.log('boom-out'); process.exit(2);\n");
    const { runTests } = await import('../src/exec.js');
    const result = await runTests({
      command: `${process.execPath} boom.mjs`,
      adapter: { id: 'vitest', buildArgs: () => [], async parseReport() { return { cases: [], fileErrors: [] }; } } as any,
      testFiles: [],
      cwd: dir,
      reportPath: join(dir, 'missing.json'),
      timeoutMs: 5000,
    });
    rmSync(dir, { recursive: true, force: true });
    expect(result.infraError).toContain('without writing a report');
    expect(result.infraError).toContain('boom-out');
    expect(result.report.cases).toEqual([]);
  });

  it('returns infra error when adapter noReport throws', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ff-noreport-throw-'));
    const script = join(dir, 'boom.mjs');
    writeFileSync(script, 'process.exit(2);\n');
    const result = await runTests({
      command: `${process.execPath} ${script}`,
      adapter: { id: 'vitest', buildArgs: () => [], async parseReport() { return { cases: [], fileErrors: [] }; }, noReport() { throw new Error('boom-noReport'); } } as any,
      testFiles: ['test/a.test.ts'],
      cwd: dir,
      reportPath: join(dir, 'missing.json'),
      timeoutMs: 5000,
    });
    expect(result.infraError).toContain('boom-noReport');
    expect(result.report.cases).toEqual([]);
  });

  it('reports a clean message when runner is killed by signal without a report', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'firstfail-exec-'));
    writeFileSync(join(dir, 'signal.mjs'), "process.kill(process.pid, 'SIGTERM'); setInterval(() => {}, 1000);\n");
    const { runTests } = await import('../src/exec.js');
    const result = await runTests({
      command: `${process.execPath} signal.mjs`,
      adapter: { id: 'vitest', buildArgs: () => [], async parseReport() { return { cases: [], fileErrors: [] }; } } as any,
      testFiles: [],
      cwd: dir,
      reportPath: join(dir, 'missing.json'),
      timeoutMs: 5000,
    });
    rmSync(dir, { recursive: true, force: true });
    expect(result.infraError).toContain('without writing a report');
    expect(result.infraError).toContain('signal SIGTERM');
    expect(result.infraError).not.toContain('code null');
    expect(result.report.cases).toEqual([]);
  });

  it('returns infra error when adapter buildArgs throws', async () => {
    const { runTests } = await import('../src/exec.js');
    const result = await runTests({
      command: `${process.execPath} -e ""`,
      adapter: { id: 'vitest', buildArgs: () => { throw new Error('boom-build'); }, async parseReport() { return { cases: [], fileErrors: [] }; } } as any,
      testFiles: ['test/a.test.ts'],
      cwd: process.cwd(),
      reportPath: join(process.cwd(), 'missing.json'),
      timeoutMs: 5000,
    });
    expect(result.infraError).toContain('boom-build');
    expect(result.report.cases).toEqual([]);
  });
});
