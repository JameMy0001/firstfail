import { parseArgs } from 'node:util';
import { runCheck } from './check.js';
import { formatGithub, formatText } from './report.js';
import type { VerdictResult } from './types.js';

// Injected at build time (scripts/build.mjs) from package.json so the CLI
// version can never drift from the published package. The typeof guard keeps
// unbundled or misconfigured builds from crashing with a ReferenceError.
declare const __FIRSTFAIL_VERSION__: string | undefined;
const VERSION: string = typeof __FIRSTFAIL_VERSION__ === 'string' ? __FIRSTFAIL_VERSION__ : '0.0.0-dev';

const USAGE = `Usage: firstfail check [options]

Options:
  --base <ref>             Base git ref (default: origin/main, main, then master)
  --head <ref>             Head git ref (default: HEAD)
  --test-cmd <cmd>         Runner-level test command (vitest, jest, mocha, pytest, or node --test),
                           not a wrapper like npm test; may be prefixed with KEY=VALUE
  --allow-import           Treat base import/load failures as proof
  --if-no-tests pass|fail  Exit behavior when no test files changed (default: fail)
  --timeout <ms>           Per-run timeout in milliseconds (default: 300000)
  --format <text|json|github>  Output format (default: text). "github" adds workflow annotations (alias: github-actions). If set, --format takes precedence over --json
  --json                   Alias for --format json
  --cwd <dir>              Repository directory (default: current directory)
  -h, --help               Show this help
  -V, --version            Show the version`;

type OutputFormat = 'text' | 'json' | 'github';

function wantsJson(argv: string[]): boolean {
  let jsonFlag = false;
  let format: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    // Respect end-of-options marker, same as parseArgs.
    if (a === '--') break;
    if (a === '--json') {
      jsonFlag = true;
      continue;
    }
    if (a === '--format') {
      format = (argv[i + 1] ?? '').trim().toLowerCase();
      i++;
      continue;
    }
    if (a.startsWith('--format=')) {
      format = a.slice('--format='.length).trim().toLowerCase();
    }
  }
  if (format !== undefined) return format === 'json';
  return jsonFlag;
}

function argError(message: string, format: OutputFormat): void {
  if (format === 'json') {
    const result: VerdictResult = { schemaVersion: 1, verdict: 'ERROR', exitCode: 2, reason: message, baseSha: '', headSha: '', changedCaseCount: 0, cases: [], version: VERSION };
    console.log(JSON.stringify(result));
  } else {
    console.error(message);
    console.error(USAGE);
  }
  process.exitCode = 2;
}

async function main(): Promise<void> {
  const jsonRequested = wantsJson(process.argv);
  let values: {
    base?: string;
    head?: string;
    'test-cmd'?: string;
    json?: boolean;
    'allow-import'?: boolean;
    'if-no-tests'?: string;
    timeout?: string;
    format?: string;
    cwd?: string;
    help?: boolean;
    version?: boolean;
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
        timeout: { type: 'string' },
        format: { type: 'string' },
        cwd: { type: 'string', default: process.cwd() },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'V', default: false },
      },
    });
    values = parsed.values;
    positionals = parsed.positionals;
  } catch (e) {
    argError(e instanceof Error ? e.message : String(e), jsonRequested ? 'json' : 'text');
    return;
  }

  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (values.version) {
    console.log(VERSION);
    return;
  }
  const formatRaw = (values.format ?? (values.json ? 'json' : 'text')).trim().toLowerCase();
  const normalizedFormat = formatRaw === 'github-actions' ? 'github' : formatRaw;
  if (normalizedFormat !== 'text' && normalizedFormat !== 'json' && normalizedFormat !== 'github') {
    argError('--format must be "text", "json", or "github"', jsonRequested ? 'json' : 'text');
    return;
  }
  const format = normalizedFormat as OutputFormat;
  if (positionals[0] !== 'check') {
    argError(positionals.length === 0 ? 'missing command' : `unknown command: ${positionals[0]}`, format);
    return;
  }
  if (positionals.length > 1) {
    argError(`unexpected argument: ${positionals[1]}`, format);
    return;
  }
  const ifNoTestsRaw = (values['if-no-tests'] ?? 'fail').trim().toLowerCase();
  if (ifNoTestsRaw !== 'pass' && ifNoTestsRaw !== 'fail') {
    argError('--if-no-tests must be "pass" or "fail"', format);
    return;
  }
  const ifNoTests = ifNoTestsRaw as 'pass' | 'fail';
  let timeoutMs: number | undefined;
  if (values.timeout !== undefined) {
    timeoutMs = Number(values.timeout);
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
      argError('--timeout must be a positive integer number of milliseconds', format);
      return;
    }
  }

  const result = await runCheck({
    cwd: ((values.cwd as string | undefined) ?? process.cwd()).trim() || process.cwd(),
    base: (values.base as string | undefined)?.trim() || undefined,
    head: (values.head as string | undefined)?.trim() || undefined,
    testCmd: (values['test-cmd'] as string | undefined)?.trim() || undefined,
    allowImport: values['allow-import'] as boolean,
    ifNoTests,
    timeoutMs,
  });
  result.version = VERSION;
  const text = formatText(result);
  if (format === 'json') {
    console.error(text);
    console.log(JSON.stringify(result));
  } else if (format === 'github') {
    console.log(formatGithub(result));
  } else {
    console.log(text);
  }
  process.exitCode = result.exitCode;
}

main().catch((e) => {
  const message = e instanceof Error ? e.message : String(e);
  if (wantsJson(process.argv)) {
    const result: VerdictResult = { schemaVersion: 1, verdict: 'ERROR', exitCode: 2, reason: message, baseSha: '', headSha: '', changedCaseCount: 0, cases: [], version: VERSION };
    console.log(JSON.stringify(result));
  } else {
    console.error(message);
  }
  process.exitCode = 2;
});
