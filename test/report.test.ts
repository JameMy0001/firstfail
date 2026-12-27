import { describe, it, expect } from 'vitest';
import { formatText } from '../src/report.js';

describe('formatText', () => {
  it('prints verdict, range, and one line per case', () => {
    const text = formatText({
      verdict: 'PROVEN', exitCode: 0, reason: '1 changed test: 1 proven',
      baseSha: '1a2b3c4aaaa', headSha: '5d6e7f8bbbb',
      cases: [{ file: 'test/cart.test.ts', name: 'cart discounts', base: 'RED', head: 'PASS', status: 'PROVEN' }],
    });
    const lines = text.split('\n');
    expect(lines[0]).toBe('firstfail: PROVEN (exit 0) — 1 changed test: 1 proven');
    expect(lines[1]).toBe('base 1a2b3c4 → head 5d6e7f8');
    expect(lines[2]).toMatch(/PROVEN\s+test\/cart\.test\.ts › cart discounts \(base: RED, head: PASS\)/);
  });
});
