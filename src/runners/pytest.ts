import { readFile } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import type { CaseResult, FileError, RunnerReport } from '../types.js';
import type { RunnerAdapter } from './types.js';

type Node = Record<string, unknown>;

function toArray<T>(value: T | T[] | undefined | null): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function attr(node: Node | undefined, name: string): string {
  if (!node) return '';
  const v = node[`@_${name}`];
  return v === undefined || v === null ? '' : String(v);
}

function messageOf(node: unknown): string {
  if (typeof node === 'string') return node;
  if (node && typeof node === 'object') {
    const n = node as Node;
    if (n['@_message'] !== undefined) return String(n['@_message']);
    if (n['#text'] !== undefined) return String(n['#text']);
  }
  return '';
}

function fromDottedName(dotted: string): string {
  if (!dotted) return '';
  if (dotted.endsWith('.py')) {
    if (dotted.includes('/') || dotted.includes('\\')) return dotted.replace(/\\/g, '/');
    return `${dotted.slice(0, -3).split('.').join('/')}.py`;
  }
  const parts = dotted.split('.');
  if (parts.length > 1 && (parts[parts.length - 1].startsWith('__init__'))) parts.pop();
  return `${parts.join('/')}.py`;
}

function deriveFile(className: string, name: string): string {
  if (className) {
    const parts = className.split('.');
    const last = parts[parts.length - 1];
    if (parts.length > 1 && (last.startsWith('__init__') || /^[A-Z]/.test(last))) parts.pop();
    return `${parts.join('/')}.py`;
  }
  return fromDottedName(name);
}

function resolveFilePath(fileAttr: string, repoDir: string): string {
  const norm = fileAttr.replace(/\\/g, '/');
  if (!isAbsolute(fileAttr)) return norm;
  const abs = resolve(fileAttr);
  let rel = relative(repoDir, abs);
  if (rel.startsWith('..')) {
    try {
      const realRepo = realpathSync(repoDir);
      const realAbs = existsSync(abs) ? realpathSync(abs) : abs;
      const realRel = relative(realRepo, realAbs);
      if (!realRel.startsWith('..')) rel = realRel;
    } catch { /* keep original */ }
  }
  return rel.replace(/\\/g, '/');
}

export interface ParseJunitOptions {
  /** Prefix case names with ancestor <testsuite> names (node --test describe nesting). */
  suitePrefix?: boolean;
}

export function parsePytestJunit(xml: string, repoDir: string, opts: ParseJunitOptions = {}): RunnerReport {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' });
  const doc = parser.parse(xml) as Node;
  const suites: Node[] = [];
  if (doc.testsuites && typeof doc.testsuites === 'object') {
    const ts = doc.testsuites as Node;
    // Some reporters (e.g. node --test) emit <testcase> directly under <testsuites>.
    const direct = toArray(ts.testcase as Node | Node[]);
    if (direct.length > 0) suites.push({ testcase: direct } as Node);
    suites.push(...toArray(ts.testsuite as Node | Node[]));
  } else if (doc.testsuite) {
    suites.push(...toArray(doc.testsuite as Node | Node[]));
  }
  const cases: CaseResult[] = [];
  const fileErrors: FileError[] = [];
  const visitSuite = (suite: Node, ancestors: string[]): void => {
    const suiteName = attr(suite, 'name');
    const chain = opts.suitePrefix && suiteName ? [...ancestors, suiteName] : ancestors;
    const prefix = opts.suitePrefix && chain.length > 0 ? `${chain.join(' ')} ` : '';
    for (const tc of toArray(suite.testcase as Node | Node[])) {
      const rawName = attr(tc, 'name');
      const classname = attr(tc, 'classname');
      let name: string;
      if (opts.suitePrefix) {
        name = `${prefix}${rawName}`;
      } else {
        const cls = classname ? classname.split('.').pop() ?? '' : '';
        // pytest classes are Test*; qualify the case so same-named methods in
        // different classes stay distinct.
        name = /^[A-Z]/.test(cls) ? `${cls}::${rawName}` : rawName;
      }
      const fileAttr = attr(tc, 'file');
      const file = fileAttr ? resolveFilePath(fileAttr, repoDir) : deriveFile(classname, rawName);
      if (tc.failure !== undefined) {
        cases.push({ file, name, outcome: { kind: 'RED', message: messageOf(tc.failure) } });
      } else if (tc.error !== undefined) {
        const msg = messageOf(tc.error);
        if (msg.includes('collection failure')) {
          fileErrors.push({ file, message: msg });
        } else {
          cases.push({ file, name, outcome: { kind: 'LOAD_ERROR', message: msg } });
        }
      } else if (tc.skipped !== undefined) {
        cases.push({ file, name, outcome: { kind: 'SKIP' } });
      } else {
        cases.push({ file, name, outcome: { kind: 'PASS' } });
      }
    }
    for (const nested of toArray(suite.testsuite as Node | Node[])) visitSuite(nested, chain);
  };
  for (const suite of suites) visitSuite(suite, []);
  return { cases, fileErrors };
}

export const pytestAdapter: RunnerAdapter = {
  id: 'pytest',
  buildArgs: (testFiles, reportPath) => [...testFiles, `--junitxml=${reportPath}`, '-q'],
  parseReport: async (reportPath, repoDir) => parsePytestJunit(await readFile(reportPath, 'utf8'), repoDir),
  noReport: ({ stderr, stdout, testFiles }) => {
    // A conftest import failure aborts collection before pytest writes JUnit XML.
    const detail = stderr.trim() || (stdout ?? '').trim();
    if (!/loading conftest|during collection|ERROR collecting|Interrupted:/i.test(detail)) return null;
    const message = detail.slice(-1000) || 'pytest collection failed';
    return { cases: [], fileErrors: testFiles.map((file) => ({ file, message })) };
  },
};
