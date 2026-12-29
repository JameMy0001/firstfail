import type { VerdictResult } from './types.js';

function escapeAnnotation(s: string): string {
  return s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function escapeAnnotationProp(s: string): string {
  return escapeAnnotation(s).replace(/:/g, '%3A').replace(/,/g, '%2C');
}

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

export function formatGithub(result: VerdictResult): string {
  const lines: string[] = [formatText(result)];
  for (const c of result.cases) {
    if (c.status === 'PROVEN') continue;
    const level = (c.status === 'BROKEN' || c.status === 'UNVERIFIED' || c.status === 'ERROR')
      ? 'error'
      : (c.status === 'ADDED' ? 'notice' : 'warning');
    const msg = `${c.status}: ${c.name} (base: ${c.base}, head: ${c.head})`;
    lines.push(`::${level} file=${escapeAnnotationProp(c.file)}::${escapeAnnotation(msg)}`);
  }
  if (result.cases.length === 0 && result.verdict !== 'PROVEN') {
    const level = result.exitCode === 0 ? 'notice' : (result.verdict === 'ERROR' || result.verdict === 'BROKEN' ? 'error' : 'warning');
    lines.push(`::${level} ::${escapeAnnotation(`firstfail: ${result.verdict} — ${result.reason}`)}`);
  }
  return lines.join('\n');
}
