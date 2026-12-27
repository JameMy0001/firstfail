import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}
export function gitOut(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}
export function createRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'firstfail-test-'));
  gitOut(dir, ['init', '-b', 'main']);
  gitOut(dir, ['config', 'user.email', 'test@example.com']);
  gitOut(dir, ['config', 'user.name', 'Test']);
  writeFiles(dir, files);
  gitOut(dir, ['add', '-A']);
  gitOut(dir, ['commit', '-m', 'init']);
  return dir;
}
export function commitFiles(dir: string, files: Record<string, string>, message = 'change'): string {
  writeFiles(dir, files);
  gitOut(dir, ['add', '-A']);
  gitOut(dir, ['commit', '-m', message]);
  return gitOut(dir, ['rev-parse', 'HEAD']);
}
