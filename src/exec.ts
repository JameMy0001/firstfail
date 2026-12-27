import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { splitCommand } from './runners/detect.js';
import type { RunnerAdapter } from './runners/types.js';
import type { RunnerReport } from './types.js';

export interface RunTestsOptions {
  command: string;
  adapter: RunnerAdapter;
  testFiles: string[];
  cwd: string;
  reportPath: string;
  timeoutMs?: number;
}

function emptyReport(): RunnerReport {
  return { cases: [], fileErrors: [] };
}

export function runTests(opts: RunTestsOptions): Promise<{ report: RunnerReport; infraError?: string }> {
  const argv = [...splitCommand(opts.command), ...opts.adapter.buildArgs(opts.testFiles, opts.reportPath)];
  if (argv.length === 0) {
    return Promise.resolve({ report: emptyReport(), infraError: 'empty test command' });
  }
  const timeoutMs = opts.timeoutMs ?? 300000;
  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let stderr = '';
    const done = (r: { report: RunnerReport; infraError?: string }) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(r);
    };
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), { cwd: opts.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      done({ report: emptyReport(), infraError: `failed to start test command: ${e instanceof Error ? e.message : String(e)}` });
      return;
    }
    timer = setTimeout(() => {
      child.kill('SIGKILL');
      done({ report: emptyReport(), infraError: `timed out after ${timeoutMs}ms` });
    }, timeoutMs);
    child.stdout?.resume();
    child.stderr?.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-4000);
    });
    child.on('error', (err) => {
      done({ report: emptyReport(), infraError: `failed to start test command: ${err.message}` });
    });
    child.on('close', (code) => {
      if (settled) return;
      if (!existsSync(opts.reportPath)) {
        done({
          report: emptyReport(),
          infraError: `test runner exited with code ${code} without writing a report${stderr.trim() ? `: ${stderr.trim()}` : ''}`,
        });
        return;
      }
      opts.adapter.parseReport(opts.reportPath, opts.cwd).then(
        (report) => done({ report }),
        (e) => done({ report: emptyReport(), infraError: `cannot parse test report: ${e instanceof Error ? e.message : String(e)}` }),
      );
    });
  });
}
