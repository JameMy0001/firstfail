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
});
