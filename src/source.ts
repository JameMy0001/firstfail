// Line-oriented heuristics over test source. Not a parser: good enough for
// locating test/hook call ranges and stack-frame lines in common JS/TS styles.

const STRINGS = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g;

export function stripLine(line: string): string {
  return line.replace(STRINGS, '""').replace(/\/\/.*$/, '');
}

export function indentOf(line: string): number {
  const m = /^\s*/.exec(line);
  return m ? m[0].length : 0;
}

// 0-based index of the line where the call whose `(` is on startIdx closes.
export function callEndLine(lines: string[], startIdx: number): number {
  let depth = 0;
  let opened = false;
  let inBlock = false;
  let inString: "'" | '"' | '`' | null = null;
  let inRegex = false;
  let inRegexClass = false;
  let escape = false;
  let prevSig = '';

  const canStartRegex = (prev: string): boolean => prev === '' || '([,{=;:!&|?<>+-*%^~'.includes(prev);

  for (let j = startIdx; j < lines.length; j++) {
    const line = lines[j];
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      const next = line[i + 1];

      if (inBlock) {
        if (ch === '*' && next === '/') { inBlock = false; i++; }
        continue;
      }

      if (inString) {
        if (escape) { escape = false; continue; }
        if (ch === '\\') { escape = true; continue; }
        if (ch === inString) { prevSig = ch; inString = null; }
        continue;
      }

      if (inRegex) {
        if (escape) { escape = false; continue; }
        if (ch === '\\') { escape = true; continue; }
        if (inRegexClass) {
          if (ch === ']') inRegexClass = false;
          continue;
        }
        if (ch === '[') { inRegexClass = true; continue; }
        if (ch === '/') { inRegex = false; prevSig = '/'; }
        continue;
      }

      if (ch === '/' && next === '*') { inBlock = true; i++; continue; }
      if (ch === '/' && next === '/') break;
      if (ch === "'" || ch === '"' || ch === '`') { inString = ch as "'" | '"' | '`'; continue; }
      if (ch === '/' && next !== '/' && next !== '*' && next !== '=' && canStartRegex(prevSig)) {
        inRegex = true;
        inRegexClass = false;
        escape = false;
        continue;
      }

      if (ch === '(') { depth++; opened = true; }
      else if (ch === ')') depth--;

      if (!/\s/.test(ch)) prevSig = ch;
    }

    if (inString !== '`') { inString = null; escape = false; }
    if (inRegex) { inRegex = false; inRegexClass = false; escape = false; }
    if (opened && depth <= 0) return j;
  }
  return lines.length - 1;
}

export interface LineRange {
  startLine: number;
  endLine: number;
}

const HOOK = /^\s*(?:beforeEach|beforeAll|afterEach|afterAll)\s*\(/;

export function findHookBlocks(content: string): LineRange[] {
  const lines = content.split('\n');
  const blocks: LineRange[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!HOOK.test(lines[i])) continue;
    blocks.push({ startLine: i + 1, endLine: callEndLine(lines, i) + 1 });
  }
  return blocks;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// If the first stack frame inside `file` points into a hook block, returns its line.
export function hookFailureLine(content: string, failureMessage: string, file: string): number | null {
  const base = file.replace(/\\/g, '/').split('/').pop() ?? file;
  const m = new RegExp(`${escapeRe(base)}:(\\d+):\\d+`).exec(failureMessage);
  if (!m) return null;
  const line = Number(m[1]);
  return findHookBlocks(content).some((b) => line >= b.startLine && line <= b.endLine) ? line : null;
}
