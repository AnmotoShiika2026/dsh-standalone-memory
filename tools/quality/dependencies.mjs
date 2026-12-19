// Lexical coverage of literal JS module references; not a sandbox or a full parser.
const BACKTICK = String.fromCharCode(96);

function lineLocator(source) {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    const code = source.charCodeAt(i);
    if (code === 13) {
      if (source.charCodeAt(i + 1) === 10) i++;
      starts.push(i + 1);
    } else if (code === 10 || code === 0x2028 || code === 0x2029) {
      starts.push(i + 1);
    }
  }
  return (index) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid] <= index) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
}

function decodeString(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c !== '\\') { out += c; continue; }
    const n = raw[++i];
    if (n === undefined) break;
    if (n === '\n') continue;
    if (n === '\r') { if (raw[i + 1] === '\n') i++; continue; }
    if (n === 'n') out += '\n';
    else if (n === 'r') out += '\r';
    else if (n === 't') out += '\t';
    else if (n === 'b') out += '\b';
    else if (n === 'f') out += '\f';
    else if (n === 'v') out += '\v';
    else if (n === '0') out += '\0';
    else if (n === 'x') {
      const hex = raw.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) { out += String.fromCharCode(parseInt(hex, 16)); i += 2; }
      else out += 'x';
    } else if (n === 'u') {
      if (raw[i + 1] === '{') {
        const end = raw.indexOf('}', i + 2);
        const hex = end === -1 ? '' : raw.slice(i + 2, end);
        const code = /^[0-9a-fA-F]+$/.test(hex) ? parseInt(hex, 16) : NaN;
        if (Number.isFinite(code) && code <= 0x10ffff) { out += String.fromCodePoint(code); i = end; }
        else out += 'u';
      } else {
        const hex = raw.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) { out += String.fromCharCode(parseInt(hex, 16)); i += 4; }
        else out += 'u';
      }
    } else out += n;
  }
  return out;
}

const REGEX_PREFIX_WORDS = new Set(['return', 'throw', 'case', 'delete', 'void', 'typeof', 'instanceof', 'in', 'of', 'new', 'yield', 'await', 'else', 'do', 'extends', 'default']);
const CONTROL_PAREN_WORDS = new Set(['if', 'while', 'for', 'with', 'switch', 'catch']);
const WHITESPACE = /\s/;

const isWordStart = (code) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36 || code > 127;
const isWordPart = (code) => isWordStart(code) || (code >= 48 && code <= 57);

// A small JS lexer. It only needs to distinguish code from comments, strings,
// template text, regular expressions and template expressions so that literal
// module specifiers in real code are found without false hits in decoys.
function tokenize(source) {
  const tokens = [];
  const n = source.length;
  let i = 0;
  let regexAllowed = true;
  const parens = [];

  if (source.startsWith('#!')) {
    while (i < n && source[i] !== '\n' && source[i] !== '\r') i++;
  }

  const emit = (type, value, start) => {
    const prev = tokens.length > 0 ? tokens[tokens.length - 1] : undefined;
    tokens.push({ type, value, start });
    if (type === 'punct') {
      if (value === '(') {
        parens.push(prev !== undefined && prev.type === 'word' && CONTROL_PAREN_WORDS.has(prev.value));
        regexAllowed = true;
      } else if (value === ')') {
        regexAllowed = parens.pop() === true;
      } else if (value === ']' || value === '++' || value === '--') {
        regexAllowed = false;
      } else {
        // A closing brace is assumed to end a block; this is the safer choice for
        // a regex that starts the next statement.
        regexAllowed = true;
      }
    } else if (type === 'word') {
      const afterDot = prev !== undefined && prev.type === 'punct' && prev.value === '.';
      regexAllowed = !afterDot && REGEX_PREFIX_WORDS.has(value);
    } else {
      regexAllowed = false;
    }
  };

  const readQuoted = (quote) => {
    const start = i;
    i++;
    let raw = '';
    while (i < n) {
      const c = source[i];
      if (c === '\\') {
        if (i + 1 < n) {
          raw += c + source[i + 1];
          i += 2;
          if (source[i - 1] === '\r' && source[i] === '\n') { raw += '\n'; i++; }
        } else i++;
        continue;
      }
      if (c === quote) { i++; break; }
      if (c === '\n' || c === '\r') break;
      raw += c;
      i++;
    }
    emit('string', decodeString(raw), start);
  };

  const readRegex = () => {
    const start = i;
    i++;
    let inClass = false;
    let closed = false;
    while (i < n) {
      const c = source[i];
      if (c === '\\') { i += 2; continue; }
      if (c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029') break;
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) { i++; closed = true; break; }
      i++;
    }
    if (closed) {
      while (i < n && /[A-Za-z]/.test(source[i])) i++;
    }
    emit('regex', null, start);
  };

  const readTemplate = () => {
    const start = i;
    i++;
    let chunk = '';
    let hadExpression = false;
    while (i < n) {
      const c = source[i];
      if (c === '\\') {
        if (i + 1 < n) {
          chunk += c + source[i + 1];
          i += 2;
          if (source[i - 1] === '\r' && source[i] === '\n') { chunk += '\n'; i++; }
        } else i++;
        continue;
      }
      if (c === BACKTICK) {
        i++;
        if (hadExpression) emit('template', null, i);
        else emit('string', decodeString(chunk), start);
        return;
      }
      if (c === '$' && source[i + 1] === '{') {
        hadExpression = true;
        emit('template', null, start);
        i += 2;
        regexAllowed = true;
        scan(true);
        regexAllowed = false;
        chunk = '';
        continue;
      }
      chunk += c;
      i++;
    }
    if (hadExpression) emit('template', null, start);
    else emit('string', decodeString(chunk), start);
  };

  const scan = (untilBrace) => {
    let braceDepth = 0;
    while (i < n) {
      const ch = source[i];
      if (WHITESPACE.test(ch)) { i++; continue; }
      if (ch === '/' && source[i + 1] === '/') {
        i += 2;
        while (i < n && source[i] !== '\n' && source[i] !== '\r' && source[i] !== '\u2028' && source[i] !== '\u2029') i++;
        continue;
      }
      if (ch === '/' && source[i + 1] === '*') {
        i += 2;
        while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++;
        if (i < n) i += 2;
        continue;
      }
      if (ch === '{') {
        braceDepth++;
        emit('punct', '{', i);
        i++;
        continue;
      }
      if (ch === '}') {
        if (untilBrace && braceDepth === 0) {
          emit('punct', '}', i);
          i++;
          return;
        }
        if (braceDepth > 0) braceDepth--;
        emit('punct', '}', i);
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") { readQuoted(ch); continue; }
      if (ch === BACKTICK) { readTemplate(); continue; }
      if (ch === '/' && regexAllowed) { readRegex(); continue; }
      if ((ch >= '0' && ch <= '9') || (ch === '.' && source[i + 1] >= '0' && source[i + 1] <= '9')) {
        const start = i;
        const next = source[i + 1];
        if (ch === '0' && (next === 'x' || next === 'X' || next === 'b' || next === 'B' || next === 'o' || next === 'O')) {
          i += 2;
          while (i < n && /[0-9a-fA-F_]/.test(source[i])) i++;
        } else {
          while (i < n && /[0-9_]/.test(source[i])) i++;
          if (source[i] === '.') {
            i++;
            while (i < n && /[0-9_]/.test(source[i])) i++;
          }
          if (source[i] === 'e' || source[i] === 'E') {
            i++;
            if (source[i] === '+' || source[i] === '-') i++;
            while (i < n && /[0-9_]/.test(source[i])) i++;
          }
        }
        if (source[i] === 'n') i++;
        emit('number', source.slice(start, i), start);
        continue;
      }
      if (isWordStart(source.charCodeAt(i))) {
        const start = i;
        i++;
        while (i < n && isWordPart(source.charCodeAt(i))) i++;
        emit('word', source.slice(start, i), start);
        continue;
      }
      if (ch === '+' && source[i + 1] === '+') { emit('punct', '++', i); i += 2; continue; }
      if (ch === '-' && source[i + 1] === '-') { emit('punct', '--', i); i += 2; continue; }
      emit('punct', ch, i);
      i++;
    }
  };

  scan(false);
  return tokens;
}

const isPunct = (tok, value) => tok !== undefined && tok.type === 'punct' && tok.value === value;
const isWord = (tok, value) => tok !== undefined && tok.type === 'word' && tok.value === value;

function isLiteralCall(tokens, argIndex, allowOptions) {
  const after = tokens[argIndex + 1];
  if (isPunct(after, ')')) return true;
  if (isPunct(after, ',')) return allowOptions || isPunct(tokens[argIndex + 2], ')');
  return false;
}

// Called with the token after "import": find "from <string>" at the top level.
function findFromSpecifier(tokens, start) {
  let depth = 0;
  for (let j = start; j < tokens.length; j++) {
    const t = tokens[j];
    if (t.type === 'punct') {
      if (t.value === '{') depth++;
      else if (t.value === '}') { depth--; if (depth < 0) return null; }
      else if (depth === 0 && (t.value === ';' || t.value === '(' || t.value === ')' || t.value === '=')) return null;
    } else if (t.type === 'word' && depth === 0) {
      if (t.value === 'from') {
        const next = tokens[j + 1];
        if (next !== undefined && next.type === 'string') return next;
      } else if (t.value === 'import' || t.value === 'export' || t.value === 'const' || t.value === 'let' || t.value === 'var' || t.value === 'function' || t.value === 'class' || t.value === 'return' || t.value === 'if' || t.value === 'for' || t.value === 'while') {
        return null;
      }
    }
  }
  return null;
}

// Extract every static relative module specifier. Non-literal import()/require()
// arguments are deliberately not treated as dependencies.
function collectDependencies(tokens) {
  const found = [];
  const add = (specifier, kind, start) => found.push({ specifier, kind, start });
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type !== 'word') continue;
    const prev = tokens[i - 1];
    if (prev !== undefined && prev.type === 'punct' && prev.value === '.') continue;
    if (tok.value === 'require') {
      if (isPunct(tokens[i + 1], '(')) {
        const arg = tokens[i + 2];
        if (arg !== undefined && arg.type === 'string' && isLiteralCall(tokens, i + 2, false)) add(arg.value, 'require', arg.start);
      } else if (isPunct(tokens[i + 1], '.') && isWord(tokens[i + 2], 'resolve') && isPunct(tokens[i + 3], '(')) {
        const arg = tokens[i + 4];
        if (arg !== undefined && arg.type === 'string' && isLiteralCall(tokens, i + 4, false)) add(arg.value, 'require-resolve', arg.start);
      }
    } else if (tok.value === 'import') {
      const next = tokens[i + 1];
      if (isPunct(next, '(')) {
        const arg = tokens[i + 2];
        if (arg !== undefined && arg.type === 'string' && isLiteralCall(tokens, i + 2, true)) add(arg.value, 'dynamic-import', arg.start);
      } else if (next === undefined || isPunct(next, '.') || isPunct(next, ':')) {
        continue;
      } else if (next.type === 'string') {
        add(next.value, 'import', next.start);
      } else {
        const spec = findFromSpecifier(tokens, i + 1);
        if (spec !== null) add(spec.value, 'import', spec.start);
      }
    } else if (tok.value === 'export') {
      const next = tokens[i + 1];
      if (isPunct(next, '*')) {
        let j = i + 2;
        if (isWord(tokens[j], 'as')) {
          j++;
          if (tokens[j] !== undefined && (tokens[j].type === 'word' || tokens[j].type === 'string')) j++;
        }
        if (isWord(tokens[j], 'from') && tokens[j + 1] !== undefined && tokens[j + 1].type === 'string') add(tokens[j + 1].value, 'export', tokens[j + 1].start);
      } else if (isPunct(next, '{')) {
        let j = i + 2;
        let depth = 1;
        while (j < tokens.length && depth > 0) {
          if (isPunct(tokens[j], '{')) depth++;
          else if (isPunct(tokens[j], '}')) depth--;
          j++;
        }
        if (depth === 0 && isWord(tokens[j], 'from') && tokens[j + 1] !== undefined && tokens[j + 1].type === 'string') add(tokens[j + 1].value, 'export', tokens[j + 1].start);
      }
    }
  }
  return found;
}

// Match direct members, optional chains and constant bracket notation only.
// This is a review aid, not alias resolution or a JavaScript sandbox.
function member(tokens, i) {
  const optional = isPunct(tokens[i], '?') && isPunct(tokens[i+1], '.');
  if (optional) i += 2;
  if (isPunct(tokens[i], '[') && tokens[i+1]?.type === 'string' && isPunct(tokens[i+2], ']')) {
    return {key:tokens[i+1].value, next:i+3};
  }
  if (!optional && !isPunct(tokens[i++], '.')) return;
  if (tokens[i]?.type === 'word') return {key:tokens[i].value, next:i+1};
}

const rawContext = new Set(['get', 'inject', 'effect']);
const hostPackage = /^(?:@deepseek-ai\/dsh(?:-[^/]+)?|cordis|@cordisjs\/[^/]+)(?:\/|$)/;

function hostFindings(tokens, dependencies, locate, file) {
  const findings = [];
  const report = (line, code, message) => findings.push({file, line, code, message});
  for (const {line, specifier} of dependencies) {
    if (hostPackage.test(specifier)) report(line, 'host-import', `宿主包 ${specifier} 只允许由 modules/host 接入`);
  }
  for (const [i, token] of tokens.entries()) {
    if (isWord(token, 'ctx')) {
      const access = member(tokens, i+1);
      const key = access?.key;
      if (file === 'client.js' && key === 'get') {
        const arg = access.next + 1;
        if (isPunct(tokens[access.next], '(') && tokens[arg]?.type === 'string' &&
            ['slots','connection'].includes(tokens[arg].value) && isPunct(tokens[arg+1], ')')) continue;
      }
      if (rawContext.has(key)) report(locate(token.start), 'host-context', `ctx.${key} 应通过 modules/host 调用`);
    } else if (isWord(token, 'process')) {
      const env = member(tokens, i+1);
      if (env?.key === 'env' && member(tokens, env.next)?.key === 'DSH_HOME') {
        report(locate(token.start), 'host-home', 'DSH_HOME 应通过 modules/host 解析');
      }
    }
  }
  return findings;
}

export function scanRuntime(source, file) {
  const locate = lineLocator(source);
  const tokens = tokenize(source);
  const dependencies = collectDependencies(tokens).map(dep => ({...dep, line: locate(dep.start)}));
  const findings = !file || file.startsWith('modules/host/') ? [] : hostFindings(tokens, dependencies, locate, file);
  return {dependencies, findings};
}

export function scanDependencies(source) {
  return scanRuntime(source).dependencies;
}
