import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ChangedFile } from './types.js';

export class ToolError extends Error {}

export function git(cwd: string, args: string[]): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      resolve({ stdout: stdout ?? '', stderr: stderr ?? '', code });
    });
  });
}

async function verifyRef(cwd: string, ref: string): Promise<boolean> {
  const res = await git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return res.code === 0 && res.stdout.trim() !== '';
}

export async function defaultBase(cwd: string): Promise<string> {
  for (const candidate of ['origin/main', 'main', 'origin/master', 'master']) {
    if (await verifyRef(cwd, candidate)) return candidate;
  }
  throw new ToolError('no base branch found; pass --base');
}

export async function resolveRange(cwd: string, base: string, head: string): Promise<{ baseSha: string; headSha: string }> {
  if (!(await verifyRef(cwd, base))) throw new ToolError(`cannot resolve base ref: ${base}`);
  if (!(await verifyRef(cwd, head))) throw new ToolError(`cannot resolve head ref: ${head}`);
  const mb = await git(cwd, ['merge-base', base, head]);
  if (mb.code !== 0 || mb.stdout.trim() === '') {
    throw new ToolError(`no merge base between ${base} and ${head}: ${mb.stderr.trim()}`);
  }
  const headRes = await git(cwd, ['rev-parse', head]);
  if (headRes.code !== 0) throw new ToolError(`cannot resolve head ref: ${head}`);
  return { baseSha: mb.stdout.trim(), headSha: headRes.stdout.trim() };
}

export async function changedFiles(cwd: string, baseSha: string, headSha: string): Promise<ChangedFile[]> {
  // -z disables C-quoting of paths (spaces, tabs, non-ASCII).
  const res = await git(cwd, ['diff', '--name-status', '-z', '-M', baseSha, headSha]);
  if (res.code !== 0) throw new ToolError(`git diff failed: ${res.stderr.trim()}`);
  const tokens = res.stdout.split('\0');
  const files: ChangedFile[] = [];
  for (let i = 0; i < tokens.length; ) {
    const code = tokens[i++];
    if (!code) continue;
    let status: ChangedFile['status'];
    let path: string;
    if (code.startsWith('R') || code.startsWith('C')) {
      status = code.startsWith('R') ? 'renamed' : 'added';
      i++; // old path
      path = tokens[i++] ?? '';
    } else {
      status = code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified';
      path = tokens[i++] ?? '';
    }
    if (path) files.push({ path, status });
  }
  return files;
}

function unquoteGitPath(raw: string): string | null {
  // Git appends a trailing tab after paths containing spaces or quotes.
  const trimmed = raw.endsWith('\t') ? raw.slice(0, -1) : raw;
  if (!trimmed.startsWith('"')) return trimmed;
  if (trimmed.length < 2 || !trimmed.endsWith('"')) return null;
  const body = trimmed.slice(1, -1);
  let out = '';
  for (let i = 0; i < body.length; ) {
    const ch = body[i]!;
    if (ch !== '\\') {
      out += ch;
      i++;
      continue;
    }
    i++;
    if (i >= body.length) return null;
    const esc = body[i++]!;
    const simple: Record<string, string> = {
      a: '\x07', b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r', '"': '"', '\\': '\\',
    };
    if (esc in simple) {
      out += simple[esc];
      continue;
    }
    if (esc >= '0' && esc <= '7') {
      let oct = esc;
      while (oct.length < 3 && i < body.length && body[i]! >= '0' && body[i]! <= '7') oct += body[i++]!;
      out += String.fromCharCode(parseInt(oct, 8));
      continue;
    }
    out += esc;
  }
  return out;
}

export async function addedLines(cwd: string, baseSha: string, headSha: string): Promise<Map<string, Set<number>>> {
  const res = await git(cwd, [
    '-c', 'core.quotePath=false', 'diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames',
    '--src-prefix=a/', '--dst-prefix=b/', baseSha, headSha,
  ]);
  if (res.code !== 0) throw new ToolError(`git diff failed: ${res.stderr.trim()}`);
  const map = new Map<string, Set<number>>();
  let current: string | null = null;
  // Only parse `+++ <path>` immediately after a `diff --git` header. Hunk
  // content is prefixed with `+`, so an added line like `++ foo` is rendered
  // as `+++ foo` and must not be mistaken for a file header.
  let expectHeader = false;
  for (const line of res.stdout.split('\n')) {
    if (line.startsWith('diff --git ')) {
      expectHeader = true;
      current = null;
      continue;
    }
    if (expectHeader && line.startsWith('+++ ')) {
      expectHeader = false;
      const parsed = unquoteGitPath(line.slice(4));
      if (parsed !== null && parsed.startsWith('b/')) {
        current = parsed.slice(2);
        if (!map.has(current)) map.set(current, new Set());
      } else {
        current = null;
      }
      continue;
    }
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!m) continue;
    expectHeader = false;
    if (!current) continue;
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < count; i++) map.get(current)!.add(start + i);
  }
  return map;
}

export async function readAt(cwd: string, sha: string, path: string): Promise<string> {
  const res = await git(cwd, ['show', `${sha}:${path}`]);
  if (res.code !== 0) throw new ToolError(`cannot read ${path} at ${sha}: ${res.stderr.trim()}`);
  return res.stdout;
}

export async function addWorktree(cwd: string, sha: string, dir: string): Promise<void> {
  const res = await git(cwd, ['worktree', 'add', '--detach', dir, sha]);
  if (res.code !== 0) throw new ToolError(`git worktree add failed: ${res.stderr.trim()}`);
}

export async function removeWorktree(cwd: string, dir: string): Promise<void> {
  await git(cwd, ['worktree', 'remove', '--force', dir]);
  await git(cwd, ['worktree', 'prune']);
}

// Synchronous variant for signal handlers, where awaiting is not an option.
export function removeWorktreeSync(cwd: string, dir: string): void {
  try {
    execFileSync('git', ['worktree', 'remove', '--force', dir], { cwd, stdio: 'ignore' });
  } catch {
    // best effort; `prune` below drops the stale entry
  }
  try {
    execFileSync('git', ['worktree', 'prune'], { cwd, stdio: 'ignore' });
  } catch {
    // ignore
  }
}

export async function linkEnvDirs(cwd: string, worktreeDir: string, subdirs: string[] = []): Promise<void> {
  const dirs = ['', ...subdirs.filter((d) => d !== '')];
  for (const dir of dirs) {
    for (const name of ['node_modules', '.venv', 'venv']) {
      const src = join(cwd, dir, name);
      const dest = join(worktreeDir, dir, name);
      if (existsSync(src) && !existsSync(dest)) {
        mkdirSync(dirname(dest), { recursive: true });
        symlinkSync(src, dest, 'dir');
      }
    }
  }
}
