import { describe, it, expect, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, existsSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRepo, commitFiles, gitOut, cleanupTempRepos } from './helpers/gitRepo.js';
import { resolveRange, changedFiles, addedLines, readAt, addWorktree, removeWorktree, linkEnvDirs, defaultBase, ToolError } from '../src/git.js';

afterAll(() => cleanupTempRepos());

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
  it('defaultBase falls back to master when main is missing', async () => {
    const dir = createRepo({ 'a.txt': 'a\n' });
    gitOut(dir, ['branch', '-m', 'main', 'master']);
    expect(await defaultBase(dir)).toBe('master');
  });
  it('defaultBase prefers origin/master over local master', async () => {
    const dir = createRepo({ 'a.txt': 'a\n' });
    gitOut(dir, ['branch', '-m', 'main', 'master']);
    gitOut(dir, ['update-ref', 'refs/remotes/origin/master', 'HEAD']);
    expect(await defaultBase(dir)).toBe('origin/master');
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
  it('handles non-ASCII paths without git C-quoting', async () => {
    const thai = 'test/ทดสอบ.test.js';
    const dir = createRepo({ [thai]: "it('one', () => {});\n" });
    const base = gitOut(dir, ['rev-parse', 'HEAD']);
    const head = commitFiles(dir, { [thai]: "it('one', () => {});\nit('two', () => {});\n" });
    expect(await changedFiles(dir, base, head)).toEqual([{ path: thai, status: 'modified' }]);
    expect((await addedLines(dir, base, head)).get(thai)).toEqual(new Set([2]));
    expect(await readAt(dir, head, thai)).toContain("it('two'");
  });
  it('addedLines returns new line numbers and readAt returns base content', async () => {
    const dir = createRepo({ 'a.txt': 'a\nb\nc\n' });
    const base = gitOut(dir, ['rev-parse', 'HEAD']);
    const head = commitFiles(dir, { 'a.txt': 'a\nb\nNEW\nc\n' });
    expect((await addedLines(dir, base, head)).get('a.txt')).toEqual(new Set([3]));
    expect(await readAt(dir, base, 'a.txt')).toBe('a\nb\nc\n');
  });
  it('addedLines handles paths with spaces and quoted characters', async () => {
    const spaced = 'test dir/cart.test.js';
    const quoted = 'test dir/quo"te.test.js';
    const initial = "it('one', () => {});\n";
    const changed = `${initial}it('two', () => {});\n`;
    const dir = createRepo({ [spaced]: initial, [quoted]: initial });
    const base = gitOut(dir, ['rev-parse', 'HEAD']);
    const head = commitFiles(dir, { [spaced]: changed, [quoted]: changed });
    const adds = await addedLines(dir, base, head);
    expect(adds.get(spaced)).toEqual(new Set([2]));
    expect(adds.get(quoted)).toEqual(new Set([2]));
  });
  it('addedLines is unaffected by diff.noprefix and diff.mnemonicPrefix config', async () => {
    const dir = createRepo({ 'a.txt': 'a\n' });
    gitOut(dir, ['config', 'diff.noprefix', 'true']);
    gitOut(dir, ['config', 'diff.mnemonicPrefix', 'true']);
    const base = gitOut(dir, ['rev-parse', 'HEAD']);
    const head = commitFiles(dir, { 'a.txt': 'a\nb\n' });
    expect((await addedLines(dir, base, head)).get('a.txt')).toEqual(new Set([2]));
  });
  it('addedLines treats added content lines that look like file headers as content', async () => {
    const baseContent = Array.from({ length: 12 }, (_, i) => `a${i + 1}`).join('\n') + '\n';
    const headContent = ['a1', '++ foo', ...Array.from({ length: 11 }, (_, i) => `a${i + 2}`), 'zzz'].join('\n') + '\n';
    const dir = createRepo({ 'a.txt': baseContent });
    const base = gitOut(dir, ['rev-parse', 'HEAD']);
    const head = commitFiles(dir, { 'a.txt': headContent });
    expect((await addedLines(dir, base, head)).get('a.txt')).toEqual(new Set([2, 14]));
  });
  it('reports all lines as added for a renamed file', async () => {
    const dir = createRepo({ 'test/old.test.js': "it('a', () => {});\n" });
    const base = gitOut(dir, ['rev-parse', 'HEAD']);
    gitOut(dir, ['mv', 'test/old.test.js', 'test/new.test.js']);
    gitOut(dir, ['commit', '-m', 'rename']);
    const head = gitOut(dir, ['rev-parse', 'HEAD']);
    expect(await changedFiles(dir, base, head)).toEqual([{ path: 'test/new.test.js', status: 'renamed' }]);
    expect((await addedLines(dir, base, head)).get('test/new.test.js')).toEqual(new Set([1]));
  });
  it('worktrees check out a sha, link node_modules, and clean up', async () => {
    const dir = createRepo({ 'a.txt': 'old\n' });
    const base = gitOut(dir, ['rev-parse', 'HEAD']);
    commitFiles(dir, { 'a.txt': 'new\n' });
    mkdirSync(join(dir, 'node_modules'));
    const wtRoot = mkdtempSync(join(tmpdir(), 'firstfail-wt-'));
    const wt = join(wtRoot, 'base');
    try {
      await addWorktree(dir, base, wt);
      expect(readFileSync(join(wt, 'a.txt'), 'utf8')).toBe('old\n');
      await linkEnvDirs(dir, wt);
      expect(lstatSync(join(wt, 'node_modules')).isSymbolicLink()).toBe(true);
      await removeWorktree(dir, wt);
      expect(existsSync(wt)).toBe(false);
      expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('new\n');
    } finally {
      rmSync(wtRoot, { recursive: true, force: true });
    }
  });
  it('links workspace package node_modules into worktrees', async () => {
    const dir = createRepo({ 'packages/a/package.json': '{"name":"a"}\n' });
    const base = gitOut(dir, ['rev-parse', 'HEAD']);
    mkdirSync(join(dir, 'node_modules'));
    mkdirSync(join(dir, 'packages/a/node_modules'), { recursive: true });
    const wtRoot = mkdtempSync(join(tmpdir(), 'firstfail-wt-'));
    const wt = join(wtRoot, 'base');
    try {
      await addWorktree(dir, base, wt);
      await linkEnvDirs(dir, wt, ['packages/a']);
      expect(lstatSync(join(wt, 'node_modules')).isSymbolicLink()).toBe(true);
      expect(lstatSync(join(wt, 'packages/a/node_modules')).isSymbolicLink()).toBe(true);
      await removeWorktree(dir, wt);
    } finally {
      rmSync(wtRoot, { recursive: true, force: true });
    }
  });
}, 30000);
