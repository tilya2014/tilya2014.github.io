/**
 * core/highlight.js
 *
 * Tiny JavaScript syntax highlighter for the script editor.
 * Tokenises source into spans and returns escaped HTML.
 *
 * Design notes:
 *  - Pure function, no Vue imports — like the rest of core/.
 *  - Output is meant to be rendered behind a transparent <textarea>
 *    (see components/ScriptEditor.js) so highlighting and editing
 *    share one set of pixels.
 *  - The same scanning rules as core/formatCode.js apply: strings,
 *    template literals, comments and regexes are never mistaken for
 *    code, so highlighting can't "leak" across a quote.
 */

const KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const',
  'continue', 'debugger', 'default', 'delete', 'do', 'else',
  'export', 'extends', 'finally', 'for', 'function', 'if',
  'import', 'in', 'instanceof', 'let', 'new', 'of', 'return',
  'static', 'super', 'switch', 'this', 'throw', 'try', 'typeof',
  'var', 'void', 'while', 'with', 'yield',
]);

const LITERALS = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity']);

const IDENT_START = /[A-Za-z_$]/;
const IDENT_PART = /[A-Za-z0-9_$]/;
const DIGIT = /[0-9]/;

/** Keywords after which a `/` starts a regex literal, not division. */
const REGEX_KEYWORDS =
  /(?:^|[^.\w])(return|typeof|instanceof|in|of|new|delete|void|case|do|else|yield|throw)$/;

/**
 * Highlight JavaScript source and return an HTML string.
 * All text is HTML-escaped; the caller must NOT escape again.
 *
 * @param {string} source
 * @returns {string} HTML safe for v-html
 */
export function highlightJavaScript(source) {
  if (typeof source !== 'string' || source.length === 0) return '';

  const out = [];
  const n = source.length;
  let i = 0;

  while (i < n) {
    const ch = source[i];

    /* --- comments ------------------------------------------------- */
    if (ch === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i);
      const stop = end === -1 ? n : end;
      out.push(span('tok-comment', source.slice(i, stop)));
      i = stop;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      out.push(span('tok-comment', source.slice(i, stop)));
      i = stop;
      continue;
    }

    /* --- strings -------------------------------------------------- */
    if (ch === '"' || ch === "'") {
      const end = skipString(source, i);
      out.push(span('tok-string', source.slice(i, end)));
      i = end;
      continue;
    }

    /* --- template literals ---------------------------------------- */
    if (ch === '`') {
      const end = skipTemplate(source, i);
      out.push(span('tok-string', source.slice(i, end)));
      i = end;
      continue;
    }

    /* --- regex literals ------------------------------------------- */
    if (ch === '/' && isRegexPosition(source, i)) {
      const end = skipRegex(source, i);
      if (end !== -1) {
        out.push(span('tok-string', source.slice(i, end)));
        i = end;
        continue;
      }
    }

    /* --- numbers --------------------------------------------------- */
    if (DIGIT.test(ch) || (ch === '.' && DIGIT.test(source[i + 1] ?? ''))) {
      const end = skipNumber(source, i);
      out.push(span('tok-number', source.slice(i, end)));
      i = end;
      continue;
    }

    /* --- identifiers & keywords ------------------------------------ */
    if (IDENT_START.test(ch)) {
      let j = i + 1;
      while (j < n && IDENT_PART.test(source[j])) j++;
      const word = source.slice(i, j);
      const cls = KEYWORDS.has(word)
        ? 'tok-keyword'
        : LITERALS.has(word)
          ? 'tok-number'
          : 'tok-ident';
      out.push(span(cls, word));
      i = j;
      continue;
    }

    /* --- punctuation / whitespace: one char, escaped --------------- */
    out.push(escapeHtml(ch));
    i++;
  }

  return out.join('');
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function span(cls, text) {
  return `<span class="${cls}">${escapeHtml(text)}</span>`;
}

function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Index just past the quoted string starting at `text[i]`. */
function skipString(text, i) {
  const quote = text[i];
  i++;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '\n') return i; // unterminated — stop at line end
    if (ch === quote) return i + 1;
    i++;
  }
  return i;
}

/** Index just past the template literal starting at the backtick in `text[i]`. */
function skipTemplate(text, i) {
  i++; // opening backtick
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') return i + 1;
    if (ch === '$' && text[i + 1] === '{') {
      i = skipInterpolation(text, i + 2);
      continue;
    }
    i++;
  }
  return i;
}

/** Skip `${ ... }` body (index just after `${`), past the matching `}`. */
function skipInterpolation(text, i) {
  let depth = 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = skipString(text, i);
      continue;
    }
    if (ch === '`') {
      i = skipTemplate(text, i);
      continue;
    }
    if (ch === '{') {
      depth++;
      i++;
      continue;
    }
    if (ch === '}') {
      depth--;
      i++;
      if (depth === 0) return i;
      continue;
    }
    i++;
  }
  return i;
}

/** Index just past the number literal starting at `text[i]`. */
function skipNumber(text, i) {
  const n = text.length;
  // Hex / binary / octal
  if (text[i] === '0' && /[xXoObB]/.test(text[i + 1] ?? '')) {
    let j = i + 2;
    while (j < n && /[0-9a-fA-F_]/.test(text[j])) j++;
    return finishNumber(text, j);
  }
  let j = i;
  while (j < n && /[0-9_]/.test(text[j])) j++;
  if (text[j] === '.') {
    j++;
    while (j < n && /[0-9_]/.test(text[j])) j++;
  }
  if (/[eE]/.test(text[j] ?? '')) {
    let k = j + 1;
    if (/[+-]/.test(text[k] ?? '')) k++;
    if (DIGIT.test(text[k] ?? '')) {
      k++;
      while (k < n && DIGIT.test(text[k])) k++;
      j = k;
    }
  }
  return finishNumber(text, j);
}

function finishNumber(text, j) {
  return text[j] === 'n' ? j + 1 : j; // BigInt suffix
}

/** Index just past the regex literal starting at the `/` in `text[i]`. */
function skipRegex(text, i) {
  let j = i + 1;
  let inClass = false;
  while (j < text.length) {
    const ch = text[j];
    if (ch === '\\') {
      j += 2;
      continue;
    }
    if (ch === '\n') return -1; // not a regex — it was division
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      j++;
      while (j < text.length && /[a-z]/.test(text[j])) j++; // flags
      return j;
    }
    j++;
  }
  return -1;
}

/** True when a `/` at `text[i]` should be read as a regex literal. */
function isRegexPosition(text, i) {
  const before = text.slice(0, i).trimEnd();
  if (before === '') return true;
  const last = before[before.length - 1];
  if ('(,=:[!&|?{};+-*%~^<>'.includes(last)) return true;
  return REGEX_KEYWORDS.test(before);
}
