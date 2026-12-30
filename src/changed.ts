import type { ChangedFile, RunnerId, RunnerReport } from './types.js';
import { callEndLine, indentOf, stripLine } from './source.js';

export interface TestBlock { name: string; startLine: number; endLine: number }
export interface ChangedCase { file: string; name: string }

function unescapeName(s: string): string {
  return s.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|u\{[0-9a-fA-F]+\}|.)/g, (_m, esc: string) => {
    if (esc === 'n') return '\n';
    if (esc === 'r') return '\r';
    if (esc === 't') return '\t';
    if (esc === 'b') return '\b';
    if (esc === 'f') return '\f';
    if (esc === 'v') return '\v';
    if (esc === '0') return '\0';
    if (esc === '\\' || esc === "'" || esc === '"' || esc === '`') return esc;
    if (esc[0] === 'x' || esc[0] === 'u') {
      try { return String.fromCodePoint(parseInt(esc.startsWith('u{') ? esc.slice(2, -1) : esc.slice(1), 16)); } catch { return _m; }
    }
    return esc;
  });
}

const JS_DECL = /^(\s*)(?:(?:return|await|void|export(?:\s+default)?)\s+)?(?:fit|xit|xtest|xspecify|it|test(?!\.(?:describe|step|beforeEach|afterEach|beforeAll|afterAll)\b)|specify)(?:\.(?!(?:beforeEach|afterEach|beforeAll|afterAll|step|configure|use|extend|setTimeout|slow|info)\b)\w+)*(?:\s*<[^(\n]*>)?\s*\(\s*(?:\/\*.*?\*\/\s*)?(['"`])((?:\\.|(?!\2).)*?)\2/;
const JS_DESC = /^(\s*)(?:(?:return|await|void|export(?:\s+default)?)\s+)?(?:fdescribe|xdescribe|describe|suite|context|test\.describe)(?:\.(?!(?:beforeEach|afterEach|beforeAll|afterAll|step|configure|use|extend|setTimeout|slow|info)\b)\w+)*(?:\s*<[^(\n]*>)?\s*\(\s*(?:\/\*.*?\*\/\s*)?(['"`])((?:\\.|(?!\2).)*?)\2/;
const PY_DEF = /^(\s*)(?:async\s+)?def\s+(test_\w+)\s*\(/;
const PY_CLASS = /^(\s*)class\s+([A-Za-z_]\w*)\s*[:(]/;
const DYNAMIC = /\b(?:fdescribe|xdescribe|fit|xit|xtest|xspecify|it|test|describe|suite|context|specify)(?:\.\w+)*\.(?:each|for)\b|^\s*\.(?:each|for)\b/;
const DYNAMIC_NAME = /^\s*(?:(?:return|await|void|export(?:\s+default)?)\s+)?(?:fdescribe|xdescribe|fit|xit|xtest|xspecify|it|test|describe|suite|context|specify)(?:\.(?!(?:beforeEach|afterEach|beforeAll|afterAll|step|configure|use|extend|setTimeout|slow|info)\b)\w+)*(?:\s*<[^(\n]*>)?\s*\(\s*(?:\/\*.*?\*\/\s*)?`[^`]*\$\{/;
// test/describe call where the name arg is a non-literal expression (computed/variable)
const COMPUTED_NAME = /^\s*(?:(?:return|await|void|export(?:\s+default)?)\s+)?(?:fdescribe|xdescribe|fit|xit|xtest|xspecify|it|test|describe|suite|context|specify)(?:\.(?!(?:beforeEach|afterEach|beforeAll|afterAll|step|configure|use|extend|setTimeout|slow|info)\b)\w+)*(?:\s*<[^(\n]*>)?\s*\(\s*(?:\/\*.*?\*\/\s*)?(?!['"`])[A-Za-z_${([\d!+-]/;
// test/describe call where the string-literal name is concatenated (dynamic at runtime)
const CONCAT_NAME = /^\s*(?:(?:return|await|void|export(?:\s+default)?)\s+)?(?:fdescribe|xdescribe|fit|xit|xtest|xspecify|it|test|describe|suite|context|specify)(?:\.(?!(?:beforeEach|afterEach|beforeAll|afterAll|step|configure|use|extend|setTimeout|slow|info)\b)\w+)*(?:\s*<[^(\n]*>)?\s*\(\s*(?:\/\*.*?\*\/\s*)?(['"`])(?:\\.|(?!\1).)*\1\s*[+]/;

// A backtick name containing `${` is a dynamic template literal, not a static
// test name. The generic quote regex can otherwise stop at a backtick inside
// the interpolation and produce a bogus ancestor/title such as `${ '`.
function execStaticName(regex: RegExp, line: string): RegExpExecArray | null {
  const m = regex.exec(line);
  if (!m) return null;
  if (m[2] === '`' && m[3].includes('${')) return null;
  return m;
}

function trimEnd(lines: string[], startLine: number, endLine: number): number {
  let end = endLine;
  while (end > startLine && lines[end - 1].trim() === '') end--;
  return end;
}

// Replace Python string literals and comments with spaces while preserving
// line structure and code indentation. This keeps declaration and block scans
// blind to text inside (possibly multi-line) strings and comments, which in
// Python may start at any indentation.
function maskPython(lines: string[]): string[] {
  const masked: string[] = [];
  let quote: string | null = null;
  for (const line of lines) {
    let out = '';
    let i = 0;
    while (i < line.length) {
      if (quote) {
        if (line[i] === '\\') {
          const n = i + 1 < line.length ? 2 : 1;
          out += ' '.repeat(n);
          i += n;
          continue;
        }
        if (line.startsWith(quote, i)) {
          out += ' '.repeat(quote.length);
          i += quote.length;
          quote = null;
          continue;
        }
        out += ' ';
        i++;
        continue;
      }
      const ch = line[i]!;
      if (ch === '#') {
        out += ' '.repeat(line.length - i);
        break;
      }
      if (ch === "'" || ch === '"') {
        const q = line.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
        out += ' '.repeat(q.length);
        i += q.length;
        quote = q;
        continue;
      }
      out += ch;
      i++;
    }
    // Single-quoted strings cannot span lines (except rare backslash
    // continuations); reset so an unterminated quote cannot mask the file.
    if (quote === "'" || quote === '"') quote = null;
    masked.push(out);
  }
  return masked;
}

export function findTestBlocks(filePath: string, content: string, runner: RunnerId): TestBlock[] {
  const lines = content.split('\n');
  if (runner === 'pytest') {
    const masked = maskPython(lines);
    let currentClass: string | null = null;
    let classIndent = -1;
    const decls: Array<{ name: string; defIdx: number; indent: number; startLine: number }> = [];
    for (let i = 0; i < masked.length; i++) {
      if (masked[i]!.trim() === '') continue;
      const ind = indentOf(masked[i]!);
      if (classIndent >= 0 && ind <= classIndent) {
        currentClass = null;
        classIndent = -1;
      }
      const cm = PY_CLASS.exec(masked[i]!);
      if (cm) {
        currentClass = cm[2];
        classIndent = cm[1].length;
        continue;
      }
      const m = PY_DEF.exec(masked[i]!);
      if (!m) continue;
      // Include decorators, walking up through multi-line decorator arguments.
      let startIdx = i;
      let j = i - 1;
      let depth = 0;
      while (j >= 0) {
        const t = masked[j]!.trim();
        if (t === '') {
          if (depth > 0) { j--; continue; }
          break;
        }
        for (const ch of t) {
          if (')]}'.includes(ch)) depth++;
          else if ('([{'.includes(ch)) depth--;
        }
        if (depth > 0) { j--; continue; }
        if (depth === 0 && t.startsWith('@')) { startIdx = j; j--; continue; }
        break;
      }
      const name = currentClass ? `${currentClass}::${m[2]}` : m[2];
      decls.push({ name, defIdx: i, indent: m[1].length, startLine: startIdx + 1 });
    }
    const blocks: TestBlock[] = [];
    for (const d of decls) {
      let endLine = lines.length;
      for (let j = d.defIdx + 1; j < masked.length; j++) {
        if (masked[j]!.trim() === '') continue;
        if (indentOf(masked[j]!) <= d.indent) {
          endLine = j;
          break;
        }
      }
      blocks.push({ name: d.name, startLine: d.startLine, endLine: trimEnd(lines, d.startLine, endLine) });
    }
    return blocks;
  }

  const describes: Array<{ title: string; startIdx: number; endIdx: number }> = [];
  let inBlock = false;
  let template: TemplateFrame[] = [];
  const stripped: string[] = [];
  for (const line of lines) {
    const s = stripBlockComments(line, inBlock, template);
    inBlock = s.inBlock;
    template = s.template;
    stripped.push(s.code);
  }
  for (let i = 0; i < lines.length; i++) {
    let m = execStaticName(JS_DESC, stripped[i]);
    if (!m) {
      const open = /^(\s*)(?:(?:return|await|void|export(?:\s+default)?)\s+)?(?:fdescribe|xdescribe|describe|suite|context|test\.describe)(?:\.(?!(?:beforeEach|afterEach|beforeAll|afterAll|step|configure|use|extend|setTimeout|slow|info)\b)\w+)*(?:\s*<[^(\n]*>)?\s*(?:\(\s*(?:\/\*.*?\*\/\s*)?)?\s*$/.exec(stripped[i]);
      if (open) {
        for (let k = 1; k <= 3 && i + k < lines.length; k++) {
          const next = stripped[i + k].trim();
          m = execStaticName(JS_DESC, stripped[i] + ' ' + next);
          if (m) break;
          if (next !== '' && !next.startsWith('//') && !next.startsWith('/*')) { m = null; break; }
          m = null;
        }
      }
    }
    if (m) describes.push({ title: unescapeName(m[3]), startIdx: i, endIdx: callEndLine(lines, i) });
  }
  const blocks: TestBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    let m = execStaticName(JS_DECL, stripped[i]);
    if (!m) {
      const open = /^(\s*)(?:(?:return|await|void|export(?:\s+default)?)\s+)?(?:fit|xit|xtest|xspecify|it|test(?!\.(?:describe|step|beforeEach|afterEach|beforeAll|afterAll)\b)|specify)(?:\.(?!(?:beforeEach|afterEach|beforeAll|afterAll|step|configure|use|extend|setTimeout|slow|info)\b)\w+)*(?:\s*<[^(\n]*>)?\s*(?:\(\s*(?:\/\*.*?\*\/\s*)?)?\s*$/.exec(stripped[i]);
      if (open) {
        for (let k = 1; k <= 3 && i + k < lines.length; k++) {
          const next = stripped[i + k].trim();
          m = execStaticName(JS_DECL, stripped[i] + ' ' + next);
          if (m) break;
          if (next !== '' && !next.startsWith('//') && !next.startsWith('/*')) { m = null; break; }
          m = null;
        }
      }
    }
    if (!m) continue;
    const ancestors = describes
      .filter((d) => d.startIdx < i && i <= d.endIdx)
      .sort((a, b) => a.startIdx - b.startIdx)
      .map((d) => d.title);
    const name = [...ancestors, unescapeName(m[3])].join(' ');
    const startLine = i + 1;
    const endLine = trimEnd(lines, startLine, callEndLine(lines, i) + 1);
    blocks.push({ name, startLine, endLine });
  }
  return blocks;
}

export function findDescribeBlocks(_filePath: string, content: string, runner: RunnerId): TestBlock[] {
  if (runner === 'pytest') return [];
  const lines = content.split('\n');
  let inBlock = false;
  let template: TemplateFrame[] = [];
  const stripped: string[] = [];
  for (const line of lines) {
    const s = stripBlockComments(line, inBlock, template);
    inBlock = s.inBlock;
    template = s.template;
    stripped.push(s.code);
  }
  const describes: TestBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    let m = execStaticName(JS_DESC, stripped[i]);
    if (!m) {
      const open = /^(\s*)(?:(?:return|await|void|export(?:\s+default)?)\s+)?(?:fdescribe|xdescribe|describe|suite|context|test\.describe)(?:\.(?!(?:beforeEach|afterEach|beforeAll|afterAll|step|configure|use|extend|setTimeout|slow|info)\b)\w+)*(?:\s*<[^(\n]*>)?\s*(?:\(\s*(?:\/\*.*?\*\/\s*)?)?\s*$/.exec(stripped[i]);
      if (open) {
        for (let k = 1; k <= 3 && i + k < lines.length; k++) {
          const next = stripped[i + k].trim();
          m = execStaticName(JS_DESC, stripped[i] + ' ' + next);
          if (m) break;
          if (next !== '' && !next.startsWith('//') && !next.startsWith('/*')) { m = null; break; }
          m = null;
        }
      }
    }
    if (m) describes.push({ name: unescapeName(m[3]), startLine: i + 1, endLine: callEndLine(lines, i) + 1 });
  }
  return describes;
}

type TemplateFrame =
  | { kind: 'template' }
  | { kind: 'interpolation'; depth: number };

function stripBlockComments(
  line: string,
  inBlock: boolean,
  template: TemplateFrame[] = [],
): { code: string; inBlock: boolean; template: TemplateFrame[] } {
  const canStartRegex = (prev: string, pWord: string): boolean => {
    if (prev === '') return true;
    if ('([,{=;:!&|?<>+-*%^~'.includes(prev)) return true;
    if (/[A-Za-z0-9_$]/.test(prev)) {
      return /^(?:return|throw|case|delete|void|typeof|new|in|of|instanceof|yield|await|else|do|default)$/.test(pWord);
    }
    return false;
  };
  let code = '';
  let i = 0;
  let prevSig = '';
  let word = '';
  let prevWord = '';
  // Track nested template literals and ${...} interpolations so a backtick
  // inside an interpolation (for example inside a quoted string) cannot close
  // the surrounding template early.
  const stack = template.slice();
  while (i < line.length) {
    const ch = line[i]!;
    const next = line[i + 1];
    if (inBlock) {
      if (ch === '*' && next === '/') { inBlock = false; i += 2; } else { i++; }
      continue;
    }
    const top = stack[stack.length - 1];
    if (top?.kind === 'template') {
      if (ch === '\\') { i += 2; continue; }
      if (ch === '`') {
        stack.pop();
        code += ch;
        prevSig = ch;
        prevWord = '';
        word = '';
        i++;
        continue;
      }
      if (ch === '$' && next === '{') {
        stack.push({ kind: 'interpolation', depth: 1 });
        code += '${';
        i += 2;
        prevSig = '';
        prevWord = '';
        word = '';
        continue;
      }
      // Template body is not code for declaration matching. Keep scanning it so
      // interpolated expressions can be tracked, but do not expose its text.
      i++;
      continue;
    }
    if (ch === '/' && next === '*') { if (word) { prevWord = word; word = ''; } inBlock = true; i += 2; continue; }
    if (ch === '/' && next === '/') { if (word) { prevWord = word; word = ''; } break; }
    if (ch === '/' && canStartRegex(prevSig, prevWord)) {
      // Regex literals may contain comment-like sequences such as /[/*]/.
      // Consume the whole literal so it cannot toggle block-comment state.
      code += ch;
      i++;
      let inClass = false;
      while (i < line.length) {
        const c = line[i]!;
        code += c;
        i++;
        if (c === '\\') { if (i < line.length) { code += line[i]!; i++; } continue; }
        if (c === '[') { inClass = true; continue; }
        if (c === ']') { inClass = false; continue; }
        if (c === '/' && !inClass) break;
      }
      prevSig = '/';
      prevWord = '';
      word = '';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      if (word) { prevWord = word; word = ''; }
      if (ch === '`') {
        stack.push({ kind: 'template' });
        code += ch;
        i++;
        prevSig = ch;
        prevWord = '';
        continue;
      }
      const q = ch;
      code += ch;
      i++;
      while (i < line.length) {
        const c = line[i]!;
        code += c;
        i++;
        if (c === '\\') { if (i < line.length) { code += line[i]!; i++; } continue; }
        if (c === q) break;
      }
      prevSig = q;
      prevWord = '';
      continue;
    }
    if (top?.kind === 'interpolation') {
      if (ch === '{') {
        stack[stack.length - 1] = { kind: 'interpolation', depth: top.depth + 1 };
        code += ch;
        i++;
        if (word) { prevWord = word; word = ''; }
        prevSig = ch;
        continue;
      }
      if (ch === '}') {
        if (top.depth <= 1) stack.pop();
        else stack[stack.length - 1] = { kind: 'interpolation', depth: top.depth - 1 };
        code += ch;
        i++;
        if (word) { prevWord = word; word = ''; }
        prevSig = ch;
        continue;
      }
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      word += ch;
      prevSig = ch;
      code += ch;
      i++;
      continue;
    }
    if (word) { prevWord = word; word = ''; }
    code += ch;
    if (!/\s/.test(ch)) prevSig = ch;
    i++;
  }
  return { code, inBlock, template: stack };
}

export function findDynamicDeclarations(runner: RunnerId, added: Set<number>, content: string): string[] {
  if (runner === 'pytest') return [];
  const lines = content.split('\n');
  const msgs: string[] = [];
  let inBlock = false;
  let template: TemplateFrame[] = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? '';
    const stripped = stripBlockComments(raw, inBlock, template);
    inBlock = stripped.inBlock;
    template = stripped.template;
    const line = stripped.code;
    const nextStripped = (j: number): string => {
      if (j >= lines.length) return '';
      let b = inBlock; // state after line i
      let t: TemplateFrame[] = template;
      for (let k = i + 1; k < j; k++) {
        const st = stripBlockComments(lines[k] ?? '', b, t);
        b = st.inBlock;
        t = st.template;
      }
      return stripBlockComments(lines[j] ?? '', b, t).code.trim();
    };
    const next1 = nextStripped(i + 1);
    const next2 = (next1 === '' || next1.startsWith('//') || next1.startsWith('/*')) ? nextStripped(i + 2) : '';
    const next3 = ((next1 === '' || next1.startsWith('//') || next1.startsWith('/*')) && (next2 === '' || next2.startsWith('//') || next2.startsWith('/*'))) ? nextStripped(i + 3) : '';
    const joined1 = line + ' ' + next1;
    const joined2 = next2 ? line + ' ' + next2 : joined1;
    const joined3 = next3 ? line + ' ' + next3 : joined2;
    const openerOnly = /^\s*(?:(?:return|await|void|export(?:\s+default)?)\s+)?(?:fdescribe|xdescribe|fit|xit|xtest|xspecify|it|test|describe|suite|context|specify)(?:\.\w+)*(?:\s*<[^(\n]*>)?\s*(?:\(\s*(?:\/\*.*?\*\/\s*)?)?\s*$/.test(line);
    const nameLine = (next1 === '' || next1.startsWith('//') || next1.startsWith('/*')) ? ((next2 === '' || next2.startsWith('//') || next2.startsWith('/*')) ? next3 : next2) : next1;
    const unclosedTemplateName = openerOnly && nameLine.startsWith('`') && !nameLine.slice(1).includes('`');
    const isDynamic = DYNAMIC.test(stripLine(line))
      || DYNAMIC_NAME.test(line)
      || COMPUTED_NAME.test(line)
      || CONCAT_NAME.test(line)
      || unclosedTemplateName
      || (openerOnly && (DYNAMIC_NAME.test(joined1) || DYNAMIC_NAME.test(joined2) || DYNAMIC_NAME.test(joined3) || COMPUTED_NAME.test(joined1) || COMPUTED_NAME.test(joined2) || COMPUTED_NAME.test(joined3) || CONCAT_NAME.test(joined1) || CONCAT_NAME.test(joined2) || CONCAT_NAME.test(joined3)));
    if (!isDynamic) continue;
    const startLine = i + 1;
    const endLine = callEndLine(lines, i) + 1;
    for (const ln of added) {
      if (ln >= startLine && ln <= endLine) {
        msgs.push(`dynamic test declaration at line ${startLine} cannot be matched from the diff`);
        break;
      }
    }
  }
  return msgs;
}

export interface IdentifyInput {
  runner: RunnerId;
  testFiles: ChangedFile[];
  addedLines: Map<string, Set<number>>;
  headContents: Map<string, string>;
  headReport: RunnerReport;
}

export function identifyChangedCases(input: IdentifyInput): { cases: ChangedCase[]; ambiguous: string[] } {
  const cases: ChangedCase[] = [];
  const ambiguous: string[] = [];
  const seen = new Set<string>();
  const pushCase = (file: string, name: string) => {
    const key = `${file}\0${name}`;
    if (seen.has(key)) return;
    seen.add(key);
    cases.push({ file, name });
  };

  for (const tf of input.testFiles) {
    if (tf.status === 'deleted') continue;
    const fileCases = input.headReport.cases.filter((c) => c.file === tf.path);
    if (tf.status === 'added') {
      if (fileCases.length === 0) ambiguous.push(`new test file ${tf.path} has no reported test cases`);
      for (const c of fileCases) pushCase(tf.path, c.name);
      continue;
    }
    const content = input.headContents.get(tf.path);
    if (content === undefined) {
      ambiguous.push(`missing head content for ${tf.path}`);
      continue;
    }
    const added = input.addedLines.get(tf.path) ?? new Set<number>();
    for (const msg of findDynamicDeclarations(input.runner, added, content)) ambiguous.push(`${tf.path}: ${msg}`);
    const blocks = findTestBlocks(tf.path, content, input.runner);
    for (const block of blocks) {
      let touched = false;
      for (const ln of added) {
        if (ln >= block.startLine && ln <= block.endLine) { touched = true; break; }
      }
      if (!touched) continue;
      const matched = fileCases.filter(
        (c) => c.name === block.name || c.name.startsWith(`${block.name}[`),
      );
      if (matched.length === 0) {
        ambiguous.push(`cannot match changed test "${block.name}" at ${tf.path}:${block.startLine} to a reported test case`);
      } else {
        for (const c of matched) pushCase(tf.path, c.name);
      }
    }
    // A changed describe declaration/header can rename every child test; if the
    // edit is outside any test block but inside a describe, include its tests.
    // If a changed line is outside all test/describe blocks (top-level helper/import),
    // conservatively attribute all reported cases in that file unless this file
    // already has ambiguous dynamic/unmatchable declarations.
    let touchedOutsideAllScopes = false;
    if (input.runner !== 'pytest') {
      const describes = findDescribeBlocks(tf.path, content, input.runner);
      const targets = new Map<string, { startLine: number; endLine: number }>();
      for (const ln of added) {
        if (blocks.some((b) => ln >= b.startLine && ln <= b.endLine)) continue;
        let best: { startLine: number; endLine: number } | undefined;
        for (const desc of describes) {
          if (ln < desc.startLine || ln > desc.endLine) continue;
          if (!best || (desc.endLine - desc.startLine) < (best.endLine - best.startLine)) best = desc;
        }
        if (best) targets.set(`${best.startLine}:${best.endLine}`, best);
        else touchedOutsideAllScopes = true;
      }
      // If a reported test has no matching block (for example an inline test
      // sharing a line with its describe), a describe-scoped edit could miss
      // it. Include all file cases conservatively rather than silently
      // dropping the test from attribution.
      const hasUnmatchedReportedCase = fileCases.some(
        (c) => !blocks.some((b) => c.name === b.name || c.name.startsWith(`${b.name}[`)),
      );
      if (targets.size > 0 && hasUnmatchedReportedCase) {
        for (const c of fileCases) pushCase(tf.path, c.name);
      }
      for (const target of targets.values()) {
        for (const block of blocks) {
          if (block.startLine < target.startLine || block.endLine > target.endLine) continue;
          const matched = fileCases.filter((c) => c.name === block.name || c.name.startsWith(`${block.name}[`));
          if (matched.length === 0) {
            ambiguous.push(`cannot match changed test "${block.name}" at ${tf.path}:${block.startLine} to a reported test case`);
          } else {
            for (const c of matched) pushCase(tf.path, c.name);
          }
        }
      }
    } else {
      for (const ln of added) {
        if (!blocks.some((b) => ln >= b.startLine && ln <= b.endLine)) { touchedOutsideAllScopes = true; break; }
      }
    }
    const hadAmbiguous = ambiguous.some((m) => m.includes(tf.path));
    const noAddedLines = added.size === 0;
    if ((touchedOutsideAllScopes || noAddedLines) && !hadAmbiguous) {
      for (const c of fileCases) pushCase(tf.path, c.name);
    }
  }
  if (cases.length === 0 && ambiguous.length === 0) {
    const names = input.testFiles.map((f) => f.path).join(', ');
    ambiguous.push(names
      ? `test files changed but no changed test cases could be identified (${names})`
      : 'test files changed but no changed test cases could be identified');
  }
  return { cases, ambiguous };
}
