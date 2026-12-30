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

type TemplateFrame =
  | { kind: 'template' }
  | { kind: 'interpolation'; depth: number };

// 0-based index of the line where the call whose `(` is on startIdx closes.
export function callEndLine(lines: string[], startIdx: number): number {
  let depth = 0;
  let opened = false;
  let inBlock = false;
  let inString: "'" | '"' | null = null;
  let inRegex = false;
  let inRegexClass = false;
  let escape = false;
  let prevSig = '';
  let word = '';
  let prevWord = '';
  // Template literals and their ${...} interpolations can contain backticks,
  // quotes, braces and parentheses that must not affect call-depth scanning.
  const template: TemplateFrame[] = [];

  const canStartRegex = (prev: string, pWord: string): boolean => {
    if (prev === '') return true;
    if ('([,{=;:!&|?<>+-*%^~'.includes(prev)) return true;
    if (/[A-Za-z0-9_$]/.test(prev)) {
      return /^(?:return|throw|case|delete|void|typeof|new|in|of|instanceof|yield|await|else|do|default)$/.test(pWord);
    }
    return false;
  };

  for (let j = startIdx; j < lines.length; j++) {
    const line = lines[j];
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      const next = line[i + 1];

      if (inBlock) {
        if (ch === '*' && next === '/') { inBlock = false; i++; }
        continue;
      }

      const top = template[template.length - 1];
      if (top?.kind === 'template') {
        if (ch === '\\') { i++; continue; }
        if (ch === '`') { template.pop(); prevSig = ch; prevWord = ''; word = ''; i++; continue; }
        if (ch === '$' && next === '{') {
          template.push({ kind: 'interpolation', depth: 1 });
          i += 2;
          prevSig = '';
          prevWord = '';
          word = '';
          continue;
        }
        i++;
        continue;
      }

      if (inString) {
        if (escape) { escape = false; continue; }
        if (ch === '\\') { escape = true; continue; }
        if (ch === inString) { prevSig = ch; prevWord = ''; inString = null; }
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
        if (ch === '/') { inRegex = false; prevSig = '/'; prevWord = ''; }
        continue;
      }

      if (top?.kind === 'interpolation') {
        if (ch === '{') {
          top.depth++;
          if (word) { prevWord = word; word = ''; }
          prevSig = ch;
          i++;
          continue;
        }
        if (ch === '}') {
          if (top.depth <= 1) template.pop();
          else top.depth--;
          if (word) { prevWord = word; word = ''; }
          prevSig = ch;
          i++;
          continue;
        }
      }

      if (ch === '/' && next === '*') { if (word) { prevWord = word; word = ''; } inBlock = true; i++; continue; }
      if (ch === '/' && next === '/') { if (word) { prevWord = word; word = ''; } break; }
      if (ch === "'" || ch === '"') { if (word) { prevWord = word; word = ''; } inString = ch; continue; }
      if (ch === '`') { if (word) { prevWord = word; word = ''; } template.push({ kind: 'template' }); prevSig = ch; i++; continue; }
      if (ch === '/' && next !== '/' && next !== '*' && next !== '=' && canStartRegex(prevSig, prevWord)) {
        if (word) { prevWord = word; word = ''; }
        inRegex = true;
        inRegexClass = false;
        escape = false;
        continue;
      }

      if (/[A-Za-z0-9_$]/.test(ch)) {
        word += ch;
        prevSig = ch;
        continue;
      } else if (word) {
        prevWord = word;
        word = '';
      }

      if (ch === '(') { depth++; opened = true; }
      else if (ch === ')') depth--;

      if (!/\s/.test(ch)) prevSig = ch;
    }

    if (inString) { inString = null; escape = false; }
    if (inRegex) { inRegex = false; inRegexClass = false; escape = false; }
    if (word) { prevWord = word; word = ''; }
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
  const normFile = file.replace(/\\/g, '/');
  const normMessage = failureMessage.replace(/\\/g, '/');
  // Match the repo-relative path at a path boundary so `packages/b/test/cart.test.js`
  // does not match a frame from `packages/a/test/cart.test.js` (or from `mycart.test.js`).
  const m = new RegExp(`(?:^|/)${escapeRe(normFile)}:(\\d+):\\d+`).exec(normMessage);
  if (!m) return null;
  const line = Number(m[1]);
  return findHookBlocks(content).some((b) => line >= b.startLine && line <= b.endLine) ? line : null;
}
