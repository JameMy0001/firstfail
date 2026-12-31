import type { RunnerId } from '../types.js';
import type { RunnerAdapter } from './types.js';
import { vitestAdapter, jestAdapter } from './js.js';
import { mochaAdapter } from './mocha.js';
import { pytestAdapter } from './pytest.js';
import { nodeTestAdapter } from './node-test.js';

export const adapters: Record<RunnerId, RunnerAdapter> = {
  vitest: vitestAdapter,
  jest: jestAdapter,
  mocha: mochaAdapter,
  pytest: pytestAdapter,
  'node-test': nodeTestAdapter,
};
