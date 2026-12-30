import type { RunnerId, RunnerReport } from '../types.js';

export interface NoReportInfo {
  stderr: string;
  stdout?: string;
  exitCode: number | null;
  testFiles: string[];
}

export interface RunnerAdapter {
  id: RunnerId;
  buildArgs(testFiles: string[], reportPath: string): string[];
  parseReport(reportPath: string, repoDir: string, testFiles?: string[]): Promise<RunnerReport>;
  // Runner exited without writing a structured report; return a report if the
  // failure is still a test-level load error (e.g. pytest conftest import).
  noReport?(info: NoReportInfo): RunnerReport | null;
}
