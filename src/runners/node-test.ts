import { readFile } from 'node:fs/promises';
import type { RunnerAdapter } from './types.js';
import { parsePytestJunit } from './pytest.js';

// node --test can emit JUnit via --test-reporter=junit --test-reporter-destination=<file>.
// The JUnit shape is close enough to pytest's that we reuse the tolerant parser.
export const nodeTestAdapter: RunnerAdapter = {
  id: 'node-test',
  buildArgs: (testFiles, reportPath) => [
    ...testFiles,
    '--test-reporter=junit',
    `--test-reporter-destination=${reportPath}`,
  ],
  parseReport: async (reportPath, repoDir) => parsePytestJunit(await readFile(reportPath, 'utf8'), repoDir),
};
