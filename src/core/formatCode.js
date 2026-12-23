/**
 * core/formatCode.js
 *
 * Lightweight, dependency-free JavaScript source formatter.
 *
 * It re-indents code WITHOUT changing any characters other than
 * leading/trailing whitespace of code lines — strings, template
 * literals and comments are never touched. Unlike a full printer
 * (Prettier) it never splits or joins lines, so it cannot alter
 * program semantics. It is best-effort by design; users can always
 * undo.
 *
 * Pure module — no Vue imports, unit-testable in isolation.
 */

const OPENERS = '({[';
const CLOSERS = ')}]';

/** Keywords after which a `/` starts a regex literal, not division. */
const REGEX_KEYWORDS =
  /(?:^|[^.\w])(return|typeof|instanceof|in|of|new|delete|void|case|do|else|yield|throw)$/;

/**
 * Format JavaScript source: normalises indentation only.
 *
 * @param {string} source
 * @param {{ indent?: string }} [options] `indent` unit — defaults to
 *   2 spaces, or a tab when the source already uses tabs.
 * @returns {string} formatted source (always ends with a newline)
 */
export function formatJavaScript(source, options = {}) {
  if (typeof source !== 'string') return source;

  const indentUnit = options.indent ?? (/^\t/m.test(source) ? '\t' : '  ');
  const lines = source.replace(/\r\n?/g, '\n').split('\n');

  // Carried across lines: multi-line block comments and template literals.
  const state = { inBlockComment: false, inTemplate: false };

  let depth = 0;
  let prevBlank = false;
  const out = [];

  for (const rawLine of lines) {
    // A line that STARTS inside a block comment or template literal is
    // protected content — never trim or re-indent it, or we would change
    // the string/comment value.
    const wasInside = state.inBlockComment || state.inTemplate;
    const trimmed = rawLine.trim();

    // Scan first so cross-line state (comment/template ends) updates.
    const { opens, closes } = scanLine(wasInside ? rawLine : trimmed, state);

    if (wasInside) {
      out.push(rawLine);
      prevBlank = false;
      continue;
    }

    // Collapse runs of blank lines into a single blank line.
    if (trimmed === '') {
      if (!prevBlank && out.length > 0) out.push('');
      prevBlank = true;
      continue;
    }
    prevBlank = false;

    // Lines that START with a closing token belong one level shallower
    // (`}` closes the block opened by its partner). Net open/close change
    // for the whole line is applied afterwards, which makes `} else {`
    // and `});` fall into place naturally.
    const lineDepth = Math.max(0, depth - (CLOSERS.includes(trimmed[0]) ? 1 : 0));
    out.push(indentUnit.repeat(lineDepth) + trimmed);
    depth = Math.max(0, depth + opens - closes);
  }

  // Strip leading/trailing blank lines, end with exactly one newline.
  while (out.length && out[0] === '') out.shift();
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.length ? out.join('\n') + '\n' : '';
}

/* ------------------------------------------------------------------ */
/* Scanning helpers — they only COUNT braces outside strings,         */
/* comments, templates and regexes; they never modify the text.       */
/* ------------------------------------------------------------------ */

/**
 * Scan one line of code, updating cross-line state.
 * @returns {{ opens: number, closes: number }} net bracket deltas
 */
function scanLine(text, state) {
  // Resume inside a multi-line block comment: skip to its end.
  if (state.inBlockComment) {
    const end = text.indexOf('*/');
    if (end === -1) return { opens: 0, closes: 0 };
    state.inBlockComment = false;
    text = text.slice(end + 2);
  }

  // Resume inside a multi-line template literal.
  if (state.inTemplate) {
    scanTemplateTail(text, state);
    return { opens: 0, closes: 0 };
  }

  let opens = 0;
  let closes = 0;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    // Line comment: nothing after it matters.
    if (ch === '/' && text[i + 1] === '/') break;

    // Block comment.
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) {
        state.inBlockComment = true;
        break;
      }
      i = end + 2;
      continue;
    }

    // Quoted string.
    if (ch === '"' || ch === "'") {
      i = skipString(text, i);
      continue;
    }

    // Template literal (possibly multi-line, with ${...} holes).
    if (ch === '`') {
      i = skipTemplate(text, i, state);
      continue;
    }

    // Regex literal — only where a value is expected.
    if (ch === '/' && isRegexPosition(text, i)) {
      const end = skipRegex(text, i);
      if (end !== -1) {
        i = end;
        continue;
      }
    }

    if (OPENERS.includes(ch)) opens++;
    else if (CLOSERS.includes(ch)) closes++;
    i++;
  }

  return { opens, closes };
}

/** Skip a quoted string starting at `text[i]`; returns index after it. */
function skipString(text, i) {
  const quote = text[i];
  i++;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i++;
  }
  return i; // unterminated on this line — treat rest as string
}

/**
 * Skip a template literal starting at the backtick in `text[i]`.
 * Sets state.inTemplate when the literal continues past the line.
 */
function skipTemplate(text, i, state) {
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
  state.inTemplate = true;
  return i;
}

/**
 * Continue scanning a template that was left open on a previous line.
 * Stops (state.inTemplate = false) at the closing backtick.
 */
function scanTemplateTail(text, state) {
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') {
      state.inTemplate = false;
      return;
    }
    if (ch === '$' && text[i + 1] === '{') {
      i = skipInterpolation(text, i + 2);
      continue;
    }
    i++;
  }
}

/**
 * Skip `${ ... }` interpolation content (index just after `${`),
 * honouring nested braces, strings and templates. Returns index
 * after the matching `}`.
 */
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
      const state = { inBlockComment: false, inTemplate: false };
      i = skipTemplate(text, i, state);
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

/** Skip a regex literal starting at the `/` in `text[i]`. */
function skipRegex(text, i) {
  let j = i + 1;
  let inClass = false;
  while (j < text.length) {
    const ch = text[j];
    if (ch === '\\') {
      j += 2;
      continue;
    }
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      j++;
      while (j < text.length && /[a-z]/.test(text[j])) j++; // flags
      return j;
    }
    j++;
  }
  return -1; // no closing slash — it was division after all
}

/** True when a `/` at `text[i]` should be read as a regex literal. */
function isRegexPosition(text, i) {
  const before = text.slice(0, i).trimEnd();
  if (before === '') return true;
  const last = before[before.length - 1];
  if ('(,=:[!&|?{};+-*%~^<>'.includes(last)) return true;
  return REGEX_KEYWORDS.test(before);
}
