import { describe, it, expect } from 'vitest';
import { classifyCase, aggregateVerdict } from '../src/verdict.js';

describe('classifyCase', () => {
  it('PROVEN when base fails and head passes', () => {
    expect(classifyCase('RED', 'PASS')).toBe('PROVEN');
  });
  it('VACUOUS when passes on both', () => {
    expect(classifyCase('PASS', 'PASS')).toBe('VACUOUS');
  });
  it('DEPENDS_ON_CHANGE when base is load error and head passes', () => {
    expect(classifyCase('LOAD_ERROR', 'PASS')).toBe('DEPENDS_ON_CHANGE');
  });
  it('BROKEN when head fails or fails to load', () => {
    expect(classifyCase('RED', 'RED')).toBe('BROKEN');
    expect(classifyCase('RED', 'LOAD_ERROR')).toBe('BROKEN');
    expect(classifyCase('PASS', 'RED')).toBe('BROKEN');
  });
  it('UNVERIFIED when head skips or base missing/skipped', () => {
    expect(classifyCase('RED', 'SKIP')).toBe('UNVERIFIED');
    expect(classifyCase('SKIP', 'PASS')).toBe('UNVERIFIED');
    expect(classifyCase('MISSING', 'PASS')).toBe('UNVERIFIED');
    expect(classifyCase('RED', 'MISSING')).toBe('UNVERIFIED');
  });
  it('ERROR on infra problems', () => {
    expect(classifyCase('RED', 'INFRA_ERROR')).toBe('ERROR');
    expect(classifyCase('INFRA_ERROR', 'PASS')).toBe('ERROR');
  });
});

describe('aggregateVerdict', () => {
  const opts = { allowImport: false, ifNoTests: 'fail' as const };
  it('NO_TESTS respects if-no-tests', () => {
    expect(aggregateVerdict([], opts)).toEqual({ verdict: 'NO_TESTS', exitCode: 1 });
    expect(aggregateVerdict([], { ...opts, ifNoTests: 'pass' })).toEqual({ verdict: 'NO_TESTS', exitCode: 0 });
  });
  it('PROVEN only when every changed case is PROVEN', () => {
    expect(aggregateVerdict(['PROVEN', 'PROVEN'], opts)).toEqual({ verdict: 'PROVEN', exitCode: 0 });
    expect(aggregateVerdict(['PROVEN', 'VACUOUS'], opts)).toEqual({ verdict: 'PARTIAL', exitCode: 1 });
    expect(aggregateVerdict(['PROVEN', 'UNVERIFIED'], opts)).toEqual({ verdict: 'PARTIAL', exitCode: 1 });
  });
  it('BROKEN beats everything, ERROR beats non-BROKEN', () => {
    expect(aggregateVerdict(['ERROR', 'BROKEN'], opts)).toEqual({ verdict: 'BROKEN', exitCode: 1 });
    expect(aggregateVerdict(['PROVEN', 'ERROR'], opts)).toEqual({ verdict: 'ERROR', exitCode: 2 });
  });
  it('allowImport promotes only DEPENDS_ON_CHANGE', () => {
    expect(aggregateVerdict(['DEPENDS_ON_CHANGE'], opts)).toEqual({ verdict: 'DEPENDS_ON_CHANGE', exitCode: 1 });
    expect(aggregateVerdict(['DEPENDS_ON_CHANGE'], { ...opts, allowImport: true })).toEqual({ verdict: 'PROVEN', exitCode: 0 });
    expect(aggregateVerdict(['DEPENDS_ON_CHANGE', 'VACUOUS'], { ...opts, allowImport: true })).toEqual({ verdict: 'PARTIAL', exitCode: 1 });
  });
  it('all vacuous/unverified and mixed without proven', () => {
    expect(aggregateVerdict(['VACUOUS'], opts)).toEqual({ verdict: 'VACUOUS', exitCode: 1 });
    expect(aggregateVerdict(['UNVERIFIED', 'UNVERIFIED'], opts)).toEqual({ verdict: 'UNVERIFIED', exitCode: 1 });
    expect(aggregateVerdict(['VACUOUS', 'UNVERIFIED'], opts)).toEqual({ verdict: 'VACUOUS', exitCode: 1 });
    expect(aggregateVerdict(['DEPENDS_ON_CHANGE', 'VACUOUS'], opts)).toEqual({ verdict: 'PARTIAL', exitCode: 1 });
  });
  it('ADDED is non-blocking but not proof', () => {
    expect(aggregateVerdict(['ADDED'], opts)).toEqual({ verdict: 'ADDED', exitCode: 0 });
    expect(aggregateVerdict(['ADDED', 'ADDED'], opts)).toEqual({ verdict: 'ADDED', exitCode: 0 });
    expect(aggregateVerdict(['PROVEN', 'ADDED'], opts)).toEqual({ verdict: 'PROVEN', exitCode: 0 });
    expect(aggregateVerdict(['ADDED', 'VACUOUS'], opts)).toEqual({ verdict: 'VACUOUS', exitCode: 1 });
    expect(aggregateVerdict(['ADDED', 'UNVERIFIED'], opts)).toEqual({ verdict: 'UNVERIFIED', exitCode: 1 });
  });
});
