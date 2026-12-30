import { spawn, type ChildProcess } from 'node:child_process';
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
  /** Repo root used to resolve report paths; defaults to cwd. */
  reportRoot?: string;
  /** Repo-relative test file paths passed to noReport fallbacks; defaults to testFiles. */
  reportTestFiles?: string[];
}

function emptyReport(): RunnerReport {
  return { cases: [], fileErrors: [] };
}

const active = new Set<ChildProcess>();

function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, 'SIGKILL');
      return;
    } catch {
      // fall through to direct kill
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // already gone
  }
}

// Used by signal handlers so in-flight runners do not outlive firstfail.
export function killActiveChildren(): void {
  for (const child of active) killTree(child);
}

export function runTests(opts: RunTestsOptions): Promise<{ report: RunnerReport; infraError?: string }> {
  const timeoutMs = opts.timeoutMs ?? 300000;
  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let stderr = '';
    let stdout = '';
    const done = (r: { report: RunnerReport; infraError?: string }) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(r);
    };
    let argv: string[];
    try {
      argv = [...splitCommand(opts.command), ...opts.adapter.buildArgs(opts.testFiles, opts.reportPath)];
    } catch (e) {
      done({ report: emptyReport(), infraError: `failed to build test command: ${e instanceof Error ? e.message : String(e)}` });
      return;
    }
    const env: NodeJS.ProcessEnv = { ...process.env };
    // Leading KEY=VALUE tokens are treated as environment overrides.
    while (argv.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[0])) {
      const token = argv.shift() as string;
      const eq = token.indexOf('=');
      env[token.slice(0, eq)] = token.slice(eq + 1);
    }
    if (argv.length === 0) {
      done({ report: emptyReport(), infraError: 'empty test command' });
      return;
    }
    let child: ChildProcess;
    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd: opts.cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      });
    } catch (e) {
      done({ report: emptyReport(), infraError: `failed to start test command: ${e instanceof Error ? e.message : String(e)}` });
      return;
    }
    active.add(child);
    timer = setTimeout(() => {
      killTree(child);
      done({ report: emptyReport(), infraError: `timed out after ${timeoutMs}ms` });
    }, timeoutMs);
    child.stdout?.on('data', (d: Buffer) => {
      stdout = (stdout + d.toString()).slice(-4000);
    });
    child.stderr?.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-4000);
    });
    child.on('error', (err) => {
      active.delete(child);
      done({ report: emptyReport(), infraError: `failed to start test command: ${err.message}` });
    });
    child.on('close', (code, signal) => {
      active.delete(child);
      if (settled) return;
      try {
        if (!existsSync(opts.reportPath)) {
          const fallback = opts.adapter.noReport?.({
            stderr,
            stdout,
            exitCode: code,
            testFiles: opts.reportTestFiles ?? opts.testFiles,
          });
          if (fallback) {
            done({ report: fallback });
            return;
          }
          const detail = stderr.trim() || stdout.trim();
          const exit = code === null ? `signal ${signal ?? 'unknown'}` : `code ${code}`;
          done({
            report: emptyReport(),
            infraError: `test runner exited with ${exit} without writing a report${detail ? `: ${detail}` : ''}`,
          });
          return;
        }
        opts.adapter.parseReport(opts.reportPath, opts.reportRoot ?? opts.cwd, opts.reportTestFiles ?? opts.testFiles).then(
          (report) => done({ report }),
          (e) => done({ report: emptyReport(), infraError: `cannot parse test report: ${e instanceof Error ? e.message : String(e)}` }),
        );
      } catch (e) {
        done({ report: emptyReport(), infraError: `runner post-processing failed: ${e instanceof Error ? e.message : String(e)}` });
      }
    });
  });
}
