import { readFile } from 'node:fs/promises';
import type { RunnerAdapter } from './types.js';
import { parsePytestJunit } from './pytest.js';

// node --test can emit JUnit via --test-reporter=junit --test-reporter-destination=<file>.
// The JUnit shape is close enough to pytest's that we reuse the tolerant parser.
export const nodeTestAdapter: RunnerAdapter = {
  id: 'node-test',
  buildArgs: (testFiles, reportPath) => [
    '--test-reporter=junit',
    `--test-reporter-destination=${reportPath}`,
    ...testFiles,
  ],
  parseReport: async (reportPath, repoDir, testFiles) => {
    const report = parsePytestJunit(await readFile(reportPath, 'utf8'), repoDir, { suitePrefix: true });
    // Node 22's JUnit reporter omits the `file` attribute (testcases only carry
    // classname="test"). When the run covered a single test file, attribute all
    // reported cases to it; with multiple files we cannot tell them apart.
    if (testFiles && testFiles.length === 1) {
      const only = testFiles[0]!;
      report.cases = report.cases.map((c) => ({ ...c, file: only }));
    }
    return report;
  },
  noReport: ({ stderr, stdout, exitCode, testFiles }) => {
    // node --test may print module-load/syntax errors to stdout (not stderr) and exit
    // without writing a JUnit report. A missing report + non-zero exit is actionable.
    if (exitCode === 0) return null;
    const detail = stderr.trim() || (stdout ?? '').trim();
    const message = detail.slice(-1000) || 'node --test exited without writing a JUnit report';
    return { cases: [], fileErrors: testFiles.map((file) => ({ file, message })) };
  },
};
