import { readFile } from 'node:fs/promises';
import type { CaseResult, FileError, RunnerReport } from '../types.js';
import type { RunnerAdapter } from './types.js';
import { relPath } from './js.js';

interface MochaErr {
  message?: string;
  stack?: string;
}
interface MochaTest {
  fullTitle?: string;
  title?: string;
  file?: string;
  err?: MochaErr;
}
interface MochaReport {
  tests?: MochaTest[];
  pending?: MochaTest[];
  failures?: MochaTest[];
}

// Mocha reports hook failures as synthetic failures such as
//   hook suite "before each" hook for "does a thing"
//   outer "before all" hook for "does a thing"
//   boot "before all" hook
const HOOK = /^(?:(.*?)\s+)?"(?:before|after) (?:all|each)" hook(?: for "(.*)")?$/;

function errText(err: MochaErr | undefined): string {
  return (err?.message ?? err?.stack ?? '').trim();
}

export function parseMochaReport(jsonText: string, repoDir: string): RunnerReport {
  const data = JSON.parse(jsonText) as MochaReport;
  const cases: CaseResult[] = [];
  const fileErrors: FileError[] = [];
  // Deduplicate only synthetic hook-failure cases. Real tests may share a title
  // (Mocha allows duplicates); keep every one so duplicate-name guards work.
  const seenHooks = new Set<string>();
  const pending = new Set(
    (data.pending ?? []).map((p) => `${relPath(p.file ?? '', repoDir)}\0${p.fullTitle ?? p.title ?? ''}`),
  );

  // Hook failures are reported separately from ordinary test results.
  for (const f of data.failures ?? []) {
    const full = f.fullTitle ?? f.title ?? '';
    const hm = HOOK.exec(full);
    if (!hm) continue; // ordinary failed tests are handled through `tests`
    const file = relPath(f.file ?? '', repoDir);
    const suite = (hm[1] ?? '').trim();
    const subject = hm[2];
    const message = errText(f.err) || 'test hook failed';
    if (subject !== undefined && subject !== '') {
      const name = suite ? `${suite} ${subject}` : subject;
      const key = `${file}\0${name}`;
      if (seenHooks.has(key)) continue;
      seenHooks.add(key);
      cases.push({ file, name, outcome: { kind: 'LOAD_ERROR', message } });
    } else if (!fileErrors.some((e) => e.file === file)) {
      fileErrors.push({ file, message: `${full}: ${message}` });
    }
  }

  for (const t of data.tests ?? []) {
    const file = relPath(t.file ?? '', repoDir);
    const name = t.fullTitle ?? t.title ?? '';
    const key = `${file}\0${name}`;
    if (errText(t.err) !== '') {
      cases.push({ file, name, outcome: { kind: 'RED', message: errText(t.err) } });
    } else if (pending.has(key)) {
      cases.push({ file, name, outcome: { kind: 'SKIP' } });
    } else {
      cases.push({ file, name, outcome: { kind: 'PASS' } });
    }
  }
  return { cases, fileErrors };
}

export const mochaAdapter: RunnerAdapter = {
  id: 'mocha',
  buildArgs: (testFiles, reportPath) => [...testFiles, '--reporter', 'json', '--reporter-option', `output=${reportPath}`],
  parseReport: async (reportPath, repoDir) => parseMochaReport(await readFile(reportPath, 'utf8'), repoDir),
  noReport: ({ stderr, stdout, testFiles }) => {
    // A module load or syntax error aborts mocha before it writes a JSON report.
    const detail = stderr.trim() || (stdout ?? '').trim();
    if (!/Exception during run|Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|SyntaxError/i.test(detail)) return null;
    const message = detail.slice(-1000) || 'mocha failed to load test files';
    return { cases: [], fileErrors: testFiles.map((file) => ({ file, message })) };
  },
};
