import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunnerId } from '../types.js';

export function splitCommand(cmd: string): string[] {
  const args: string[] = [];
  let cur = '';
  let quote: string | null = null;
  let has = false;
  for (const ch of cmd) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur !== '' || has) {
        args.push(cur);
        cur = '';
        has = false;
      }
    } else {
      cur += ch;
      has = true;
    }
  }
  if (cur !== '' || has) args.push(cur);
  return args;
}

export function runnerFromCommand(cmd: string): RunnerId | null {
  const lower = cmd.toLowerCase();
  if (lower.includes('vitest')) return 'vitest';
  if (lower.includes('jest')) return 'jest';
  if (lower.includes('pytest')) return 'pytest';
  return null;
}

export async function detectRunner(
  repoDir: string,
  testFiles: string[],
): Promise<{ runner: RunnerId; command: string } | null> {
  if (testFiles.length === 0) return null;
  const py = testFiles.filter((p) => p.toLowerCase().endsWith('.py'));
  if (py.length === testFiles.length) {
    return { runner: 'pytest', command: 'python3 -m pytest' };
  }
  if (py.length > 0) return null;
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  try {
    pkg = JSON.parse(await readFile(join(repoDir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  const runner: RunnerId | null = 'vitest' in deps ? 'vitest' : 'jest' in deps ? 'jest' : null;
  if (!runner) return null;
  const has = (name: string) => existsSync(join(repoDir, name));
  const prefix = has('pnpm-lock.yaml')
    ? 'pnpm exec'
    : has('yarn.lock')
      ? 'yarn'
      : has('bun.lock') || has('bun.lockb')
        ? 'bunx'
        : 'npx';
  return { runner, command: `${prefix} ${runner === 'vitest' ? 'vitest run' : 'jest'}` };
}
