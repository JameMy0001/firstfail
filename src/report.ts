import type { VerdictResult } from './types.js';

export function formatText(result: VerdictResult): string {
  const lines = [
    `firstfail: ${result.verdict} (exit ${result.exitCode}) — ${result.reason}`,
    `base ${result.baseSha.slice(0, 7) || 'unknown'} → head ${result.headSha.slice(0, 7) || 'unknown'}`,
    ...result.cases.map(
      (c) => `  ${c.status.padEnd(17)} ${c.file} › ${c.name} (base: ${c.base}, head: ${c.head})`,
    ),
  ];
  return lines.join('\n');
}
