import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRepo, commitFiles, gitOut } from './helpers/gitRepo.js';
import { resolveRange, changedFiles, addedLines, readAt, addWorktree, removeWorktree, linkEnvDirs, defaultBase, ToolError } from '../src/git.js';

describe('git utilities', () => {
  it('resolveRange returns base and head sha, defaultBase finds main', async () => {
    const dir = createRepo({ 'a.txt': 'a\nb\nc\n' });
    const base = gitOut(dir, ['rev-parse', 'HEAD']);
    commitFiles(dir, { 'a.txt': 'a\nb\nNEW\nc\n' });
    const head = gitOut(dir, ['rev-parse', 'main']);
    expect(await resolveRange(dir, 'main~1', 'main')).toEqual({ baseSha: base, headSha: head });
    expect(await defaultBase(dir)).toBe('main');
    await expect(resolveRange(dir, 'nope', 'main')).rejects.toBeInstanceOf(ToolError);
  });
  it('changedFiles maps added, modified, deleted, renamed', async () => {
    const dir = createRepo({ 'a.txt': 'one\n', 'old.txt': 'same\n', 'gone.txt': 'x\n' });
    const base = gitOut(dir, ['rev-parse', 'HEAD']);
    gitOut(dir, ['mv', 'old.txt', 'new.txt']);
    rmSync(join(dir, 'gone.txt'));
    commitFiles(dir, { 'a.txt': 'two\n', 'b.txt': 'new\n' });
    const files = await changedFiles(dir, base, gitOut(dir, ['rev-parse', 'HEAD']));
    expect(files).toEqual([
      { path: 'a.txt', status: 'modified' },
      { path: 'b.txt', status: 'added' },
      { path: 'gone.txt', status: 'deleted' },
      { path: 'new.txt', status: 'renamed' },
    ]);
  });
  it('addedLines returns new line numbers and readAt returns base content', async () => {
    const dir = createRepo({ 'a.txt': 'a\nb\nc\n' });
    const base = gitOut(dir, ['rev-parse', 'HEAD']);
    const head = commitFiles(dir, { 'a.txt': 'a\nb\nNEW\nc\n' });
    expect((await addedLines(dir, base, head)).get('a.txt')).toEqual(new Set([3]));
    expect(await readAt(dir, base, 'a.txt')).toBe('a\nb\nc\n');
  });
  it('worktrees check out a sha, link node_modules, and clean up', async () => {
    const dir = createRepo({ 'a.txt': 'old\n' });
    const base = gitOut(dir, ['rev-parse', 'HEAD']);
    commitFiles(dir, { 'a.txt': 'new\n' });
    mkdirSync(join(dir, 'node_modules'));
    const wt = join(mkdtempSync(join(tmpdir(), 'firstfail-wt-')), 'base');
    await addWorktree(dir, base, wt);
    expect(readFileSync(join(wt, 'a.txt'), 'utf8')).toBe('old\n');
    await linkEnvDirs(dir, wt);
    expect(lstatSync(join(wt, 'node_modules')).isSymbolicLink()).toBe(true);
    await removeWorktree(dir, wt);
    expect(existsSync(wt)).toBe(false);
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('new\n');
  });
}, 30000);
