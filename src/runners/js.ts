import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import type { CaseResult, FileError, RunnerReport } from '../types.js';
import type { RunnerAdapter } from './types.js';

function relPath(name: string, repoDir: string): string {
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
    const message = (suite.message ?? '').trim();
    if (suite.status === 'failed' && message !== '') {
      fileErrors.push({ file, message });
    }
    for (const a of suite.assertionResults ?? []) {
      const name = a.fullName || a.title || '';
      let outcome: CaseResult['outcome'];
      if (a.status === 'passed') {
        outcome = { kind: 'PASS' };
      } else if (a.status === 'failed') {
        outcome = { kind: 'RED', message: (a.failureMessages ?? []).join('\n') };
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
