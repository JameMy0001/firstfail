import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');

describe('action.yml', () => {
  it('uses changedCount variable in step summary', () => {
    const action = readFileSync(join(root, 'action.yml'), 'utf8');
    expect(action).toContain('Changed tests: ${changedCount:-0}');
    expect(action).not.toContain('Changed tests: ${count:-0}');
  });

  it('tolerates missing report file in summary/comment commands', () => {
    const action = readFileSync(join(root, 'action.yml'), 'utf8');
    const safe = 'cat "$OUT/report.txt" 2>/dev/null || true';
    const bare = /(^|[^|])\s*cat "\$OUT\/report\.txt"\s*$/m;
    expect(action.split(safe).length - 1).toBeGreaterThanOrEqual(2);
    expect(action).not.toMatch(bare);
  });

  it('includes schema version in step summary', () => {
    const action = readFileSync(join(root, 'action.yml'), 'utf8');
    expect(action).toContain('Schema version: ${schemaVersion:-unknown}');
  });

  it('includes metadata in PR comment body', () => {
    const action = readFileSync(join(root, 'action.yml'), 'utf8');
    const commentStart = action.indexOf("<!-- firstfail -->");
    expect(commentStart).toBeGreaterThan(-1);
    const commentBlock = action.slice(commentStart);
    expect(commentBlock).toContain('### firstfail: $verdict');
    expect(commentBlock).toContain('Version: ${version:-unknown}');
    expect(commentBlock).toContain('Schema version: ${schemaVersion:-unknown}');
    expect(commentBlock).toContain('Base: ${baseSha:-unknown}');
    expect(commentBlock).toContain('Head: ${headSha:-unknown}');
    expect(commentBlock).toContain('Changed tests: ${changedCount:-0}');
  });

  it('guards PR comment posting when comment file is missing', () => {
    const action = readFileSync(join(root, 'action.yml'), 'utf8');
    expect(action).toContain('test -f "$OUT/comment.md"');
  });

  it('defaults changed-count output to 0 when result is missing', () => {
    const action = readFileSync(join(root, 'action.yml'), 'utf8');
    expect(action).toContain("changedCount=${changedCount:-0}");
  });

  it('uses a random heredoc delimiter for the reason output', () => {
    const action = readFileSync(join(root, 'action.yml'), 'utf8');
    expect(action).toContain('randomBytes(16)');
    expect(action).toContain('reason<<$REASON_DELIM');
    expect(action).not.toContain('reason<<__FIRSTFAIL_EOF__');
  });

  it('updates the marker comment instead of the last user comment', () => {
    const action = readFileSync(join(root, 'action.yml'), 'utf8');
    expect(action).not.toContain('--edit-last');
    expect(action).toContain('select((.body // "") | startswith("<!-- firstfail -->"))');
    expect(action).toContain('--method PATCH');
    expect(action).toContain('repos/$GITHUB_REPOSITORY/issues/comments/$COMMENT_ID');
  });

  it('tolerates null comment bodies when scanning for the marker', () => {
    const action = readFileSync(join(root, 'action.yml'), 'utf8');
    expect(action).toContain('select((.body // \"\") | startswith(\"<!-- firstfail -->\"))');
  });
});
