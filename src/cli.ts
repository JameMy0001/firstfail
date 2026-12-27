import { parseArgs } from 'node:util';
import { runCheck } from './check.js';
import { formatText } from './report.js';

const USAGE = `Usage: firstfail check [options]

Options:
  --base <ref>             Base git ref (default: origin/main, then main)
  --head <ref>             Head git ref (default: HEAD)
  --test-cmd <cmd>         Runner-level test command (vitest, jest, pytest)
  --allow-import           Treat base import/load failures as proof
  --if-no-tests pass|fail  Exit behavior when no test files changed (default: fail)
  --json                   Print JSON to stdout (human report goes to stderr)
  --cwd <dir>              Repository directory (default: current directory)`;

async function main(): Promise<void> {
  let values: {
    base?: string;
    head?: string;
    'test-cmd'?: string;
    json?: boolean;
    'allow-import'?: boolean;
    'if-no-tests'?: string;
    cwd?: string;
  };
  let positionals: string[];
  try {
    const parsed = parseArgs({
      allowPositionals: true,
      options: {
        base: { type: 'string' },
        head: { type: 'string' },
        'test-cmd': { type: 'string' },
        json: { type: 'boolean', default: false },
        'allow-import': { type: 'boolean', default: false },
        'if-no-tests': { type: 'string', default: 'fail' },
        cwd: { type: 'string', default: process.cwd() },
      },
    });
    values = parsed.values;
    positionals = parsed.positionals;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }

  if (positionals[0] !== 'check') {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const ifNoTests = values['if-no-tests'];
  if (ifNoTests !== 'pass' && ifNoTests !== 'fail') {
    console.error('--if-no-tests must be "pass" or "fail"');
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }

  const result = await runCheck({
    cwd: values.cwd as string,
    base: values.base,
    head: values.head,
    testCmd: values['test-cmd'],
    allowImport: values['allow-import'] as boolean,
    ifNoTests,
  });
  const text = formatText(result);
  if (values.json) {
    console.error(text);
    console.log(JSON.stringify(result));
  } else {
    console.log(text);
  }
  process.exitCode = result.exitCode;
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 2;
});
