#!/usr/bin/env node
// Zero-dependency offline quality gate for the packaged runtime.
// Scope: JS files explicitly listed in package.json "files", plus JS files under
// any "modules" directory implied by those entries. Nothing else is scanned.
// Plugin code is only parsed by "node --check"; it is never imported or run.

import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { TextDecoder } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const JS_FILE = /\.(?:cjs|mjs|js)$/;
const SYNTAX_TIMEOUT_MS = 30_000;
const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
import { scanRuntime } from './quality/dependencies.mjs';

const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const toPosix = (rel) => rel.split(path.sep).join('/');
const foldCase = process.platform === 'win32';
const keyOf = (rel) => (foldCase ? rel.toLowerCase() : rel);

function isFile(abs) {
  try { return statSync(abs).isFile(); } catch { return false; }
}

function isDirectory(abs) {
  try { return statSync(abs).isDirectory(); } catch { return false; }
}

function normalizeEntry(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  let rel = raw.replace(/\\/g, '/').replace(/^\.\//, '');
  while (rel.length > 1 && rel.endsWith('/')) rel = rel.slice(0, -1);
  if (rel === '' || rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) return null;
  const normalized = path.posix.normalize(rel);
  if (normalized === '..' || normalized.startsWith('../') || normalized.startsWith('/')) return null;
  return normalized;
}

function looksLikeGlob(raw) {
  return raw.startsWith('!') || ['*', '?', '[', '{'].some((c) => raw.includes(c));
}

// The "modules" directory may be moved (for example to src/modules). Derive it
// from manifest paths instead of hard-coding a module file list.
function moduleRootOf(rel) {
  const parts = rel.split('/');
  const index = parts.indexOf('modules');
  return index === -1 ? null : parts.slice(0, index + 1).join('/');
}

function checkCycles(dependencies, findings) {
  const edges = new Map();
  for (const edge of dependencies) {
    if (!edge.target) continue;
    const key = keyOf(edge.file);
    if (!edges.has(key)) edges.set(key, []);
    edges.get(key).push(edge);
  }
  const checked = new Set();
  const active = new Set();
  function visit(key) {
    if (checked.has(key)) return;
    active.add(key);
    for (const {file, line, target} of edges.get(key) ?? []) {
      const next = keyOf(target);
      if (active.has(next)) {
        findings.push({code: 'dependency-cycle', file, line, message: '循环依赖：' + [...active, next].slice([...active].indexOf(next)).join(' → ')});
      } else visit(next);
    }
    active.delete(key);
    checked.add(key);
  }
  for (const key of edges.keys()) visit(key);
}

function isRelativeSpecifier(specifier) {
  return specifier === '.' || specifier === '..' || specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('.\\') || specifier.startsWith('..\\');
}

function lexicalTarget(fromAbs, specifier) {
  return path.resolve(path.dirname(fromAbs), ...specifier.split(/[\\/]/));
}

function relativeInside(rootAbs, abs) {
  const rel = path.relative(rootAbs, abs);
  if (rel === '') return { inside: true, rel: '' };
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return { inside: false, rel: null };
  return { inside: true, rel: toPosix(rel) };
}

function isForbiddenPath(rel) {
  const first = rel.split('/')[0].toLowerCase();
  return first === 'tests' || first === 'tools';
}

function resolveEsm(fromAbs, specifier) {
  try {
    const url = new URL(specifier, pathToFileURL(fromAbs));
    if (url.protocol !== 'file:') return null;
    return fileURLToPath(url);
  } catch {
    return null;
  }
}

function checkDependency(rootAbs, fromRel, dep, isCovered) {
  const fromAbs = path.join(rootAbs, ...fromRel.split('/'));
  let resolved = null;
  if (dep.kind === 'require' || dep.kind === 'require-resolve') {
    try { resolved = createRequire(fromAbs).resolve(dep.specifier); } catch { resolved = null; }
  } else {
    resolved = resolveEsm(fromAbs, dep.specifier);
  }
  const targetAbs = resolved === null ? lexicalTarget(fromAbs, dep.specifier) : path.resolve(resolved);
  const where = relativeInside(rootAbs, targetAbs);
  const targetRel = where.inside ? where.rel : null;
  if (!where.inside) {
    return {
      target: null,
      finding: { code: 'dependency-outside', file: fromRel, line: dep.line, message: "相对依赖 '" + dep.specifier + "'（" + dep.kind + '）越出项目目录：' + targetAbs },
    };
  }
  if (isForbiddenPath(where.rel)) {
    return {
      target: targetRel,
      finding: { code: 'dependency-forbidden', file: fromRel, line: dep.line, message: "相对依赖 '" + dep.specifier + "'（" + dep.kind + '）不得引入 tests 或 tools：' + where.rel },
    };
  }
  if (resolved === null || !isFile(targetAbs)) {
    return {
      target: targetRel,
      finding: { code: 'dependency-missing', file: fromRel, line: dep.line, message: "相对依赖 '" + dep.specifier + "'（" + dep.kind + '）无法解析为文件' + (targetRel === null ? '' : '：' + targetRel) },
    };
  }
  if (!isCovered(where.rel)) {
    return {
      target: targetRel,
      finding: { code: 'dependency-unlisted', file: fromRel, line: dep.line, message: "相对依赖 '" + dep.specifier + "'（" + dep.kind + '）指向未列入 package.json files 的文件：' + where.rel },
    };
  }
  return { target: targetRel, finding: null };
}

function checkTextStyle(rel, text, findings) {
  const counts = { lf: 0, crlf: 0, cr: 0 };
  let firstBadLine = 0;
  let line = 1;
  for (const match of text.matchAll(/\r\n|\r|\n/g)) {
    if (match[0] === '\n') counts.lf++;
    else {
      if (firstBadLine === 0) firstBadLine = line;
      if (match[0] === '\r\n') counts.crlf++;
      else counts.cr++;
    }
    line++;
  }
  if (counts.crlf > 0 || counts.cr > 0) {
    const parts = [];
    if (counts.crlf > 0) parts.push('CRLF ' + counts.crlf + ' 处');
    if (counts.cr > 0) parts.push('孤立 CR ' + counts.cr + ' 处');
    if (counts.lf > 0) parts.push('LF ' + counts.lf + ' 处');
    findings.push({ code: 'eol', file: rel, line: firstBadLine || 1, message: '换行未统一为 LF（' + parts.join('，') + '）' });
  }
  const lines = text.split(/\r\n|\r|\n/);
  for (let index = 0; index < lines.length; index++) {
    if (/[^\S\r\n]+$/u.test(lines[index])) {
      findings.push({ code: 'trailing-whitespace', file: rel, line: index + 1, message: '行尾存在空白字符' });
    }
  }
}

function syntaxErrorLine(stderr) {
  const match = /^.*?:(\d+)(?::\d+)?\s*$/m.exec(stderr || '');
  return match === null ? null : Number(match[1]);
}

function syntaxSummary(stderr, error) {
  if (error !== undefined && error !== null) return 'node --check 未完成：' + error.message;
  const lines = String(stderr || '').split(/\r?\n/).map((s) => s.trim()).filter((s) => s.length > 0);
  const errorLine = lines.find((s) => /^[A-Za-z]*Error(?::|$)/.test(s)) || lines.find((s) => /\bError:/.test(s));
  return 'node --check 失败：' + (errorLine === undefined ? '未知语法错误' : errorLine).slice(0, 300);
}

// Parse only: spawn node directly (never through a shell) so no plugin code runs.
function runSyntaxCheck(rel, abs) {
  const result = spawnSync(process.execPath, ['--check', abs], {
    cwd: path.dirname(abs),
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    timeout: SYNTAX_TIMEOUT_MS,
    maxBuffer: 4 * 1024 * 1024,
  });
  const ok = result.error === undefined || result.error === null
    ? result.status === 0 && result.signal === null
    : false;
  return { file: rel, status: result.status, ok, stderr: result.stderr || '', error: result.error || null };
}

export function checkProject(root = DEFAULT_ROOT) {
  const rootAbs = path.resolve(root);
  if (!isDirectory(rootAbs)) throw new Error('项目目录不存在：' + rootAbs);
  const manifestPath = path.join(rootAbs, 'package.json');
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error('无法读取 package.json：' + error.message);
  }
  const findings = [];
  if (manifest === null || typeof manifest !== 'object' || !Array.isArray(manifest.files)) {
    findings.push({ code: 'manifest-invalid', file: 'package.json', line: 1, message: 'package.json 缺少 files 数组' });
    return { root: rootAbs, runtime: [], dependencies: [], syntaxChecks: [], findings, ok: false };
  }

  const explicitJs = [];
  const directoryEntries = [];
  for (const raw of manifest.files) {
    if (typeof raw !== 'string' || raw.length === 0) {
      findings.push({ code: 'manifest-invalid', file: 'package.json', line: 1, message: 'files 含非字符串或空条目：' + String(raw) });
      continue;
    }
    if (looksLikeGlob(raw)) {
      findings.push({ code: 'manifest-unsupported', file: 'package.json', line: 1, message: '不支持 files glob/否定条目：' + raw });
      continue;
    }
    const rel = normalizeEntry(raw);
    if (rel === null) {
      findings.push({ code: 'manifest-invalid', file: 'package.json', line: 1, message: 'files 条目越出项目目录或格式非法：' + raw });
      continue;
    }
    const abs = path.join(rootAbs, ...rel.split('/'));
    let stat = null;
    try { stat = statSync(abs); } catch { stat = null; }
    if (stat !== null && stat.isDirectory()) {
      directoryEntries.push(rel);
    } else if (JS_FILE.test(rel)) {
      if (stat !== null && stat.isFile()) explicitJs.push(rel);
      else findings.push({ code: 'file-missing', file: rel, line: 1, message: 'package.json files 列出的运行文件不存在：' + rel });
    }
  }

  const explicitKeys = new Set(explicitJs.map(keyOf));
  const dirKeys = directoryEntries.map(keyOf);
  const isCovered = (rel) => {
    const key = keyOf(rel);
    if (explicitKeys.has(key)) return true;
    return dirKeys.some((dir) => dir === '' || dir === '.' || key === dir || key.startsWith(dir + '/'));
  };

  // Candidate "modules" roots: the conventional root directory plus every
  // modules segment named by manifest files. Root modules is scanned even when
  // package.json forgot to list it, so stale/unlisted files are caught.
  const moduleRoots = new Set();
  if (isDirectory(path.join(rootAbs, 'modules'))) moduleRoots.add('modules');
  for (const entry of explicitJs) {
    const moduleRoot = moduleRootOf(entry);
    if (moduleRoot !== null) moduleRoots.add(moduleRoot);
  }
  for (const entry of directoryEntries) {
    const moduleRoot = moduleRootOf(entry);
    if (moduleRoot !== null) moduleRoots.add(moduleRoot);
  }

  const discovered = new Map();
  const walk = (relDir) => {
    let entries;
    try {
      entries = readdirSync(path.join(rootAbs, ...relDir.split('/')), { withFileTypes: true });
    } catch (error) {
      findings.push({ code: 'scan-error', file: relDir, line: 1, message: '无法读取 modules 目录：' + error.message });
      return;
    }
    entries.sort((a, b) => compareText(a.name, b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const childRel = relDir + '/' + entry.name;
      if (entry.isDirectory()) walk(childRel);
      else if (entry.isFile() && JS_FILE.test(entry.name) && !discovered.has(keyOf(childRel))) discovered.set(keyOf(childRel), childRel);
    }
  };
  for (const moduleRoot of [...moduleRoots].sort(compareText)) walk(moduleRoot);

  const moduleFiles = [...discovered.values()].sort(compareText);
  for (const rel of moduleFiles) {
    if (!isCovered(rel)) {
      findings.push({ code: 'module-unlisted', file: rel, line: 1, message: 'modules 下的运行文件未列入 package.json files：' + rel });
    }
  }

  const runtime = [...explicitJs];
  const runtimeKeys = new Set(explicitJs.map(keyOf));
  for (const rel of moduleFiles) {
    if (!runtimeKeys.has(keyOf(rel))) {
      runtime.push(rel);
      runtimeKeys.add(keyOf(rel));
    }
  }

  const syntaxChecks = [];
  const dependencies = [];
  for (const rel of runtime) {
    const abs = path.join(rootAbs, ...rel.split('/'));
    let buffer;
    try {
      buffer = readFileSync(abs);
    } catch (error) {
      findings.push({ code: 'read-error', file: rel, line: 1, message: '无法读取运行文件：' + error.message });
      continue;
    }
    if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
      findings.push({ code: 'bom', file: rel, line: 1, message: '文件含 UTF-8 BOM' });
    }
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
    } catch {
      findings.push({ code: 'invalid-utf8', file: rel, line: 1, message: '文件不是合法 UTF-8' });
      text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(buffer);
    }
    checkTextStyle(rel, text, findings);

    const syntax = runSyntaxCheck(rel, abs);
    syntaxChecks.push({ file: rel, status: syntax.status, ok: syntax.ok });
    if (!syntax.ok) {
      findings.push({ code: 'syntax', file: rel, line: syntaxErrorLine(syntax.stderr) || 1, message: syntaxSummary(syntax.stderr, syntax.error) });
    }

    const scanned = scanRuntime(text, rel);
    findings.push(...scanned.findings);
    for (const dep of scanned.dependencies) {
      if (!isRelativeSpecifier(dep.specifier)) continue;
      const record = { file: rel, kind: dep.kind, specifier: dep.specifier, line: dep.line, target: null };
      dependencies.push(record);
      const checked = checkDependency(rootAbs, rel, { specifier: dep.specifier, kind: dep.kind, line: record.line }, isCovered);
      record.target = checked.target;
      if (checked.finding !== null) findings.push(checked.finding);
    }
  }

  checkCycles(dependencies, findings);
  findings.sort((a, b) => compareText(a.file, b.file) || a.line - b.line || compareText(a.code, b.code) || compareText(a.message, b.message));
  return { root: rootAbs, runtime, dependencies, syntaxChecks, findings, ok: findings.length === 0 };
}

const USAGE = [
  '用法：node tools/quality.mjs [--root <项目目录>]',
  '默认检查脚本上一级目录；只读取 package.json files 列出的 JS 文件与 modules 目录。',
  '退出码：0 通过；1 发现问题；2 用法或致命错误。',
].join('\n');

function parseArgs(argv) {
  let root = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return { help: true, root: null };
    if (arg === '--root') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) throw new Error('--root 缺少目录参数');
      root = argv[++i];
    } else if (arg.startsWith('--root=')) {
      root = arg.slice('--root='.length);
      if (root === '') throw new Error('--root 缺少目录参数');
    } else {
      throw new Error('未知参数：' + arg);
    }
  }
  return { help: false, root };
}

function runCli(argv) {
  try {
    const options = parseArgs(argv);
    if (options.help) {
      console.log(USAGE);
      return 0;
    }
    const result = checkProject(options.root === null ? DEFAULT_ROOT : path.resolve(options.root));
    for (const f of result.findings) {
      console.log(f.file + ':' + f.line + ': [' + f.code + '] ' + f.message);
    }
    const passed = result.syntaxChecks.filter((check) => check.ok).length;
    const summary = '运行文件 ' + result.runtime.length + ' 个，node --check 通过 ' + passed + '/' + result.syntaxChecks.length + '，相对依赖 ' + result.dependencies.length + ' 个，问题 ' + result.findings.length + ' 个。';
    if (result.ok) {
      console.log('质量检查通过：' + summary);
      return 0;
    }
    console.log('质量检查失败：' + summary);
    return 1;
  } catch (error) {
    console.error('quality: ' + error.message);
    console.error(USAGE);
    return 2;
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
const selfPath = fileURLToPath(import.meta.url);
const isMain = invokedPath !== '' && (foldCase ? invokedPath.toLowerCase() === selfPath.toLowerCase() : invokedPath === selfPath);
if (isMain) process.exitCode = runCli(process.argv.slice(2));
