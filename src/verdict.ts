import type { OutcomeKind, TestStatus, Verdict } from './types.js';

export function classifyCase(base: OutcomeKind | 'MISSING', head: OutcomeKind | 'MISSING'): TestStatus {
  if (head === 'RED' || head === 'LOAD_ERROR') return 'BROKEN';
  if (head === 'INFRA_ERROR') return 'ERROR';
  if (head === 'SKIP' || head === 'MISSING') return 'UNVERIFIED';
  // head === 'PASS'
  if (base === 'RED') return 'PROVEN';
  if (base === 'LOAD_ERROR') return 'DEPENDS_ON_CHANGE';
  if (base === 'PASS') return 'VACUOUS';
  if (base === 'INFRA_ERROR') return 'ERROR';
  return 'UNVERIFIED';
}

export function aggregateVerdict(
  statuses: TestStatus[],
  opts: { allowImport: boolean; ifNoTests: 'pass' | 'fail' },
): { verdict: Verdict; exitCode: 0 | 1 | 2 } {
  if (statuses.length === 0) {
    return { verdict: 'NO_TESTS', exitCode: opts.ifNoTests === 'pass' ? 0 : 1 };
  }
  if (statuses.includes('BROKEN')) return { verdict: 'BROKEN', exitCode: 1 };
  if (statuses.includes('ERROR')) return { verdict: 'ERROR', exitCode: 2 };
  const effective = opts.allowImport
    ? statuses.map((s) => (s === 'DEPENDS_ON_CHANGE' ? 'PROVEN' : s))
    : statuses;
  if (effective.every((s) => s === 'PROVEN')) return { verdict: 'PROVEN', exitCode: 0 };
  if (effective.every((s) => s === 'ADDED')) return { verdict: 'ADDED', exitCode: 0 };
  if (effective.every((s) => s === 'PROVEN' || s === 'ADDED')) return { verdict: 'PROVEN', exitCode: 0 };
  if (effective.includes('PROVEN')) return { verdict: 'PARTIAL', exitCode: 1 };
  if (effective.every((s) => s === 'DEPENDS_ON_CHANGE')) return { verdict: 'DEPENDS_ON_CHANGE', exitCode: 1 };
  if (effective.every((s) => s === 'VACUOUS' || s === 'UNVERIFIED' || s === 'ADDED')) {
    if (effective.includes('VACUOUS')) return { verdict: 'VACUOUS', exitCode: 1 };
    if (effective.includes('UNVERIFIED')) return { verdict: 'UNVERIFIED', exitCode: 1 };
    return { verdict: 'ADDED', exitCode: 0 };
  }
  return { verdict: 'PARTIAL', exitCode: 1 };
}
