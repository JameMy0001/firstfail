import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { CaseResult, FileError, RunnerReport } from '../types.js';
import { hookFailureLine } from '../source.js';
import type { RunnerAdapter } from './types.js';

export function relPath(name: string, repoDir: string): string {
  const abs = isAbsolute(name) ? name : resolve(repoDir, name);
  let rel = relative(repoDir, abs);
  if (rel.startsWith('..')) {
    try {
      const real = relative(realpathSync(repoDir), abs);
      if (!real.startsWith('..')) rel = real;
    } catch {
      // keep the original relative path
    }
  }
  return rel.replace(/\\/g, '/');
}

interface AssertionResult {
  fullName?: string;
  ancestorTitles?: string[];
  title?: string;
  status?: string;
  failureMessages?: string[];
}
interface TestResult {
  name?: string;
  status?: string;
  message?: string;
  assertionResults?: AssertionResult[];
}
interface JsReport {
  testResults?: TestResult[];
}

export function parseJsReport(jsonText: string, repoDir: string): RunnerReport {
  const data = JSON.parse(jsonText) as JsReport;
  const cases: CaseResult[] = [];
  const fileErrors: FileError[] = [];
  for (const suite of data.testResults ?? []) {
    const file = relPath(suite.name ?? '', repoDir);
    const assertions = suite.assertionResults ?? [];
    const hasFailedAssertion = assertions.some((a) => a.status === 'failed');
    const message = (suite.message ?? '').trim();
    // Jest fills `message` for any failed suite, so only a suite failure with no
    // failed assertion (import error, beforeAll/hook abort) is a file error.
    if (suite.status === 'failed' && !hasFailedAssertion) {
      fileErrors.push({ file, message: message || 'test suite failed to run' });
    }
    let source: string | null | undefined;
    const readSource = (): string | null => {
      if (source !== undefined) return source;
      const full = join(repoDir, file);
      source = existsSync(full) ? readFileSync(full, 'utf8') : null;
      return source;
    };
    for (const a of assertions) {
      const ancestors = a.ancestorTitles ?? [];
      const name = ancestors.length > 0 && a.title
        ? [...ancestors, a.title].join(' ')
        : a.fullName || a.title || '';
      let outcome: CaseResult['outcome'];
      if (a.status === 'passed') {
        outcome = { kind: 'PASS' };
      } else if (a.status === 'failed') {
        const messages = a.failureMessages ?? [];
        const src = readSource();
        const hookError = src !== null && messages.some((m) => hookFailureLine(src, m, file) !== null);
        outcome = hookError
          ? { kind: 'LOAD_ERROR', message: messages.join('\n') }
          : { kind: 'RED', message: messages.join('\n') };
      } else {
        outcome = { kind: 'SKIP' };
      }
      cases.push({ file, name, outcome });
    }
  }
  return { cases, fileErrors };
}

async function parseFile(reportPath: string, repoDir: string): Promise<RunnerReport> {
  return parseJsReport(await readFile(reportPath, 'utf8'), repoDir);
}

export const vitestAdapter: RunnerAdapter = {
  id: 'vitest',
  buildArgs: (testFiles, reportPath) => [...testFiles, '--reporter=json', `--outputFile=${reportPath}`],
  parseReport: parseFile,
};

export const jestAdapter: RunnerAdapter = {
  id: 'jest',
  buildArgs: (testFiles, reportPath) => ['--runTestsByPath', ...testFiles, '--json', `--outputFile=${reportPath}`],
  parseReport: parseFile,
};
