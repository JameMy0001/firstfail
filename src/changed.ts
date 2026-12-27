import type { ChangedFile, RunnerId, RunnerReport } from './types.js';

export interface TestBlock { name: string; startLine: number; endLine: number }
export interface ChangedCase { file: string; name: string }

const JS_DECL = /^(\s*)(?:it|test)(?:\.\w+)*\s*\(\s*(['"`])(.+?)\2/;
const PY_DEF = /^(\s*)(?:async\s+)?def\s+(test_\w+)\s*\(/;
const DYNAMIC = /\b(?:it|test)\.(?:each|for)\b/;

function indentOf(line: string): number {
  const m = /^\s*/.exec(line);
  return m ? m[0].length : 0;
}

function trimEnd(lines: string[], startLine: number, endLine: number): number {
  let end = endLine;
  while (end > startLine && lines[end - 1].trim() === '') end--;
  return end;
}

export function findTestBlocks(filePath: string, content: string, runner: RunnerId): TestBlock[] {
  const lines = content.split('\n');
  const blocks: TestBlock[] = [];
  if (runner === 'pytest') {
    const decls: Array<{ name: string; defIdx: number; indent: number; startLine: number }> = [];
    for (let i = 0; i < lines.length; i++) {
      const m = PY_DEF.exec(lines[i]);
      if (!m) continue;
      let startIdx = i;
      while (startIdx > 0 && lines[startIdx - 1].trimStart().startsWith('@')) startIdx--;
      decls.push({ name: m[2], defIdx: i, indent: m[1].length, startLine: startIdx + 1 });
    }
    for (const d of decls) {
      let endLine = lines.length;
      for (let j = d.defIdx + 1; j < lines.length; j++) {
        if (lines[j].trim() === '') continue;
        if (indentOf(lines[j]) <= d.indent) {
          endLine = j;
          break;
        }
      }
      blocks.push({ name: d.name, startLine: d.startLine, endLine: trimEnd(lines, d.startLine, endLine) });
    }
    return blocks;
  }
  const decls: Array<{ name: string; idx: number; indent: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    const m = JS_DECL.exec(lines[i]);
    if (m) decls.push({ name: m[3], idx: i, indent: m[1].length });
  }
  for (let k = 0; k < decls.length; k++) {
    const d = decls[k];
    let endLine = lines.length;
    for (let j = k + 1; j < decls.length; j++) {
      if (decls[j].indent <= d.indent) {
        endLine = decls[j].idx;
        break;
      }
    }
    const startLine = d.idx + 1;
    blocks.push({ name: d.name, startLine, endLine: trimEnd(lines, startLine, endLine) });
  }
  return blocks;
}

export function findDynamicDeclarations(runner: RunnerId, added: Set<number>, content: string): string[] {
  if (runner === 'pytest') return [];
  const lines = content.split('\n');
  const msgs: string[] = [];
  for (const ln of [...added].sort((a, b) => a - b)) {
    const line = lines[ln - 1];
    if (line !== undefined && DYNAMIC.test(line)) {
      msgs.push(`dynamic test declaration at line ${ln} cannot be matched from the diff`);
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
    if (tf.status !== 'added' && tf.status !== 'modified') continue;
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
    for (const block of findTestBlocks(tf.path, content, input.runner)) {
      let touched = false;
      for (const ln of added) {
        if (ln >= block.startLine && ln <= block.endLine) { touched = true; break; }
      }
      if (!touched) continue;
      const matched = fileCases.filter(
        (c) => c.name === block.name || c.name.endsWith(` ${block.name}`) || c.name.startsWith(`${block.name}[`),
      );
      if (matched.length === 0) {
        ambiguous.push(`cannot match changed test "${block.name}" at ${tf.path}:${block.startLine} to a reported test case`);
      } else {
        for (const c of matched) pushCase(tf.path, c.name);
      }
    }
  }
  return { cases, ambiguous };
}
