import type { RunnerId, RunnerReport } from '../types.js';

export interface RunnerAdapter {
  id: RunnerId;
  buildArgs(testFiles: string[], reportPath: string): string[];
  parseReport(reportPath: string, repoDir: string): Promise<RunnerReport>;
}
