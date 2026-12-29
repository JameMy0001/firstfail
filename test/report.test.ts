import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatText } from '../src/report.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');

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

  it('ships a JSON schema for result output (v1)', () => {
    const schemaPath = join(repoRoot, 'schema', 'firstfail.schema.json');
    expect(existsSync(schemaPath)).toBe(true);
    const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as Record<string, unknown>;
    expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    expect(schema.title).toBe('firstfail result');
    const props = schema.properties as Record<string, Record<string, unknown>>;
    expect(props.schemaVersion.const).toBe(1);
    expect(props.version.type).toBe('string');
    expect(props.verdict.type).toBe('string');
    expect(props.exitCode.enum).toEqual([0, 1, 2]);
    expect((schema.required as string[])).toEqual(expect.arrayContaining(['schemaVersion', 'version', 'verdict', 'exitCode', 'reason', 'baseSha', 'headSha', 'cases']));
  });

  it('requires changedCaseCount in JSON schema (v1)', () => {
    const schemaPath = join(repoRoot, 'schema', 'firstfail.schema.json');
    const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as Record<string, unknown>;
    const props = schema.properties as Record<string, Record<string, unknown>>;
    const required = schema.required as string[];
    expect(required).toContain('changedCaseCount');
    expect(props.changedCaseCount.type).toBe('integer');
    expect(props.changedCaseCount.minimum).toBe(0);
  });

  it('disallows unknown fields in JSON schema (v1)', () => {
    const schemaPath = join(repoRoot, 'schema', 'firstfail.schema.json');
    const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as Record<string, unknown>;
    expect(schema.additionalProperties).toBe(false);
    const props = schema.properties as Record<string, Record<string, unknown>>;
    const caseSchema = (props.cases.items as Record<string, unknown>);
    expect(caseSchema.additionalProperties).toBe(false);
  });
});
