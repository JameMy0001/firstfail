#!/usr/bin/env node

// src/cli.ts
import { parseArgs } from "node:util";

// src/check.ts
import { mkdirSync as mkdirSync2, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirname3, join as join4, relative as relative3, resolve as resolve3 } from "node:path";

// src/git.ts
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
var ToolError = class extends Error {
};
function git(cwd, args) {
  return new Promise((resolve4) => {
    execFile("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? typeof err.code === "number" ? err.code : 1 : 0;
      resolve4({ stdout: stdout ?? "", stderr: stderr ?? "", code });
    });
  });
}
async function verifyRef(cwd, ref) {
  const res = await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return res.code === 0 && res.stdout.trim() !== "";
}
async function defaultBase(cwd) {
  for (const candidate of ["origin/main", "main", "origin/master", "master"]) {
    if (await verifyRef(cwd, candidate)) return candidate;
  }
  throw new ToolError("no base branch found; pass --base");
}
async function resolveRange(cwd, base, head) {
  if (!await verifyRef(cwd, base)) throw new ToolError(`cannot resolve base ref: ${base}`);
  if (!await verifyRef(cwd, head)) throw new ToolError(`cannot resolve head ref: ${head}`);
  const mb = await git(cwd, ["merge-base", base, head]);
  if (mb.code !== 0 || mb.stdout.trim() === "") {
    throw new ToolError(`no merge base between ${base} and ${head}: ${mb.stderr.trim()}`);
  }
  const headRes = await git(cwd, ["rev-parse", head]);
  if (headRes.code !== 0) throw new ToolError(`cannot resolve head ref: ${head}`);
  return { baseSha: mb.stdout.trim(), headSha: headRes.stdout.trim() };
}
async function changedFiles(cwd, baseSha, headSha) {
  const res = await git(cwd, ["diff", "--name-status", "-z", "-M", baseSha, headSha]);
  if (res.code !== 0) throw new ToolError(`git diff failed: ${res.stderr.trim()}`);
  const tokens = res.stdout.split("\0");
  const files = [];
  for (let i = 0; i < tokens.length; ) {
    const code = tokens[i++];
    if (!code) continue;
    let status;
    let path;
    if (code.startsWith("R") || code.startsWith("C")) {
      status = code.startsWith("R") ? "renamed" : "added";
      i++;
      path = tokens[i++] ?? "";
    } else {
      status = code === "A" ? "added" : code === "D" ? "deleted" : "modified";
      path = tokens[i++] ?? "";
    }
    if (path) files.push({ path, status });
  }
  return files;
}
function unquoteGitPath(raw) {
  const trimmed = raw.endsWith("	") ? raw.slice(0, -1) : raw;
  if (!trimmed.startsWith('"')) return trimmed;
  if (trimmed.length < 2 || !trimmed.endsWith('"')) return null;
  const body = trimmed.slice(1, -1);
  let out = "";
  for (let i = 0; i < body.length; ) {
    const ch = body[i];
    if (ch !== "\\") {
      out += ch;
      i++;
      continue;
    }
    i++;
    if (i >= body.length) return null;
    const esc = body[i++];
    const simple = {
      a: "\x07",
      b: "\b",
      t: "	",
      n: "\n",
      v: "\v",
      f: "\f",
      r: "\r",
      '"': '"',
      "\\": "\\"
    };
    if (esc in simple) {
      out += simple[esc];
      continue;
    }
    if (esc >= "0" && esc <= "7") {
      let oct = esc;
      while (oct.length < 3 && i < body.length && body[i] >= "0" && body[i] <= "7") oct += body[i++];
      out += String.fromCharCode(parseInt(oct, 8));
      continue;
    }
    out += esc;
  }
  return out;
}
async function addedLines(cwd, baseSha, headSha) {
  const res = await git(cwd, [
    "-c",
    "core.quotePath=false",
    "diff",
    "-U0",
    "--no-color",
    "--no-ext-diff",
    "--no-renames",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    baseSha,
    headSha
  ]);
  if (res.code !== 0) throw new ToolError(`git diff failed: ${res.stderr.trim()}`);
  const map = /* @__PURE__ */ new Map();
  let current = null;
  let expectHeader = false;
  for (const line of res.stdout.split("\n")) {
    if (line.startsWith("diff --git ")) {
      expectHeader = true;
      current = null;
      continue;
    }
    if (expectHeader && line.startsWith("+++ ")) {
      expectHeader = false;
      const parsed = unquoteGitPath(line.slice(4));
      if (parsed !== null && parsed.startsWith("b/")) {
        current = parsed.slice(2);
        if (!map.has(current)) map.set(current, /* @__PURE__ */ new Set());
      } else {
        current = null;
      }
      continue;
    }
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!m) continue;
    expectHeader = false;
    if (!current) continue;
    const start = Number(m[1]);
    const count = m[2] === void 0 ? 1 : Number(m[2]);
    for (let i = 0; i < count; i++) map.get(current).add(start + i);
  }
  return map;
}
async function readAt(cwd, sha, path) {
  const res = await git(cwd, ["show", `${sha}:${path}`]);
  if (res.code !== 0) throw new ToolError(`cannot read ${path} at ${sha}: ${res.stderr.trim()}`);
  return res.stdout;
}
async function addWorktree(cwd, sha, dir) {
  const res = await git(cwd, ["worktree", "add", "--detach", dir, sha]);
  if (res.code !== 0) throw new ToolError(`git worktree add failed: ${res.stderr.trim()}`);
}
async function removeWorktree(cwd, dir) {
  await git(cwd, ["worktree", "remove", "--force", dir]);
  await git(cwd, ["worktree", "prune"]);
}
function removeWorktreeSync(cwd, dir) {
  try {
    execFileSync("git", ["worktree", "remove", "--force", dir], { cwd, stdio: "ignore" });
  } catch {
  }
  try {
    execFileSync("git", ["worktree", "prune"], { cwd, stdio: "ignore" });
  } catch {
  }
}
async function linkEnvDirs(cwd, worktreeDir, subdirs = []) {
  const dirs = ["", ...subdirs.filter((d) => d !== "")];
  for (const dir of dirs) {
    for (const name of ["node_modules", ".venv", "venv"]) {
      const src = join(cwd, dir, name);
      const dest = join(worktreeDir, dir, name);
      if (existsSync(src) && !existsSync(dest)) {
        mkdirSync(dirname(dest), { recursive: true });
        symlinkSync(src, dest, "dir");
      }
    }
  }
}

// src/files.ts
var JS_TEST = /\.(test|spec)\.[cm]?[jt]sx?$/i;
var JS_EXT = /\.[cm]?[jt]sx?$/i;
var PY_TEST = /^(?:test_.*|.*_test)\.py$/;
function isTestFile(path) {
  const norm = path.replace(/\\/g, "/");
  const segments = norm.split("/");
  const base = segments[segments.length - 1];
  if (segments.includes("__snapshots__")) return false;
  if (JS_TEST.test(base)) return true;
  if (PY_TEST.test(base)) return true;
  if (segments.includes("__tests__") && JS_EXT.test(base)) return true;
  return false;
}
function isTestSupportFile(path) {
  if (isTestFile(path)) return true;
  const norm = path.replace(/\\/g, "/");
  const segments = norm.split("/");
  const base = segments[segments.length - 1];
  if (segments.includes("tests") || segments.includes("test") || segments.includes("__tests__")) return true;
  return base === "conftest.py";
}

// src/source.ts
var STRINGS = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g;
function stripLine(line) {
  return line.replace(STRINGS, '""').replace(/\/\/.*$/, "");
}
function indentOf(line) {
  const m = /^\s*/.exec(line);
  return m ? m[0].length : 0;
}
function callEndLine(lines, startIdx) {
  let depth = 0;
  let opened = false;
  let inBlock = false;
  let inString = null;
  let inRegex = false;
  let inRegexClass = false;
  let escape = false;
  let prevSig = "";
  let word = "";
  let prevWord = "";
  const template = [];
  const canStartRegex = (prev, pWord) => {
    if (prev === "") return true;
    if ("([,{=;:!&|?<>+-*%^~".includes(prev)) return true;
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
        if (ch === "*" && next === "/") {
          inBlock = false;
          i++;
        }
        continue;
      }
      const top = template[template.length - 1];
      if (top?.kind === "template") {
        if (ch === "\\") {
          i++;
          continue;
        }
        if (ch === "`") {
          template.pop();
          prevSig = ch;
          prevWord = "";
          word = "";
          continue;
        }
        if (ch === "$" && next === "{") {
          template.push({ kind: "interpolation", depth: 1 });
          i++;
          prevSig = "";
          prevWord = "";
          word = "";
          continue;
        }
        continue;
      }
      if (inString) {
        if (escape) {
          escape = false;
          continue;
        }
        if (ch === "\\") {
          escape = true;
          continue;
        }
        if (ch === inString) {
          prevSig = ch;
          prevWord = "";
          inString = null;
        }
        continue;
      }
      if (inRegex) {
        if (escape) {
          escape = false;
          continue;
        }
        if (ch === "\\") {
          escape = true;
          continue;
        }
        if (inRegexClass) {
          if (ch === "]") inRegexClass = false;
          continue;
        }
        if (ch === "[") {
          inRegexClass = true;
          continue;
        }
        if (ch === "/") {
          inRegex = false;
          prevSig = "/";
          prevWord = "";
        }
        continue;
      }
      if (top?.kind === "interpolation") {
        if (ch === "{") {
          top.depth++;
          if (word) {
            prevWord = word;
            word = "";
          }
          prevSig = ch;
          continue;
        }
        if (ch === "}") {
          if (top.depth <= 1) template.pop();
          else top.depth--;
          if (word) {
            prevWord = word;
            word = "";
          }
          prevSig = ch;
          continue;
        }
      }
      if (ch === "/" && next === "*") {
        if (word) {
          prevWord = word;
          word = "";
        }
        inBlock = true;
        i++;
        continue;
      }
      if (ch === "/" && next === "/") {
        if (word) {
          prevWord = word;
          word = "";
        }
        break;
      }
      if (ch === "'" || ch === '"') {
        if (word) {
          prevWord = word;
          word = "";
        }
        inString = ch;
        continue;
      }
      if (ch === "`") {
        if (word) {
          prevWord = word;
          word = "";
        }
        template.push({ kind: "template" });
        prevSig = ch;
        i++;
        continue;
      }
      if (ch === "/" && next !== "/" && next !== "*" && next !== "=" && canStartRegex(prevSig, prevWord)) {
        if (word) {
          prevWord = word;
          word = "";
        }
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
        word = "";
      }
      if (ch === "(") {
        depth++;
        opened = true;
      } else if (ch === ")") depth--;
      if (!/\s/.test(ch)) prevSig = ch;
    }
    if (inString) {
      inString = null;
      escape = false;
    }
    if (inRegex) {
      inRegex = false;
      inRegexClass = false;
      escape = false;
    }
    if (word) {
      prevWord = word;
      word = "";
    }
    if (opened && depth <= 0) return j;
  }
  return lines.length - 1;
}
var HOOK = /^\s*(?:beforeEach|beforeAll|afterEach|afterAll)\s*\(/;
function findHookBlocks(content) {
  const lines = content.split("\n");
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    if (!HOOK.test(lines[i])) continue;
    blocks.push({ startLine: i + 1, endLine: callEndLine(lines, i) + 1 });
  }
  return blocks;
}
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function hookFailureLine(content, failureMessage, file) {
  const normFile = file.replace(/\\/g, "/");
  const normMessage = failureMessage.replace(/\\/g, "/");
  const m = new RegExp(`(?:^|/)${escapeRe(normFile)}:(\\d+):\\d+`).exec(normMessage);
  if (!m) return null;
  const line = Number(m[1]);
  return findHookBlocks(content).some((b) => line >= b.startLine && line <= b.endLine) ? line : null;
}

// src/changed.ts
function unescapeName(s) {
  return s.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|u\{[0-9a-fA-F]+\}|.)/g, (_m, esc) => {
    if (esc === "n") return "\n";
    if (esc === "r") return "\r";
    if (esc === "t") return "	";
    if (esc === "b") return "\b";
    if (esc === "f") return "\f";
    if (esc === "v") return "\v";
    if (esc === "0") return "\0";
    if (esc === "\\" || esc === "'" || esc === '"' || esc === "`") return esc;
    if (esc[0] === "x" || esc[0] === "u") {
      try {
        return String.fromCodePoint(parseInt(esc.startsWith("u{") ? esc.slice(2, -1) : esc.slice(1), 16));
      } catch {
        return _m;
      }
    }
    return esc;
  });
}
var JS_DECL = /^(\s*)(?:(?:return|await|void|export(?:\s+default)?)\s+)?(?:fit|xit|xtest|xspecify|it|test(?!\.(?:describe|step|beforeEach|afterEach|beforeAll|afterAll)\b)|specify)(?:\.(?!(?:beforeEach|afterEach|beforeAll|afterAll|step|configure|use|extend|setTimeout|slow|info)\b)\w+)*(?:\s*<[^(\n]*>)?\s*\(\s*(?:\/\*.*?\*\/\s*)?(['"`])((?:\\.|(?!\2).)*?)\2/;
var JS_DESC = /^(\s*)(?:(?:return|await|void|export(?:\s+default)?)\s+)?(?:fdescribe|xdescribe|describe|suite|context|test\.describe)(?:\.(?!(?:beforeEach|afterEach|beforeAll|afterAll|step|configure|use|extend|setTimeout|slow|info)\b)\w+)*(?:\s*<[^(\n]*>)?\s*\(\s*(?:\/\*.*?\*\/\s*)?(['"`])((?:\\.|(?!\2).)*?)\2/;
var PY_DEF = /^(\s*)(?:async\s+)?def\s+(test_\w+)\s*\(/;
var PY_CLASS = /^(\s*)class\s+([A-Za-z_]\w*)\s*[:(]/;
var DYNAMIC = /\b(?:fdescribe|xdescribe|fit|xit|xtest|xspecify|it|test|describe|suite|context|specify)(?:\.\w+)*\.(?:each|for)\b|^\s*\.(?:each|for)\b/;
var DYNAMIC_NAME = /^\s*(?:(?:return|await|void|export(?:\s+default)?)\s+)?(?:fdescribe|xdescribe|fit|xit|xtest|xspecify|it|test|describe|suite|context|specify)(?:\.(?!(?:beforeEach|afterEach|beforeAll|afterAll|step|configure|use|extend|setTimeout|slow|info)\b)\w+)*(?:\s*<[^(\n]*>)?\s*\(\s*(?:\/\*.*?\*\/\s*)?`[^`]*\$\{/;
var COMPUTED_NAME = /^\s*(?:(?:return|await|void|export(?:\s+default)?)\s+)?(?:fdescribe|xdescribe|fit|xit|xtest|xspecify|it|test|describe|suite|context|specify)(?:\.(?!(?:beforeEach|afterEach|beforeAll|afterAll|step|configure|use|extend|setTimeout|slow|info)\b)\w+)*(?:\s*<[^(\n]*>)?\s*\(\s*(?:\/\*.*?\*\/\s*)?(?!['"`])[A-Za-z_${([\d!+-]/;
var CONCAT_NAME = /^\s*(?:(?:return|await|void|export(?:\s+default)?)\s+)?(?:fdescribe|xdescribe|fit|xit|xtest|xspecify|it|test|describe|suite|context|specify)(?:\.(?!(?:beforeEach|afterEach|beforeAll|afterAll|step|configure|use|extend|setTimeout|slow|info)\b)\w+)*(?:\s*<[^(\n]*>)?\s*\(\s*(?:\/\*.*?\*\/\s*)?(['"`])(?:\\.|(?!\1).)*\1\s*[+]/;
function execStaticName(regex, line) {
  const m = regex.exec(line);
  if (!m) return null;
  if (m[2] === "`" && m[3].includes("${")) return null;
  return m;
}
function trimEnd(lines, startLine, endLine) {
  let end = endLine;
  while (end > startLine && lines[end - 1].trim() === "") end--;
  return end;
}
function maskPython(lines) {
  const masked = [];
  let quote = null;
  for (const line of lines) {
    let out = "";
    let i = 0;
    while (i < line.length) {
      if (quote) {
        if (line[i] === "\\") {
          const n = i + 1 < line.length ? 2 : 1;
          out += " ".repeat(n);
          i += n;
          continue;
        }
        if (line.startsWith(quote, i)) {
          out += " ".repeat(quote.length);
          i += quote.length;
          quote = null;
          continue;
        }
        out += " ";
        i++;
        continue;
      }
      const ch = line[i];
      if (ch === "#") {
        out += " ".repeat(line.length - i);
        break;
      }
      if (ch === "'" || ch === '"') {
        const q = line.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
        out += " ".repeat(q.length);
        i += q.length;
        quote = q;
        continue;
      }
      out += ch;
      i++;
    }
    if (quote === "'" || quote === '"') quote = null;
    masked.push(out);
  }
  return masked;
}
function findTestBlocks(filePath, content, runner) {
  const lines = content.split("\n");
  if (runner === "pytest") {
    const masked = maskPython(lines);
    let currentClass = null;
    let classIndent = -1;
    const decls = [];
    for (let i = 0; i < masked.length; i++) {
      if (masked[i].trim() === "") continue;
      const ind = indentOf(masked[i]);
      if (classIndent >= 0 && ind <= classIndent) {
        currentClass = null;
        classIndent = -1;
      }
      const cm = PY_CLASS.exec(masked[i]);
      if (cm) {
        currentClass = cm[2];
        classIndent = cm[1].length;
        continue;
      }
      const m = PY_DEF.exec(masked[i]);
      if (!m) continue;
      let startIdx = i;
      let j = i - 1;
      let depth = 0;
      while (j >= 0) {
        const t = masked[j].trim();
        if (t === "") {
          if (depth > 0) {
            j--;
            continue;
          }
          break;
        }
        for (const ch of t) {
          if (")]}".includes(ch)) depth++;
          else if ("([{".includes(ch)) depth--;
        }
        if (depth > 0) {
          j--;
          continue;
        }
        if (depth === 0 && t.startsWith("@")) {
          startIdx = j;
          j--;
          continue;
        }
        break;
      }
      const name = currentClass ? `${currentClass}::${m[2]}` : m[2];
      decls.push({ name, defIdx: i, indent: m[1].length, startLine: startIdx + 1 });
    }
    const blocks2 = [];
    for (const d of decls) {
      let endLine = lines.length;
      for (let j = d.defIdx + 1; j < masked.length; j++) {
        if (masked[j].trim() === "") continue;
        if (indentOf(masked[j]) <= d.indent) {
          endLine = j;
          break;
        }
      }
      blocks2.push({ name: d.name, startLine: d.startLine, endLine: trimEnd(lines, d.startLine, endLine) });
    }
    return blocks2;
  }
  const describes = [];
  let inBlock = false;
  let template = [];
  const stripped = [];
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
          m = execStaticName(JS_DESC, stripped[i] + " " + next);
          if (m) break;
          if (next !== "" && !next.startsWith("//") && !next.startsWith("/*")) {
            m = null;
            break;
          }
          m = null;
        }
      }
    }
    if (m) describes.push({ title: unescapeName(m[3]), startIdx: i, endIdx: callEndLine(lines, i) });
  }
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    let m = execStaticName(JS_DECL, stripped[i]);
    if (!m) {
      const open = /^(\s*)(?:(?:return|await|void|export(?:\s+default)?)\s+)?(?:fit|xit|xtest|xspecify|it|test(?!\.(?:describe|step|beforeEach|afterEach|beforeAll|afterAll)\b)|specify)(?:\.(?!(?:beforeEach|afterEach|beforeAll|afterAll|step|configure|use|extend|setTimeout|slow|info)\b)\w+)*(?:\s*<[^(\n]*>)?\s*(?:\(\s*(?:\/\*.*?\*\/\s*)?)?\s*$/.exec(stripped[i]);
      if (open) {
        for (let k = 1; k <= 3 && i + k < lines.length; k++) {
          const next = stripped[i + k].trim();
          m = execStaticName(JS_DECL, stripped[i] + " " + next);
          if (m) break;
          if (next !== "" && !next.startsWith("//") && !next.startsWith("/*")) {
            m = null;
            break;
          }
          m = null;
        }
      }
    }
    if (!m) continue;
    const ancestors = describes.filter((d) => d.startIdx < i && i <= d.endIdx).sort((a, b) => a.startIdx - b.startIdx).map((d) => d.title);
    const name = [...ancestors, unescapeName(m[3])].join(" ");
    const startLine = i + 1;
    const endLine = trimEnd(lines, startLine, callEndLine(lines, i) + 1);
    blocks.push({ name, startLine, endLine });
  }
  return blocks;
}
function findDescribeBlocks(_filePath, content, runner) {
  if (runner === "pytest") return [];
  const lines = content.split("\n");
  let inBlock = false;
  let template = [];
  const stripped = [];
  for (const line of lines) {
    const s = stripBlockComments(line, inBlock, template);
    inBlock = s.inBlock;
    template = s.template;
    stripped.push(s.code);
  }
  const describes = [];
  for (let i = 0; i < lines.length; i++) {
    let m = execStaticName(JS_DESC, stripped[i]);
    if (!m) {
      const open = /^(\s*)(?:(?:return|await|void|export(?:\s+default)?)\s+)?(?:fdescribe|xdescribe|describe|suite|context|test\.describe)(?:\.(?!(?:beforeEach|afterEach|beforeAll|afterAll|step|configure|use|extend|setTimeout|slow|info)\b)\w+)*(?:\s*<[^(\n]*>)?\s*(?:\(\s*(?:\/\*.*?\*\/\s*)?)?\s*$/.exec(stripped[i]);
      if (open) {
        for (let k = 1; k <= 3 && i + k < lines.length; k++) {
          const next = stripped[i + k].trim();
          m = execStaticName(JS_DESC, stripped[i] + " " + next);
          if (m) break;
          if (next !== "" && !next.startsWith("//") && !next.startsWith("/*")) {
            m = null;
            break;
          }
          m = null;
        }
      }
    }
    if (m) describes.push({ name: unescapeName(m[3]), startLine: i + 1, endLine: callEndLine(lines, i) + 1 });
  }
  return describes;
}
function stripBlockComments(line, inBlock, template = []) {
  const canStartRegex = (prev, pWord) => {
    if (prev === "") return true;
    if ("([,{=;:!&|?<>+-*%^~".includes(prev)) return true;
    if (/[A-Za-z0-9_$]/.test(prev)) {
      return /^(?:return|throw|case|delete|void|typeof|new|in|of|instanceof|yield|await|else|do|default)$/.test(pWord);
    }
    return false;
  };
  let code = "";
  let i = 0;
  let prevSig = "";
  let word = "";
  let prevWord = "";
  const stack = template.slice();
  while (i < line.length) {
    const ch = line[i];
    const next = line[i + 1];
    if (inBlock) {
      if (ch === "*" && next === "/") {
        inBlock = false;
        i += 2;
      } else {
        i++;
      }
      continue;
    }
    const top = stack[stack.length - 1];
    if (top?.kind === "template") {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "`") {
        stack.pop();
        code += ch;
        prevSig = ch;
        prevWord = "";
        word = "";
        i++;
        continue;
      }
      if (ch === "$" && next === "{") {
        stack.push({ kind: "interpolation", depth: 1 });
        code += "${";
        i += 2;
        prevSig = "";
        prevWord = "";
        word = "";
        continue;
      }
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      if (word) {
        prevWord = word;
        word = "";
      }
      inBlock = true;
      i += 2;
      continue;
    }
    if (ch === "/" && next === "/") {
      if (word) {
        prevWord = word;
        word = "";
      }
      break;
    }
    if (ch === "/" && canStartRegex(prevSig, prevWord)) {
      code += ch;
      i++;
      let inClass = false;
      while (i < line.length) {
        const c = line[i];
        code += c;
        i++;
        if (c === "\\") {
          if (i < line.length) {
            code += line[i];
            i++;
          }
          continue;
        }
        if (c === "[") {
          inClass = true;
          continue;
        }
        if (c === "]") {
          inClass = false;
          continue;
        }
        if (c === "/" && !inClass) break;
      }
      prevSig = "/";
      prevWord = "";
      word = "";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      if (word) {
        prevWord = word;
        word = "";
      }
      if (ch === "`") {
        stack.push({ kind: "template" });
        code += ch;
        i++;
        prevSig = ch;
        prevWord = "";
        continue;
      }
      const q = ch;
      code += ch;
      i++;
      while (i < line.length) {
        const c = line[i];
        code += c;
        i++;
        if (c === "\\") {
          if (i < line.length) {
            code += line[i];
            i++;
          }
          continue;
        }
        if (c === q) break;
      }
      prevSig = q;
      prevWord = "";
      continue;
    }
    if (top?.kind === "interpolation") {
      if (ch === "{") {
        stack[stack.length - 1] = { kind: "interpolation", depth: top.depth + 1 };
        code += ch;
        i++;
        if (word) {
          prevWord = word;
          word = "";
        }
        prevSig = ch;
        continue;
      }
      if (ch === "}") {
        if (top.depth <= 1) stack.pop();
        else stack[stack.length - 1] = { kind: "interpolation", depth: top.depth - 1 };
        code += ch;
        i++;
        if (word) {
          prevWord = word;
          word = "";
        }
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
    if (word) {
      prevWord = word;
      word = "";
    }
    code += ch;
    if (!/\s/.test(ch)) prevSig = ch;
    i++;
  }
  return { code, inBlock, template: stack };
}
function findDynamicDeclarations(runner, added, content) {
  if (runner === "pytest") return [];
  const lines = content.split("\n");
  const msgs = [];
  let inBlock = false;
  let template = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    const stripped = stripBlockComments(raw, inBlock, template);
    inBlock = stripped.inBlock;
    template = stripped.template;
    const line = stripped.code;
    const nextStripped = (j) => {
      if (j >= lines.length) return "";
      let b = inBlock;
      let t = template;
      for (let k = i + 1; k < j; k++) {
        const st = stripBlockComments(lines[k] ?? "", b, t);
        b = st.inBlock;
        t = st.template;
      }
      return stripBlockComments(lines[j] ?? "", b, t).code.trim();
    };
    const next1 = nextStripped(i + 1);
    const next2 = next1 === "" || next1.startsWith("//") || next1.startsWith("/*") ? nextStripped(i + 2) : "";
    const next3 = (next1 === "" || next1.startsWith("//") || next1.startsWith("/*")) && (next2 === "" || next2.startsWith("//") || next2.startsWith("/*")) ? nextStripped(i + 3) : "";
    const joined1 = line + " " + next1;
    const joined2 = next2 ? line + " " + next2 : joined1;
    const joined3 = next3 ? line + " " + next3 : joined2;
    const openerOnly = /^\s*(?:(?:return|await|void|export(?:\s+default)?)\s+)?(?:fdescribe|xdescribe|fit|xit|xtest|xspecify|it|test|describe|suite|context|specify)(?:\.\w+)*(?:\s*<[^(\n]*>)?\s*(?:\(\s*(?:\/\*.*?\*\/\s*)?)?\s*$/.test(line);
    const nameLine = next1 === "" || next1.startsWith("//") || next1.startsWith("/*") ? next2 === "" || next2.startsWith("//") || next2.startsWith("/*") ? next3 : next2 : next1;
    const unclosedTemplateName = openerOnly && nameLine.startsWith("`") && !nameLine.slice(1).includes("`");
    const isDynamic = DYNAMIC.test(stripLine(line)) || DYNAMIC_NAME.test(line) || COMPUTED_NAME.test(line) || CONCAT_NAME.test(line) || unclosedTemplateName || openerOnly && (DYNAMIC_NAME.test(joined1) || DYNAMIC_NAME.test(joined2) || DYNAMIC_NAME.test(joined3) || COMPUTED_NAME.test(joined1) || COMPUTED_NAME.test(joined2) || COMPUTED_NAME.test(joined3) || CONCAT_NAME.test(joined1) || CONCAT_NAME.test(joined2) || CONCAT_NAME.test(joined3));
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
function identifyChangedCases(input) {
  const cases = [];
  const ambiguous = [];
  const seen = /* @__PURE__ */ new Set();
  const pushCase = (file, name) => {
    const key = `${file}\0${name}`;
    if (seen.has(key)) return;
    seen.add(key);
    cases.push({ file, name });
  };
  for (const tf of input.testFiles) {
    if (tf.status === "deleted") continue;
    const fileCases = input.headReport.cases.filter((c) => c.file === tf.path);
    if (tf.status === "added") {
      if (fileCases.length === 0) ambiguous.push(`new test file ${tf.path} has no reported test cases`);
      for (const c of fileCases) pushCase(tf.path, c.name);
      continue;
    }
    const content = input.headContents.get(tf.path);
    if (content === void 0) {
      ambiguous.push(`missing head content for ${tf.path}`);
      continue;
    }
    const added = input.addedLines.get(tf.path) ?? /* @__PURE__ */ new Set();
    for (const msg of findDynamicDeclarations(input.runner, added, content)) ambiguous.push(`${tf.path}: ${msg}`);
    const blocks = findTestBlocks(tf.path, content, input.runner);
    for (const block of blocks) {
      let touched = false;
      for (const ln of added) {
        if (ln >= block.startLine && ln <= block.endLine) {
          touched = true;
          break;
        }
      }
      if (!touched) continue;
      const matched = fileCases.filter(
        (c) => c.name === block.name || c.name.startsWith(`${block.name}[`)
      );
      if (matched.length === 0) {
        ambiguous.push(`cannot match changed test "${block.name}" at ${tf.path}:${block.startLine} to a reported test case`);
      } else {
        for (const c of matched) pushCase(tf.path, c.name);
      }
    }
    let touchedOutsideAllScopes = false;
    if (input.runner !== "pytest") {
      const describes = findDescribeBlocks(tf.path, content, input.runner);
      const targets = /* @__PURE__ */ new Map();
      for (const ln of added) {
        if (blocks.some((b) => ln >= b.startLine && ln <= b.endLine)) continue;
        let best;
        for (const desc of describes) {
          if (ln < desc.startLine || ln > desc.endLine) continue;
          if (!best || desc.endLine - desc.startLine < best.endLine - best.startLine) best = desc;
        }
        if (best) targets.set(`${best.startLine}:${best.endLine}`, best);
        else touchedOutsideAllScopes = true;
      }
      const hasUnmatchedReportedCase = fileCases.some(
        (c) => !blocks.some((b) => c.name === b.name || c.name.startsWith(`${b.name}[`))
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
        if (!blocks.some((b) => ln >= b.startLine && ln <= b.endLine)) {
          touchedOutsideAllScopes = true;
          break;
        }
      }
    }
    const hadAmbiguous = ambiguous.some((m) => m.includes(tf.path));
    const noAddedLines = added.size === 0;
    if ((touchedOutsideAllScopes || noAddedLines) && !hadAmbiguous) {
      for (const c of fileCases) pushCase(tf.path, c.name);
    }
  }
  if (cases.length === 0 && ambiguous.length === 0) {
    const names = input.testFiles.map((f) => f.path).join(", ");
    ambiguous.push(names ? `test files changed but no changed test cases could be identified (${names})` : "test files changed but no changed test cases could be identified");
  }
  return { cases, ambiguous };
}

// src/runners/js.ts
import { readFile } from "node:fs/promises";
import { existsSync as existsSync2, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join as join2, relative, resolve } from "node:path";
function relPath(name, repoDir) {
  const abs = isAbsolute(name) ? name : resolve(repoDir, name);
  let rel = relative(repoDir, abs);
  if (rel.startsWith("..")) {
    try {
      const real = relative(realpathSync(repoDir), abs);
      if (!real.startsWith("..")) rel = real;
    } catch {
    }
  }
  return rel.replace(/\\/g, "/");
}
function parseJsReport(jsonText, repoDir) {
  const data = JSON.parse(jsonText);
  const cases = [];
  const fileErrors = [];
  for (const suite of data.testResults ?? []) {
    const file = relPath(suite.name ?? "", repoDir);
    const assertions = suite.assertionResults ?? [];
    const hasFailedAssertion = assertions.some((a) => a.status === "failed");
    const message = (suite.message ?? "").trim();
    if (suite.status === "failed" && !hasFailedAssertion) {
      fileErrors.push({ file, message: message || "test suite failed to run" });
    }
    let source;
    const readSource = () => {
      if (source !== void 0) return source;
      const full = join2(repoDir, file);
      source = existsSync2(full) ? readFileSync(full, "utf8") : null;
      return source;
    };
    for (const a of assertions) {
      const ancestors = a.ancestorTitles ?? [];
      const name = ancestors.length > 0 && a.title ? [...ancestors, a.title].join(" ") : a.fullName || a.title || "";
      let outcome;
      if (a.status === "passed") {
        outcome = { kind: "PASS" };
      } else if (a.status === "failed") {
        const messages = a.failureMessages ?? [];
        const src = readSource();
        const hookError = src !== null && messages.some((m) => hookFailureLine(src, m, file) !== null);
        outcome = hookError ? { kind: "LOAD_ERROR", message: messages.join("\n") } : { kind: "RED", message: messages.join("\n") };
      } else {
        outcome = { kind: "SKIP" };
      }
      cases.push({ file, name, outcome });
    }
  }
  return { cases, fileErrors };
}
async function parseFile(reportPath, repoDir) {
  return parseJsReport(await readFile(reportPath, "utf8"), repoDir);
}
var vitestAdapter = {
  id: "vitest",
  buildArgs: (testFiles, reportPath) => [...testFiles, "--reporter=json", `--outputFile=${reportPath}`],
  parseReport: parseFile
};
var jestAdapter = {
  id: "jest",
  buildArgs: (testFiles, reportPath) => ["--runTestsByPath", ...testFiles, "--json", `--outputFile=${reportPath}`],
  parseReport: parseFile
};

// src/runners/mocha.ts
import { readFile as readFile2 } from "node:fs/promises";
var HOOK2 = /^(?:(.*?)\s+)?"(?:before|after) (?:all|each)" hook(?: for "(.*)")?$/;
function errText(err) {
  return (err?.message ?? err?.stack ?? "").trim();
}
function parseMochaReport(jsonText, repoDir) {
  const data = JSON.parse(jsonText);
  const cases = [];
  const fileErrors = [];
  const seenHooks = /* @__PURE__ */ new Set();
  const pending = new Set(
    (data.pending ?? []).map((p) => `${relPath(p.file ?? "", repoDir)}\0${p.fullTitle ?? p.title ?? ""}`)
  );
  for (const f of data.failures ?? []) {
    const full = f.fullTitle ?? f.title ?? "";
    const hm = HOOK2.exec(full);
    if (!hm) continue;
    const file = relPath(f.file ?? "", repoDir);
    const suite = (hm[1] ?? "").trim();
    const subject = hm[2];
    const message = errText(f.err) || "test hook failed";
    if (subject !== void 0 && subject !== "") {
      const name = suite ? `${suite} ${subject}` : subject;
      const key = `${file}\0${name}`;
      if (seenHooks.has(key)) continue;
      seenHooks.add(key);
      cases.push({ file, name, outcome: { kind: "LOAD_ERROR", message } });
    } else if (!fileErrors.some((e) => e.file === file)) {
      fileErrors.push({ file, message: `${full}: ${message}` });
    }
  }
  for (const t of data.tests ?? []) {
    const file = relPath(t.file ?? "", repoDir);
    const name = t.fullTitle ?? t.title ?? "";
    const key = `${file}\0${name}`;
    if (errText(t.err) !== "") {
      cases.push({ file, name, outcome: { kind: "RED", message: errText(t.err) } });
    } else if (pending.has(key)) {
      cases.push({ file, name, outcome: { kind: "SKIP" } });
    } else {
      cases.push({ file, name, outcome: { kind: "PASS" } });
    }
  }
  return { cases, fileErrors };
}
var mochaAdapter = {
  id: "mocha",
  buildArgs: (testFiles, reportPath) => [...testFiles, "--reporter", "json", "--reporter-option", `output=${reportPath}`],
  parseReport: async (reportPath, repoDir) => parseMochaReport(await readFile2(reportPath, "utf8"), repoDir),
  noReport: ({ stderr, stdout, testFiles }) => {
    const detail = stderr.trim() || (stdout ?? "").trim();
    if (!/Exception during run|Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|SyntaxError/i.test(detail)) return null;
    const message = detail.slice(-1e3) || "mocha failed to load test files";
    return { cases: [], fileErrors: testFiles.map((file) => ({ file, message })) };
  }
};

// src/runners/pytest.ts
import { readFile as readFile3 } from "node:fs/promises";
import { existsSync as existsSync3, realpathSync as realpathSync2 } from "node:fs";
import { isAbsolute as isAbsolute2, relative as relative2, resolve as resolve2 } from "node:path";

// node_modules/fast-xml-parser/src/util.js
var nameStartChar = ":A-Za-z_\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD";
var nameChar = nameStartChar + "\\-.\\d\\u00B7\\u0300-\\u036F\\u203F-\\u2040";
var nameRegexp = "[" + nameStartChar + "][" + nameChar + "]*";
var regexName = new RegExp("^" + nameRegexp + "$");
function getAllMatches(string, regex) {
  const matches = [];
  let match = regex.exec(string);
  while (match) {
    const allmatches = [];
    allmatches.startIndex = regex.lastIndex - match[0].length;
    const len = match.length;
    for (let index = 0; index < len; index++) {
      allmatches.push(match[index]);
    }
    matches.push(allmatches);
    match = regex.exec(string);
  }
  return matches;
}
var isName = function(string) {
  const match = regexName.exec(string);
  return !(match === null || typeof match === "undefined");
};
function isExist(v) {
  return typeof v !== "undefined";
}
var DANGEROUS_PROPERTY_NAMES = [
  // '__proto__',
  // 'constructor',
  // 'prototype',
  "hasOwnProperty",
  "toString",
  "valueOf",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__"
];
var criticalProperties = ["__proto__", "constructor", "prototype"];

// node_modules/fast-xml-parser/src/validator.js
var defaultOptions = {
  allowBooleanAttributes: false,
  //A tag can have attributes without any value
  unpairedTags: []
};
function validate(xmlData, options) {
  options = Object.assign({}, defaultOptions, options);
  const tags = [];
  let tagFound = false;
  let reachedRoot = false;
  if (xmlData[0] === "\uFEFF") {
    xmlData = xmlData.substr(1);
  }
  for (let i = 0; i < xmlData.length; i++) {
    if (xmlData[i] === "<" && xmlData[i + 1] === "?") {
      i += 2;
      i = readPI(xmlData, i);
      if (i.err) return i;
    } else if (xmlData[i] === "<") {
      let tagStartPos = i;
      i++;
      if (xmlData[i] === "!") {
        i = readCommentAndCDATA(xmlData, i);
        continue;
      } else {
        let closingTag = false;
        if (xmlData[i] === "/") {
          closingTag = true;
          i++;
        }
        let tagName = "";
        for (; i < xmlData.length && xmlData[i] !== ">" && xmlData[i] !== " " && xmlData[i] !== "	" && xmlData[i] !== "\n" && xmlData[i] !== "\r"; i++) {
          tagName += xmlData[i];
        }
        tagName = tagName.trim();
        if (tagName[tagName.length - 1] === "/") {
          tagName = tagName.substring(0, tagName.length - 1);
          i--;
        }
        if (!validateTagName(tagName)) {
          let msg;
          if (tagName.trim().length === 0) {
            msg = "Invalid space after '<'.";
          } else {
            msg = "Tag '" + tagName + "' is an invalid name.";
          }
          return getErrorObject("InvalidTag", msg, getLineNumberForPosition(xmlData, i));
        }
        const result = readAttributeStr(xmlData, i);
        if (result === false) {
          return getErrorObject("InvalidAttr", "Attributes for '" + tagName + "' have open quote.", getLineNumberForPosition(xmlData, i));
        }
        let attrStr = result.value;
        i = result.index;
        if (attrStr[attrStr.length - 1] === "/") {
          const attrStrStart = i - attrStr.length;
          attrStr = attrStr.substring(0, attrStr.length - 1);
          const isValid = validateAttributeString(attrStr, options);
          if (isValid === true) {
            tagFound = true;
          } else {
            return getErrorObject(isValid.err.code, isValid.err.msg, getLineNumberForPosition(xmlData, attrStrStart + isValid.err.line));
          }
        } else if (closingTag) {
          if (!result.tagClosed) {
            return getErrorObject("InvalidTag", "Closing tag '" + tagName + "' doesn't have proper closing.", getLineNumberForPosition(xmlData, i));
          } else if (attrStr.trim().length > 0) {
            return getErrorObject("InvalidTag", "Closing tag '" + tagName + "' can't have attributes or invalid starting.", getLineNumberForPosition(xmlData, tagStartPos));
          } else if (tags.length === 0) {
            return getErrorObject("InvalidTag", "Closing tag '" + tagName + "' has not been opened.", getLineNumberForPosition(xmlData, tagStartPos));
          } else {
            const otg = tags.pop();
            if (tagName !== otg.tagName) {
              let openPos = getLineNumberForPosition(xmlData, otg.tagStartPos);
              return getErrorObject(
                "InvalidTag",
                "Expected closing tag '" + otg.tagName + "' (opened in line " + openPos.line + ", col " + openPos.col + ") instead of closing tag '" + tagName + "'.",
                getLineNumberForPosition(xmlData, tagStartPos)
              );
            }
            if (tags.length == 0) {
              reachedRoot = true;
            }
          }
        } else {
          const isValid = validateAttributeString(attrStr, options);
          if (isValid !== true) {
            return getErrorObject(isValid.err.code, isValid.err.msg, getLineNumberForPosition(xmlData, i - attrStr.length + isValid.err.line));
          }
          if (reachedRoot === true) {
            return getErrorObject("InvalidXml", "Multiple possible root nodes found.", getLineNumberForPosition(xmlData, i));
          } else if (options.unpairedTags.indexOf(tagName) !== -1) {
          } else {
            tags.push({ tagName, tagStartPos });
          }
          tagFound = true;
        }
        for (i++; i < xmlData.length; i++) {
          if (xmlData[i] === "<") {
            if (xmlData[i + 1] === "!") {
              i++;
              i = readCommentAndCDATA(xmlData, i);
              continue;
            } else if (xmlData[i + 1] === "?") {
              i = readPI(xmlData, ++i);
              if (i.err) return i;
            } else {
              break;
            }
          } else if (xmlData[i] === "&") {
            const afterAmp = validateAmpersand(xmlData, i);
            if (afterAmp == -1)
              return getErrorObject("InvalidChar", "char '&' is not expected.", getLineNumberForPosition(xmlData, i));
            i = afterAmp;
          } else {
            if (reachedRoot === true && !isWhiteSpace(xmlData[i])) {
              return getErrorObject("InvalidXml", "Extra text at the end", getLineNumberForPosition(xmlData, i));
            }
          }
        }
        if (xmlData[i] === "<") {
          i--;
        }
      }
    } else {
      if (isWhiteSpace(xmlData[i])) {
        continue;
      }
      return getErrorObject("InvalidChar", "char '" + xmlData[i] + "' is not expected.", getLineNumberForPosition(xmlData, i));
    }
  }
  if (!tagFound) {
    return getErrorObject("InvalidXml", "Start tag expected.", 1);
  } else if (tags.length == 1) {
    return getErrorObject("InvalidTag", "Unclosed tag '" + tags[0].tagName + "'.", getLineNumberForPosition(xmlData, tags[0].tagStartPos));
  } else if (tags.length > 0) {
    return getErrorObject("InvalidXml", "Invalid '" + JSON.stringify(tags.map((t) => t.tagName), null, 4).replace(/\r?\n/g, "") + "' found.", { line: 1, col: 1 });
  }
  return true;
}
function isWhiteSpace(char) {
  return char === " " || char === "	" || char === "\n" || char === "\r";
}
function readPI(xmlData, i) {
  const start = i;
  for (; i < xmlData.length; i++) {
    if (xmlData[i] == "?" || xmlData[i] == " ") {
      const tagname = xmlData.substr(start, i - start);
      if (i > 5 && tagname === "xml") {
        return getErrorObject("InvalidXml", "XML declaration allowed only at the start of the document.", getLineNumberForPosition(xmlData, i));
      } else if (xmlData[i] == "?" && xmlData[i + 1] == ">") {
        i++;
        break;
      } else {
        continue;
      }
    }
  }
  return i;
}
function readCommentAndCDATA(xmlData, i) {
  if (xmlData.length > i + 5 && xmlData[i + 1] === "-" && xmlData[i + 2] === "-") {
    for (i += 3; i < xmlData.length; i++) {
      if (xmlData[i] === "-" && xmlData[i + 1] === "-" && xmlData[i + 2] === ">") {
        i += 2;
        break;
      }
    }
  } else if (xmlData.length > i + 8 && xmlData[i + 1] === "D" && xmlData[i + 2] === "O" && xmlData[i + 3] === "C" && xmlData[i + 4] === "T" && xmlData[i + 5] === "Y" && xmlData[i + 6] === "P" && xmlData[i + 7] === "E") {
    let angleBracketsCount = 1;
    for (i += 8; i < xmlData.length; i++) {
      if (xmlData[i] === "<") {
        angleBracketsCount++;
      } else if (xmlData[i] === ">") {
        angleBracketsCount--;
        if (angleBracketsCount === 0) {
          break;
        }
      }
    }
  } else if (xmlData.length > i + 9 && xmlData[i + 1] === "[" && xmlData[i + 2] === "C" && xmlData[i + 3] === "D" && xmlData[i + 4] === "A" && xmlData[i + 5] === "T" && xmlData[i + 6] === "A" && xmlData[i + 7] === "[") {
    for (i += 8; i < xmlData.length; i++) {
      if (xmlData[i] === "]" && xmlData[i + 1] === "]" && xmlData[i + 2] === ">") {
        i += 2;
        break;
      }
    }
  }
  return i;
}
var doubleQuote = '"';
var singleQuote = "'";
function readAttributeStr(xmlData, i) {
  let attrStr = "";
  let startChar = "";
  let tagClosed = false;
  for (; i < xmlData.length; i++) {
    if (xmlData[i] === doubleQuote || xmlData[i] === singleQuote) {
      if (startChar === "") {
        startChar = xmlData[i];
      } else if (startChar !== xmlData[i]) {
      } else {
        startChar = "";
      }
    } else if (xmlData[i] === ">") {
      if (startChar === "") {
        tagClosed = true;
        break;
      }
    }
    attrStr += xmlData[i];
  }
  if (startChar !== "") {
    return false;
  }
  return {
    value: attrStr,
    index: i,
    tagClosed
  };
}
function scanAttributeTokens(attrStr) {
  const tokens = [];
  const len = attrStr.length;
  let i = 0;
  while (i < len) {
    const tokenStart = i;
    while (i < len && isWhiteSpace(attrStr[i])) i++;
    if (i >= len) break;
    if (attrStr[i] === "=") {
      i++;
      continue;
    }
    const leadingWs = attrStr.slice(tokenStart, i);
    const nameStart = i;
    while (i < len && !isWhiteSpace(attrStr[i]) && attrStr[i] !== "=") i++;
    const name = attrStr.slice(nameStart, i);
    let equalsGroup;
    let j = i;
    while (j < len && isWhiteSpace(attrStr[j])) j++;
    if (j < len && attrStr[j] === "=") {
      equalsGroup = attrStr.slice(i, j + 1);
      i = j + 1;
    }
    let quoteChar;
    let value;
    let k = i;
    while (k < len && isWhiteSpace(attrStr[k])) k++;
    if (k < len && (attrStr[k] === '"' || attrStr[k] === "'")) {
      const valueStart = k + 1;
      const closeIdx = attrStr.indexOf(attrStr[k], valueStart);
      if (closeIdx !== -1) {
        quoteChar = attrStr[k];
        value = attrStr.slice(valueStart, closeIdx);
        i = closeIdx + 1;
      }
    }
    const token = { startIndex: tokenStart };
    token[1] = leadingWs;
    token[2] = name;
    token[3] = equalsGroup;
    token[4] = quoteChar !== void 0 ? true : void 0;
    token[5] = quoteChar;
    token[6] = value;
    tokens.push(token);
  }
  return tokens;
}
function validateAttributeString(attrStr, options) {
  const matches = scanAttributeTokens(attrStr);
  const attrNames = {};
  for (let i = 0; i < matches.length; i++) {
    if (matches[i][1].length === 0) {
      return getErrorObject("InvalidAttr", "Attribute '" + matches[i][2] + "' has no space in starting.", getPositionFromMatch(matches[i]));
    } else if (matches[i][3] !== void 0 && matches[i][4] === void 0) {
      return getErrorObject("InvalidAttr", "Attribute '" + matches[i][2] + "' is without value.", getPositionFromMatch(matches[i]));
    } else if (matches[i][3] === void 0 && !options.allowBooleanAttributes) {
      return getErrorObject("InvalidAttr", "boolean attribute '" + matches[i][2] + "' is not allowed.", getPositionFromMatch(matches[i]));
    }
    const attrName = matches[i][2];
    if (!validateAttrName(attrName)) {
      return getErrorObject("InvalidAttr", "Attribute '" + attrName + "' is an invalid name.", getPositionFromMatch(matches[i]));
    }
    if (!Object.prototype.hasOwnProperty.call(attrNames, attrName)) {
      attrNames[attrName] = 1;
    } else {
      return getErrorObject("InvalidAttr", "Attribute '" + attrName + "' is repeated.", getPositionFromMatch(matches[i]));
    }
  }
  return true;
}
function validateNumberAmpersand(xmlData, i) {
  let re = /\d/;
  if (xmlData[i] === "x") {
    i++;
    re = /[\da-fA-F]/;
  }
  for (; i < xmlData.length; i++) {
    if (xmlData[i] === ";")
      return i;
    if (!xmlData[i].match(re))
      break;
  }
  return -1;
}
function validateAmpersand(xmlData, i) {
  i++;
  if (xmlData[i] === ";")
    return -1;
  if (xmlData[i] === "#") {
    i++;
    return validateNumberAmpersand(xmlData, i);
  }
  let count = 0;
  for (; i < xmlData.length; i++, count++) {
    if (xmlData[i].match(/\w/) && count < 20)
      continue;
    if (xmlData[i] === ";")
      break;
    return -1;
  }
  return i;
}
function getErrorObject(code, message, lineNumber) {
  return {
    err: {
      code,
      msg: message,
      line: lineNumber.line || lineNumber,
      col: lineNumber.col
    }
  };
}
function validateAttrName(attrName) {
  return isName(attrName);
}
function validateTagName(tagname) {
  return isName(tagname);
}
function getLineNumberForPosition(xmlData, index) {
  const lines = xmlData.substring(0, index).split(/\r?\n/);
  return {
    line: lines.length,
    // column number is last line's length + 1, because column numbering starts at 1:
    col: lines[lines.length - 1].length + 1
  };
}
function getPositionFromMatch(match) {
  return match.startIndex + match[1].length;
}

// node_modules/@nodable/entities/src/entities.js
var CURRENCY = {
  cent: "\xA2",
  pound: "\xA3",
  curren: "\xA4",
  yen: "\xA5",
  euro: "\u20AC",
  dollar: "$",
  fnof: "\u0192",
  inr: "\u20B9",
  af: "\u060B",
  birr: "\u1265\u122D",
  peso: "\u20B1",
  rub: "\u20BD",
  won: "\u20A9",
  yuan: "\xA5",
  cedil: "\xB8"
};
var XML = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  quot: '"'
};
var COMMON_HTML = {
  nbsp: "\xA0",
  copy: "\xA9",
  reg: "\xAE",
  trade: "\u2122",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  laquo: "\xAB",
  raquo: "\xBB",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201C",
  rdquo: "\u201D",
  bull: "\u2022",
  para: "\xB6",
  sect: "\xA7",
  deg: "\xB0",
  frac12: "\xBD",
  frac14: "\xBC",
  frac34: "\xBE"
};

// node_modules/@nodable/entities/src/EntityDecoder.js
var ENTITY_ACTION = Object.freeze({
  /** Resolve and expand the entity normally. */
  ALLOW: "allow",
  /** Silently skip this entity — it will not be registered. */
  BLOCK: "block",
  /** Throw an error, aborting entity registration entirely. */
  THROW: "throw"
});
var SPECIAL_CHARS = new Set("!?\\\\/[]$%{}^&*()<>|+");
function validateEntityName(name) {
  if (name[0] === "#") {
    throw new Error(`[EntityReplacer] Invalid character '#' in entity name: "${name}"`);
  }
  for (const ch of name) {
    if (SPECIAL_CHARS.has(ch)) {
      throw new Error(`[EntityReplacer] Invalid character '${ch}' in entity name: "${name}"`);
    }
  }
  return name;
}
function mergeEntityMaps(...maps) {
  const out = /* @__PURE__ */ Object.create(null);
  for (const map of maps) {
    if (!map) continue;
    for (const key of Object.keys(map)) {
      const raw = map[key];
      if (typeof raw === "string") {
        out[key] = raw;
      } else if (raw && typeof raw === "object" && raw.val !== void 0) {
        const val = raw.val;
        if (typeof val === "string") {
          out[key] = val;
        }
      }
    }
  }
  return out;
}
var LIMIT_TIER_EXTERNAL = "external";
var LIMIT_TIER_BASE = "base";
var LIMIT_TIER_ALL = "all";
function parseLimitTiers(raw) {
  if (!raw || raw === LIMIT_TIER_EXTERNAL) return /* @__PURE__ */ new Set([LIMIT_TIER_EXTERNAL]);
  if (raw === LIMIT_TIER_ALL) return /* @__PURE__ */ new Set([LIMIT_TIER_ALL]);
  if (raw === LIMIT_TIER_BASE) return /* @__PURE__ */ new Set([LIMIT_TIER_BASE]);
  if (Array.isArray(raw)) return new Set(raw);
  return /* @__PURE__ */ new Set([LIMIT_TIER_EXTERNAL]);
}
var NCR_LEVEL = Object.freeze({ allow: 0, leave: 1, remove: 2, throw: 3 });
var XML10_ALLOWED_C0 = /* @__PURE__ */ new Set([9, 10, 13]);
function parseNCRConfig(ncr) {
  if (!ncr) {
    return { xmlVersion: 1, onLevel: NCR_LEVEL.allow, nullLevel: NCR_LEVEL.remove };
  }
  const xmlVersion = ncr.xmlVersion === 1.1 ? 1.1 : 1;
  const onLevel = NCR_LEVEL[ncr.onNCR] ?? NCR_LEVEL.allow;
  const nullLevel = NCR_LEVEL[ncr.nullNCR] ?? NCR_LEVEL.remove;
  const clampedNull = Math.max(nullLevel, NCR_LEVEL.remove);
  return { xmlVersion, onLevel, nullLevel: clampedNull };
}
var EntityDecoder = class {
  /**
   * @param {object} [options]
   * @param {object|null}  [options.namedEntities]        — extra named entities merged into base map
   * @param {object}  [options.limit]                 — security limits
   * @param {number}       [options.limit.maxTotalExpansions=0]  — 0 = unlimited
   * @param {number}       [options.limit.maxExpandedLength=0]   — 0 = unlimited
   * @param {'external'|'base'|'all'|string[]} [options.limit.applyLimitsTo='external']
   *   Which entity tiers count against the security limits:
   *   - 'external' (default) — only input/runtime + persistent external entities
   *   - 'base'               — only DEFAULT_XML_ENTITIES + namedEntities
   *   - 'all'                — every entity regardless of tier
   *   - string[]             — explicit combination, e.g. ['external', 'base']
   * @param {((resolved: string, original: string) => string)|null} [options.postCheck=null]
   * @param {string[]} [options.remove=[]] — entity names (e.g. ['nbsp', '#13']) to delete (replace with empty string)
   * @param {string[]} [options.leave=[]]  — entity names to keep as literal (unchanged in output)
   * @param {object}   [options.ncr]       — Numeric Character Reference controls
   * @param {1.0|1.1}  [options.ncr.xmlVersion=1.0]
   *   XML version governing which codepoint ranges are restricted:
   *   - 1.0 — C0 controls U+0001–U+001F (except U+0009/000A/000D) are prohibited
   *   - 1.1 — C0 controls are allowed when written as NCRs; C1 (U+007F–U+009F) decoded as-is
   * @param {'allow'|'leave'|'remove'|'throw'} [options.ncr.onNCR='allow']
   *   Base action for numeric references. Severity order: allow < leave < remove < throw.
   *   For codepoint ranges that carry a minimum level (surrogates → remove, XML 1.0 C0 → remove),
   *   the effective action is max(onNCR, rangeMinimum).
   * @param {'remove'|'throw'} [options.ncr.nullNCR='remove']
   *   Action for U+0000 (null). 'allow' and 'leave' are clamped to 'remove' since null is never safe.
   * @param {((name: string, value: string) => 'allow'|'block'|'throw')|null} [options.onExternalEntity=null]
   *   Hook called when an external entity is registered via `setExternalEntities()` or
   *   `addExternalEntity()`. Return `ENTITY_ACTION.ALLOW` to accept the entity,
   *   `ENTITY_ACTION.BLOCK` to silently skip it, or `ENTITY_ACTION.THROW` to abort with an error.
   * @param {((name: string, value: string) => 'allow'|'block'|'throw')|null} [options.onInputEntity=null]
   *   Hook called when an input entity is registered via `addInputEntities()`. Return
   *   `ENTITY_ACTION.ALLOW` to accept, `ENTITY_ACTION.BLOCK` to silently skip, or
   *   `ENTITY_ACTION.THROW` to abort with an error.
   */
  constructor(options = {}) {
    this._limit = options.limit || {};
    this._maxTotalExpansions = this._limit.maxTotalExpansions || 0;
    this._maxExpandedLength = this._limit.maxExpandedLength || 0;
    this._postCheck = typeof options.postCheck === "function" ? options.postCheck : (r) => r;
    this._limitTiers = parseLimitTiers(this._limit.applyLimitsTo ?? LIMIT_TIER_EXTERNAL);
    this._numericAllowed = options.numericAllowed ?? true;
    this._baseMap = mergeEntityMaps(XML, options.namedEntities || null);
    this._externalMap = /* @__PURE__ */ Object.create(null);
    this._inputMap = /* @__PURE__ */ Object.create(null);
    this._totalExpansions = 0;
    this._expandedLength = 0;
    this._removeSet = new Set(options.remove && Array.isArray(options.remove) ? options.remove : []);
    this._leaveSet = new Set(options.leave && Array.isArray(options.leave) ? options.leave : []);
    const ncrCfg = parseNCRConfig(options.ncr);
    this._ncrXmlVersion = ncrCfg.xmlVersion;
    this._ncrOnLevel = ncrCfg.onLevel;
    this._ncrNullLevel = ncrCfg.nullLevel;
    this._onExternalEntity = typeof options.onExternalEntity === "function" ? options.onExternalEntity : null;
    this._onInputEntity = typeof options.onInputEntity === "function" ? options.onInputEntity : null;
  }
  // -------------------------------------------------------------------------
  // Private: registration hook dispatch
  // -------------------------------------------------------------------------
  /**
   * Invoke a registration hook for a single entity name/value pair.
   * Returns true when the entity should be accepted, false when it should be
   * silently skipped (BLOCK), and throws when the hook returns THROW.
   *
   * @param {((name: string, value: string) => 'allow'|'block'|'throw')|null} hook
   * @param {string} name
   * @param {string} value
   * @param {string} context  — used in error messages ('external' | 'input')
   * @returns {boolean}  true = accept, false = skip
   */
  _applyRegistrationHook(hook, name, value, context) {
    if (!hook) return true;
    const action = hook(name, value);
    if (action === ENTITY_ACTION.BLOCK) return false;
    if (action === ENTITY_ACTION.THROW) {
      throw new Error(
        `[EntityDecoder] Registration of ${context} entity "&${name};" was rejected by hook`
      );
    }
    return true;
  }
  // -------------------------------------------------------------------------
  // Persistent external entity registration
  // -------------------------------------------------------------------------
  /**
   * Replace the full set of persistent external entities.
   * All keys are validated — throws on invalid characters.
   * If `onExternalEntity` is set, it is called once per entry; entries that
   * return `ENTITY_ACTION.BLOCK` are silently omitted, `ENTITY_ACTION.THROW`
   * aborts the whole call.
   * @param {Record<string, string | { regex?: RegExp, val: string }>} map
   */
  setExternalEntities(map) {
    if (map) {
      for (const key of Object.keys(map)) {
        validateEntityName(key);
      }
    }
    if (!this._onExternalEntity) {
      this._externalMap = mergeEntityMaps(map);
      return;
    }
    const flat = mergeEntityMaps(map);
    const filtered = /* @__PURE__ */ Object.create(null);
    for (const [name, value] of Object.entries(flat)) {
      if (this._applyRegistrationHook(this._onExternalEntity, name, value, "external")) {
        filtered[name] = value;
      }
    }
    this._externalMap = filtered;
  }
  /**
   * Add a single persistent external entity.
   * If `onExternalEntity` is set it is called before the entity is stored;
   * `ENTITY_ACTION.BLOCK` silently skips storage, `ENTITY_ACTION.THROW` raises.
   * @param {string} key
   * @param {string} value
   */
  addExternalEntity(key, value) {
    validateEntityName(key);
    if (typeof value === "string" && value.indexOf("&") === -1) {
      if (this._applyRegistrationHook(this._onExternalEntity, key, value, "external")) {
        this._externalMap[key] = value;
      }
    }
  }
  // -------------------------------------------------------------------------
  // Input / runtime entity registration (per document)
  // -------------------------------------------------------------------------
  /**
   * Inject DOCTYPE entities for the current document.
   * Also resets per-document expansion counters.
   * If `onInputEntity` is set it is called once per entry; entries returning
   * `ENTITY_ACTION.BLOCK` are silently omitted, `ENTITY_ACTION.THROW` aborts.
   * @param {Record<string, string | { regx?: RegExp, regex?: RegExp, val: string }>} map
   */
  addInputEntities(map) {
    this._totalExpansions = 0;
    this._expandedLength = 0;
    if (!this._onInputEntity) {
      this._inputMap = mergeEntityMaps(map);
      return;
    }
    const flat = mergeEntityMaps(map);
    const filtered = /* @__PURE__ */ Object.create(null);
    for (const [name, value] of Object.entries(flat)) {
      if (this._applyRegistrationHook(this._onInputEntity, name, value, "input")) {
        filtered[name] = value;
      }
    }
    this._inputMap = filtered;
  }
  // -------------------------------------------------------------------------
  // Per-document reset
  // -------------------------------------------------------------------------
  /**
   * Wipe input/runtime entities and reset counters.
   * Call this before processing each new document.
   * @returns {this}
   */
  reset() {
    this._inputMap = /* @__PURE__ */ Object.create(null);
    this._totalExpansions = 0;
    this._expandedLength = 0;
    return this;
  }
  // -------------------------------------------------------------------------
  // XML version (can be set after construction, e.g. once parser reads <?xml?>)
  // -------------------------------------------------------------------------
  /**
   * Update the XML version used for NCR classification.
   * Call this as soon as the document's `<?xml version="...">` declaration is parsed.
   * @param {1.0|1.1|number} version
   */
  setXmlVersion(version) {
    this._ncrXmlVersion = version === 1.1 ? 1.1 : 1;
  }
  // -------------------------------------------------------------------------
  // Primary API
  // -------------------------------------------------------------------------
  /**
   * Replace all entity references in `str` in a single pass.
   *
   * @param {string} str
   * @returns {string}
   */
  decode(str) {
    if (typeof str !== "string" || str.length === 0) return str;
    if (str.indexOf("&") === -1) return str;
    const original = str;
    const chunks = [];
    const len = str.length;
    let last = 0;
    let i = 0;
    const limitExpansions = this._maxTotalExpansions > 0;
    const limitLength = this._maxExpandedLength > 0;
    const checkLimits = limitExpansions || limitLength;
    while (i < len) {
      if (str.charCodeAt(i) !== 38) {
        i++;
        continue;
      }
      let j = i + 1;
      while (j < len && str.charCodeAt(j) !== 59 && j - i <= 32) j++;
      if (j >= len || str.charCodeAt(j) !== 59) {
        i++;
        continue;
      }
      const token = str.slice(i + 1, j);
      if (token.length === 0) {
        i++;
        continue;
      }
      let replacement;
      let tier;
      if (this._removeSet.has(token)) {
        replacement = "";
        if (tier === void 0) {
          tier = LIMIT_TIER_EXTERNAL;
        }
      } else if (this._leaveSet.has(token)) {
        i++;
        continue;
      } else if (token.charCodeAt(0) === 35) {
        const ncrResult = this._resolveNCR(token);
        if (ncrResult === void 0) {
          i++;
          continue;
        }
        replacement = ncrResult;
        tier = LIMIT_TIER_BASE;
      } else {
        const resolved = this._resolveName(token);
        replacement = resolved?.value;
        tier = resolved?.tier;
      }
      if (replacement === void 0) {
        i++;
        continue;
      }
      if (i > last) chunks.push(str.slice(last, i));
      chunks.push(replacement);
      last = j + 1;
      i = last;
      if (checkLimits && this._tierCounts(tier)) {
        if (limitExpansions) {
          this._totalExpansions++;
          if (this._totalExpansions > this._maxTotalExpansions) {
            throw new Error(
              `[EntityReplacer] Entity expansion count limit exceeded: ${this._totalExpansions} > ${this._maxTotalExpansions}`
            );
          }
        }
        if (limitLength) {
          const delta = replacement.length - (token.length + 2);
          if (delta > 0) {
            this._expandedLength += delta;
            if (this._expandedLength > this._maxExpandedLength) {
              throw new Error(
                `[EntityReplacer] Expanded content length limit exceeded: ${this._expandedLength} > ${this._maxExpandedLength}`
              );
            }
          }
        }
      }
    }
    if (last < len) chunks.push(str.slice(last));
    const result = chunks.length === 0 ? str : chunks.join("");
    return this._postCheck(result, original);
  }
  // -------------------------------------------------------------------------
  // Private: limit tier check
  // -------------------------------------------------------------------------
  /**
   * Returns true if a resolved entity of the given tier should count
   * against the expansion/length limits.
   * @param {string} tier  — LIMIT_TIER_EXTERNAL | LIMIT_TIER_BASE
   * @returns {boolean}
   */
  _tierCounts(tier) {
    if (this._limitTiers.has(LIMIT_TIER_ALL)) return true;
    return this._limitTiers.has(tier);
  }
  // -------------------------------------------------------------------------
  // Private: entity resolution
  // -------------------------------------------------------------------------
  /**
   * Resolve a named entity token (without & and ;).
   * Priority: inputMap > externalMap > baseMap
   * Returns the resolved value tagged with its limit tier.
   *
   * @param {string} name
   * @returns {{ value: string, tier: string }|undefined}
   */
  _resolveName(name) {
    if (name in this._inputMap) return { value: this._inputMap[name], tier: LIMIT_TIER_EXTERNAL };
    if (name in this._externalMap) return { value: this._externalMap[name], tier: LIMIT_TIER_EXTERNAL };
    if (name in this._baseMap) return { value: this._baseMap[name], tier: LIMIT_TIER_BASE };
    return void 0;
  }
  /**
   * Classify a codepoint and return the minimum action level that must be applied.
   * Returns -1 when no minimum is imposed (normal allow path).
   *
   * Ranges checked (in priority order):
   *   1. U+0000            — null, governed by nullNCR (always ≥ remove)
   *   2. U+D800–U+DFFF     — surrogates, always prohibited (min: remove)
   *   3. U+0001–U+001F \ {0x09,0x0A,0x0D}  — XML 1.0 restricted C0 (min: remove)
   *      (skipped in XML 1.1 — C0 controls are allowed when written as NCRs)
   *
   * @param {number} cp  — codepoint
   * @returns {number}   — minimum NCR_LEVEL value, or -1 for no restriction
   */
  _classifyNCR(cp) {
    if (cp === 0) return this._ncrNullLevel;
    if (cp >= 55296 && cp <= 57343) return NCR_LEVEL.remove;
    if (this._ncrXmlVersion === 1) {
      if (cp >= 1 && cp <= 31 && !XML10_ALLOWED_C0.has(cp)) return NCR_LEVEL.remove;
    }
    return -1;
  }
  /**
   * Execute a resolved NCR action.
   *
   * @param {number} action   — NCR_LEVEL value
   * @param {string} token    — raw token (e.g. '#38') for error messages
   * @param {number} cp       — codepoint, used only for error messages
   * @returns {string|undefined}
   *   - decoded character string  → 'allow'
   *   - ''                        → 'remove'
   *   - undefined                 → 'leave' (caller must skip past '&' only)
   *   - throws Error              → 'throw'
   */
  _applyNCRAction(action, token, cp) {
    switch (action) {
      case NCR_LEVEL.allow:
        return String.fromCodePoint(cp);
      case NCR_LEVEL.remove:
        return "";
      case NCR_LEVEL.leave:
        return void 0;
      // signal: keep literal
      case NCR_LEVEL.throw:
        throw new Error(
          `[EntityDecoder] Prohibited numeric character reference &${token}; (U+${cp.toString(16).toUpperCase().padStart(4, "0")})`
        );
      default:
        return String.fromCodePoint(cp);
    }
  }
  /**
   * Full NCR resolution pipeline for a numeric token.
   *
   * Steps:
   *   1. Parse the codepoint (decimal or hex).
   *   2. Validate the raw codepoint range (NaN, <0, >0x10FFFF).
   *   3. If numericAllowed is false and no minimum restriction applies → leave as-is.
   *   4. Classify the codepoint to find the minimum required action level.
   *   5. Resolve effective action = max(onNCR, minimum).
   *   6. Apply and return.
   *
   * @param {string} token  — e.g. '#38', '#x26', '#X26'
   * @returns {string|undefined}
   *   - string (incl. '')  — replacement ('' = remove)
   *   - undefined          — leave original &token; as-is
   */
  _resolveNCR(token) {
    const second = token.charCodeAt(1);
    let cp;
    if (second === 120 || second === 88) {
      cp = parseInt(token.slice(2), 16);
    } else {
      cp = parseInt(token.slice(1), 10);
    }
    if (Number.isNaN(cp) || cp < 0 || cp > 1114111) return void 0;
    const minimum = this._classifyNCR(cp);
    if (!this._numericAllowed && minimum < NCR_LEVEL.remove) return void 0;
    const effective = minimum === -1 ? this._ncrOnLevel : Math.max(this._ncrOnLevel, minimum);
    return this._applyNCRAction(effective, token, cp);
  }
};

// node_modules/fast-xml-parser/src/xmlparser/OptionsBuilder.js
var defaultOnDangerousProperty = (name) => {
  if (DANGEROUS_PROPERTY_NAMES.includes(name)) {
    return "__" + name;
  }
  return name;
};
var defaultOptions2 = {
  preserveOrder: false,
  attributeNamePrefix: "@_",
  attributesGroupName: false,
  textNodeName: "#text",
  ignoreAttributes: true,
  removeNSPrefix: false,
  // remove NS from tag name or attribute name if true
  allowBooleanAttributes: false,
  //a tag can have attributes without any value
  //ignoreRootElement : false,
  parseTagValue: true,
  parseAttributeValue: false,
  trimValues: true,
  //Trim string values of tag and attributes
  cdataPropName: false,
  numberParseOptions: {
    hex: true,
    leadingZeros: true,
    eNotation: true,
    unicode: false
  },
  tagValueProcessor: function(tagName, val) {
    return val;
  },
  attributeValueProcessor: function(attrName, val) {
    return val;
  },
  stopNodes: [],
  //nested tags will not be parsed even for errors
  alwaysCreateTextNode: false,
  isArray: () => false,
  commentPropName: false,
  unpairedTags: [],
  processEntities: true,
  htmlEntities: false,
  entityDecoder: null,
  ignoreDeclaration: false,
  ignorePiTags: false,
  transformTagName: false,
  transformAttributeName: false,
  updateTag: function(tagName, jPath, attrs) {
    return tagName;
  },
  // skipEmptyListItem: false
  captureMetaData: false,
  maxNestedTags: 100,
  strictReservedNames: true,
  jPath: true,
  // if true, pass jPath string to callbacks; if false, pass matcher instance
  onDangerousProperty: defaultOnDangerousProperty
};
function validatePropertyName(propertyName, optionName) {
  if (typeof propertyName !== "string") {
    return;
  }
  const normalized = propertyName.toLowerCase();
  if (DANGEROUS_PROPERTY_NAMES.some((dangerous) => normalized === dangerous.toLowerCase())) {
    throw new Error(
      `[SECURITY] Invalid ${optionName}: "${propertyName}" is a reserved JavaScript keyword that could cause prototype pollution`
    );
  }
  if (criticalProperties.some((dangerous) => normalized === dangerous.toLowerCase())) {
    throw new Error(
      `[SECURITY] Invalid ${optionName}: "${propertyName}" is a reserved JavaScript keyword that could cause prototype pollution`
    );
  }
}
function normalizeProcessEntities(value, htmlEntities) {
  if (typeof value === "boolean") {
    return {
      enabled: value,
      // true or false
      maxEntitySize: 1e4,
      maxExpansionDepth: 1e4,
      maxTotalExpansions: Infinity,
      maxExpandedLength: 1e5,
      maxEntityCount: 1e3,
      allowedTags: null,
      tagFilter: null,
      appliesTo: "all"
    };
  }
  if (typeof value === "object" && value !== null) {
    return {
      enabled: value.enabled !== false,
      maxEntitySize: Math.max(1, value.maxEntitySize ?? 1e4),
      maxExpansionDepth: Math.max(1, value.maxExpansionDepth ?? 1e4),
      maxTotalExpansions: Math.max(1, value.maxTotalExpansions ?? Infinity),
      maxExpandedLength: Math.max(1, value.maxExpandedLength ?? 1e5),
      maxEntityCount: Math.max(1, value.maxEntityCount ?? 1e3),
      allowedTags: value.allowedTags ?? null,
      tagFilter: value.tagFilter ?? null,
      appliesTo: value.appliesTo ?? "all"
    };
  }
  return normalizeProcessEntities(true);
}
var buildOptions = function(options) {
  const built = Object.assign({}, defaultOptions2, options);
  const propertyNameOptions = [
    { value: built.attributeNamePrefix, name: "attributeNamePrefix" },
    { value: built.attributesGroupName, name: "attributesGroupName" },
    { value: built.textNodeName, name: "textNodeName" },
    { value: built.cdataPropName, name: "cdataPropName" },
    { value: built.commentPropName, name: "commentPropName" }
  ];
  for (const { value, name } of propertyNameOptions) {
    if (value) {
      validatePropertyName(value, name);
    }
  }
  if (built.onDangerousProperty === null) {
    built.onDangerousProperty = defaultOnDangerousProperty;
  }
  built.processEntities = normalizeProcessEntities(built.processEntities, built.htmlEntities);
  built.unpairedTagsSet = new Set(built.unpairedTags);
  if (built.stopNodes && Array.isArray(built.stopNodes)) {
    built.stopNodes = built.stopNodes.map((node) => {
      if (typeof node === "string" && node.startsWith("*.")) {
        return ".." + node.substring(2);
      }
      return node;
    });
  }
  return built;
};

// node_modules/fast-xml-parser/src/xmlparser/xmlNode.js
var METADATA_SYMBOL;
if (typeof Symbol !== "function") {
  METADATA_SYMBOL = "@@xmlMetadata";
} else {
  METADATA_SYMBOL = /* @__PURE__ */ Symbol("XML Node Metadata");
}
var XmlNode = class {
  constructor(tagname) {
    this.tagname = tagname;
    this.child = [];
    this[":@"] = /* @__PURE__ */ Object.create(null);
  }
  add(key, val) {
    if (key === "__proto__") key = "#__proto__";
    this.child.push({ [key]: val });
  }
  addChild(node, startIndex) {
    if (node.tagname === "__proto__") node.tagname = "#__proto__";
    if (node[":@"] && Object.keys(node[":@"]).length > 0) {
      this.child.push({ [node.tagname]: node.child, [":@"]: node[":@"] });
    } else {
      this.child.push({ [node.tagname]: node.child });
    }
    this.addStartIndex(startIndex);
  }
  addStartIndex(startIndex) {
    if (startIndex !== void 0) {
      this.child[this.child.length - 1][METADATA_SYMBOL] = { startIndex };
    }
  }
  addEndIndex(endIndex) {
    const lastChild = this.child[this.child.length - 1];
    if (lastChild !== void 0 && lastChild[METADATA_SYMBOL] !== void 0 && lastChild[METADATA_SYMBOL].endIndex === void 0) {
      lastChild[METADATA_SYMBOL].endIndex = endIndex;
    }
  }
  /** symbol used for metadata */
  static getMetaDataSymbol() {
    return METADATA_SYMBOL;
  }
};

// node_modules/xml-naming/src/index.js
var nameStartChar10 = ":A-Za-z_\xC0-\xD6\xD8-\xF6\xF8-\u02FF\u0370-\u037D\u037F-\u0486\u0488-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD";
var nameChar10 = nameStartChar10 + "\\-\\.\\d\xB7\u0300-\u036F\u203F-\u2040";
var nameStartChar11 = ":A-Za-z_\xC0-\u02FF\u0370-\u037D\u037F-\u0486\u0488-\u1FFF\u200C-\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\u{10000}-\u{EFFFF}";
var nameChar11 = nameStartChar11 + "\\-\\.\\d\xB7\u0300-\u036F\u0487\u203F-\u2040";
var XML_WS = "\\x20\\x09\\x0D\\x0A";
var buildRegexes = (startChar, char, flags = "") => {
  const ncStart = startChar.replace(":", "");
  const ncChar = char.replace(":", "");
  const ncNamePat = `[${ncStart}][${ncChar}]*`;
  return {
    name: new RegExp(`^[${startChar}][${char}]*$`, flags),
    ncName: new RegExp(`^${ncNamePat}$`, flags),
    qName: new RegExp(`^${ncNamePat}(?::${ncNamePat})?$`, flags),
    nmToken: new RegExp(`^[${char}]+$`, flags),
    nmTokens: new RegExp(`^[${char}]+(?:[${XML_WS}]+[${char}]+)*$`, flags)
  };
};
var regexes10 = buildRegexes(nameStartChar10, nameChar10);
var regexes11 = buildRegexes(nameStartChar11, nameChar11, "u");
var nameStartCharAscii = ":A-Za-z_";
var nameCharAscii = nameStartCharAscii + "\\-\\.\\d";
var regexesAscii = buildRegexes(nameStartCharAscii, nameCharAscii);
var getRegexes = (xmlVersion = "1.0", asciiOnly = false) => {
  if (asciiOnly) return regexesAscii;
  return xmlVersion === "1.1" ? regexes11 : regexes10;
};
var qName = (str, { xmlVersion = "1.0", asciiOnly = false } = {}) => typeof str === "string" && getRegexes(xmlVersion, asciiOnly).qName.test(str);

// node_modules/fast-xml-parser/src/xmlparser/DocTypeReader.js
var DocTypeReader = class {
  constructor(options, xmlVersion) {
    this.suppressValidationErr = !options;
    this.options = options;
    this.xmlVersion = xmlVersion || 1;
  }
  setXmlVersion(xmlVersion = 1) {
    this.xmlVersion = xmlVersion;
  }
  readDocType(xmlData, i) {
    const entities = /* @__PURE__ */ Object.create(null);
    let entityCount = 0;
    if (xmlData[i + 3] === "O" && xmlData[i + 4] === "C" && xmlData[i + 5] === "T" && xmlData[i + 6] === "Y" && xmlData[i + 7] === "P" && xmlData[i + 8] === "E") {
      i = i + 9;
      let angleBracketsCount = 1;
      let hasBody = false, comment = false;
      let quoteChar = null;
      let exp = "";
      for (; i < xmlData.length; i++) {
        if (quoteChar !== null) {
          if (xmlData[i] === quoteChar) quoteChar = null;
          exp += xmlData[i];
          continue;
        }
        if (!hasBody && !comment && (xmlData[i] === '"' || xmlData[i] === "'")) {
          quoteChar = xmlData[i];
          exp += xmlData[i];
          continue;
        }
        if (xmlData[i] === "<" && !comment) {
          if (hasBody && hasSeq(xmlData, "!ENTITY", i)) {
            i += 7;
            let entityName, val;
            [entityName, val, i] = this.readEntityExp(xmlData, i + 1, this.suppressValidationErr);
            if (val.indexOf("&") === -1) {
              if (this.options.enabled !== false && this.options.maxEntityCount != null && entityCount >= this.options.maxEntityCount) {
                throw new Error(
                  `Entity count (${entityCount + 1}) exceeds maximum allowed (${this.options.maxEntityCount})`
                );
              }
              entities[entityName] = val;
              entityCount++;
            }
          } else if (hasBody && hasSeq(xmlData, "!ELEMENT", i)) {
            i += 8;
            const { index } = this.readElementExp(xmlData, i + 1);
            i = index;
          } else if (hasBody && hasSeq(xmlData, "!ATTLIST", i)) {
            i += 8;
          } else if (hasBody && hasSeq(xmlData, "!NOTATION", i)) {
            i += 9;
            const { index } = this.readNotationExp(xmlData, i + 1, this.suppressValidationErr);
            i = index;
          } else if (hasSeq(xmlData, "!--", i)) comment = true;
          else throw new Error(`Invalid DOCTYPE`);
          angleBracketsCount++;
          exp = "";
        } else if (xmlData[i] === ">") {
          if (comment) {
            if (xmlData[i - 1] === "-" && xmlData[i - 2] === "-") {
              comment = false;
              angleBracketsCount--;
            }
          } else {
            angleBracketsCount--;
          }
          if (angleBracketsCount === 0) {
            break;
          }
        } else if (xmlData[i] === "[") {
          hasBody = true;
        } else {
          exp += xmlData[i];
        }
      }
      if (quoteChar !== null || angleBracketsCount !== 0) {
        throw new Error(`Unclosed DOCTYPE`);
      }
    } else {
      throw new Error(`Invalid Tag instead of DOCTYPE`);
    }
    return { entities, i };
  }
  readEntityExp(xmlData, i) {
    i = skipWhitespace(xmlData, i);
    const startIndex = i;
    while (i < xmlData.length && !/\s/.test(xmlData[i]) && xmlData[i] !== '"' && xmlData[i] !== "'") {
      i++;
    }
    let entityName = xmlData.substring(startIndex, i);
    validateEntityName2(entityName, { xmlVersion: this.xmlVersion });
    i = skipWhitespace(xmlData, i);
    if (!this.suppressValidationErr) {
      if (xmlData.substring(i, i + 6).toUpperCase() === "SYSTEM") {
        throw new Error("External entities are not supported");
      } else if (xmlData[i] === "%") {
        throw new Error("Parameter entities are not supported");
      }
    }
    let entityValue = "";
    [i, entityValue] = this.readIdentifierVal(xmlData, i, "entity");
    if (this.options.enabled !== false && this.options.maxEntitySize != null && entityValue.length > this.options.maxEntitySize) {
      throw new Error(
        `Entity "${entityName}" size (${entityValue.length}) exceeds maximum allowed size (${this.options.maxEntitySize})`
      );
    }
    i--;
    return [entityName, entityValue, i];
  }
  readNotationExp(xmlData, i) {
    i = skipWhitespace(xmlData, i);
    const startIndex = i;
    while (i < xmlData.length && !/\s/.test(xmlData[i])) {
      i++;
    }
    let notationName = xmlData.substring(startIndex, i);
    !this.suppressValidationErr && validateEntityName2(notationName, { xmlVersion: this.xmlVersion });
    i = skipWhitespace(xmlData, i);
    const identifierType = xmlData.substring(i, i + 6).toUpperCase();
    if (!this.suppressValidationErr && identifierType !== "SYSTEM" && identifierType !== "PUBLIC") {
      throw new Error(`Expected SYSTEM or PUBLIC, found "${identifierType}"`);
    }
    i += identifierType.length;
    i = skipWhitespace(xmlData, i);
    let publicIdentifier = null;
    let systemIdentifier = null;
    if (identifierType === "PUBLIC") {
      [i, publicIdentifier] = this.readIdentifierVal(xmlData, i, "publicIdentifier");
      i = skipWhitespace(xmlData, i);
      if (xmlData[i] === '"' || xmlData[i] === "'") {
        [i, systemIdentifier] = this.readIdentifierVal(xmlData, i, "systemIdentifier");
      }
    } else if (identifierType === "SYSTEM") {
      [i, systemIdentifier] = this.readIdentifierVal(xmlData, i, "systemIdentifier");
      if (!this.suppressValidationErr && !systemIdentifier) {
        throw new Error("Missing mandatory system identifier for SYSTEM notation");
      }
    }
    return { notationName, publicIdentifier, systemIdentifier, index: --i };
  }
  readIdentifierVal(xmlData, i, type) {
    let identifierVal = "";
    const startChar = xmlData[i];
    if (startChar !== '"' && startChar !== "'") {
      throw new Error(`Expected quoted string, found "${startChar}"`);
    }
    i++;
    const startIndex = i;
    while (i < xmlData.length && xmlData[i] !== startChar) {
      i++;
    }
    identifierVal = xmlData.substring(startIndex, i);
    if (xmlData[i] !== startChar) {
      throw new Error(`Unterminated ${type} value`);
    }
    i++;
    return [i, identifierVal];
  }
  readElementExp(xmlData, i) {
    i = skipWhitespace(xmlData, i);
    const startIndex = i;
    while (i < xmlData.length && !/\s/.test(xmlData[i])) {
      i++;
    }
    let elementName = xmlData.substring(startIndex, i);
    if (!this.suppressValidationErr && !qName(elementName, { xmlVersion: this.xmlVersion })) {
      throw new Error(`Invalid element name: "${elementName}"`);
    }
    i = skipWhitespace(xmlData, i);
    let contentModel = "";
    if (xmlData[i] === "E" && hasSeq(xmlData, "MPTY", i)) i += 4;
    else if (xmlData[i] === "A" && hasSeq(xmlData, "NY", i)) i += 2;
    else if (xmlData[i] === "(") {
      i++;
      const startIndex2 = i;
      while (i < xmlData.length && xmlData[i] !== ")") {
        i++;
      }
      contentModel = xmlData.substring(startIndex2, i);
      if (xmlData[i] !== ")") {
        throw new Error("Unterminated content model");
      }
    } else if (!this.suppressValidationErr) {
      throw new Error(`Invalid Element Expression, found "${xmlData[i]}"`);
    }
    return {
      elementName,
      contentModel: contentModel.trim(),
      index: i
    };
  }
  readAttlistExp(xmlData, i) {
    i = skipWhitespace(xmlData, i);
    let startIndex = i;
    while (i < xmlData.length && !/\s/.test(xmlData[i])) {
      i++;
    }
    let elementName = xmlData.substring(startIndex, i);
    validateEntityName2(elementName, { xmlVersion: this.xmlVersion });
    i = skipWhitespace(xmlData, i);
    startIndex = i;
    while (i < xmlData.length && !/\s/.test(xmlData[i])) {
      i++;
    }
    let attributeName = xmlData.substring(startIndex, i);
    if (!validateEntityName2(attributeName, { xmlVersion: this.xmlVersion })) {
      throw new Error(`Invalid attribute name: "${attributeName}"`);
    }
    i = skipWhitespace(xmlData, i);
    let attributeType = "";
    if (xmlData.substring(i, i + 8).toUpperCase() === "NOTATION") {
      attributeType = "NOTATION";
      i += 8;
      i = skipWhitespace(xmlData, i);
      if (xmlData[i] !== "(") {
        throw new Error(`Expected '(', found "${xmlData[i]}"`);
      }
      i++;
      let allowedNotations = [];
      while (i < xmlData.length && xmlData[i] !== ")") {
        const startIndex2 = i;
        while (i < xmlData.length && xmlData[i] !== "|" && xmlData[i] !== ")") {
          i++;
        }
        let notation = xmlData.substring(startIndex2, i);
        notation = notation.trim();
        if (!validateEntityName2(notation, { xmlVersion: this.xmlVersion })) {
          throw new Error(`Invalid notation name: "${notation}"`);
        }
        allowedNotations.push(notation);
        if (xmlData[i] === "|") {
          i++;
          i = skipWhitespace(xmlData, i);
        }
      }
      if (xmlData[i] !== ")") {
        throw new Error("Unterminated list of notations");
      }
      i++;
      attributeType += " (" + allowedNotations.join("|") + ")";
    } else {
      const startIndex2 = i;
      while (i < xmlData.length && !/\s/.test(xmlData[i])) {
        i++;
      }
      attributeType += xmlData.substring(startIndex2, i);
      const validTypes = ["CDATA", "ID", "IDREF", "IDREFS", "ENTITY", "ENTITIES", "NMTOKEN", "NMTOKENS"];
      if (!this.suppressValidationErr && !validTypes.includes(attributeType.toUpperCase())) {
        throw new Error(`Invalid attribute type: "${attributeType}"`);
      }
    }
    i = skipWhitespace(xmlData, i);
    let defaultValue = "";
    if (xmlData.substring(i, i + 8).toUpperCase() === "#REQUIRED") {
      defaultValue = "#REQUIRED";
      i += 8;
    } else if (xmlData.substring(i, i + 7).toUpperCase() === "#IMPLIED") {
      defaultValue = "#IMPLIED";
      i += 7;
    } else {
      [i, defaultValue] = this.readIdentifierVal(xmlData, i, "ATTLIST");
    }
    return {
      elementName,
      attributeName,
      attributeType,
      defaultValue,
      index: i
    };
  }
};
var skipWhitespace = (data, index) => {
  while (index < data.length && /\s/.test(data[index])) {
    index++;
  }
  return index;
};
function hasSeq(data, seq, i) {
  for (let j = 0; j < seq.length; j++) {
    if (seq[j] !== data[i + j + 1]) return false;
  }
  return true;
}
function validateEntityName2(name, xmlVersion) {
  if (qName(name, { xmlVersion }))
    return name;
  else
    throw new Error(`Invalid entity name ${name}`);
}

// node_modules/anynum/digitTable.js
var SCRIPT_ZEROS = [
  // Basic Latin (ASCII) — included for completeness / pass-through
  48,
  // 0-9
  // Arabic scripts
  1632,
  // Arabic-Indic ٠١٢٣٤٥٦٧٨٩
  1776,
  // Extended Arabic-Indic (Urdu/Persian/Sindhi) ۰۱۲۳
  // Indic scripts
  2406,
  // Devanagari ०१२३४५६७८९
  2534,
  // Bengali ০১২৩৪৫৬৭৮৯
  2662,
  // Gurmukhi ੦੧੨੩੪੫੬੭੮੯
  2790,
  // Gujarati ૦૧૨૩૪૫૬૭૮૯
  2918,
  // Odia ୦୧୨୩୪୫୬୭୮୯
  3046,
  // Tamil ௦௧௨௩௪௫௬௭௮௯
  3174,
  // Telugu ౦౧౨౩౪౫౬౭౮౯
  3302,
  // Kannada ೦೧೨೩೪೫೬೭೮೯
  3430,
  // Malayalam ൦൧൨൩൪൫൬൭൮൯
  3558,
  // Sinhala Archaic ෦෧෨෩෪෫෬෭෮෯
  // Southeast Asian scripts
  3664,
  // Thai ๐๑๒๓๔๕๖๗๘๙
  3792,
  // Lao ໐໑໒໓໔໕໖໗໘໙
  3872,
  // Tibetan ༠༡༢༣༤༥༦༧༨༩
  4160,
  // Myanmar ၀၁၂၃၄၅၆၇၈၉
  4240,
  // Myanmar Shan ႐႑႒႓႔႕႖႗႘႙
  6112,
  // Khmer ០១២៣៤៥៦៧៨៩
  6160,
  // Mongolian ᠐᠑᠒᠓᠔᠕᠖᠗᠘᠙
  6470,
  // Limbu ᥆᥇᥈᥉᥊᥋᥌᥍᥎᥏
  6608,
  // New Tai Lue ᧐᧑᧒᧓᧔᧕᧖᧗᧘᧙
  6784,
  // Tai Tham Hora ᪀᪁᪂᪃᪄᪅᪆᪇᪈᪉
  6800,
  // Tai Tham Tham ᪐᪑᪒᪓᪔᪕᪖᪗᪘᪙
  6992,
  // Balinese ᭐᭑᭒᭓᭔᭕᭖᭗᭘᭙
  7088,
  // Sundanese ᮰᮱᮲᮳᮴᮵᮶᮷᮸᮹
  7232,
  // Lepcha ᱀᱁᱂᱃᱄᱅᱆᱇᱈᱉
  7248,
  // Ol Chiki ᱐᱑᱒᱓᱔᱕᱖᱗᱘᱙
  // Fullwidth (CJK context)
  65296,
  // Fullwidth ０１２３４５６７８９
  // Mathematical digit variants (Unicode math block)
  120782,
  // Mathematical Bold
  120792,
  // Mathematical Double-Struck
  120802,
  // Mathematical Sans-Serif
  120812,
  // Mathematical Sans-Serif Bold
  120822,
  // Mathematical Monospace
  // Other scripts
  66720,
  // Osmanya 𐒠𐒡𐒢𐒣𐒤𐒥𐒦𐒧𐒨𐒩
  68912,
  // Hanifi Rohingya 𐴰𐴱𐴲𐴳𐴴𐴵𐴶𐴷𐴸𐴹
  69734,
  // Brahmi 𑁦𑁧𑁨𑁩𑁪𑁫𑁬𑁭𑁮𑁯
  69872,
  // Sora Sompeng 𑃰𑃱𑃲𑃳𑃴𑃵𑃶𑃷𑃸𑃹
  69942,
  // Chakma 𑄶𑄷𑄸𑄹𑄺𑄻𑄼𑄽𑄾𑄿
  70096,
  // Sharada 𑇐𑇑𑇒𑇓𑇔𑇕𑇖𑇗𑇘𑇙
  70384,
  // Khudawadi 𑋰𑋱𑋲𑋳𑋴𑋵𑋶𑋷𑋸𑋹
  70736,
  // Newa 𑑐𑑑𑑒𑑓𑑔𑑕𑑖𑑗𑑘𑑙
  70864,
  // Tirhuta 𑓐𑓑𑓒𑓓𑓔𑓕𑓖𑓗𑓘𑓙
  71248,
  // Modi 𑙐𑙑𑙒𑙓𑙔𑙕𑙖𑙗𑙘𑙙
  71360,
  // Takri 𑛀𑛁𑛂𑛃𑛄𑛅𑛆𑛇𑛈𑛉
  71472,
  // Ahom 𑜰𑜱𑜲𑜳𑜴𑜵𑜶𑜷𑜸𑜹
  71904,
  // Warang Citi 𑣠𑣡𑣢𑣣𑣤𑣥𑣦𑣧𑣨𑣩
  72016,
  // Dives Akuru 𑥐𑥑𑥒𑥓𑥔𑥕𑥖𑥗𑥘𑥙
  72688,
  // Khitan Small Script 𑯰𑯱𑯲𑯳𑯴𑯵𑯶𑯷𑯸𑯹
  72784,
  // Bhaiksuki 𑱐𑱑𑱒𑱓𑱔𑱕𑱖𑱗𑱘𑱙
  73040,
  // Masaram Gondi 𑵐𑵑𑵒𑵓𑵔𑵕𑵖𑵗𑵘𑵙
  73120,
  // Gunjala Gondi 𑶠𑶡𑶢𑶣𑶤𑶥𑶦𑶧𑶨𑶩
  73552,
  // Kawi 𑽐𑽑𑽒𑽓𑽔𑽕𑽖𑽗𑽘𑽙
  92768,
  // Mro 𖩠𖩡𖩢𖩣𖩤𖩥𖩦𖩧𖩨𖩩
  92864,
  // Tangsa 𖫀𖫁𖫂𖫃𖫄𖫅𖫆𖫇𖫈𖫉
  93008,
  // Pahawh Hmong 𖭐𖭑𖭒𖭓𖭔𖭕𖭖𖭗𖭘𖭙
  123200,
  // Nyiakeng Puachue Hmong 𞅀𞅁𞅂𞅃𞅄𞅅𞅆𞅇𞅈𞅉
  123632,
  // Wancho 𞋰𞋱𞋲𞋳𞋴𞋵𞋶𞋷𞋸𞋹
  124144,
  // Nag Mundari 𞓰𞓱𞓲𞓳𞓴𞓵𞓶𞓷𞓸𞓹
  125264,
  // Adlam 𞥐𞥑𞥒𞥓𞥔𞥕𞥖𞥗𞥘𞥙
  130032
  // Segmented digit symbols 🯰🯱🯲🯳🯴🯵🯶🯷🯸🯹
];
var NOT_DIGIT = 255;
var HIGH_MAP = /* @__PURE__ */ new Map();
var LOW_MAX = 65535;
var LOW_MIN = 1632;
var TABLE_OFFSET = LOW_MIN;
var TABLE_SIZE = LOW_MAX - LOW_MIN + 1;
var TABLE = new Uint8Array(TABLE_SIZE).fill(NOT_DIGIT);
for (const zero of SCRIPT_ZEROS) {
  for (let d = 0; d < 10; d++) {
    const cp = zero + d;
    if (cp <= LOW_MAX) {
      TABLE[cp - TABLE_OFFSET] = d;
    } else {
      HIGH_MAP.set(cp, d);
    }
  }
}

// node_modules/anynum/anynum.js
var CHAR_0 = 48;
var CHAR_9 = 57;
var CHAR_MINUS = 45;
var MINUS_SET = /* @__PURE__ */ new Set([8722, 65293, 65123]);
function anynum(str) {
  if (typeof str !== "string") return str;
  const len = str.length;
  if (len === 0) return str;
  let firstHit = -1;
  for (let i = 0; i < len; i++) {
    const cc = str.charCodeAt(i);
    if (cc >= CHAR_0 && cc <= CHAR_9 || cc === CHAR_MINUS) continue;
    if (cc < TABLE_OFFSET) {
      if (MINUS_SET.has(cc)) {
        firstHit = i;
        break;
      }
      continue;
    }
    if (cc >= 55296 && cc <= 56319) {
      if (i + 1 < len) {
        const low = str.charCodeAt(i + 1);
        if (low >= 56320 && low <= 57343) {
          const cp = 65536 + (cc - 55296 << 10) + (low - 56320);
          if (HIGH_MAP.has(cp)) {
            firstHit = i;
            break;
          }
        }
      }
      continue;
    }
    if (TABLE[cc - TABLE_OFFSET] !== NOT_DIGIT || MINUS_SET.has(cc)) {
      firstHit = i;
      break;
    }
  }
  if (firstHit === -1) return str;
  const chars = [];
  if (firstHit > 0) chars.push(str.slice(0, firstHit));
  for (let i = firstHit; i < len; i++) {
    const cc = str.charCodeAt(i);
    if (cc >= CHAR_0 && cc <= CHAR_9 || cc === CHAR_MINUS) {
      chars.push(str[i]);
      continue;
    }
    if (cc < TABLE_OFFSET) {
      chars.push(MINUS_SET.has(cc) ? "-" : str[i]);
      continue;
    }
    if (cc >= 55296 && cc <= 56319) {
      if (i + 1 < len) {
        const low = str.charCodeAt(i + 1);
        if (low >= 56320 && low <= 57343) {
          const cp = 65536 + (cc - 55296 << 10) + (low - 56320);
          const d2 = HIGH_MAP.get(cp);
          if (d2 !== void 0) {
            chars.push(String.fromCharCode(d2 + 48));
            i++;
            continue;
          }
        }
      }
      chars.push(str[i]);
      continue;
    }
    if (MINUS_SET.has(cc)) {
      chars.push("-");
      continue;
    }
    const d = TABLE[cc - TABLE_OFFSET];
    chars.push(d !== NOT_DIGIT ? String.fromCharCode(d + 48) : str[i]);
  }
  return chars.join("");
}
var anynum_default = anynum;

// node_modules/strnum/strnum.js
var hexRegex = /^[-+]?0x[a-fA-F0-9]+$/;
var binRegex = /^0b[01]+$/;
var octRegex = /^0o[0-7]+$/;
var numRegex = /^([\-\+])?(0*)([0-9]*(\.[0-9]*)?)$/;
var consider = {
  hex: true,
  binary: false,
  octal: false,
  leadingZeros: true,
  decimalPoint: ".",
  eNotation: true,
  //skipLike: /regex/,
  infinity: "original",
  // "null", "infinity" (Infinity type), "string" ("Infinity" (the string literal))
  unicode: false
};
function toNumber(str, options = {}) {
  options = Object.assign({}, consider, options);
  if (!str || typeof str !== "string") return str;
  let trimmedStr = str.trim();
  if (trimmedStr.length === 0) return str;
  else if (options.skipLike !== void 0 && options.skipLike.test(trimmedStr)) return str;
  else if (trimmedStr === "0") return 0;
  if (options.unicode) {
    trimmedStr = anynum_default(trimmedStr);
    if (trimmedStr === "0") return 0;
  }
  if (options.hex && hexRegex.test(trimmedStr)) {
    return parse_int(trimmedStr, 16);
  } else if (options.binary && binRegex.test(trimmedStr)) {
    return parse_int(trimmedStr, 2);
  } else if (options.octal && octRegex.test(trimmedStr)) {
    return parse_int(trimmedStr, 8);
  } else if (!isFinite(trimmedStr)) {
    const num = Number(trimmedStr);
    if (Number.isNaN(num)) return str;
    return handleInfinity(str, num, options);
  } else if (trimmedStr.includes("e") || trimmedStr.includes("E")) {
    return resolveEnotation(str, trimmedStr, options);
  } else {
    const match = numRegex.exec(trimmedStr);
    if (match) {
      const sign = match[1] || "";
      const leadingZeros = match[2];
      let numTrimmedByZeros = trimZeros(match[3]);
      const decimalAdjacentToLeadingZeros = sign ? (
        // 0., -00., 000.
        trimmedStr[leadingZeros.length + 1] === "."
      ) : trimmedStr[leadingZeros.length] === ".";
      if (!options.leadingZeros && (leadingZeros.length > 1 || leadingZeros.length === 1 && !decimalAdjacentToLeadingZeros)) {
        return str;
      } else {
        const num = Number(trimmedStr);
        const parsedStr = String(num);
        if (num === 0) return num;
        if (parsedStr.search(/[eE]/) !== -1) {
          if (options.eNotation) return num;
          else return str;
        } else if (trimmedStr.indexOf(".") !== -1) {
          if (parsedStr === "0") return num;
          else if (parsedStr === numTrimmedByZeros) return num;
          else if (parsedStr === `${sign}${numTrimmedByZeros}`) return num;
          else return str;
        }
        let n = leadingZeros ? numTrimmedByZeros : trimmedStr;
        if (leadingZeros) {
          return n === parsedStr || sign + n === parsedStr ? num : str;
        } else {
          return n === parsedStr || n === sign + parsedStr ? num : str;
        }
      }
    } else {
      return str;
    }
  }
}
var eNotationRegx = /^([-+])?(0*)(\d*(\.\d*)?[eE][-\+]?\d+)$/;
function resolveEnotation(str, trimmedStr, options) {
  if (!options.eNotation) return str;
  const notation = trimmedStr.match(eNotationRegx);
  if (notation) {
    let sign = notation[1] || "";
    const eChar = notation[3].indexOf("e") === -1 ? "E" : "e";
    const leadingZeros = notation[2];
    const eAdjacentToLeadingZeros = sign ? (
      // 0E.
      trimmedStr[leadingZeros.length + 1] === eChar
    ) : trimmedStr[leadingZeros.length] === eChar;
    if (leadingZeros.length > 1 && eAdjacentToLeadingZeros) return str;
    else if (leadingZeros.length === 1 && (notation[3].startsWith(`.${eChar}`) || notation[3][0] === eChar)) {
      return Number(trimmedStr);
    } else if (leadingZeros.length > 0) {
      if (options.leadingZeros && !eAdjacentToLeadingZeros) {
        return Number(trimmedStr);
      } else return str;
    } else {
      return Number(trimmedStr);
    }
  } else {
    return str;
  }
}
function trimZeros(numStr) {
  if (numStr && numStr.indexOf(".") !== -1) {
    let end = numStr.length;
    while (end > 0 && numStr.charCodeAt(end - 1) === 48) end--;
    numStr = numStr.slice(0, end);
    if (numStr === ".") numStr = "0";
    else if (numStr[0] === ".") numStr = "0" + numStr;
    else if (numStr[numStr.length - 1] === ".") numStr = numStr.substring(0, numStr.length - 1);
    return numStr;
  }
  return numStr;
}
function parse_int(numStr, base) {
  const str = numStr.trim();
  if (base === 2 || base === 8) numStr = str.substring(2);
  if (parseInt) return parseInt(numStr, base);
  else if (Number.parseInt) return Number.parseInt(numStr, base);
  else if (window && window.parseInt) return window.parseInt(numStr, base);
  else throw new Error("parseInt, Number.parseInt, window.parseInt are not supported");
}
function handleInfinity(str, num, options) {
  const isPositive = num === Infinity;
  switch (options.infinity.toLowerCase()) {
    case "null":
      return null;
    case "infinity":
      return num;
    // Return Infinity or -Infinity
    case "string":
      return isPositive ? "Infinity" : "-Infinity";
    case "original":
    default:
      return str;
  }
}

// node_modules/fast-xml-parser/src/ignoreAttributes.js
function getIgnoreAttributesFn(ignoreAttributes) {
  if (typeof ignoreAttributes === "function") {
    return ignoreAttributes;
  }
  if (Array.isArray(ignoreAttributes)) {
    return (attrName) => {
      for (const pattern of ignoreAttributes) {
        if (typeof pattern === "string" && attrName === pattern) {
          return true;
        }
        if (pattern instanceof RegExp && pattern.test(attrName)) {
          return true;
        }
      }
    };
  }
  return () => false;
}

// node_modules/path-expression-matcher/src/Expression.js
var Expression = class {
  /**
   * Create a new Expression
   * @param {string} pattern - Pattern string (e.g., "root.users.user", "..user[id]")
   * @param {Object} options - Configuration options
   * @param {string} options.separator - Path separator (default: '.')
   */
  constructor(pattern, options = {}, data) {
    this.pattern = pattern;
    this.separator = options.separator || ".";
    this.segments = this._parse(pattern);
    this.data = data;
    this._hasDeepWildcard = this.segments.some((seg) => seg.type === "deep-wildcard");
    this._hasAttributeCondition = this.segments.some((seg) => seg.attrName !== void 0);
    this._hasPositionSelector = this.segments.some((seg) => seg.position !== void 0);
  }
  /**
   * Parse pattern string into segments
   * @private
   * @param {string} pattern - Pattern to parse
   * @returns {Array} Array of segment objects
   */
  _parse(pattern) {
    const segments = [];
    let i = 0;
    let currentPart = "";
    while (i < pattern.length) {
      if (pattern[i] === this.separator) {
        if (i + 1 < pattern.length && pattern[i + 1] === this.separator) {
          if (currentPart.trim()) {
            segments.push(this._parseSegment(currentPart.trim()));
            currentPart = "";
          }
          segments.push({ type: "deep-wildcard" });
          i += 2;
        } else {
          if (currentPart.trim()) {
            segments.push(this._parseSegment(currentPart.trim()));
          }
          currentPart = "";
          i++;
        }
      } else {
        currentPart += pattern[i];
        i++;
      }
    }
    if (currentPart.trim()) {
      segments.push(this._parseSegment(currentPart.trim()));
    }
    return segments;
  }
  /**
   * Parse a single segment
   * @private
   * @param {string} part - Segment string (e.g., "user", "ns::user", "user[id]", "ns::user:first")
   * @returns {Object} Segment object
   */
  _parseSegment(part) {
    const segment = { type: "tag" };
    let bracketContent = null;
    let withoutBrackets = part;
    const bracketMatch = part.match(/^([^\[]+)(\[[^\]]*\])(.*)$/);
    if (bracketMatch) {
      withoutBrackets = bracketMatch[1] + bracketMatch[3];
      if (bracketMatch[2]) {
        const content = bracketMatch[2].slice(1, -1);
        if (content) {
          bracketContent = content;
        }
      }
    }
    let namespace = void 0;
    let tagAndPosition = withoutBrackets;
    if (withoutBrackets.includes("::")) {
      const nsIndex = withoutBrackets.indexOf("::");
      namespace = withoutBrackets.substring(0, nsIndex).trim();
      tagAndPosition = withoutBrackets.substring(nsIndex + 2).trim();
      if (!namespace) {
        throw new Error(`Invalid namespace in pattern: ${part}`);
      }
    }
    let tag = void 0;
    let positionMatch = null;
    if (tagAndPosition.includes(":")) {
      const colonIndex = tagAndPosition.lastIndexOf(":");
      const tagPart = tagAndPosition.substring(0, colonIndex).trim();
      const posPart = tagAndPosition.substring(colonIndex + 1).trim();
      const isPositionKeyword = ["first", "last", "odd", "even"].includes(posPart) || /^nth\(\d+\)$/.test(posPart);
      if (isPositionKeyword) {
        tag = tagPart;
        positionMatch = posPart;
      } else {
        tag = tagAndPosition;
      }
    } else {
      tag = tagAndPosition;
    }
    if (!tag) {
      throw new Error(`Invalid segment pattern: ${part}`);
    }
    segment.tag = tag;
    if (namespace) {
      segment.namespace = namespace;
    }
    if (bracketContent) {
      if (bracketContent.includes("=")) {
        const eqIndex = bracketContent.indexOf("=");
        segment.attrName = bracketContent.substring(0, eqIndex).trim();
        segment.attrValue = bracketContent.substring(eqIndex + 1).trim();
      } else {
        segment.attrName = bracketContent.trim();
      }
    }
    if (positionMatch) {
      const nthMatch = positionMatch.match(/^nth\((\d+)\)$/);
      if (nthMatch) {
        segment.position = "nth";
        segment.positionValue = parseInt(nthMatch[1], 10);
      } else {
        segment.position = positionMatch;
      }
    }
    return segment;
  }
  /**
   * Get the number of segments
   * @returns {number}
   */
  get length() {
    return this.segments.length;
  }
  /**
   * Check if expression contains deep wildcard
   * @returns {boolean}
   */
  hasDeepWildcard() {
    return this._hasDeepWildcard;
  }
  /**
   * Check if expression has attribute conditions
   * @returns {boolean}
   */
  hasAttributeCondition() {
    return this._hasAttributeCondition;
  }
  /**
   * Check if expression has position selectors
   * @returns {boolean}
   */
  hasPositionSelector() {
    return this._hasPositionSelector;
  }
  /**
   * Get string representation
   * @returns {string}
   */
  toString() {
    return this.pattern;
  }
};

// node_modules/path-expression-matcher/src/ExpressionSet.js
var ExpressionSet = class {
  constructor() {
    this._byDepthAndTag = /* @__PURE__ */ new Map();
    this._wildcardByDepth = /* @__PURE__ */ new Map();
    this._deepWildcards = [];
    this._deepByTerminalTag = /* @__PURE__ */ new Map();
    this._patterns = /* @__PURE__ */ new Set();
    this._sealed = false;
  }
  /**
   * Add an Expression to the set.
   * Duplicate patterns (same pattern string) are silently ignored.
   *
   * @param {import('./Expression.js').default} expression - A pre-constructed Expression instance
   * @returns {this} for chaining
   * @throws {TypeError} if called after seal()
   *
   * @example
   * set.add(new Expression('root.users.user'));
   * set.add(new Expression('..script'));
   */
  add(expression) {
    if (this._sealed) {
      throw new TypeError(
        "ExpressionSet is sealed. Create a new ExpressionSet to add more expressions."
      );
    }
    if (this._patterns.has(expression.pattern)) return this;
    this._patterns.add(expression.pattern);
    if (expression.hasDeepWildcard()) {
      const lastSeg2 = expression.segments[expression.segments.length - 1];
      if (lastSeg2 && lastSeg2.type !== "deep-wildcard" && lastSeg2.tag !== "*") {
        const tag2 = lastSeg2.tag;
        if (!this._deepByTerminalTag.has(tag2)) this._deepByTerminalTag.set(tag2, []);
        this._deepByTerminalTag.get(tag2).push(expression);
      } else {
        this._deepWildcards.push(expression);
      }
      return this;
    }
    const depth = expression.length;
    const lastSeg = expression.segments[expression.segments.length - 1];
    const tag = lastSeg?.tag;
    if (!tag || tag === "*") {
      if (!this._wildcardByDepth.has(depth)) this._wildcardByDepth.set(depth, []);
      this._wildcardByDepth.get(depth).push(expression);
    } else {
      const key = `${depth}:${tag}`;
      if (!this._byDepthAndTag.has(key)) this._byDepthAndTag.set(key, []);
      this._byDepthAndTag.get(key).push(expression);
    }
    return this;
  }
  /**
   * Add multiple expressions at once.
   *
   * @param {import('./Expression.js').default[]} expressions - Array of Expression instances
   * @returns {this} for chaining
   *
   * @example
   * set.addAll([
   *   new Expression('root.users.user'),
   *   new Expression('root.config.setting'),
   * ]);
   */
  addAll(expressions) {
    for (const expr of expressions) this.add(expr);
    return this;
  }
  /**
   * Check whether a pattern string is already present in the set.
   *
   * @param {import('./Expression.js').default} expression
   * @returns {boolean}
   */
  has(expression) {
    return this._patterns.has(expression.pattern);
  }
  /**
   * Number of expressions in the set.
   * @type {number}
   */
  get size() {
    return this._patterns.size;
  }
  /**
   * Seal the set against further modifications.
   * Useful to prevent accidental mutations after config is built.
   * Calling add() or addAll() on a sealed set throws a TypeError.
   *
   * @returns {this}
   */
  seal() {
    this._sealed = true;
    return this;
  }
  /**
   * Whether the set has been sealed.
   * @type {boolean}
   */
  get isSealed() {
    return this._sealed;
  }
  /**
   * Test whether the matcher's current path matches any expression in the set.
   *
   * Evaluation order (cheapest → most expensive):
   *  1. Exact depth + tag bucket  — O(1) lookup, typically 0–2 expressions
   *  2. Depth-only wildcard bucket — O(1) lookup, rare
   *  3. Deep-wildcard list         — always checked, but usually small
   *
   * @param {import('./Matcher.js').default} matcher - Matcher instance (or readOnly view)
   * @returns {boolean} true if any expression matches the current path
   *
   * @example
   * if (stopNodes.matchesAny(matcher)) {
   *   // handle stop node
   * }
   */
  matchesAny(matcher) {
    return this.findMatch(matcher) !== null;
  }
  /**
  * Find and return the first Expression that matches the matcher's current path.
  *
  * Uses the same evaluation order as matchesAny (cheapest → most expensive):
  *  1. Exact depth + tag bucket
  *  2. Depth-only wildcard bucket
  *  3. Deep-wildcard list
  *
  * @param {import('./Matcher.js').default} matcher - Matcher instance (or readOnly view)
  * @returns {import('./Expression.js').default | null} the first matching Expression, or null
  *
  * @example
  * const expr = stopNodes.findMatch(matcher);
  * if (expr) {
  *   // access expr.config, expr.pattern, etc.
  * }
  */
  findMatch(matcher) {
    const depth = matcher.getDepth();
    const tag = matcher.getCurrentTag();
    const exactKey = `${depth}:${tag}`;
    const exactBucket = this._byDepthAndTag.get(exactKey);
    if (exactBucket) {
      for (let i = 0; i < exactBucket.length; i++) {
        if (matcher.matches(exactBucket[i])) return exactBucket[i];
      }
    }
    const wildcardBucket = this._wildcardByDepth.get(depth);
    if (wildcardBucket) {
      for (let i = 0; i < wildcardBucket.length; i++) {
        if (matcher.matches(wildcardBucket[i])) return wildcardBucket[i];
      }
    }
    const deepBucket = this._deepByTerminalTag.get(tag);
    if (deepBucket) {
      for (let i = 0; i < deepBucket.length; i++) {
        if (matcher.matches(deepBucket[i])) return deepBucket[i];
      }
    }
    for (let i = 0; i < this._deepWildcards.length; i++) {
      if (matcher.matches(this._deepWildcards[i])) return this._deepWildcards[i];
    }
    return null;
  }
};

// node_modules/path-expression-matcher/src/Matcher.js
var MatcherView = class {
  /**
   * @param {Matcher} matcher - The parent Matcher instance to read from.
   */
  constructor(matcher) {
    this._matcher = matcher;
  }
  /**
   * Get the path separator used by the parent matcher.
   * @returns {string}
   */
  get separator() {
    return this._matcher.separator;
  }
  /**
   * Get current tag name.
   * @returns {string|undefined}
   */
  getCurrentTag() {
    const path = this._matcher.path;
    return path.length > 0 ? path[path.length - 1].tag : void 0;
  }
  /**
   * Get current namespace.
   * @returns {string|undefined}
   */
  getCurrentNamespace() {
    const path = this._matcher.path;
    return path.length > 0 ? path[path.length - 1].namespace : void 0;
  }
  /**
   * Get current node's attribute value.
   * @param {string} attrName
   * @returns {*}
   */
  getAttrValue(attrName) {
    const path = this._matcher.path;
    if (path.length === 0) return void 0;
    return path[path.length - 1].values?.[attrName];
  }
  /**
   * Check if current node has an attribute.
   * @param {string} attrName
   * @returns {boolean}
   */
  hasAttr(attrName) {
    const path = this._matcher.path;
    if (path.length === 0) return false;
    const current = path[path.length - 1];
    return current.values !== void 0 && attrName in current.values;
  }
  /**
   * Get the value of a "kept" attribute from the nearest ancestor (or
   * current node) that declared it via `push(tag, attrs, ns, { keep: [...] })`.
   * @param {string} attrName
   * @returns {*}
   */
  getAnyParentAttr(attrName) {
    return this._matcher.getAnyParentAttr(attrName);
  }
  /**
   * Check whether any ancestor (or the current node) kept the given
   * attribute via `push(tag, attrs, ns, { keep: [...] })`.
   * @param {string} attrName
   * @returns {boolean}
   */
  hasAnyParentAttr(attrName) {
    return this._matcher.hasAnyParentAttr(attrName);
  }
  /**
   * Get current node's sibling position (child index in parent).
   * @returns {number}
   */
  getPosition() {
    const path = this._matcher.path;
    if (path.length === 0) return -1;
    return path[path.length - 1].position ?? 0;
  }
  /**
   * Get current node's repeat counter (occurrence count of this tag name).
   * @returns {number}
   */
  getCounter() {
    const path = this._matcher.path;
    if (path.length === 0) return -1;
    return path[path.length - 1].counter ?? 0;
  }
  /**
   * Get current node's sibling index (alias for getPosition).
   * @returns {number}
   * @deprecated Use getPosition() or getCounter() instead
   */
  getIndex() {
    return this.getPosition();
  }
  /**
   * Get current path depth.
   * @returns {number}
   */
  getDepth() {
    return this._matcher.path.length;
  }
  /**
   * Get path as string.
   * @param {string} [separator] - Optional separator (uses default if not provided)
   * @param {boolean} [includeNamespace=true]
   * @returns {string}
   */
  toString(separator, includeNamespace = true) {
    return this._matcher.toString(separator, includeNamespace);
  }
  /**
   * Get path as array of tag names.
   * @returns {string[]}
   */
  toArray() {
    return this._matcher.path.map((n) => n.tag);
  }
  /**
   * Match current path against an Expression.
   * @param {Expression} expression
   * @returns {boolean}
   */
  matches(expression) {
    return this._matcher.matches(expression);
  }
  /**
   * Match any expression in the given set against the current path.
   * @param {ExpressionSet} exprSet
   * @returns {boolean}
   */
  matchesAny(exprSet) {
    return exprSet.matchesAny(this._matcher);
  }
};
var Matcher = class {
  /**
   * Create a new Matcher.
   * @param {Object} [options={}]
   * @param {string} [options.separator='.'] - Default path separator
   */
  constructor(options = {}) {
    this.separator = options.separator || ".";
    this.path = [];
    this.siblingStacks = [];
    this._pathStringCache = null;
    this._view = new MatcherView(this);
    this._keptAttrs = [];
  }
  /**
   * Push a new tag onto the path.
   * @param {string} tagName
   * @param {Object|null} [attrValues=null]
   * @param {string|null} [namespace=null]
   * @param {Object|null} [options=null]
   * @param {string[]} [options.keep] - Names of attributes (from attrValues)
   */
  push(tagName, attrValues = null, namespace = null, options = null) {
    this._pathStringCache = null;
    if (this.path.length > 0) {
      this.path[this.path.length - 1].values = void 0;
    }
    const currentLevel = this.path.length;
    let level = this.siblingStacks[currentLevel];
    if (!level) {
      level = { counts: /* @__PURE__ */ new Map(), total: 0 };
      this.siblingStacks[currentLevel] = level;
    }
    const siblingKey = namespace ? `${namespace}:${tagName}` : tagName;
    const counter = level.counts.get(siblingKey) || 0;
    const position = level.total;
    level.counts.set(siblingKey, counter + 1);
    level.total++;
    const node = {
      tag: tagName,
      position,
      counter
    };
    if (namespace !== null && namespace !== void 0) {
      node.namespace = namespace;
    }
    if (attrValues !== null && attrValues !== void 0) {
      node.values = attrValues;
    }
    this.path.push(node);
    const depth = this.path.length;
    const keep = options !== null ? options.keep : null;
    if (keep !== null && keep !== void 0 && keep.length > 0 && attrValues) {
      for (let i = 0; i < keep.length; i++) {
        const name = keep[i];
        if (attrValues[name] !== void 0) {
          this._keptAttrs.push({ depth, name, value: attrValues[name] });
        }
      }
    }
  }
  /**
   * Pop the last tag from the path.
   * @returns {Object|undefined} The popped node
   */
  pop() {
    if (this.path.length === 0) return void 0;
    this._pathStringCache = null;
    const node = this.path.pop();
    if (this.siblingStacks.length > this.path.length + 1) {
      this.siblingStacks.length = this.path.length + 1;
    }
    const poppedDepth = this.path.length + 1;
    while (this._keptAttrs.length > 0 && this._keptAttrs[this._keptAttrs.length - 1].depth >= poppedDepth) {
      this._keptAttrs.pop();
    }
    return node;
  }
  /**
   * Update current node's attribute values.
   * Useful when attributes are parsed after push.
   * @param {Object} attrValues
   */
  updateCurrent(attrValues) {
    if (this.path.length > 0) {
      const current = this.path[this.path.length - 1];
      if (attrValues !== null && attrValues !== void 0) {
        current.values = attrValues;
      }
    }
  }
  /**
   * Get current tag name.
   * @returns {string|undefined}
   */
  getCurrentTag() {
    return this.path.length > 0 ? this.path[this.path.length - 1].tag : void 0;
  }
  /**
   * Get current namespace.
   * @returns {string|undefined}
   */
  getCurrentNamespace() {
    return this.path.length > 0 ? this.path[this.path.length - 1].namespace : void 0;
  }
  /**
   * Get current node's attribute value.
   * @param {string} attrName
   * @returns {*}
   */
  getAttrValue(attrName) {
    if (this.path.length === 0) return void 0;
    return this.path[this.path.length - 1].values?.[attrName];
  }
  /**
   * Check if current node has an attribute.
   * @param {string} attrName
   * @returns {boolean}
   */
  hasAttr(attrName) {
    if (this.path.length === 0) return false;
    const current = this.path[this.path.length - 1];
    return current.values !== void 0 && attrName in current.values;
  }
  /**
   * Get the value of a "kept" attribute from the nearest ancestor (or
   * current node) that declared it via `push(tag, attrs, ns, { keep: [...] })`.
   * Unlike getAttrValue(), this works regardless of how deep the path has
   * gone since the attribute was pushed — but only for attribute names that
   * were explicitly marked with `keep` at push time. Cost is proportional to
   * the number of currently-kept attributes (typically 0-3), not path depth.
   * @param {string} attrName
   * @returns {*} the value, or undefined if no ancestor kept this attribute
   */
  getAnyParentAttr(attrName) {
    const kept = this._keptAttrs;
    for (let i = kept.length - 1; i >= 0; i--) {
      if (kept[i].name === attrName) return kept[i].value;
    }
    return void 0;
  }
  /**
   * Check whether any ancestor (or the current node) kept the given
   * attribute via `push(tag, attrs, ns, { keep: [...] })`.
   * @param {string} attrName
   * @returns {boolean}
   */
  hasAnyParentAttr(attrName) {
    const kept = this._keptAttrs;
    for (let i = kept.length - 1; i >= 0; i--) {
      if (kept[i].name === attrName) return true;
    }
    return false;
  }
  /**
   * Get current node's sibling position (child index in parent).
   * @returns {number}
   */
  getPosition() {
    if (this.path.length === 0) return -1;
    return this.path[this.path.length - 1].position ?? 0;
  }
  /**
   * Get current node's repeat counter (occurrence count of this tag name).
   * @returns {number}
   */
  getCounter() {
    if (this.path.length === 0) return -1;
    return this.path[this.path.length - 1].counter ?? 0;
  }
  /**
   * Get current node's sibling index (alias for getPosition).
   * @returns {number}
   * @deprecated Use getPosition() or getCounter() instead
   */
  getIndex() {
    return this.getPosition();
  }
  /**
   * Get current path depth.
   * @returns {number}
   */
  getDepth() {
    return this.path.length;
  }
  /**
   * Get path as string.
   * @param {string} [separator] - Optional separator (uses default if not provided)
   * @param {boolean} [includeNamespace=true]
   * @returns {string}
   */
  toString(separator, includeNamespace = true) {
    const sep2 = separator || this.separator;
    const isDefault = sep2 === this.separator && includeNamespace === true;
    if (isDefault) {
      if (this._pathStringCache !== null) {
        return this._pathStringCache;
      }
      const result = this.path.map(
        (n) => n.namespace ? `${n.namespace}:${n.tag}` : n.tag
      ).join(sep2);
      this._pathStringCache = result;
      return result;
    }
    return this.path.map(
      (n) => includeNamespace && n.namespace ? `${n.namespace}:${n.tag}` : n.tag
    ).join(sep2);
  }
  /**
   * Get path as array of tag names.
   * @returns {string[]}
   */
  toArray() {
    return this.path.map((n) => n.tag);
  }
  /**
   * Reset the path to empty.
   */
  reset() {
    this._pathStringCache = null;
    this.path = [];
    this.siblingStacks = [];
    this._keptAttrs = [];
  }
  /**
   * Match current path against an Expression.
   * @param {Expression} expression
   * @returns {boolean}
   */
  matches(expression) {
    const segments = expression.segments;
    if (segments.length === 0) {
      return false;
    }
    if (expression.hasDeepWildcard()) {
      return this._matchWithDeepWildcard(segments);
    }
    return this._matchSimple(segments);
  }
  /**
   * @private
   */
  _matchSimple(segments) {
    if (this.path.length !== segments.length) {
      return false;
    }
    for (let i = 0; i < segments.length; i++) {
      if (!this._matchSegment(segments[i], this.path[i], i === this.path.length - 1)) {
        return false;
      }
    }
    return true;
  }
  /**
   * @private
   */
  _matchWithDeepWildcard(segments) {
    let pathIdx = this.path.length - 1;
    let segIdx = segments.length - 1;
    while (segIdx >= 0 && pathIdx >= 0) {
      const segment = segments[segIdx];
      if (segment.type === "deep-wildcard") {
        segIdx--;
        if (segIdx < 0) {
          return true;
        }
        const nextSeg = segments[segIdx];
        let found = false;
        for (let i = pathIdx; i >= 0; i--) {
          if (this._matchSegment(nextSeg, this.path[i], i === this.path.length - 1)) {
            pathIdx = i - 1;
            segIdx--;
            found = true;
            break;
          }
        }
        if (!found) {
          return false;
        }
      } else {
        if (!this._matchSegment(segment, this.path[pathIdx], pathIdx === this.path.length - 1)) {
          return false;
        }
        pathIdx--;
        segIdx--;
      }
    }
    return segIdx < 0;
  }
  /**
   * @private
   */
  _matchSegment(segment, node, isCurrentNode) {
    if (segment.tag !== "*" && segment.tag !== node.tag) {
      return false;
    }
    if (segment.namespace !== void 0) {
      if (segment.namespace !== "*" && segment.namespace !== node.namespace) {
        return false;
      }
    }
    if (segment.attrName !== void 0) {
      if (!isCurrentNode) {
        return false;
      }
      if (!node.values || !(segment.attrName in node.values)) {
        return false;
      }
      if (segment.attrValue !== void 0) {
        if (String(node.values[segment.attrName]) !== String(segment.attrValue)) {
          return false;
        }
      }
    }
    if (segment.position !== void 0) {
      if (!isCurrentNode) {
        return false;
      }
      const counter = node.counter ?? 0;
      if (segment.position === "first" && counter !== 0) {
        return false;
      } else if (segment.position === "odd" && counter % 2 !== 1) {
        return false;
      } else if (segment.position === "even" && counter % 2 !== 0) {
        return false;
      } else if (segment.position === "nth" && counter !== segment.positionValue) {
        return false;
      }
    }
    return true;
  }
  /**
   * Match any expression in the given set against the current path.
   * @param {ExpressionSet} exprSet
   * @returns {boolean}
   */
  matchesAny(exprSet) {
    return exprSet.matchesAny(this);
  }
  /**
   * Create a snapshot of current state.
   * @returns {Object}
   */
  snapshot() {
    return {
      path: this.path.map((node) => ({ ...node })),
      siblingStacks: this.siblingStacks.map((level) => level ? { counts: new Map(level.counts), total: level.total } : level),
      keptAttrs: this._keptAttrs.map((entry) => ({ ...entry }))
    };
  }
  /**
   * Restore state from snapshot.
   * @param {Object} snapshot
   */
  restore(snapshot) {
    this._pathStringCache = null;
    this.path = snapshot.path.map((node) => ({ ...node }));
    this.siblingStacks = snapshot.siblingStacks.map((level) => level ? { counts: new Map(level.counts), total: level.total } : level);
    this._keptAttrs = (snapshot.keptAttrs || []).map((entry) => ({ ...entry }));
  }
  /**
   * Return the read-only {@link MatcherView} for this matcher.
   *
   * The same instance is returned on every call — no allocation occurs.
   * It always reflects the current parser state and is safe to pass to
   * user callbacks without risk of accidental mutation.
   *
   * @returns {MatcherView}
   *
   * @example
   * const view = matcher.readOnly();
   * // pass view to callbacks — it stays in sync automatically
   * view.matches(expr);       // ✓
   * view.getCurrentTag();     // ✓
   * // view.push(...)         // ✗ method does not exist — caught by TypeScript
   */
  readOnly() {
    return this._view;
  }
};

// node_modules/is-unsafe/src/contexts/html.js
var HTML_PATTERNS = [
  {
    id: "html-script-open",
    description: "<script opening tag",
    pattern: /<script[\s>/]/i
  },
  {
    id: "html-script-close",
    description: "</script closing tag",
    pattern: /<\/script[\s>]/i
  },
  {
    id: "html-javascript-protocol",
    description: "javascript: URI scheme (with optional whitespace/encoding)",
    // Handles j&#x61;vascript:, j\u0061vascript:, and whitespace variants
    pattern: /j[\t\n\r ]*a[\t\n\r ]*v[\t\n\r ]*a[\t\n\r ]*s[\t\n\r ]*c[\t\n\r ]*r[\t\n\r ]*i[\t\n\r ]*p[\t\n\r ]*t[\t\n\r ]*:/i
  },
  {
    id: "html-vbscript-protocol",
    description: "vbscript: URI scheme",
    pattern: /vbscript[\t\n\r ]*:/i
  },
  {
    id: "html-data-html",
    description: "data:text/html URI \u2014 can execute scripts in browsers",
    pattern: /data[\t\n\r ]*:[\t\n\r ]*text\/html/i
  },
  {
    id: "html-data-xhtml",
    description: "data:application/xhtml+xml URI",
    pattern: /data[\t\n\r ]*:[\t\n\r ]*application\/xhtml/i
  },
  {
    id: "html-data-svg",
    description: "data:image/svg+xml URI \u2014 can execute scripts",
    pattern: /data[\t\n\r ]*:[\t\n\r ]*image\/svg\+xml/i
  },
  {
    id: "html-inline-event-handler",
    description: "Inline event handler attributes: onclick=, onerror=, onload=, etc.",
    // Attribute position only: start of input, whitespace, `/`, a closing quote, or an entity for one.
    // `\b` alone also matches after `?`/`&` in URLs.
    pattern: /(?:^|[\s"'/<]|&(?:quot|apos|sol);?)on\w{1,30}\s*=/i
  },
  {
    id: "html-entity-obfuscated-script",
    description: "HTML-entity-encoded <script (e.g. &#x3C;script or &lt;script)",
    // Entities include optional trailing semicolon: &#x3C; or &#x3C (both valid in HTML5)
    pattern: /(?:&#x0*3[Cc];?|&#0*60;?|&lt;)\s*script/i
  },
  {
    id: "html-entity-obfuscated-javascript",
    description: 'HTML-entity-encoded javascript: (partial \u2014 catches common &#106; or &#x6a; for "j")',
    pattern: /(?:&#x0*6[Aa];?|&#0*106;?)\s*(?:&#x0*61;?|a)[\s\S]{0,80}script\s*:/i
  },
  {
    id: "html-style-expression",
    description: "CSS expression() \u2014 IE-era code execution in style attributes",
    pattern: /style[\s\S]{0,20}expression\s*\(/i
  },
  {
    id: "html-object-embed",
    description: "<object or <embed tags that can load active content",
    pattern: /<(?:object|embed)[\s>/]/i
  },
  {
    id: "html-base-tag",
    description: "<base href= \u2014 can hijack all relative URLs on a page",
    pattern: /<base[\s>]/i
  },
  {
    id: "html-meta-refresh",
    description: '<meta http-equiv="refresh" \u2014 can redirect users',
    pattern: /<meta[\s\S]{0,40}http-equiv[\s\S]{0,20}refresh/i
  },
  {
    id: "html-srcdoc",
    description: "srcdoc= attribute on iframes \u2014 embeds HTML that can run scripts",
    pattern: /srcdoc\s*=/i
  },
  {
    id: "html-iframe",
    description: "<iframe tag",
    pattern: /<iframe[\s>/]/i
  },
  {
    id: "html-form",
    description: "<form tag \u2014 can be used for phishing / credential harvesting injection",
    pattern: /<form[\s>/]/i
  }
];
var html_default = HTML_PATTERNS;

// node_modules/is-unsafe/src/contexts/xml.js
var XML_PATTERNS = [
  {
    id: "xml-cdata-injection",
    description: "CDATA section injection: <![CDATA[ breaks out of text node context",
    pattern: /<!\[CDATA\[/i
  },
  {
    id: "xml-cdata-close",
    description: "CDATA close sequence: ]]> can terminate an enclosing CDATA section",
    pattern: /\]\]>/
  },
  {
    id: "xml-processing-instruction",
    description: "XML processing instruction: <?xml-stylesheet or <?php etc.",
    pattern: /<\?(?:xml[\- ]|php|asp)/i
  },
  {
    id: "xml-doctype-injection",
    description: "DOCTYPE declaration embedded in content \u2014 can define entities",
    // Match <!DOCTYPE followed by end-of-string, whitespace, or [ (internal subset)
    pattern: /<!DOCTYPE(?:[\s[]|$)/i
  },
  {
    id: "xml-entity-system",
    description: "SYSTEM keyword \u2014 used in external entity declarations (XXE)",
    pattern: /\bSYSTEM\s+["']/i
  },
  {
    id: "xml-entity-public",
    description: "PUBLIC keyword \u2014 used in external entity declarations (XXE)",
    pattern: /\bPUBLIC\s+["']/i
  },
  {
    id: "xml-entity-declaration",
    description: "<!ENTITY declaration \u2014 defines entities, potential XXE or entity expansion",
    pattern: /<!ENTITY[\s%]/i
  },
  {
    id: "xml-billion-laughs",
    description: "Entity reference chaining / billion laughs: repeated &eX; style references",
    // Heuristic: 3+ consecutive entity refs suggests expansion attack
    pattern: /(?:&\w{1,20};){3,}/
  },
  {
    id: "xml-namespace-confusion",
    description: "xmlns: attribute injection \u2014 can redefine namespaces to confuse parsers",
    // pattern: /\bxmlns\s*(?::\w{1,40})?\s*=/i,
    pattern: /\bxmlns(?::\w{1,40})?\s*=/i
  },
  {
    id: "xml-comment-injection",
    description: "<!-- comment injection \u2014 can hide content from some parsers",
    pattern: /<!--/
  },
  {
    id: "xml-comment-close",
    description: "--> closes an enclosing XML comment",
    pattern: /-->/
  },
  {
    id: "xml-pi-close",
    description: "?> closes an enclosing processing instruction",
    pattern: /\?>/
  }
];
var xml_default = XML_PATTERNS;

// node_modules/is-unsafe/src/contexts/svg.js
var SVG_PATTERNS = [
  {
    id: "svg-script-element",
    description: "<script element inside SVG executes JavaScript",
    pattern: /<script[\s>/]/i
  },
  {
    id: "svg-xlink-href-javascript",
    description: "xlink:href with javascript: \u2014 classic SVG XSS via <a> or <use>",
    pattern: /xlink\s*:\s*href\s*=\s*["']?\s*javascript\s*:/i
  },
  {
    id: "svg-href-javascript",
    description: "href= with javascript: in SVG context (<a>, <animate>, etc.)",
    pattern: /href\s*=\s*["']?\s*javascript\s*:/i
  },
  {
    id: "svg-foreignobject",
    description: "<foreignObject embeds HTML inside SVG \u2014 can execute scripts",
    pattern: /<foreignObject[\s>/]/i
  },
  {
    id: "svg-use-external",
    description: "<use xlink:href or href pointing to external resource (non-fragment URL)",
    // Match <use with href= where the value starts with a non-# character (external URL)
    // [\"'][^#] catches quoted values not starting with #; [^\"'#\s>] catches unquoted
    pattern: /<use[\s\S]{0,60}(?:xlink\s*:\s*)?href\s*=\s*(?:["'][^#]|[^"'#\s>])/i
  },
  {
    id: "svg-animate-href",
    description: '<animate attributeName="href" \u2014 can dynamically change href to javascript:',
    pattern: /<animate[\s\S]{0,80}attributeName\s*=\s*["'][\s]*href["']/i
  },
  {
    id: "svg-animate-xlinkhref",
    description: '<animate attributeName="xlink:href"',
    pattern: /<animate[\s\S]{0,80}attributeName\s*=\s*["'][\s]*xlink\s*:\s*href["']/i
  },
  {
    id: "svg-set-javascript",
    description: '<set to="javascript:..." \u2014 sets an attribute to a javascript: URI',
    pattern: /<set[\s\S]{0,80}to\s*=\s*["']?\s*javascript\s*:/i
  },
  {
    id: "svg-event-handler",
    description: "SVG-specific event handler attributes: onload=, onerror=, onactivate=, etc.",
    // Attribute position only, including &quot; &apos; &sol; before on*=.
    pattern: /(?:^|[\s"'/<]|&(?:quot|apos|sol);?)on(?:load|error|activate|begin|end|repeat|focus|blur|click|mouse\w{1,20}|key\w{1,20})\s*=/i
  },
  {
    id: "svg-handler-generic",
    description: "Generic on* handler catch-all for SVG attributes",
    pattern: /(?:^|[\s"'/<]|&(?:quot|apos|sol);?)on\w{1,30}\s*=/i
  },
  {
    id: "svg-filter-feimage",
    description: "<feImage href= \u2014 filter primitive that can load external resources",
    pattern: /<feImage[\s\S]{0,80}(?:xlink\s*:\s*)?href\s*=/i
  },
  {
    id: "svg-image-external",
    description: "<image xlink:href with http/https or javascript protocol",
    pattern: /<image[\s\S]{0,80}(?:xlink\s*:\s*)?href\s*=\s*["']?\s*(?:https?|javascript)\s*:/i
  },
  {
    id: "svg-style-javascript",
    description: "style= attribute containing javascript: (e.g. background:url(javascript:...))",
    pattern: /style\s*=[\s\S]{0,60}javascript\s*:/i
  }
];
var svg_default = SVG_PATTERNS;

// node_modules/is-unsafe/src/contexts/sql.js
var SQL_PATTERNS = [
  {
    id: "sql-block-comment-open",
    description: "SQL block comment open: /* ... */ \u2014 unusual in legitimate user text",
    pattern: /\/\*/
  },
  {
    id: "sql-union-select",
    description: "UNION SELECT \u2014 most common SQL injection aggregation attack",
    pattern: /\bUNION\s{1,20}(?:ALL\s{1,20})?SELECT\b/i
  },
  {
    id: "sql-drop-table",
    description: "DROP TABLE \u2014 destructive DDL injection",
    pattern: /\bDROP\s{1,20}TABLE\b/i
  },
  {
    id: "sql-drop-database",
    description: "DROP DATABASE \u2014 destructive DDL injection",
    pattern: /\bDROP\s{1,20}DATABASE\b/i
  },
  {
    id: "sql-insert-into",
    description: "INSERT INTO \u2014 data injection",
    pattern: /\bINSERT\s{1,20}INTO\b/i
  },
  {
    id: "sql-delete-from",
    description: "DELETE FROM \u2014 data deletion injection",
    pattern: /\bDELETE\s{1,20}FROM\b/i
  },
  {
    id: "sql-update-set",
    description: "UPDATE ... SET \u2014 data modification injection",
    // Allows arbitrary content between UPDATE and SET (table name, alias, etc.)
    pattern: /\bUPDATE\b[\s\S]{1,60}\bSET\b/i
  },
  {
    id: "sql-exec-xp",
    description: "EXEC xp_ \u2014 MSSQL extended stored procedure execution",
    pattern: /\bEXEC(?:UTE)?\s{1,20}xp_/i
  },
  {
    id: "sql-tautology-string",
    description: `Classic string tautology: ' OR '1'='1 or " OR "1"="1"`,
    // Last quote is optional — injection may truncate it: ' OR '1'='1--
    pattern: /'\s{0,10}OR\s{0,10}'[^']{0,20}'\s*=\s*'[^']{0,20}/i
  },
  {
    id: "sql-tautology-numeric",
    description: "Numeric tautology: OR 1=1",
    pattern: /\bOR\s{1,10}1\s*=\s*1\b/i
  },
  {
    id: "sql-always-true-zero",
    description: "Numeric tautology: OR 0=0",
    pattern: /\bOR\s{1,10}0\s*=\s*0\b/i
  },
  {
    id: "sql-sleep-benchmark",
    description: "Time-based blind injection: SLEEP() or BENCHMARK()",
    pattern: /\b(?:SLEEP|BENCHMARK)\s*\(/i
  },
  {
    id: "sql-waitfor-delay",
    description: "MSSQL time-based blind injection: WAITFOR DELAY",
    pattern: /\bWAITFOR\s{1,20}DELAY\b/i
  },
  {
    id: "sql-char-function",
    description: "CHAR() function \u2014 used to obfuscate injected strings",
    pattern: /\bCHAR\s*\(\s*\d{1,3}/i
  },
  {
    id: "sql-information-schema",
    description: "INFORMATION_SCHEMA \u2014 reconnaissance query for table/column enumeration",
    pattern: /\bINFORMATION_SCHEMA\b/i
  }
];
var sql_default = SQL_PATTERNS;

// node_modules/is-unsafe/src/contexts/shell.js
var SHELL_PATTERNS = [
  {
    id: "shell-path-traversal-unix",
    description: "Unix path traversal: ../  \u2014 climbing the directory tree",
    pattern: /\.\.\//
  },
  {
    id: "shell-path-traversal-windows",
    description: "Windows path traversal: ..\\ \u2014 climbing the directory tree",
    pattern: /\.\.\\/
  },
  {
    id: "shell-path-traversal-encoded",
    description: "URL-encoded path traversal: %2e%2e or %2f variants",
    pattern: /%2e%2e|%2f\.\.|\.\.%2f/i
  },
  {
    id: "shell-null-byte",
    description: "Null byte injection: \\x00 or %00 \u2014 truncates strings in C-backed functions",
    pattern: /\x00|%00/
  },
  {
    id: "shell-semicolon",
    description: "Semicolon command separator: cmd1; cmd2",
    pattern: /;/
  },
  {
    id: "shell-pipe",
    description: "Pipe operator: cmd1 | cmd2",
    pattern: /\|/
  },
  {
    id: "shell-and-operator",
    description: "AND operator: cmd1 && cmd2",
    pattern: /&&/
  },
  {
    id: "shell-or-operator",
    description: "OR operator: cmd1 || cmd2",
    pattern: /\|\|/
  },
  {
    id: "shell-backtick",
    description: "Backtick command substitution: `cmd`",
    pattern: /`/
  },
  {
    id: "shell-dollar-paren",
    description: "Dollar-paren command substitution: $(cmd)",
    pattern: /\$\(/
  },
  {
    id: "shell-dollar-brace",
    description: "Dollar-brace variable expansion: ${var} \u2014 can be abused for injection",
    pattern: /\$\{/
  },
  {
    id: "shell-redirect-out",
    description: "Output redirection: cmd > file or cmd >> file",
    pattern: />{1,2}/
  },
  {
    id: "shell-redirect-in",
    description: "Input redirection: cmd < file",
    pattern: /</
  },
  {
    id: "shell-newline-injection",
    description: "Newline injection: \\n or \\r \u2014 can inject new shell commands",
    pattern: /[\n\r]/
  },
  {
    id: "shell-glob-star",
    description: "Glob expansion: * or ? \u2014 can expand to unintended files",
    // Only flag when combined with path separators to reduce false positives
    pattern: /[/\\][*?]/
  },
  {
    id: "shell-absolute-root",
    description: "Absolute root path injection: string starting with / or \\ (Windows UNC)",
    pattern: /^(?:\/|\\\\)/
  },
  {
    id: "shell-windows-drive",
    description: "Windows drive letter path injection: C:\\ or D:/",
    pattern: /^[a-zA-Z]:[/\\]/
  },
  {
    id: "shell-curl-wget",
    description: "curl/wget with URL or flags \u2014 can exfiltrate data or download payloads",
    // Require a URL scheme (http/https/ftp) or a flag (-) to reduce false positives
    // "curl is a tool" won't match; "curl http://..." or "curl -s ..." will
    pattern: /\b(?:curl|wget)\s+(?:https?:\/\/|ftp:\/\/|-)/i
  }
];
var shell_default = SHELL_PATTERNS;

// node_modules/is-unsafe/src/contexts/redos.js
var REDOS_PATTERNS = [
  {
    id: "redos-nested-quantifier-plus",
    description: "Nested + quantifier inside a group with outer quantifier: (a+)+, (.+b)*, etc.",
    // Matches any group containing a + quantifier, with an outer * or + — catches (a+)+, (.+b)*, etc.
    pattern: /\([^)]*\+[^)]*\)[+*]/
  },
  {
    id: "redos-nested-quantifier-star",
    description: "Nested * quantifier: (a*)* or (a*)+ \u2014 catastrophic backtracking",
    pattern: /\([^)]*\*[^)]*\)[*+]/
  },
  {
    id: "redos-nested-groups",
    description: "Doubly nested quantified groups: ((a+)+) \u2014 guaranteed catastrophic",
    pattern: /\(\([^)]{0,40}\)[+*]\)[+*]/
  },
  {
    id: "redos-alternation-overlap",
    description: "Overlapping alternation under quantifier: (a|a)+ \u2014 ambiguous NFA paths",
    // Detect repeated identical alternatives under a quantifier
    pattern: /\(([^|()]{1,20})\|(?:\1)(?:\|[^|()]{1,20}){0,5}\)[+*?]{1,2}/
  },
  {
    id: "redos-star-plus-concat",
    description: "(x*x)+ pattern \u2014 triggers super-linear backtracking",
    pattern: /\([^)]{0,10}\*[^)]{0,10}\)[+*]/
  },
  {
    id: "redos-dot-star-greedy",
    description: "(.*){n,} or (.+){n,} \u2014 repeated greedy dot quantifiers",
    pattern: /\(\.[*+]\)\{?\d/
  },
  {
    id: "redos-large-repetition",
    description: "Very large fixed or range repetition count {1000,} or {1000,n} \u2014 denial of service via backtracking",
    // Matches { followed by 4+ digits (≥1000), then optional ,digits }
    pattern: /\{\d{4,}(?:,\d*)?\}/
  },
  {
    id: "redos-catastrophic-alternation",
    description: "Long alternation with many similar branches \u2014 polynomial backtracking risk",
    // Heuristic: 10+ pipe-separated alternatives in a single group
    pattern: /\([^)]{0,200}(?:\|[^|)]{0,50}){9,}\)/
  }
];
var redos_default = REDOS_PATTERNS;

// node_modules/is-unsafe/src/contexts/nosql.js
var sep = `["'\\s]*:`;
var NOSQL_PATTERNS = [
  // ─── MongoDB $ operator injection ────────────────────────────────────────
  {
    id: "nosql-where-operator",
    description: "$where \u2014 executes arbitrary JavaScript server-side in MongoDB",
    pattern: new RegExp(`\\$where${sep}`, "i")
  },
  {
    id: "nosql-ne-operator",
    description: '$ne \u2014 "not equal" operator used to bypass equality checks',
    pattern: new RegExp(`\\$ne${sep}`, "i")
  },
  {
    id: "nosql-gt-operator",
    description: '$gt \u2014 "greater than" used to bypass password/value checks',
    pattern: new RegExp(`\\$gte?${sep}`, "i")
  },
  {
    id: "nosql-lt-operator",
    description: '$lt / $lte \u2014 "less than" bypass variants',
    pattern: new RegExp(`\\$lte?${sep}`, "i")
  },
  {
    id: "nosql-regex-operator",
    description: "$regex \u2014 can be used to extract data character by character (blind injection)",
    pattern: new RegExp(`\\$regex${sep}`, "i")
  },
  {
    id: "nosql-or-operator",
    description: "$or \u2014 logical OR; used to create always-true conditions",
    pattern: new RegExp(`\\$or${sep}\\s*\\[`, "i")
  },
  {
    id: "nosql-and-operator",
    description: "$and \u2014 logical AND operator injection",
    pattern: new RegExp(`\\$and${sep}\\s*\\[`, "i")
  },
  {
    id: "nosql-nor-operator",
    description: "$nor \u2014 logical NOR operator injection",
    pattern: new RegExp(`\\$nor${sep}\\s*\\[`, "i")
  },
  {
    id: "nosql-exists-operator",
    description: "$exists \u2014 can enumerate fields to determine schema",
    pattern: new RegExp(`\\$exists${sep}`, "i")
  },
  {
    id: "nosql-in-operator",
    description: "$in \u2014 matches any value in a list; can enumerate values",
    pattern: new RegExp(`\\$in${sep}\\s*\\[`, "i")
  },
  {
    id: "nosql-expr-operator",
    description: "$expr \u2014 allows aggregation expressions in queries (MongoDB 3.6+)",
    pattern: new RegExp(`\\$expr${sep}`, "i")
  },
  {
    id: "nosql-function-operator",
    description: "$function \u2014 executes arbitrary JavaScript in MongoDB 4.4+",
    pattern: new RegExp(`\\$function${sep}`, "i")
  },
  {
    id: "nosql-accumulator-operator",
    description: "$accumulator \u2014 custom aggregation with arbitrary JS execution",
    pattern: new RegExp(`\\$accumulator${sep}`, "i")
  },
  // ─── Prototype pollution ─────────────────────────────────────────────────
  {
    id: "nosql-proto-pollution",
    description: "__proto__ \u2014 prototype pollution via object key injection",
    pattern: /__proto__/
  },
  {
    id: "nosql-constructor-prototype",
    description: "constructor.prototype \u2014 alternative prototype pollution vector (dot notation or JSON key)",
    // Matches dot-notation (obj.constructor.prototype) and JSON key adjacency
    // ("constructor": {"prototype": ...})
    pattern: /constructor[\s"':.,{\[]*prototype/i
  },
  {
    id: "nosql-proto-bracket",
    description: '["__proto__"] \u2014 bracket-notation prototype pollution',
    pattern: /\[["']__proto__["']\]/
  }
];
var nosql_default = NOSQL_PATTERNS;

// node_modules/is-unsafe/src/contexts/log.js
var LOG_PATTERNS = [
  // ─── CRLF / newline injection ─────────────────────────────────────────────
  {
    id: "log-crlf-injection",
    description: "CRLF injection: literal \\r or \\n embeds fake log lines",
    pattern: /[\r\n]/
  },
  {
    id: "log-url-encoded-crlf",
    description: "URL-encoded CRLF: %0d, %0a, %0D, %0A \u2014 decoded by some log parsers",
    pattern: /%0[dDaA]/
  },
  {
    id: "log-unicode-newline",
    description: "Unicode newline variants: U+2028 (line separator), U+2029 (paragraph separator)",
    pattern: /[\u2028\u2029]/
  },
  // ─── Log4Shell / JNDI injection (CVE-2021-44228) ─────────────────────────
  {
    id: "log-log4shell-jndi",
    description: "Log4Shell: ${jndi:...} triggers remote code execution in Apache Log4j",
    pattern: /\$\{jndi\s*:/i
  },
  {
    id: "log-log4shell-obfuscated",
    description: "Obfuscated Log4Shell: ${::-j}... lookup-bypass prefix used to evade WAF detection",
    // ${::- is the Log4j lookup-bypass escape sequence; presence alone is suspicious
    pattern: /\$\{::-/
  },
  {
    id: "log-log4j-lookup",
    description: "Log4j lookup syntax: ${env:...}, ${sys:...}, ${ctx:...} \u2014 data exfiltration",
    pattern: /\$\{(?:env|sys|ctx|main|map|sd|web|docker|k8s|spring)\s*:/i
  },
  // ─── Server-Side Template Injection (SSTI) in log messages ───────────────
  {
    id: "log-ssti-double-brace",
    description: "SSTI double-brace: {{expression}} \u2014 Jinja2, Twig, Handlebars, etc.",
    pattern: /\{\{[\s\S]{0,80}\}\}/
  },
  {
    id: "log-ssti-hash-brace",
    description: "SSTI hash-brace: #{expression} \u2014 Thymeleaf, Velocity, Ruby ERB",
    pattern: /#\{[\s\S]{0,80}\}/
  },
  {
    id: "log-ssti-dollar-brace",
    description: "SSTI/EL injection: ${expression with operators or method calls} \u2014 JSP EL, Freemarker, SpEL",
    // Require that the ${...} content looks like an expression, not a plain variable name.
    // Flags if the content contains: . ( * + operators, or known SSTI keywords.
    // This avoids flagging ${PATH}, ${HOME} etc. (plain shell variables).
    pattern: /\$\{[^}]*(?:\.|\(|\*|\+|\bclass\b|\bruntime\b|\bprocess\b|\bexec\b)[^}]{0,80}\}/i
  },
  {
    id: "log-ssti-percent-tag",
    description: "SSTI ERB/ASP tag: <%= expression %> \u2014 Ruby ERB, ASP",
    pattern: /<%=[\s\S]{0,80}%>/
  },
  // ─── Null byte ────────────────────────────────────────────────────────────
  {
    id: "log-null-byte",
    description: "Null byte: \\x00 or %00 \u2014 can truncate log entries in C-backed loggers",
    pattern: /\x00|%00/
  },
  // ─── ANSI escape injection ────────────────────────────────────────────────
  {
    id: "log-ansi-escape",
    description: "ANSI escape sequence: ESC[ \u2014 can manipulate terminal output when logs are tailed",
    pattern: /\x1b\[/
  }
];
var log_default = LOG_PATTERNS;

// node_modules/is-unsafe/src/contexts/sql-strict.js
var SQL_STRICT_EXTRA = [
  {
    id: "sql-line-comment",
    description: "SQL line comment: -- followed by whitespace or end of string",
    pattern: /--(?:\s|$)/
  },
  {
    id: "sql-stacked-query",
    description: "Stacked queries: semicolon immediately followed by a SQL keyword",
    pattern: /;\s{0,10}(?:SELECT|INSERT|UPDATE|DELETE|DROP|CREATE|ALTER|EXEC)\b/i
  },
  {
    id: "sql-hex-encoding",
    description: "Hex-encoded string injection: 0x41414141 style (MySQL)",
    pattern: /\b0x[0-9a-f]{4,}/i
  }
];
var SQL_STRICT_PATTERNS = [...sql_default, ...SQL_STRICT_EXTRA];
var sql_strict_default = SQL_STRICT_PATTERNS;

// node_modules/is-unsafe/src/util/decode-entities.js
var NAMED = Object.freeze({
  colon: ":",
  Tab: "	",
  NewLine: "\n"
});
var ENTITY_RE = /&(?:#[xX]0*([0-9a-fA-F]{1,6});?|#0*([0-9]{1,7});?|([a-zA-Z][a-zA-Z0-9]{1,15});)/g;
function decodeEntities(input) {
  if (input.indexOf("&") === -1) return input;
  return input.replace(ENTITY_RE, (match, hex, dec, name) => {
    if (name !== void 0) {
      return Object.prototype.hasOwnProperty.call(NAMED, name) ? NAMED[name] : match;
    }
    const cp = hex !== void 0 ? parseInt(hex, 16) : parseInt(dec, 10);
    if (!Number.isFinite(cp) || cp > 1114111) return match;
    return String.fromCodePoint(cp);
  });
}

// node_modules/is-unsafe/src/index.js
html_default.label = "HTML";
xml_default.label = "XML";
svg_default.label = "SVG";
html_default.decodeEntities = true;
xml_default.decodeEntities = true;
svg_default.decodeEntities = true;
sql_default.label = "SQL";
sql_strict_default.label = "SQL-STRICT";
shell_default.label = "SHELL";
redos_default.label = "REDOS";
nosql_default.label = "NOSQL";
log_default.label = "LOG";
var VALID_CONTEXTS = Object.freeze({
  HTML: html_default,
  XML: xml_default,
  SVG: svg_default,
  SQL: sql_default,
  "SQL-STRICT": sql_strict_default,
  SHELL: shell_default,
  REDOS: redos_default,
  NOSQL: nosql_default,
  LOG: log_default
});
function assertString(value) {
  if (typeof value !== "string") {
    throw new TypeError(
      `is-unsafe: first argument must be a string, got ${typeof value}`
    );
  }
}
function assertContext(context) {
  if (context instanceof RegExp) return;
  if (Array.isArray(context)) {
    if (context.length === 0) {
      throw new TypeError("is-unsafe: context must not be an empty array");
    }
    if (Array.isArray(context[0])) {
      for (const list of context) {
        if (!Array.isArray(list) || list.length === 0) {
          throw new TypeError(
            "is-unsafe: each context in the array must be a non-empty pattern array (PatternList)"
          );
        }
      }
    }
    return;
  }
  throw new TypeError(
    `is-unsafe: second argument must be a PatternList (e.g. HTML), an array of PatternLists (e.g. [HTML, XML]), or a RegExp. Got: ${typeof context}`
  );
}
function normalise(context) {
  if (context instanceof RegExp) return { lists: null, regex: context };
  if (Array.isArray(context[0])) return { lists: context, regex: null };
  return { lists: [context], regex: null };
}
function decodedCopy(value, list) {
  if (!list.decodeEntities) return null;
  const decoded = decodeEntities(value);
  return decoded === value ? null : decoded;
}
function matchList(value, list) {
  const label = list.label ?? "CUSTOM";
  const decoded = decodedCopy(value, list);
  for (const rule of list) {
    if (rule.pattern.test(value) || decoded !== null && rule.pattern.test(decoded)) {
      return { context: label, id: rule.id, description: rule.description, pattern: rule.pattern };
    }
  }
  return null;
}
function isUnsafe(value, context) {
  assertString(value);
  assertContext(context);
  const { lists, regex } = normalise(context);
  if (regex) return regex.test(value);
  for (const list of lists) {
    if (matchList(value, list) !== null) return true;
  }
  return false;
}

// node_modules/fast-xml-parser/src/xmlparser/OrderedObjParser.js
function extractRawAttributes(prefixedAttrs, options) {
  if (!prefixedAttrs) return {};
  const attrs = options.attributesGroupName ? prefixedAttrs[options.attributesGroupName] : prefixedAttrs;
  if (!attrs) return {};
  const rawAttrs = {};
  for (const key in attrs) {
    if (key.startsWith(options.attributeNamePrefix)) {
      const rawName = key.substring(options.attributeNamePrefix.length);
      rawAttrs[rawName] = attrs[key];
    } else {
      rawAttrs[key] = attrs[key];
    }
  }
  return rawAttrs;
}
function extractNamespace(rawTagName) {
  if (!rawTagName || typeof rawTagName !== "string") return void 0;
  const colonIndex = rawTagName.indexOf(":");
  if (colonIndex !== -1 && colonIndex > 0) {
    const ns = rawTagName.substring(0, colonIndex);
    if (ns !== "xmlns") {
      return ns;
    }
  }
  return void 0;
}
var OrderedObjParser = class {
  constructor(options, externalEntities) {
    this.options = options;
    this.currentNode = null;
    this.tagsNodeStack = [];
    this.parseXml = parseXml;
    this.parseTextData = parseTextData;
    this.resolveNameSpace = resolveNameSpace;
    this.buildAttributesMap = buildAttributesMap;
    this.isItStopNode = isItStopNode;
    this.replaceEntitiesValue = replaceEntitiesValue;
    this.readStopNodeData = readStopNodeData;
    this.saveTextToParentTag = saveTextToParentTag;
    this.addChild = addChild;
    this.ignoreAttributesFn = getIgnoreAttributesFn(this.options.ignoreAttributes);
    this.entityExpansionCount = 0;
    this.currentExpandedLength = 0;
    this.doctypefound = false;
    let namedEntities = { ...XML };
    if (this.options.entityDecoder) {
      this.entityDecoder = this.options.entityDecoder;
    } else {
      if (typeof this.options.htmlEntities === "object") namedEntities = this.options.htmlEntities;
      else if (this.options.htmlEntities === true) namedEntities = { ...COMMON_HTML, ...CURRENCY };
      this.entityDecoder = new EntityDecoder({
        namedEntities: { ...namedEntities, ...externalEntities },
        numericAllowed: this.options.htmlEntities,
        limit: {
          maxTotalExpansions: this.options.processEntities.maxTotalExpansions,
          maxExpandedLength: this.options.processEntities.maxExpandedLength,
          applyLimitsTo: this.options.processEntities.appliesTo
        },
        // onExternalEntity: (name, value) => isUnsafe(value) ? 'block' : 'allow',
        onInputEntity: (name, value) => (
          //TODO: VALID_CONTEXTS.HTML should be set only if this.options.htmlEntities
          isUnsafe(value, [html_default, xml_default]) ? ENTITY_ACTION.BLOCK : ENTITY_ACTION.ALLOW
        )
        //postCheck: resolved => resolved
      });
    }
    this.matcher = new Matcher();
    this.readonlyMatcher = this.matcher.readOnly();
    this.isCurrentNodeStopNode = false;
    this.stopNodeExpressionsSet = new ExpressionSet();
    const stopNodesOpts = this.options.stopNodes;
    if (stopNodesOpts && stopNodesOpts.length > 0) {
      for (let i = 0; i < stopNodesOpts.length; i++) {
        const stopNodeExp = stopNodesOpts[i];
        if (typeof stopNodeExp === "string") {
          this.stopNodeExpressionsSet.add(new Expression(stopNodeExp));
        } else if (stopNodeExp instanceof Expression) {
          this.stopNodeExpressionsSet.add(stopNodeExp);
        }
      }
      this.stopNodeExpressionsSet.seal();
    }
  }
};
function parseTextData(val, tagName, jPath, dontTrim, hasAttributes, isLeafNode, escapeEntities) {
  const options = this.options;
  if (val !== void 0) {
    if (options.trimValues && !dontTrim) {
      val = val.trim();
    }
    if (val.length > 0) {
      if (!escapeEntities) val = this.replaceEntitiesValue(val, tagName, jPath);
      const jPathOrMatcher = options.jPath ? jPath.toString() : jPath;
      const newval = options.tagValueProcessor(tagName, val, jPathOrMatcher, hasAttributes, isLeafNode);
      if (newval === null || newval === void 0) {
        return val;
      } else if (typeof newval !== typeof val || newval !== val) {
        return newval;
      } else if (options.trimValues) {
        return parseValue(val, options.parseTagValue, options.numberParseOptions);
      } else {
        const trimmedVal = val.trim();
        if (trimmedVal === val) {
          return parseValue(val, options.parseTagValue, options.numberParseOptions);
        } else {
          return val;
        }
      }
    }
  }
}
function resolveNameSpace(tagname) {
  if (this.options.removeNSPrefix) {
    const tags = tagname.split(":");
    const prefix = tagname.charAt(0) === "/" ? "/" : "";
    if (tags[0] === "xmlns") {
      return "";
    }
    if (tags.length === 2) {
      tagname = prefix + tags[1];
    }
  }
  return tagname;
}
var attrsRegx = /([^\s=]+)\s*(=\s*(?:"([^"]*)"|'([^']*)'))?/gm;
function attrValue(match) {
  return match[3] !== void 0 ? match[3] : match[4];
}
function buildAttributesMap(attrStr, jPath, tagName, force = false) {
  const options = this.options;
  if (force === true || options.ignoreAttributes !== true && typeof attrStr === "string") {
    const matches = getAllMatches(attrStr, attrsRegx);
    const len = matches.length;
    const attrs = {};
    const processedVals = new Array(len);
    let hasRawAttrs = false;
    const rawAttrsForMatcher = {};
    for (let i = 0; i < len; i++) {
      const attrName = this.resolveNameSpace(matches[i][1]);
      const oldVal = attrValue(matches[i]);
      if (attrName.length && oldVal !== void 0) {
        let val = oldVal;
        if (options.trimValues) val = val.trim();
        val = this.replaceEntitiesValue(val, tagName, this.readonlyMatcher);
        processedVals[i] = val;
        rawAttrsForMatcher[attrName] = val;
        hasRawAttrs = true;
      }
    }
    if (hasRawAttrs && typeof jPath === "object" && jPath.updateCurrent) {
      jPath.updateCurrent(rawAttrsForMatcher);
    }
    const jPathStr = options.jPath ? jPath.toString() : this.readonlyMatcher;
    let hasAttrs = false;
    for (let i = 0; i < len; i++) {
      const attrName = this.resolveNameSpace(matches[i][1]);
      if (this.ignoreAttributesFn(attrName, jPathStr)) continue;
      let aName = options.attributeNamePrefix + attrName;
      if (attrName.length) {
        if (options.transformAttributeName) {
          aName = options.transformAttributeName(aName);
        }
        aName = sanitizeName(aName, options);
        if (attrValue(matches[i]) !== void 0) {
          const oldVal = processedVals[i];
          const newVal = options.attributeValueProcessor(attrName, oldVal, jPathStr);
          if (newVal === null || newVal === void 0) {
            attrs[aName] = oldVal;
          } else if (typeof newVal !== typeof oldVal || newVal !== oldVal) {
            attrs[aName] = newVal;
          } else {
            attrs[aName] = parseValue(oldVal, options.parseAttributeValue, options.numberParseOptions);
          }
          hasAttrs = true;
        } else if (options.allowBooleanAttributes) {
          attrs[aName] = true;
          hasAttrs = true;
        }
      }
    }
    if (!hasAttrs) return;
    if (options.attributesGroupName && !options.preserveOrder) {
      const attrCollection = {};
      attrCollection[options.attributesGroupName] = attrs;
      return attrCollection;
    }
    return attrs;
  }
}
var parseXml = function(xmlData) {
  const options = this.options;
  const crlfPositions = options.captureMetaData ? [] : void 0;
  xmlData = xmlData.replace(/\r\n?/g, options.captureMetaData ? (newline, index) => {
    if (newline.length === 2) {
      crlfPositions.push(index - crlfPositions.length);
    }
    return "\n";
  } : "\n");
  const xmlObj = new XmlNode("!xml");
  let currentNode = xmlObj;
  let textData = "";
  this.matcher.reset();
  this.entityDecoder.reset();
  this.entityExpansionCount = 0;
  this.currentExpandedLength = 0;
  this.doctypefound = false;
  const docTypeReader = new DocTypeReader(options.processEntities);
  const xmlLen = xmlData.length;
  for (let i = 0; i < xmlLen; i++) {
    const ch = xmlData[i];
    if (ch === "<") {
      const c1 = xmlData.charCodeAt(i + 1);
      if (c1 === 47) {
        const closeIndex = findClosingIndex(xmlData, ">", i, "Closing Tag is not closed.");
        let tagName = xmlData.substring(i + 2, closeIndex).trim();
        if (options.removeNSPrefix) {
          const colonIndex = tagName.indexOf(":");
          if (colonIndex !== -1) {
            tagName = tagName.substr(colonIndex + 1);
          }
        }
        tagName = transformTagName(options.transformTagName, tagName, "", options).tagName;
        if (currentNode) {
          textData = this.saveTextToParentTag(textData, currentNode, this.readonlyMatcher);
        }
        const lastTagName = this.matcher.getCurrentTag();
        if (tagName && options.unpairedTagsSet.has(tagName)) {
          throw new Error(`Unpaired tag can not be used as closing tag: </${tagName}>`);
        }
        if (lastTagName && options.unpairedTagsSet.has(lastTagName)) {
          this.matcher.pop();
          this.tagsNodeStack.pop();
        }
        this.matcher.pop();
        this.isCurrentNodeStopNode = false;
        currentNode = this.tagsNodeStack.pop() || xmlObj;
        if (options.captureMetaData && currentNode) {
          currentNode.addEndIndex(getOriginalIndex(closeIndex + 1, crlfPositions));
        }
        textData = "";
        i = closeIndex;
      } else if (c1 === 63) {
        let tagData = readTagExp(xmlData, i, false, "?>");
        if (!tagData) throw new Error("Pi Tag is not closed.");
        textData = this.saveTextToParentTag(textData, currentNode, this.readonlyMatcher);
        const attsMap = this.buildAttributesMap(tagData.tagExp, this.matcher, tagData.tagName, true);
        if (attsMap) {
          const ver = attsMap[this.options.attributeNamePrefix + "version"];
          this.entityDecoder.setXmlVersion(Number(ver) || 1);
          docTypeReader.setXmlVersion(Number(ver) || 1);
        }
        if (options.ignoreDeclaration && tagData.tagName === "?xml" || options.ignorePiTags) {
        } else {
          const childNode = new XmlNode(tagData.tagName);
          childNode.add(options.textNodeName, "");
          if (tagData.tagName !== tagData.tagExp && tagData.attrExpPresent && options.ignoreAttributes !== true) {
            childNode[":@"] = attsMap;
          }
          const startIndex = options.captureMetaData ? getOriginalIndex(i, crlfPositions) : i;
          this.addChild(currentNode, childNode, this.readonlyMatcher, startIndex);
          if (options.captureMetaData) {
            currentNode.addEndIndex(getOriginalIndex(tagData.closeIndex + 2, crlfPositions));
          }
        }
        i = tagData.closeIndex + 1;
      } else if (c1 === 33 && xmlData.charCodeAt(i + 2) === 45 && xmlData.charCodeAt(i + 3) === 45) {
        const endIndex = findClosingIndex(xmlData, "-->", i + 4, "Comment is not closed.");
        if (options.commentPropName) {
          const comment = xmlData.substring(i + 4, endIndex - 2);
          textData = this.saveTextToParentTag(textData, currentNode, this.readonlyMatcher);
          currentNode.add(options.commentPropName, [{ [options.textNodeName]: comment }]);
        }
        i = endIndex;
      } else if (c1 === 33 && xmlData.charCodeAt(i + 2) === 68) {
        if (this.doctypefound) throw new Error("Multiple DOCTYPE declarations found.");
        this.doctypefound = true;
        const result = docTypeReader.readDocType(xmlData, i);
        this.entityDecoder.addInputEntities(result.entities);
        i = result.i;
      } else if (c1 === 33 && xmlData.charCodeAt(i + 2) === 91) {
        const closeIndex = findClosingIndex(xmlData, "]]>", i, "CDATA is not closed.") - 2;
        const tagExp = xmlData.substring(i + 9, closeIndex);
        textData = this.saveTextToParentTag(textData, currentNode, this.readonlyMatcher);
        let val = this.parseTextData(tagExp, currentNode.tagname, this.readonlyMatcher, true, false, true, true);
        if (val == void 0) val = "";
        if (options.cdataPropName) {
          currentNode.add(options.cdataPropName, [{ [options.textNodeName]: tagExp }]);
        } else {
          currentNode.add(options.textNodeName, val);
        }
        i = closeIndex + 2;
      } else {
        let result = readTagExp(xmlData, i, options.removeNSPrefix);
        if (!result) {
          const context = xmlData.substring(Math.max(0, i - 50), Math.min(xmlLen, i + 50));
          throw new Error(`readTagExp returned undefined at position ${i}. Context: "${context}"`);
        }
        let tagName = result.tagName;
        const rawTagName = result.rawTagName;
        let tagExp = result.tagExp;
        let attrExpPresent = result.attrExpPresent;
        let closeIndex = result.closeIndex;
        ({ tagName, tagExp } = transformTagName(options.transformTagName, tagName, tagExp, options));
        if (options.strictReservedNames && (tagName === options.commentPropName || tagName === options.cdataPropName || tagName === options.textNodeName || tagName === options.attributesGroupName)) {
          throw new Error(`Invalid tag name: ${tagName}`);
        }
        if (currentNode && textData) {
          if (currentNode.tagname !== "!xml") {
            textData = this.saveTextToParentTag(textData, currentNode, this.readonlyMatcher, false);
          }
        }
        const lastTag = currentNode;
        if (lastTag && options.unpairedTagsSet.has(lastTag.tagname)) {
          currentNode = this.tagsNodeStack.pop();
          this.matcher.pop();
        }
        let isSelfClosing = false;
        if (tagExp.length > 0 && tagExp.lastIndexOf("/") === tagExp.length - 1) {
          isSelfClosing = true;
          if (tagName[tagName.length - 1] === "/") {
            tagName = tagName.substr(0, tagName.length - 1);
            tagExp = tagName;
          } else {
            tagExp = tagExp.substr(0, tagExp.length - 1);
          }
          attrExpPresent = tagName !== tagExp;
        }
        let prefixedAttrs = null;
        let rawAttrs = {};
        let namespace = void 0;
        namespace = extractNamespace(rawTagName);
        if (tagName !== xmlObj.tagname) {
          this.matcher.push(tagName, {}, namespace);
        }
        if (tagName !== tagExp && attrExpPresent) {
          prefixedAttrs = this.buildAttributesMap(tagExp, this.matcher, tagName);
          if (prefixedAttrs) {
            rawAttrs = extractRawAttributes(prefixedAttrs, options);
          }
        }
        if (tagName !== xmlObj.tagname) {
          this.isCurrentNodeStopNode = this.isItStopNode();
        }
        const startIndex = options.captureMetaData ? getOriginalIndex(i, crlfPositions) : i;
        if (this.isCurrentNodeStopNode) {
          let tagContent = "";
          if (isSelfClosing) {
            i = result.closeIndex;
          } else if (options.unpairedTagsSet.has(tagName)) {
            i = result.closeIndex;
          } else {
            const result2 = this.readStopNodeData(xmlData, rawTagName, closeIndex + 1);
            if (!result2) throw new Error(`Unexpected end of ${rawTagName}`);
            i = result2.i;
            tagContent = result2.tagContent;
          }
          const childNode = new XmlNode(tagName);
          if (prefixedAttrs) {
            childNode[":@"] = prefixedAttrs;
          }
          childNode.add(options.textNodeName, tagContent);
          this.matcher.pop();
          this.isCurrentNodeStopNode = false;
          this.addChild(currentNode, childNode, this.readonlyMatcher, startIndex);
          if (options.captureMetaData) {
            currentNode.addEndIndex(getOriginalIndex(i + 1, crlfPositions));
          }
        } else {
          if (isSelfClosing) {
            ({ tagName, tagExp } = transformTagName(options.transformTagName, tagName, tagExp, options));
            const childNode = new XmlNode(tagName);
            if (prefixedAttrs) {
              childNode[":@"] = prefixedAttrs;
            }
            this.addChild(currentNode, childNode, this.readonlyMatcher, startIndex);
            if (options.captureMetaData) {
              currentNode.addEndIndex(getOriginalIndex(closeIndex + 1, crlfPositions));
            }
            this.matcher.pop();
            this.isCurrentNodeStopNode = false;
          } else if (options.unpairedTagsSet.has(tagName)) {
            const childNode = new XmlNode(tagName);
            if (prefixedAttrs) {
              childNode[":@"] = prefixedAttrs;
            }
            this.addChild(currentNode, childNode, this.readonlyMatcher, startIndex);
            if (options.captureMetaData) {
              currentNode.addEndIndex(getOriginalIndex(result.closeIndex + 1, crlfPositions));
            }
            this.matcher.pop();
            this.isCurrentNodeStopNode = false;
            i = result.closeIndex;
            continue;
          } else {
            const childNode = new XmlNode(tagName);
            if (this.tagsNodeStack.length > options.maxNestedTags) {
              throw new Error("Maximum nested tags exceeded");
            }
            this.tagsNodeStack.push(currentNode);
            if (prefixedAttrs) {
              childNode[":@"] = prefixedAttrs;
            }
            this.addChild(currentNode, childNode, this.readonlyMatcher, startIndex);
            currentNode = childNode;
          }
          textData = "";
          i = closeIndex;
        }
      }
    } else {
      textData += xmlData[i];
    }
  }
  return xmlObj.child;
};
function getOriginalIndex(index, crlfPositions) {
  let low = 0;
  let high = crlfPositions.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (crlfPositions[middle] < index) low = middle + 1;
    else high = middle;
  }
  return index + low;
}
function addChild(currentNode, childNode, matcher, startIndex) {
  if (!this.options.captureMetaData) startIndex = void 0;
  const jPathOrMatcher = this.options.jPath ? matcher.toString() : matcher;
  const result = this.options.updateTag(childNode.tagname, jPathOrMatcher, childNode[":@"]);
  if (result === false) {
  } else if (typeof result === "string") {
    childNode.tagname = result;
    currentNode.addChild(childNode, startIndex);
  } else {
    currentNode.addChild(childNode, startIndex);
  }
}
function replaceEntitiesValue(val, tagName, jPath) {
  const entityConfig = this.options.processEntities;
  if (!entityConfig || !entityConfig.enabled) {
    return val;
  }
  if (entityConfig.allowedTags) {
    const jPathOrMatcher = this.options.jPath ? jPath.toString() : jPath;
    const allowed = Array.isArray(entityConfig.allowedTags) ? entityConfig.allowedTags.includes(tagName) : entityConfig.allowedTags(tagName, jPathOrMatcher);
    if (!allowed) {
      return val;
    }
  }
  if (entityConfig.tagFilter) {
    const jPathOrMatcher = this.options.jPath ? jPath.toString() : jPath;
    if (!entityConfig.tagFilter(tagName, jPathOrMatcher)) {
      return val;
    }
  }
  return this.entityDecoder.decode(val);
}
function saveTextToParentTag(textData, parentNode, matcher, isLeafNode) {
  if (textData) {
    if (isLeafNode === void 0) isLeafNode = parentNode.child.length === 0;
    textData = this.parseTextData(
      textData,
      parentNode.tagname,
      matcher,
      false,
      parentNode[":@"] ? Object.keys(parentNode[":@"]).length !== 0 : false,
      isLeafNode
    );
    if (textData !== void 0 && textData !== "")
      parentNode.add(this.options.textNodeName, textData);
    textData = "";
  }
  return textData;
}
function isItStopNode() {
  if (this.stopNodeExpressionsSet.size === 0) return false;
  return this.matcher.matchesAny(this.stopNodeExpressionsSet);
}
function tagExpWithClosingIndex(xmlData, i, closingChar = ">") {
  const len = xmlData.length;
  const closeCode0 = closingChar.charCodeAt(0);
  const closeCode1 = closingChar.length > 1 ? closingChar.charCodeAt(1) : -1;
  let result = "";
  let segmentStart = i;
  for (let index = i; index < len; index++) {
    const code = xmlData.charCodeAt(index);
    if (code === 34 || code === 39) {
      index = xmlData.indexOf(xmlData[index], index + 1);
      if (index === -1) return;
    } else if (code === closeCode0) {
      if (closeCode1 !== -1) {
        if (xmlData.charCodeAt(index + 1) === closeCode1) {
          result += xmlData.substring(segmentStart, index);
          return { data: result, index };
        }
      } else {
        result += xmlData.substring(segmentStart, index);
        return { data: result, index };
      }
    } else if (code === 9) {
      result += xmlData.substring(segmentStart, index) + " ";
      segmentStart = index + 1;
    }
  }
}
function findClosingIndex(xmlData, str, i, errMsg) {
  const closingIndex = xmlData.indexOf(str, i);
  if (closingIndex === -1) {
    throw new Error(errMsg);
  } else {
    return closingIndex + str.length - 1;
  }
}
function findClosingChar(xmlData, char, i, errMsg) {
  const closingIndex = xmlData.indexOf(char, i);
  if (closingIndex === -1) throw new Error(errMsg);
  return closingIndex;
}
function readTagExp(xmlData, i, removeNSPrefix, closingChar = ">") {
  const result = tagExpWithClosingIndex(xmlData, i + 1, closingChar);
  if (!result) return;
  let tagExp = result.data;
  const closeIndex = result.index;
  const separatorIndex = tagExp.search(/\s/);
  let tagName = tagExp;
  let attrExpPresent = true;
  if (separatorIndex !== -1) {
    tagName = tagExp.substring(0, separatorIndex);
    tagExp = tagExp.substring(separatorIndex + 1).trimStart();
  }
  const rawTagName = tagName;
  if (removeNSPrefix) {
    const colonIndex = tagName.indexOf(":");
    if (colonIndex !== -1) {
      tagName = tagName.substr(colonIndex + 1);
      attrExpPresent = tagName !== result.data.substr(colonIndex + 1);
    }
  }
  return {
    tagName,
    tagExp,
    closeIndex,
    attrExpPresent,
    rawTagName
  };
}
function readStopNodeData(xmlData, tagName, i) {
  const startIndex = i;
  let openTagCount = 1;
  let lenient = false;
  let nextGt = -1;
  const xmllen = xmlData.length;
  for (; i < xmllen; i++) {
    if (xmlData[i] === "<") {
      const c1 = xmlData.charCodeAt(i + 1);
      if (c1 === 47) {
        const closeIndex = findClosingChar(xmlData, ">", i, `${tagName} is not closed`);
        let closeTagName = xmlData.substring(i + 2, closeIndex).trim();
        if (closeTagName === tagName) {
          openTagCount--;
          if (openTagCount === 0) {
            return {
              tagContent: xmlData.substring(startIndex, i),
              i: closeIndex
            };
          }
        }
        i = closeIndex;
      } else if (c1 === 63) {
        const closeIndex = findClosingIndex(xmlData, "?>", i + 1, "StopNode is not closed.");
        i = closeIndex;
      } else if (c1 === 33 && xmlData.charCodeAt(i + 2) === 45 && xmlData.charCodeAt(i + 3) === 45) {
        const closeIndex = findClosingIndex(xmlData, "-->", i + 3, "StopNode is not closed.");
        i = closeIndex;
      } else if (c1 === 33 && xmlData.charCodeAt(i + 2) === 91) {
        const closeIndex = findClosingIndex(xmlData, "]]>", i, "StopNode is not closed.") - 2;
        i = closeIndex;
      } else {
        const tagData = lenient ? void 0 : readTagExp(xmlData, i, false);
        if (tagData) {
          const openTagName = tagData.tagName;
          if (openTagName === tagName && tagData.tagExp[tagData.tagExp.length - 1] !== "/") {
            openTagCount++;
          }
          i = tagData.closeIndex;
        } else {
          lenient = true;
          if (nextGt < i) {
            nextGt = xmlData.indexOf(">", i);
            if (nextGt === -1) return;
          }
          const nextLt = xmlData.indexOf("<", i + 1);
          if (nextLt === -1 || nextLt > nextGt) {
            const exp = xmlData.substring(i + 1, nextGt);
            const sep2 = exp.search(/\s/);
            const name = sep2 === -1 ? exp : exp.substring(0, sep2);
            if (name === tagName && exp[exp.length - 1] !== "/") openTagCount++;
            i = nextGt;
          }
        }
      }
    }
  }
}
function parseValue(val, shouldParse, options) {
  if (shouldParse && typeof val === "string") {
    const newval = val.trim();
    if (newval === "true") return true;
    else if (newval === "false") return false;
    else return toNumber(val, options);
  } else {
    if (isExist(val)) {
      return val;
    } else {
      return "";
    }
  }
}
function transformTagName(fn, tagName, tagExp, options) {
  if (fn) {
    const newTagName = fn(tagName);
    if (tagExp === tagName) {
      tagExp = newTagName;
    }
    tagName = newTagName;
  }
  tagName = sanitizeName(tagName, options);
  return { tagName, tagExp };
}
function sanitizeName(name, options) {
  if (criticalProperties.includes(name)) {
    throw new Error(`[SECURITY] Invalid name: "${name}" is a reserved JavaScript keyword that could cause prototype pollution`);
  } else if (DANGEROUS_PROPERTY_NAMES.includes(name)) {
    return options.onDangerousProperty(name);
  }
  return name;
}

// node_modules/fast-xml-parser/src/xmlparser/node2json.js
var METADATA_SYMBOL2 = XmlNode.getMetaDataSymbol();
function stripAttributePrefix(attrs, prefix) {
  if (!attrs || typeof attrs !== "object") return {};
  if (!prefix) return attrs;
  const rawAttrs = {};
  for (const key in attrs) {
    if (key.startsWith(prefix)) {
      const rawName = key.substring(prefix.length);
      rawAttrs[rawName] = attrs[key];
    } else {
      rawAttrs[key] = attrs[key];
    }
  }
  return rawAttrs;
}
function prettify(node, options, matcher, readonlyMatcher) {
  return compress(node, options, matcher, readonlyMatcher);
}
function compress(arr, options, matcher, readonlyMatcher) {
  let text;
  const compressedObj = {};
  for (let i = 0; i < arr.length; i++) {
    const tagObj = arr[i];
    const property = propName(tagObj);
    if (property !== void 0 && property !== options.textNodeName) {
      const rawAttrs = stripAttributePrefix(
        tagObj[":@"] || {},
        options.attributeNamePrefix
      );
      matcher.push(property, rawAttrs);
    }
    if (property === options.textNodeName) {
      if (text === void 0) text = tagObj[property];
      else text += "" + tagObj[property];
    } else if (property === void 0) {
      continue;
    } else if (tagObj[property]) {
      let val = compress(tagObj[property], options, matcher, readonlyMatcher);
      const isLeaf = isLeafTag(val, options);
      if (Object.keys(val).length === 0 && options.alwaysCreateTextNode) {
        val[options.textNodeName] = "";
      }
      if (tagObj[":@"]) {
        assignAttributes(val, tagObj[":@"], readonlyMatcher, options);
      } else if (Object.keys(val).length === 1 && val[options.textNodeName] !== void 0 && !options.alwaysCreateTextNode) {
        val = val[options.textNodeName];
      } else if (Object.keys(val).length === 0) {
        if (options.alwaysCreateTextNode) val[options.textNodeName] = "";
        else val = "";
      }
      if (tagObj[METADATA_SYMBOL2] !== void 0 && typeof val === "object" && val !== null) {
        val[METADATA_SYMBOL2] = tagObj[METADATA_SYMBOL2];
      }
      if (compressedObj[property] !== void 0 && Object.prototype.hasOwnProperty.call(compressedObj, property)) {
        if (!Array.isArray(compressedObj[property])) {
          compressedObj[property] = [compressedObj[property]];
        }
        compressedObj[property].push(val);
      } else {
        const jPathOrMatcher = options.jPath ? readonlyMatcher.toString() : readonlyMatcher;
        if (options.isArray(property, jPathOrMatcher, isLeaf)) {
          compressedObj[property] = [val];
        } else {
          compressedObj[property] = val;
        }
      }
      if (property !== void 0 && property !== options.textNodeName) {
        matcher.pop();
      }
    }
  }
  if (typeof text === "string") {
    if (text.length > 0) compressedObj[options.textNodeName] = text;
  } else if (text !== void 0) compressedObj[options.textNodeName] = text;
  return compressedObj;
}
function propName(obj) {
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (key !== ":@") return key;
  }
}
function assignAttributes(obj, attrMap, readonlyMatcher, options) {
  if (attrMap) {
    const keys = Object.keys(attrMap);
    const len = keys.length;
    for (let i = 0; i < len; i++) {
      const atrrName = keys[i];
      const rawAttrName = atrrName.startsWith(options.attributeNamePrefix) ? atrrName.substring(options.attributeNamePrefix.length) : atrrName;
      const jPathOrMatcher = options.jPath ? readonlyMatcher.toString() + "." + rawAttrName : readonlyMatcher;
      if (options.isArray(atrrName, jPathOrMatcher, true, true)) {
        obj[atrrName] = [attrMap[atrrName]];
      } else {
        obj[atrrName] = attrMap[atrrName];
      }
    }
  }
}
function isLeafTag(obj, options) {
  const { textNodeName } = options;
  const propCount = Object.keys(obj).length;
  if (propCount === 0) {
    return true;
  }
  if (propCount === 1 && (obj[textNodeName] || typeof obj[textNodeName] === "boolean" || obj[textNodeName] === 0)) {
    return true;
  }
  return false;
}

// node_modules/fast-xml-parser/src/xmlparser/XMLParser.js
var XMLParser = class {
  constructor(options) {
    this.externalEntities = {};
    this.options = buildOptions(options);
  }
  /**
   * Parse XML dats to JS object 
   * @param {string|Uint8Array} xmlData 
   * @param {boolean|Object} validationOption 
   */
  parse(xmlData, validationOption) {
    if (typeof xmlData !== "string" && xmlData.toString) {
      if (xmlData instanceof Uint8Array && !(typeof Buffer !== "undefined" && Buffer.isBuffer(xmlData))) {
        xmlData = new TextDecoder("utf-8", { ignoreBOM: true }).decode(xmlData);
      } else {
        xmlData = xmlData.toString();
      }
    } else if (typeof xmlData !== "string") {
      throw new Error("XML data is accepted in String or Bytes[] form.");
    }
    if (validationOption) {
      if (validationOption === true) validationOption = {};
      const result = validate(xmlData, validationOption);
      if (result !== true) {
        throw Error(`${result.err.msg}:${result.err.line}:${result.err.col}`);
      }
    }
    const orderedObjParser = new OrderedObjParser(this.options, this.externalEntities);
    const orderedResult = orderedObjParser.parseXml(xmlData);
    if (this.options.preserveOrder || orderedResult === void 0) return orderedResult;
    else return prettify(orderedResult, this.options, orderedObjParser.matcher, orderedObjParser.readonlyMatcher);
  }
  /**
   * Add Entity which is not by default supported by this library
   * @param {string} key 
   * @param {string} value 
   */
  addEntity(key, value) {
    if (value.indexOf("&") !== -1) {
      throw new Error("Entity value can't have '&'");
    } else if (key.indexOf("&") !== -1 || key.indexOf(";") !== -1) {
      throw new Error("An entity must be set without '&' and ';'. Eg. use '#xD' for '&#xD;'");
    } else if (value === "&") {
      throw new Error("An entity with value '&' is not permitted");
    } else {
      this.externalEntities[key] = value;
    }
  }
  /**
   * Returns a Symbol that can be used to access the metadata
   * property on a node.
   * 
   * If Symbol is not available in the environment, an ordinary property is used
   * and the name of the property is here returned.
   * 
   * The XMLMetaData property is only present when `captureMetaData`
   * is true in the options.
   */
  static getMetaDataSymbol() {
    return XmlNode.getMetaDataSymbol();
  }
};

// src/runners/pytest.ts
function toArray(value) {
  if (value === void 0 || value === null) return [];
  return Array.isArray(value) ? value : [value];
}
function attr(node, name) {
  if (!node) return "";
  const v = node[`@_${name}`];
  return v === void 0 || v === null ? "" : String(v);
}
function messageOf(node) {
  if (typeof node === "string") return node;
  if (node && typeof node === "object") {
    const n = node;
    if (n["@_message"] !== void 0) return String(n["@_message"]);
    if (n["#text"] !== void 0) return String(n["#text"]);
  }
  return "";
}
function fromDottedName(dotted) {
  if (!dotted) return "";
  if (dotted.endsWith(".py")) {
    if (dotted.includes("/") || dotted.includes("\\")) return dotted.replace(/\\/g, "/");
    return `${dotted.slice(0, -3).split(".").join("/")}.py`;
  }
  const parts = dotted.split(".");
  if (parts.length > 1 && parts[parts.length - 1].startsWith("__init__")) parts.pop();
  return `${parts.join("/")}.py`;
}
function deriveFile(className, name) {
  if (className) {
    const parts = className.split(".");
    const last = parts[parts.length - 1];
    if (parts.length > 1 && (last.startsWith("__init__") || /^[A-Z]/.test(last))) parts.pop();
    return `${parts.join("/")}.py`;
  }
  return fromDottedName(name);
}
function resolveFilePath(fileAttr, repoDir) {
  const norm = fileAttr.replace(/\\/g, "/");
  if (!isAbsolute2(fileAttr)) return norm;
  const abs = resolve2(fileAttr);
  let rel = relative2(repoDir, abs);
  if (rel.startsWith("..")) {
    try {
      const realRepo = realpathSync2(repoDir);
      const realAbs = existsSync3(abs) ? realpathSync2(abs) : abs;
      const realRel = relative2(realRepo, realAbs);
      if (!realRel.startsWith("..")) rel = realRel;
    } catch {
    }
  }
  return rel.replace(/\\/g, "/");
}
function parsePytestJunit(xml, repoDir, opts = {}) {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_" });
  const doc = parser.parse(xml);
  const suites = [];
  if (doc.testsuites && typeof doc.testsuites === "object") {
    const ts = doc.testsuites;
    const direct = toArray(ts.testcase);
    if (direct.length > 0) suites.push({ testcase: direct });
    suites.push(...toArray(ts.testsuite));
  } else if (doc.testsuite) {
    suites.push(...toArray(doc.testsuite));
  }
  const cases = [];
  const fileErrors = [];
  const visitSuite = (suite, ancestors) => {
    const suiteName = attr(suite, "name");
    const chain = opts.suitePrefix && suiteName ? [...ancestors, suiteName] : ancestors;
    const prefix = opts.suitePrefix && chain.length > 0 ? `${chain.join(" ")} ` : "";
    for (const tc of toArray(suite.testcase)) {
      const rawName = attr(tc, "name");
      const classname = attr(tc, "classname");
      let name;
      if (opts.suitePrefix) {
        name = `${prefix}${rawName}`;
      } else {
        const cls = classname ? classname.split(".").pop() ?? "" : "";
        name = /^[A-Z]/.test(cls) ? `${cls}::${rawName}` : rawName;
      }
      const fileAttr = attr(tc, "file");
      const file = fileAttr ? resolveFilePath(fileAttr, repoDir) : deriveFile(classname, rawName);
      if (tc.failure !== void 0) {
        cases.push({ file, name, outcome: { kind: "RED", message: messageOf(tc.failure) } });
      } else if (tc.error !== void 0) {
        const msg = messageOf(tc.error);
        if (msg.includes("collection failure")) {
          fileErrors.push({ file, message: msg });
        } else {
          cases.push({ file, name, outcome: { kind: "LOAD_ERROR", message: msg } });
        }
      } else if (tc.skipped !== void 0) {
        cases.push({ file, name, outcome: { kind: "SKIP" } });
      } else {
        cases.push({ file, name, outcome: { kind: "PASS" } });
      }
    }
    for (const nested of toArray(suite.testsuite)) visitSuite(nested, chain);
  };
  for (const suite of suites) visitSuite(suite, []);
  return { cases, fileErrors };
}
var pytestAdapter = {
  id: "pytest",
  buildArgs: (testFiles, reportPath) => [...testFiles, `--junitxml=${reportPath}`, "-q"],
  parseReport: async (reportPath, repoDir) => parsePytestJunit(await readFile3(reportPath, "utf8"), repoDir),
  noReport: ({ stderr, stdout, testFiles }) => {
    const detail = stderr.trim() || (stdout ?? "").trim();
    if (!/loading conftest|during collection|ERROR collecting|Interrupted:/i.test(detail)) return null;
    const message = detail.slice(-1e3) || "pytest collection failed";
    return { cases: [], fileErrors: testFiles.map((file) => ({ file, message })) };
  }
};

// src/runners/node-test.ts
import { readFile as readFile4 } from "node:fs/promises";
var nodeTestAdapter = {
  id: "node-test",
  buildArgs: (testFiles, reportPath) => [
    "--test-reporter=junit",
    `--test-reporter-destination=${reportPath}`,
    ...testFiles
  ],
  parseReport: async (reportPath, repoDir, testFiles) => {
    const report = parsePytestJunit(await readFile4(reportPath, "utf8"), repoDir, { suitePrefix: true });
    if (testFiles && testFiles.length === 1) {
      const only = testFiles[0];
      report.cases = report.cases.map((c) => ({ ...c, file: only }));
    }
    return report;
  },
  noReport: ({ stderr, stdout, exitCode, testFiles }) => {
    if (exitCode === 0) return null;
    const detail = stderr.trim() || (stdout ?? "").trim();
    const message = detail.slice(-1e3) || "node --test exited without writing a JUnit report";
    return { cases: [], fileErrors: testFiles.map((file) => ({ file, message })) };
  }
};

// src/runners/index.ts
var adapters = {
  vitest: vitestAdapter,
  jest: jestAdapter,
  mocha: mochaAdapter,
  pytest: pytestAdapter,
  "node-test": nodeTestAdapter
};

// src/runners/detect.ts
import { existsSync as existsSync4 } from "node:fs";
import { readFile as readFile5 } from "node:fs/promises";
import { dirname as dirname2, join as join3 } from "node:path";
function splitCommand(cmd) {
  const args = [];
  let cur = "";
  let quote = null;
  let has = false;
  const isEscaped = (next, inDoubleQuote) => {
    if (next === void 0) return false;
    if (inDoubleQuote) return next === '"' || next === "\\";
    return next === '"' || next === "'" || /[\s;|&><]/.test(next);
  };
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\" && isEscaped(cmd[i + 1], true)) {
        cur += cmd[i + 1];
        i++;
        continue;
      }
      if (ch === '"') quote = null;
      else cur += ch;
      continue;
    }
    if (ch === "\\" && isEscaped(cmd[i + 1], false)) {
      cur += cmd[i + 1];
      i++;
      has = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (cur !== "" || has) {
        args.push(cur);
        cur = "";
        has = false;
      }
    } else {
      cur += ch;
      has = true;
    }
  }
  if (cur !== "" || has) args.push(cur);
  return args;
}
var JS_RUNNER_NAMES = ["vitest", "jest", "mocha"];
var ENV_VALUE_FLAGS = /* @__PURE__ */ new Set(["-u", "--unset", "-c", "--chdir"]);
var EXEC_VALUE_FLAGS = /* @__PURE__ */ new Set(["-p", "--package", "--cache", "--userconfig", "--prefix", "--node-options"]);
var PACKAGE_VALUE_FLAGS = /* @__PURE__ */ new Set(["--filter", "-f", "--dir", "-c", "--cwd", "--package", "-p", "--workspace", "--workspace-dir"]);
var RUN_WRAPPERS = /* @__PURE__ */ new Set(["uv", "poetry", "pipenv", "pdm", "hatch", "rye"]);
var RUN_VALUE_FLAGS = /* @__PURE__ */ new Set([
  "--with",
  "--with-editable",
  "--with-requirements",
  "--python",
  "-p",
  "--directory",
  "--project",
  "--env-file",
  "--config-file",
  "--group",
  "--only-group",
  "--extra",
  "--package",
  "--manifest-path",
  "-c"
]);
var CONDA_VALUE_FLAGS = /* @__PURE__ */ new Set(["-n", "--name", "-p", "--prefix", "--cwd", "--target-prefix"]);
var NODE_VALUE_FLAGS = /* @__PURE__ */ new Set([
  "-r",
  "--require",
  "--import",
  "--loader",
  "--experimental-loader",
  "--conditions",
  "--input-type",
  "--es-module-specifier-resolution",
  "--experimental-specifier-resolution",
  "--experimental-default-type",
  "--test-reporter",
  "--test-reporter-destination",
  "--test-name-pattern",
  "--test-skip-pattern",
  "--test-shard",
  "--test-global-setup",
  "--test-concurrency",
  "--test-timeout",
  "--test-coverage-exclude",
  "--test-coverage-include",
  "--test-coverage-branches",
  "--test-coverage-functions",
  "--test-coverage-lines",
  "--watch-path",
  "--cpu-prof-name",
  "--cpu-prof-dir",
  "--heap-prof-name",
  "--heap-prof-dir",
  "--report-filename",
  "--report-dir",
  "--disable-warning",
  "--disable-warnings",
  "--redirect-warnings",
  "--diagnostic-dir",
  "--env-file",
  "--env-file-if-exists",
  "--title",
  "--max-old-space-size",
  "--max-semi-space-size",
  "--stack-size",
  "--v8-pool-size",
  "--inspect-port",
  "--debug-port",
  "--openssl-config",
  "--icu-data-dir"
]);
var PYTHON_VALUE_FLAGS = /* @__PURE__ */ new Set(["-w", "-x", "--check-hash-based-pycs"]);
function baseToken(token) {
  return token.replace(/\\/g, "/").split("/").pop() ?? token;
}
function skipCommandOptions(tokens, start, valueFlags) {
  let i = start;
  while (i < tokens.length) {
    const token = tokens[i] ?? "";
    if (token === "--") return i + 1;
    if (!token.startsWith("-") || token === "-") return i;
    if (token.includes("=")) {
      i++;
      continue;
    }
    i += valueFlags.has(token) ? 2 : 1;
  }
  return i;
}
function jsRunnerToken(token) {
  for (const name of JS_RUNNER_NAMES) {
    if (token === name || token.startsWith(name + "@") || token === `${name}.cmd` || token === `${name}.exe` || token === `${name}.js` || token === `${name}.mjs` || token === `${name}.cjs` || token === `${name}.ps1`) return name;
  }
  return null;
}
function isNodeToken(token) {
  return /^(?:node|nodejs)(?:[-_]?\d[\w.]*)?(?:\.(?:exe|cmd|ps1|js|mjs|cjs))?$/.test(token);
}
function pythonToken(token) {
  return /^(?:python[\d.]*|py)(?:\.exe)?$/.test(token);
}
function pytestToken(token) {
  return /^(?:pytest|py\.test)(?:[-_]\d[\w.]*)?(?:\.(?:cmd|exe|js|mjs|cjs|ps1))?$/.test(token);
}
function nodeScriptToken(tokens, nodeIdx, rawTokens) {
  for (let i = nodeIdx + 1; i < tokens.length; i++) {
    const token = tokens[i] ?? "";
    const raw = rawTokens[i] ?? token;
    if (token === "--") return tokens[i + 1] ?? null;
    if (token === "-e" || token === "--eval" || token === "-p" || token === "--print" || raw === "-c" || token === "--check" || token === "-i" || token === "--interactive" || token === "-v" || token === "--version" || token === "-h" || token === "--help") return null;
    if (token.startsWith("-")) {
      if (token.includes("=")) continue;
      if (NODE_VALUE_FLAGS.has(token) || raw === "-C") i++;
      continue;
    }
    return token;
  }
  return null;
}
function runnerFromPython(moduleToken) {
  return pytestToken(moduleToken) ? "pytest" : null;
}
function runnerFromCommand(cmd) {
  const rawTokens = splitCommand(cmd).filter((t) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t));
  const tokens = rawTokens.map((t) => t.toLowerCase());
  const isRunnerCommand = (token) => isNodeToken(token) || pythonToken(token) || pytestToken(token) || jsRunnerToken(token) !== null;
  let idx = 0;
  while (idx < tokens.length) {
    const token = baseToken(tokens[idx] ?? "");
    if (token === "env" || token === "cross-env") {
      idx = skipCommandOptions(tokens, idx + 1, ENV_VALUE_FLAGS);
      continue;
    }
    if (token === "npx" || token === "pnpx" || token === "bunx") {
      idx = skipCommandOptions(tokens, idx + 1, EXEC_VALUE_FLAGS);
      continue;
    }
    if (token === "pnpm" || token === "yarn" || token === "bun") {
      idx = skipCommandOptions(tokens, idx + 1, PACKAGE_VALUE_FLAGS);
      const sub = baseToken(tokens[idx] ?? "");
      if (sub === "exec" || sub === "dlx" || token === "bun" && sub === "x") {
        idx = skipCommandOptions(tokens, idx + 1, token === "bun" ? EXEC_VALUE_FLAGS : PACKAGE_VALUE_FLAGS);
        continue;
      }
      if (!isRunnerCommand(sub)) return null;
      continue;
    }
    if (token === "conda") {
      idx = skipCommandOptions(tokens, idx + 1, CONDA_VALUE_FLAGS);
      if (baseToken(tokens[idx] ?? "") !== "run") return null;
      idx = skipCommandOptions(tokens, idx + 1, CONDA_VALUE_FLAGS);
      continue;
    }
    if (RUN_WRAPPERS.has(token)) {
      idx = skipCommandOptions(tokens, idx + 1, RUN_VALUE_FLAGS);
      if (baseToken(tokens[idx] ?? "") !== "run") return null;
      idx = skipCommandOptions(tokens, idx + 1, RUN_VALUE_FLAGS);
      continue;
    }
    break;
  }
  if (idx >= tokens.length) return null;
  const command = baseToken(tokens[idx] ?? "");
  if (isNodeToken(command)) {
    const testIdx = tokens.findIndex((t, i) => i > idx && (t === "--test" || t.startsWith("--test=")));
    if (testIdx > idx) {
      let isScriptMode = false;
      for (let i = idx + 1; i < testIdx; i++) {
        const t = tokens[i] ?? "";
        if (t === "") continue;
        if (t === "--") {
          isScriptMode = true;
          break;
        }
        if (t === "-e" || t === "--eval" || t === "-p" || t === "--print" || t.startsWith("--eval=") || t.startsWith("--print=")) {
          isScriptMode = true;
          break;
        }
        if (t.startsWith("-")) {
          const eq = t.indexOf("=");
          const flag = eq >= 0 ? t.slice(0, eq) : t;
          if (eq < 0 && (NODE_VALUE_FLAGS.has(flag) || rawTokens[i] === "-C")) i++;
          continue;
        }
        isScriptMode = true;
        break;
      }
      if (!isScriptMode) return "node-test";
    }
    const script = nodeScriptToken(tokens, idx, rawTokens);
    if (script) {
      const runner = jsRunnerToken(baseToken(script));
      if (runner) return runner;
    }
    return null;
  }
  const js = jsRunnerToken(command);
  if (js) return js;
  if (pytestToken(command)) return "pytest";
  if (pythonToken(command)) {
    for (let i = idx + 1; i < tokens.length; i++) {
      const t = tokens[i] ?? "";
      if (t === "--" || t === "-c" || t === "-") return null;
      if (t === "-m") return runnerFromPython(baseToken(tokens[i + 1] ?? ""));
      if (t.startsWith("-")) {
        if (!t.includes("=") && PYTHON_VALUE_FLAGS.has(t)) {
          const next = tokens[i + 1] ?? "";
          if (t !== "-x" || next !== "" && !next.startsWith("-")) i++;
        }
        continue;
      }
      return null;
    }
  }
  return null;
}
async function readPackageJson(dir) {
  try {
    const parsed = JSON.parse(await readFile5(join3(dir, "package.json"), "utf8"));
    return parsed !== null && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}
function runnerFromPackage(pkg) {
  const deps = { ...pkg.dependencies ?? {}, ...pkg.devDependencies ?? {} };
  if ("vitest" in deps) return "vitest";
  if ("jest" in deps) return "jest";
  if ("mocha" in deps) return "mocha";
  return null;
}
function parentDir(dir) {
  if (dir === "") return null;
  const parent = dirname2(dir);
  return parent === "." || parent === "" || parent === "/" ? "" : parent.replace(/\\/g, "/");
}
function packagePrefix(repoDir, runDir) {
  for (let dir = runDir; dir !== null; dir = parentDir(dir)) {
    const base = join3(repoDir, dir);
    if (existsSync4(join3(base, "pnpm-lock.yaml"))) return "pnpm exec";
    if (existsSync4(join3(base, "yarn.lock"))) return "yarn";
    if (existsSync4(join3(base, "bun.lock")) || existsSync4(join3(base, "bun.lockb"))) return "bunx";
  }
  return "npx";
}
function commandFor(runner, prefix) {
  if (runner === "vitest") return `${prefix} vitest run`;
  if (runner === "mocha") return `${prefix} mocha`;
  return `${prefix} jest`;
}
function pythonCommand(repoDir, testFiles = []) {
  const candidates = [".venv/bin/python", ".venv/Scripts/python.exe", "venv/bin/python", "venv/Scripts/python.exe"];
  for (const candidate of candidates) {
    if (existsSync4(join3(repoDir, candidate))) return candidate;
  }
  const found = /* @__PURE__ */ new Set();
  for (const file of testFiles) {
    const normalized = file.replace(/\\/g, "/");
    let dir = dirname2(normalized);
    if (dir === "." || dir === "/") dir = "";
    let hit = null;
    for (let cur = dir; cur !== null; cur = parentDir(cur)) {
      for (const candidate of candidates) {
        const rel = cur === "" ? candidate : `${cur}/${candidate}`;
        if (existsSync4(join3(repoDir, rel))) {
          hit = rel;
          break;
        }
      }
      if (hit) break;
      if (cur === "") break;
    }
    if (!hit) return "python3";
    found.add(hit);
  }
  if (found.size === 1) return [...found][0];
  return "python3";
}
async function packageDirFor(repoDir, testFile) {
  const normalized = testFile.replace(/\\/g, "/");
  let dir = dirname2(normalized);
  if (dir === "." || dir === "/") dir = "";
  while (dir !== "" && dir !== ".") {
    if (await readPackageJson(join3(repoDir, dir))) return dir;
    const parent = parentDir(dir);
    if (parent === null) break;
    dir = parent;
  }
  return await readPackageJson(repoDir) ? "" : null;
}
async function runnerDirFor(repoDir, startDir) {
  for (let dir = startDir; dir !== null; dir = parentDir(dir)) {
    const pkg = await readPackageJson(join3(repoDir, dir));
    if (!pkg) continue;
    const runner = runnerFromPackage(pkg);
    if (runner) return { runner, dir };
  }
  return null;
}
async function detectRunnerPlan(repoDir, testFiles) {
  if (testFiles.length === 0) return [];
  const py = testFiles.filter((p) => p.toLowerCase().endsWith(".py"));
  if (py.length === testFiles.length) {
    return [{ runner: "pytest", command: `${pythonCommand(repoDir, py)} -m pytest`, testFiles }];
  }
  if (py.length > 0) return null;
  const groups = /* @__PURE__ */ new Map();
  for (const file of testFiles) {
    const pkgDir = await packageDirFor(repoDir, file);
    if (pkgDir === null) return null;
    const found = await runnerDirFor(repoDir, pkgDir);
    if (!found) return null;
    const key = `${found.runner}\0${found.dir}`;
    let group = groups.get(key);
    if (!group) {
      group = { runner: found.runner, runDir: found.dir, testFiles: [] };
      groups.set(key, group);
    }
    group.testFiles.push(file);
  }
  const runs = [];
  for (const g of groups.values()) {
    const command = commandFor(g.runner, packagePrefix(repoDir, g.runDir));
    const run = { runner: g.runner, command, testFiles: g.testFiles };
    if (g.runDir !== "") run.cwd = g.runDir;
    runs.push(run);
  }
  return runs;
}

// src/verdict.ts
function classifyCase(base, head) {
  if (head === "RED" || head === "LOAD_ERROR") return "BROKEN";
  if (head === "INFRA_ERROR") return "ERROR";
  if (head === "SKIP" || head === "MISSING") return "UNVERIFIED";
  if (base === "RED") return "PROVEN";
  if (base === "LOAD_ERROR") return "DEPENDS_ON_CHANGE";
  if (base === "PASS") return "VACUOUS";
  if (base === "INFRA_ERROR") return "ERROR";
  return "UNVERIFIED";
}
function aggregateVerdict(statuses, opts) {
  if (statuses.length === 0) {
    return { verdict: "NO_TESTS", exitCode: opts.ifNoTests === "pass" ? 0 : 1 };
  }
  if (statuses.includes("BROKEN")) return { verdict: "BROKEN", exitCode: 1 };
  if (statuses.includes("ERROR")) return { verdict: "ERROR", exitCode: 2 };
  const effective = opts.allowImport ? statuses.map((s) => s === "DEPENDS_ON_CHANGE" ? "PROVEN" : s) : statuses;
  if (effective.every((s) => s === "PROVEN")) return { verdict: "PROVEN", exitCode: 0 };
  if (effective.every((s) => s === "ADDED")) return { verdict: "ADDED", exitCode: 0 };
  if (effective.every((s) => s === "PROVEN" || s === "ADDED")) return { verdict: "PROVEN", exitCode: 0 };
  if (effective.includes("PROVEN")) return { verdict: "PARTIAL", exitCode: 1 };
  if (effective.every((s) => s === "DEPENDS_ON_CHANGE")) return { verdict: "DEPENDS_ON_CHANGE", exitCode: 1 };
  if (effective.every((s) => s === "VACUOUS" || s === "UNVERIFIED" || s === "ADDED")) {
    if (effective.includes("VACUOUS")) return { verdict: "VACUOUS", exitCode: 1 };
    if (effective.includes("UNVERIFIED")) return { verdict: "UNVERIFIED", exitCode: 1 };
    return { verdict: "ADDED", exitCode: 0 };
  }
  return { verdict: "PARTIAL", exitCode: 1 };
}

// src/exec.ts
import { spawn } from "node:child_process";
import { existsSync as existsSync5 } from "node:fs";
function emptyReport() {
  return { cases: [], fileErrors: [] };
}
var active = /* @__PURE__ */ new Set();
function killTree(child) {
  if (child.pid === void 0) return;
  if (process.platform !== "win32") {
    try {
      process.kill(-child.pid, "SIGKILL");
      return;
    } catch {
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
  }
}
function killActiveChildren() {
  for (const child of active) killTree(child);
}
function runTests(opts) {
  const timeoutMs = opts.timeoutMs ?? 3e5;
  return new Promise((resolve4) => {
    let settled = false;
    let timer;
    let stderr = "";
    let stdout = "";
    const done = (r) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve4(r);
    };
    let argv;
    try {
      argv = [...splitCommand(opts.command), ...opts.adapter.buildArgs(opts.testFiles, opts.reportPath)];
    } catch (e) {
      done({ report: emptyReport(), infraError: `failed to build test command: ${e instanceof Error ? e.message : String(e)}` });
      return;
    }
    const env = { ...process.env };
    while (argv.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[0])) {
      const token = argv.shift();
      const eq = token.indexOf("=");
      env[token.slice(0, eq)] = token.slice(eq + 1);
    }
    if (argv.length === 0) {
      done({ report: emptyReport(), infraError: "empty test command" });
      return;
    }
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), {
        cwd: opts.cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32"
      });
    } catch (e) {
      done({ report: emptyReport(), infraError: `failed to start test command: ${e instanceof Error ? e.message : String(e)}` });
      return;
    }
    active.add(child);
    timer = setTimeout(() => {
      killTree(child);
      done({ report: emptyReport(), infraError: `timed out after ${timeoutMs}ms` });
    }, timeoutMs);
    child.stdout?.on("data", (d) => {
      stdout = (stdout + d.toString()).slice(-4e3);
    });
    child.stderr?.on("data", (d) => {
      stderr = (stderr + d.toString()).slice(-4e3);
    });
    child.on("error", (err) => {
      active.delete(child);
      done({ report: emptyReport(), infraError: `failed to start test command: ${err.message}` });
    });
    child.on("close", (code, signal) => {
      active.delete(child);
      if (settled) return;
      try {
        if (!existsSync5(opts.reportPath)) {
          const fallback = opts.adapter.noReport?.({
            stderr,
            stdout,
            exitCode: code,
            testFiles: opts.reportTestFiles ?? opts.testFiles
          });
          if (fallback) {
            done({ report: fallback });
            return;
          }
          const detail = stderr.trim() || stdout.trim();
          const exit = code === null ? `signal ${signal ?? "unknown"}` : `code ${code}`;
          done({
            report: emptyReport(),
            infraError: `test runner exited with ${exit} without writing a report${detail ? `: ${detail}` : ""}`
          });
          return;
        }
        opts.adapter.parseReport(opts.reportPath, opts.reportRoot ?? opts.cwd, opts.reportTestFiles ?? opts.testFiles).then(
          (report) => done({ report }),
          (e) => done({ report: emptyReport(), infraError: `cannot parse test report: ${e instanceof Error ? e.message : String(e)}` })
        );
      } catch (e) {
        done({ report: emptyReport(), infraError: `runner post-processing failed: ${e instanceof Error ? e.message : String(e)}` });
      }
    });
  });
}

// src/check.ts
var VERSION = true ? "0.3.0" : "0.0.0-dev";
function errorResult(reason, baseSha, headSha) {
  return { schemaVersion: 1, version: VERSION, verdict: "ERROR", exitCode: 2, reason, baseSha, headSha, changedCaseCount: 0, cases: [] };
}
function resolveOutcome(report, file, name, side) {
  const fileError = report.fileErrors.find((e) => e.file === file);
  if (side === "head" && fileError) return "LOAD_ERROR";
  const hit = report.cases.find((c) => c.file === file && c.name === name);
  if (hit) return hit.outcome.kind;
  if (fileError) return "LOAD_ERROR";
  return "MISSING";
}
function findShellOperator(cmd) {
  let quote = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    const next = cmd[i + 1];
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\" && (next === '"' || next === "\\")) {
        i++;
        continue;
      }
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === "\\" && next !== void 0 && (next === '"' || next === "'" || /[\s;|&><]/.test(next))) {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (";|&><".includes(ch)) {
      return next !== void 0 && ";|&><".includes(next) ? ch + next : ch;
    }
  }
  return null;
}
function findUnbalancedQuote(cmd) {
  let quote = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    const next = cmd[i + 1];
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === "\\" && (next === '"' || next === "\\")) {
        i++;
        continue;
      }
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === "\\" && next !== void 0 && (next === '"' || next === "'" || /[\s;|&><]/.test(next))) {
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
  }
  return quote;
}
function reasonFor(cases) {
  if (cases.length === 0) return "no changed test cases";
  const counts = /* @__PURE__ */ new Map();
  for (const c of cases) counts.set(c.status, (counts.get(c.status) ?? 0) + 1);
  const parts = [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([status, n]) => `${n} ${status}`);
  return `${cases.length} changed test(s): ${parts.join(", ")}`;
}
async function runCheck(opts) {
  const cwd = resolve3(opts.cwd.trim() || ".");
  const baseArg = opts.base?.trim() || void 0;
  const headArg = opts.head?.trim() || void 0;
  const testCmdArg = opts.testCmd?.trim() || void 0;
  const allowImport = opts.allowImport ?? false;
  const ifNoTestsRaw = (opts.ifNoTests ?? "fail").trim().toLowerCase();
  if (ifNoTestsRaw !== "pass" && ifNoTestsRaw !== "fail") {
    return errorResult('--if-no-tests must be "pass" or "fail"', "", "");
  }
  const ifNoTests = ifNoTestsRaw;
  if (opts.timeoutMs !== void 0 && (!Number.isFinite(opts.timeoutMs) || !Number.isInteger(opts.timeoutMs) || opts.timeoutMs <= 0)) {
    return errorResult("--timeout must be a positive integer number of milliseconds", "", "");
  }
  let baseSha;
  let headSha;
  try {
    const base = baseArg ?? await defaultBase(cwd);
    const range = await resolveRange(cwd, base, headArg ?? "HEAD");
    baseSha = range.baseSha;
    headSha = range.headSha;
  } catch (e) {
    return errorResult(e instanceof Error ? e.message : String(e), "", "");
  }
  const fail = (reason) => errorResult(reason, baseSha, headSha);
  try {
    const changed = await changedFiles(cwd, baseSha, headSha);
    const relevant = changed.filter((f) => f.status !== "deleted");
    const testFiles = relevant.filter((f) => isTestFile(f.path));
    const support = relevant.filter((f) => isTestSupportFile(f.path));
    if (testFiles.length === 0) {
      const agg = aggregateVerdict([], { allowImport, ifNoTests });
      return { schemaVersion: 1, version: VERSION, ...agg, reason: "no test files changed", baseSha, headSha, changedCaseCount: 0, cases: [] };
    }
    const testPaths = testFiles.map((f) => f.path);
    let runs;
    if (testCmdArg) {
      if (/[\r\n]/.test(testCmdArg)) {
        return fail(`unsupported test command "${testCmdArg}" (command must be a single line; pass a single runner command)`);
      }
      const unbalancedQuote = findUnbalancedQuote(testCmdArg);
      if (unbalancedQuote) {
        return fail(`unsupported test command "${testCmdArg}" (unbalanced quote (${unbalancedQuote === '"' ? "double" : "single"}); pass a single runner command)`);
      }
      const shellOp = findShellOperator(testCmdArg);
      if (shellOp) {
        return fail(`unsupported test command "${testCmdArg}" (shell operators/redirections like "${shellOp}" are not supported; pass a single runner command)`);
      }
      const runner = runnerFromCommand(testCmdArg);
      if (!runner) {
        const tokens = splitCommand(testCmdArg);
        let envPrefix = 0;
        while (envPrefix < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[envPrefix])) envPrefix++;
        let cmdStart = envPrefix;
        const first = (tokens[cmdStart] ?? "").replace(/\\/g, "/").split("/").pop() ?? "";
        if (first === "env" || first === "env.exe") {
          cmdStart++;
          while (cmdStart < tokens.length) {
            const t = tokens[cmdStart] ?? "";
            if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
              cmdStart++;
              continue;
            }
            if (t === "--") {
              cmdStart++;
              break;
            }
            if (t.startsWith("-")) {
              const takesValue = /^-(?:u|S|C)$/.test(t) || /^--(?:unset|split-string|chdir|argv0)$/.test(t);
              cmdStart++;
              if (takesValue && !t.includes("=")) cmdStart++;
              continue;
            }
            break;
          }
        }
        const cmdForWrapper = tokens.slice(cmdStart).join(" ");
        const wrapper = /^(?:npm|pnpm|yarn|make|just)(?:\s|$)|^bun\s+run(?:-script)?(?:\s|$)/.test(cmdForWrapper);
        if (wrapper) {
          return fail(`unsupported test command "${testCmdArg}" (pass the runner itself, e.g. vitest, jest, mocha, pytest, or node --test; wrapper scripts like npm test are not supported)`);
        }
        if (/^bun\s+test(?:\s|$)/.test(cmdForWrapper)) {
          return fail(`unsupported test command "${testCmdArg}" (bun test is not a supported runner; pass vitest, jest, mocha, pytest, or node --test directly)`);
        }
        const nodeLike = tokens.some((t) => /^(?:node|nodejs)(?:\.(?:exe|cmd|ps1|js|mjs|cjs))?$/.test(t.replace(/\\/g, "/").split("/").pop() ?? t));
        const hasTestFlag = tokens.some((t) => t === "--test" || t.startsWith("--test="));
        if (nodeLike && hasTestFlag) {
          return fail(`unsupported test command "${testCmdArg}" (to use the node test runner, pass \`node --test ...\` directly; \`--test\` as a script argument is not supported as a firstfail runner command)`);
        }
        return fail(`unsupported test command "${testCmdArg}" (supported: vitest, jest, mocha, pytest, or node --test)`);
      }
      const cmdTokens = splitCommand(testCmdArg);
      const norm = (s) => s.replace(/\\/g, "/");
      const repoTestAbs = testPaths.map((p) => resolve3(cwd, norm(p)));
      const explicitTestFile = cmdTokens.some((t) => {
        const n = norm(t);
        if (n === "") return false;
        const candidates = [n];
        const nodeIdIdx = n.indexOf("::");
        if (nodeIdIdx > 0) candidates.push(n.slice(0, nodeIdIdx));
        return candidates.some((c) => repoTestAbs.includes(resolve3(cwd, c)));
      });
      if (explicitTestFile) {
        return fail(`unsupported test command "${testCmdArg}" (do not pass explicit test files; firstfail appends the changed test files automatically)`);
      }
      runs = [{ runner, command: testCmdArg, cwd: "", testFiles: testPaths }];
    } else {
      const plan = await detectRunnerPlan(cwd, testPaths);
      if (!plan || plan.length === 0) {
        const py = testPaths.filter((p) => p.toLowerCase().endsWith(".py"));
        if (py.length > 0 && py.length < testPaths.length) {
          return fail("mixed Python and JS changed test files are not supported; run them separately");
        }
        return fail("cannot determine a supported JS test runner (vitest, jest, or mocha) from package.json; pass --test-cmd");
      }
      runs = plan.map((p) => ({ runner: p.runner, command: p.command, cwd: p.cwd ?? "", testFiles: p.testFiles }));
    }
    runs = runs.flatMap(
      (r) => r.runner === "node-test" && r.testFiles.length > 1 ? r.testFiles.map((f) => ({ ...r, testFiles: [f] })) : [r]
    );
    const tempRoot = mkdtempSync(join4(tmpdir(), "firstfail-"));
    const baseDir = join4(tempRoot, "base");
    const headDir = join4(tempRoot, "head");
    const cleanupSync = () => {
      killActiveChildren();
      removeWorktreeSync(cwd, baseDir);
      removeWorktreeSync(cwd, headDir);
      rmSync(tempRoot, { recursive: true, force: true });
    };
    const onSignal = (signal) => {
      cleanupSync();
      process.exit(signal === "SIGINT" ? 130 : 143);
    };
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    try {
      await addWorktree(cwd, baseSha, baseDir);
      await addWorktree(cwd, headSha, headDir);
      const packageDirs = [...new Set(runs.map((r) => r.cwd).filter((d) => d !== ""))];
      await linkEnvDirs(cwd, baseDir, packageDirs);
      await linkEnvDirs(cwd, headDir, packageDirs);
      for (const f of support) {
        const content = await readAt(cwd, headSha, f.path);
        const dest = join4(baseDir, f.path);
        mkdirSync2(dirname3(dest), { recursive: true });
        writeFileSync(dest, content);
      }
      const runSide = async (side, sideDir) => {
        const merged = { cases: [], fileErrors: [] };
        for (let i = 0; i < runs.length; i++) {
          const run = runs[i];
          const runCwd = run.cwd ? join4(sideDir, run.cwd) : sideDir;
          const runTestFiles = run.cwd ? run.testFiles.map((f) => relative3(runCwd, join4(sideDir, f)).replace(/\\/g, "/")) : run.testFiles;
          const res = await runTests({
            command: run.command,
            adapter: adapters[run.runner],
            testFiles: runTestFiles,
            reportTestFiles: run.testFiles,
            cwd: runCwd,
            reportRoot: sideDir,
            reportPath: join4(tempRoot, `${side}-report-${i}.json`),
            timeoutMs: opts.timeoutMs
          });
          if (res.infraError) return { report: merged, infraError: res.infraError };
          merged.cases.push(...res.report.cases);
          merged.fileErrors.push(...res.report.fileErrors);
        }
        return { report: merged };
      };
      const baseRun = await runSide("base", baseDir);
      if (baseRun.infraError) return fail(`base test run failed: ${baseRun.infraError}`);
      const headRun = await runSide("head", headDir);
      if (headRun.infraError) return fail(`head test run failed: ${headRun.infraError}`);
      const runnerId = runs[0].runner;
      const headFileError = headRun.report.fileErrors.find((e) => testPaths.includes(e.file));
      if (headFileError) {
        return {
          schemaVersion: 1,
          version: VERSION,
          verdict: "BROKEN",
          exitCode: 1,
          reason: `head test suite failed to load: ${headFileError.file}: ${headFileError.message}`,
          baseSha,
          headSha,
          changedCaseCount: 0,
          cases: []
        };
      }
      const adds = await addedLines(cwd, baseSha, headSha);
      const headContents = /* @__PURE__ */ new Map();
      for (const p of testPaths) headContents.set(p, await readAt(cwd, headSha, p));
      const { cases: seeds, ambiguous } = identifyChangedCases({
        runner: runnerId,
        testFiles,
        addedLines: adds,
        headContents,
        headReport: headRun.report
      });
      if (ambiguous.length > 0) return fail(ambiguous.join("; "));
      for (const seed of seeds) {
        const countIn = (report) => report.cases.filter((c) => c.file === seed.file && c.name === seed.name).length;
        if (countIn(baseRun.report) > 1 || countIn(headRun.report) > 1) {
          return fail(`duplicate reported test case "${seed.name}" in ${seed.file} cannot be attributed uniquely`);
        }
      }
      const cases = seeds.map((seed) => {
        const base = resolveOutcome(baseRun.report, seed.file, seed.name, "base");
        const head = resolveOutcome(headRun.report, seed.file, seed.name, "head");
        let status = classifyCase(base, head);
        if (base === "MISSING" && head === "PASS") status = "ADDED";
        if (allowImport && status === "DEPENDS_ON_CHANGE") status = "PROVEN";
        return { ...seed, base, head, status };
      });
      const agg = aggregateVerdict(cases.map((c) => c.status), { allowImport, ifNoTests });
      return { schemaVersion: 1, version: VERSION, ...agg, reason: reasonFor(cases), baseSha, headSha, changedCaseCount: cases.length, cases };
    } finally {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
      await removeWorktree(cwd, baseDir);
      await removeWorktree(cwd, headDir);
      rmSync(tempRoot, { recursive: true, force: true });
    }
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

// src/report.ts
function escapeAnnotation(s) {
  return s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}
function escapeAnnotationProp(s) {
  return escapeAnnotation(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
}
function formatText(result) {
  const lines = [
    `firstfail: ${result.verdict} (exit ${result.exitCode}) \u2014 ${result.reason}`,
    `base ${result.baseSha.slice(0, 7) || "unknown"} \u2192 head ${result.headSha.slice(0, 7) || "unknown"}`,
    ...result.cases.map(
      (c) => `  ${c.status.padEnd(17)} ${c.file} \u203A ${c.name} (base: ${c.base}, head: ${c.head})`
    )
  ];
  return lines.join("\n");
}
function formatGithub(result) {
  const lines = [formatText(result)];
  for (const c of result.cases) {
    if (c.status === "PROVEN") continue;
    const level = c.status === "BROKEN" || c.status === "UNVERIFIED" || c.status === "ERROR" ? "error" : c.status === "ADDED" ? "notice" : "warning";
    const msg = `${c.status}: ${c.name} (base: ${c.base}, head: ${c.head})`;
    lines.push(`::${level} file=${escapeAnnotationProp(c.file)}::${escapeAnnotation(msg)}`);
  }
  if (result.cases.length === 0 && result.verdict !== "PROVEN") {
    const level = result.exitCode === 0 ? "notice" : result.verdict === "ERROR" || result.verdict === "BROKEN" ? "error" : "warning";
    lines.push(`::${level} ::${escapeAnnotation(`firstfail: ${result.verdict} \u2014 ${result.reason}`)}`);
  }
  return lines.join("\n");
}

// src/cli.ts
var VERSION2 = true ? "0.3.0" : "0.0.0-dev";
var USAGE = `Usage: firstfail check [options]

Options:
  --base <ref>             Base git ref (default: origin/main, main, then master)
  --head <ref>             Head git ref (default: HEAD)
  --test-cmd <cmd>         Runner-level test command (vitest, jest, mocha, pytest, or node --test),
                           not a wrapper like npm test; may be prefixed with KEY=VALUE
  --allow-import           Treat base import/load failures as proof
  --if-no-tests pass|fail  Exit behavior when no test files changed (default: fail)
  --timeout <ms>           Per-run timeout in milliseconds (default: 300000)
  --format <text|json|github>  Output format (default: text). "github" adds workflow annotations (alias: github-actions). If set, --format takes precedence over --json
  --json                   Alias for --format json
  --cwd <dir>              Repository directory (default: current directory)
  -h, --help               Show this help
  -V, --version            Show the version`;
function wantsJson(argv) {
  let jsonFlag = false;
  let format;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") break;
    if (a === "--json") {
      jsonFlag = true;
      continue;
    }
    if (a === "--format") {
      format = (argv[i + 1] ?? "").trim().toLowerCase();
      i++;
      continue;
    }
    if (a.startsWith("--format=")) {
      format = a.slice("--format=".length).trim().toLowerCase();
    }
  }
  if (format !== void 0) return format === "json";
  return jsonFlag;
}
function argError(message, format) {
  if (format === "json") {
    const result = { schemaVersion: 1, verdict: "ERROR", exitCode: 2, reason: message, baseSha: "", headSha: "", changedCaseCount: 0, cases: [], version: VERSION2 };
    console.log(JSON.stringify(result));
  } else {
    console.error(message);
    console.error(USAGE);
  }
  process.exitCode = 2;
}
async function main() {
  const jsonRequested = wantsJson(process.argv);
  let values;
  let positionals;
  try {
    const parsed = parseArgs({
      allowPositionals: true,
      options: {
        base: { type: "string" },
        head: { type: "string" },
        "test-cmd": { type: "string" },
        json: { type: "boolean", default: false },
        "allow-import": { type: "boolean", default: false },
        "if-no-tests": { type: "string", default: "fail" },
        timeout: { type: "string" },
        format: { type: "string" },
        cwd: { type: "string", default: process.cwd() },
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", short: "V", default: false }
      }
    });
    values = parsed.values;
    positionals = parsed.positionals;
  } catch (e) {
    argError(e instanceof Error ? e.message : String(e), jsonRequested ? "json" : "text");
    return;
  }
  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (values.version) {
    console.log(VERSION2);
    return;
  }
  const formatRaw = (values.format ?? (values.json ? "json" : "text")).trim().toLowerCase();
  const normalizedFormat = formatRaw === "github-actions" ? "github" : formatRaw;
  if (normalizedFormat !== "text" && normalizedFormat !== "json" && normalizedFormat !== "github") {
    argError('--format must be "text", "json", or "github"', jsonRequested ? "json" : "text");
    return;
  }
  const format = normalizedFormat;
  if (positionals[0] !== "check") {
    argError(positionals.length === 0 ? "missing command" : `unknown command: ${positionals[0]}`, format);
    return;
  }
  if (positionals.length > 1) {
    argError(`unexpected argument: ${positionals[1]}`, format);
    return;
  }
  const ifNoTestsRaw = (values["if-no-tests"] ?? "fail").trim().toLowerCase();
  if (ifNoTestsRaw !== "pass" && ifNoTestsRaw !== "fail") {
    argError('--if-no-tests must be "pass" or "fail"', format);
    return;
  }
  const ifNoTests = ifNoTestsRaw;
  let timeoutMs;
  if (values.timeout !== void 0) {
    timeoutMs = Number(values.timeout);
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
      argError("--timeout must be a positive integer number of milliseconds", format);
      return;
    }
  }
  const result = await runCheck({
    cwd: (values.cwd ?? process.cwd()).trim() || process.cwd(),
    base: values.base?.trim() || void 0,
    head: values.head?.trim() || void 0,
    testCmd: values["test-cmd"]?.trim() || void 0,
    allowImport: values["allow-import"],
    ifNoTests,
    timeoutMs
  });
  result.version = VERSION2;
  const text = formatText(result);
  if (format === "json") {
    console.error(text);
    console.log(JSON.stringify(result));
  } else if (format === "github") {
    console.log(formatGithub(result));
  } else {
    console.log(text);
  }
  process.exitCode = result.exitCode;
}
main().catch((e) => {
  const message = e instanceof Error ? e.message : String(e);
  if (wantsJson(process.argv)) {
    const result = { schemaVersion: 1, verdict: "ERROR", exitCode: 2, reason: message, baseSha: "", headSha: "", changedCaseCount: 0, cases: [], version: VERSION2 };
    console.log(JSON.stringify(result));
  } else {
    console.error(message);
  }
  process.exitCode = 2;
});
