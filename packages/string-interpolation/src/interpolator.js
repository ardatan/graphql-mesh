import JsonPointer from 'json-pointer';
import lodashGet from 'lodash.get';
import {
  applyArrowMethods,
  canStartStringLiteral,
  evalPath,
  needsFallback,
  parseConnectorsLiteralArg,
  splitArrowMethods,
  splitFallbackOperator,
} from '@graphql-mesh/json-selection';
import { defaultModifiers } from './modifiers/index.js';
import { defaultOptions } from './statics/DefaultOptions.js';

/** JSON number including optional fraction and exponent (`1e3`, `-2.5E+1`). */
const JSON_NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** Whether a fallback RHS (or nested left) is a literal rather than a selection path. */
function isFallbackLiteral(trimmed) {
  return (
    trimmed.startsWith('"') ||
    trimmed.startsWith("'") ||
    trimmed === 'null' ||
    trimmed === 'true' ||
    trimmed === 'false' ||
    JSON_NUMBER_RE.test(trimmed) ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[')
  );
}

/**
 * Match `$request.headers.<name>` / `request.headers.<name>` (and bracket form).
 * Other `$request…` / `request…` shapes are out of scope for Mesh string interpolation.
 * Double-quoted brackets may contain apostrophes; single-quoted may contain `"`.
 */
function matchRequestHeaderName(prop) {
  const dotted = /^\$?request\.headers\.([^.[\]]+)$/.exec(prop);
  if (dotted) {
    return dotted[1];
  }
  const singleQuoted = /^\$?request\.headers\['([^'[\]]*)'\]$/.exec(prop);
  if (singleQuoted) {
    return singleQuoted[1];
  }
  const doubleQuoted = /^\$?request\.headers\["([^"[\]]*)"\]$/.exec(prop);
  if (doubleQuoted) {
    return doubleQuoted[1];
  }
  return null;
}

/**
 * Match a `$request.headers…` / `request.headers…` prefix and optional remainder
 * (`->…` method chain or `#/pointer`). Used when methods with args prevent
 * `splitArrowMethods` from peeling the key down to a bare header name.
 */
function matchRequestHeaderPrefix(key) {
  // Dotted / bracket names stop before `->` / `#`. Header names may include hyphens
  // (`x-token`); do not treat `-` as a terminator (only the `->` method marker).
  const root = /^\$?request\.headers/.exec(key);
  if (!root) {
    return null;
  }
  let i = root[0].length;
  let name;
  if (key[i] === '.') {
    i++;
    const start = i;
    while (i < key.length && !key.startsWith('->', i) && key[i] !== '#') {
      if (key[i] === '[' || key[i] === ']') {
        return null;
      }
      i++;
    }
    name = key.slice(start, i);
  } else if (key.startsWith("['", i) || key.startsWith('["', i)) {
    const quote = key[i + 1];
    const close = `']`;
    const closeDq = `"]`;
    const endToken = quote === "'" ? close : closeDq;
    const endIdx = key.indexOf(endToken, i + 2);
    if (endIdx < 0) {
      return null;
    }
    name = key.slice(i + 2, endIdx);
    i = endIdx + endToken.length;
  } else {
    return null;
  }
  if (!name) {
    return null;
  }
  const rest = key.slice(i);
  if (rest && !rest.startsWith('->') && !rest.startsWith('#')) {
    return null;
  }
  return { name, remainder: rest };
}

function isRequestHeadersKey(key) {
  return /^\$?request\.headers(?:\.|\[|$)/.test(key);
}

/**
 * Split `prop#/json/pointer` without treating `#` inside bracket keys as a
 * pointer start (`$request.headers['x#tenant']` stays one property path).
 * Quotes only apply inside `[…]`; an apostrophe in a dotted name such as
 * `headers.x'tenant#/0` remains a normal character so `#` still starts the pointer.
 */
function splitKeyAndJsonPointer(key) {
  let inBracket = false;
  let inQuote = null;
  for (let i = 0; i < key.length; i++) {
    const c = key[i];
    if (inQuote) {
      if (c === '\\' && i + 1 < key.length) {
        i++;
        continue;
      }
      if (c === inQuote) {
        inQuote = null;
      }
      continue;
    }
    if (inBracket) {
      if (c === '"' || c === "'") {
        inQuote = c;
        continue;
      }
      if (c === ']') {
        inBracket = false;
      }
      continue;
    }
    if (c === '[') {
      inBracket = true;
      continue;
    }
    if (c === '#') {
      return [key.slice(0, i), key.slice(i + 1)];
    }
  }
  return [key, undefined];
}

/** Normalize a header value into a multi-value array (`[]` when missing). */
function asHeaderValueList(value) {
  if (value == null) {
    return [];
  }
  if (Array.isArray(value)) {
    return value;
  }
  return [value];
}

/**
 * Case-insensitive header lookup from Fetch `Headers` (`context.request.headers`)
 * or a legacy plain-object `context.headers`. Always returns an array of values.
 * Connect `from:` reuses the Fetch → plain-request → plain-context chain via the
 * exported `headerValuesFrom*` helpers (empty Fetch strings fall through there).
 */
export function getRequestHeaderValues(data, name) {
  // Exact `$request…` on resolver data wins (same as `$env` / `$context` overrides).
  const explicit = lodashGet(data, `$request.headers`);
  if (explicit != null) {
    if (typeof explicit.get === 'function') {
      return headerValuesFromFetchHeaders(explicit, name);
    }
    if (typeof explicit === 'object') {
      return headerValuesFromPlainObject(explicit, name);
    }
  }

  const context = data.context ?? data.$context;
  if (context == null || typeof context !== 'object') {
    return [];
  }

  const requestHeaders = context.request?.headers;
  if (requestHeaders != null && typeof requestHeaders.get === 'function') {
    const fromFetch = headerValuesFromFetchHeaders(requestHeaders, name);
    if (fromFetch.length > 0) {
      return fromFetch;
    }
    // Fall through: gateways often set plain `context.headers` while
    // `context.request` is a Fetch Request whose Headers bag may omit values
    // that were copied onto the plain object (e.g. WS upgrade / plugin inject).
  } else if (requestHeaders != null && typeof requestHeaders === 'object') {
    const fromRequestPlain = headerValuesFromPlainObject(requestHeaders, name);
    if (fromRequestPlain.length > 0) {
      return fromRequestPlain;
    }
  }

  if (context.headers != null && typeof context.headers === 'object') {
    return headerValuesFromPlainObject(context.headers, name);
  }

  return [];
}

function isTemplateSpace(ch) {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

/**
 * Expand standalone Connectors literals outside `{...}`: `$("Charles")`, `$(true)`, `$(42)`.
 * Quoted `$("...")` inside braced templates stays for expression evaluation so
 * `{$args.id ?? $("unknown")}` is not turned into a bare identifier lookup.
 */
function expandConnectorsLiteralsOutsideBraces(template) {
  let out = '';
  let depth = 0;
  for (let i = 0; i < template.length; i++) {
    const ch = template[i];
    if (ch === '{') {
      depth++;
      out += ch;
      continue;
    }
    if (ch === '}' && depth > 0) {
      depth--;
      out += ch;
      continue;
    }
    if (depth === 0 && ch === '$' && template[i + 1] === '(') {
      const expanded = readConnectorsLiteral(template, i + 1);
      if (expanded) {
        out += expanded.value;
        i = expanded.next - 1;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

/**
 * `openParen` is the index of `(` in `$(...)`. Returns null when it is not a literal.
 * `quoted` is true for `$("…")` / `$('…')` so numeric contents stay strings.
 */
function readConnectorsLiteral(template, openParen) {
  let i = openParen + 1;
  while (isTemplateSpace(template[i])) i++;
  if (i >= template.length) return null;
  const quote = template[i];
  if (quote === '"' || quote === "'") {
    i++;
    let value = '';
    while (i < template.length) {
      const ch = template[i];
      if (ch === '\\' && i + 1 < template.length) {
        value += template[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) {
        i++;
        break;
      }
      value += ch;
      i++;
    }
    while (isTemplateSpace(template[i])) i++;
    if (template[i] !== ')') return null;
    return { value, next: i + 1, quoted: true };
  }
  for (const word of ['true', 'false', 'null']) {
    if (!template.startsWith(word, i)) continue;
    let j = i + word.length;
    while (isTemplateSpace(template[j])) j++;
    if (template[j] === ')') return { value: word, next: j + 1, quoted: false };
  }
  let j = i;
  if (template[j] === '-') j++;
  const digitsStart = j;
  let sawDigit = false;
  let sawDot = false;
  while (j < template.length) {
    const ch = template[j];
    if (ch >= '0' && ch <= '9') {
      sawDigit = true;
      j++;
      continue;
    }
    if (ch === '.' && !sawDot && sawDigit) {
      sawDot = true;
      j++;
      continue;
    }
    break;
  }
  if (!sawDigit || j === digitsStart || template[j - 1] === '.') return null;
  let end = j;
  while (isTemplateSpace(template[end])) end++;
  if (template[end] !== ')') return null;
  return { value: template.slice(i, j), next: end + 1, quoted: false };
}

/**
 * Expand a whole-string `$("x")` / `$(4001)` literal (Mesh `:default` values, fallback RHS).
 * Returns null when `text` is not a single Connectors literal; otherwise
 * `{ value, quoted }` so callers can keep quoted numerics as strings.
 */
function expandWholeConnectorsLiteral(text) {
  if (text == null) return null;
  const trimmed = String(text).trim();
  if (!trimmed.startsWith('$(')) return null;
  const expanded = readConnectorsLiteral(trimmed, 1);
  if (!expanded || expanded.next !== trimmed.length) return null;
  return { value: expanded.value, quoted: !!expanded.quoted };
}

/**
 * Typed value for a whole-string Connectors `$()` literal used as a fallback RHS.
 * Quoted contents stay strings; unquoted null/booleans/numbers use JSON types.
 */
function typedConnectorsLiteral(lit) {
  if (lit.quoted) {
    return lit.value;
  }
  if (lit.value === 'null') return null;
  if (lit.value === 'true') return true;
  if (lit.value === 'false') return false;
  if (JSON_NUMBER_RE.test(lit.value)) return Number(lit.value);
  return lit.value;
}

/**
 * Build JSONSelection vars from Mesh interpolator data.
 * Dollar-prefixed expressions (`$args…`) prefer `data.$args` then `data.args`
 * (same as plain lookups); unprefixed `args…` prefer the unprefixed root.
 */
function rootKeyPrefixed(key, root) {
  return (
    key === root ||
    key.startsWith(`${root}.`) ||
    key.startsWith(`${root}[`) ||
    key.startsWith(`${root}->`)
  );
}

function selectionVarsFromData(data, exprKey = '') {
  const key = String(exprKey).trim();
  const pick = (plain, dollar) => {
    if (rootKeyPrefixed(key, dollar) || rootKeyPrefixed(key, `$${plain}`)) {
      return data[dollar] ?? data[plain];
    }
    if (rootKeyPrefixed(key, plain)) {
      return data[plain] ?? data[dollar];
    }
    return data[plain] ?? data[dollar];
  };
  const pickThis = () => {
    if (rootKeyPrefixed(key, '$this')) {
      return data.$this ?? data.this ?? data.root;
    }
    if (rootKeyPrefixed(key, 'this') || rootKeyPrefixed(key, 'root')) {
      return data.this ?? data.root ?? data.$this;
    }
    return data.this ?? data.root ?? data.$this;
  };
  return {
    args: pick('args', '$args') ?? {},
    thisValue: pickThis(),
    env: pick('env', '$env') ?? {},
    context: pick('context', '$context'),
    config: pick('config', '$config') ?? {},
    batch: pick('batch', '$batch'),
  };
}

/**
 * Map a Mesh braced selection key onto a Connectors `$…` path for `evalPath`.
 * `root` / `this` become `$this`; other known roots get a `$` prefix.
 */
function toConnectorsEvalPath(key) {
  const trimmed = key.trim();
  if (!trimmed) return trimmed;
  if (trimmed.startsWith('$')) return trimmed;
  if (/^root(?:[.[\->]|$)/.test(trimmed)) {
    return `$this${trimmed.slice(4)}`;
  }
  if (/^this(?:[.[\->]|$)/.test(trimmed)) {
    return `$this${trimmed.slice(4)}`;
  }
  if (/^(args|env|context|config|batch)(?:[.[\->]|$)/.test(trimmed)) {
    return `$${trimmed}`;
  }
  // Relative path on `$this` / parent object (e.g. `reference->split("/")->get(1)`).
  return `$.${trimmed}`;
}

/**
 * Whether the key still needs the full JSONSelection evaluator (method chains with
 * args such as `->split` / `->get` / `->match`, not only peeled `->first|last|size`).
 */
function needsConnectorsPathEval(key) {
  return typeof key === 'string' && key.includes('->');
}

/** Fetch `Headers.get()` is case-insensitive; wrap the joined string as a one-element list. */
export function headerValuesFromFetchHeaders(headers, name) {
  let value;
  try {
    value = headers.get(name);
  } catch {
    // Invalid Fetch header names (e.g. JSON Pointer suffix) are missing.
    return [];
  }
  return value == null ? [] : [value];
}

export function headerValuesFromPlainObject(headers, name) {
  if (headers == null || typeof headers !== 'object') {
    return [];
  }
  if (Object.prototype.hasOwnProperty.call(headers, name)) {
    return asHeaderValueList(headers[name]);
  }
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) {
      return asHeaderValueList(headers[key]);
    }
  }
  return [];
}

export class Interpolator {
  constructor(options = defaultOptions) {
    this.options = options;
    this.modifiers = [];
    this.aliases = [];
    this.registerBuiltInModifiers();
  }

  registerBuiltInModifiers() {
    defaultModifiers.forEach(modifier => this.registerModifier(modifier.key, modifier.transform));
    return this;
  }

  get delimiter() {
    return this.options.delimiter;
  }

  delimiterStart() {
    return this.options.delimiter[0];
  }

  delimiterEnd() {
    return this.options.delimiter[1];
  }

  registerModifier(key, transform) {
    if (!key) {
      return new Error('Modifiers must have a key');
    }

    if (typeof transform !== 'function') {
      return new Error(
        'Modifiers must have a transformer. Transformers must be a function that returns a value.',
      );
    }

    this.modifiers.push({ key: key.toLowerCase(), transform });
    return this;
  }

  parseRules(str) {
    // Depth and quote aware delimiter scan so braces inside fallback literals
    // (`{$args.v ?? "a{b"}`) and JSON object RHS values stay inside one match.
    // Start/end may be multi-character custom delimiters (`<<` / `>>`).
    // Skip Connectors `$("…")` / `$(n)` spans so braces inside them are not
    // treated as Mesh placeholders (`prefix-$("a{b}")` stays literal).
    const start = this.delimiterStart();
    const end = this.delimiterEnd();
    const matches = [];
    let i = 0;
    while (i < str.length) {
      if (str[i] === '$' && str[i + 1] === '(') {
        const lit = readConnectorsLiteral(str, i + 1);
        if (lit) {
          i = lit.next;
          continue;
        }
      }
      if (!str.startsWith(start, i)) {
        i++;
        continue;
      }
      const open = i;
      i += start.length;
      let depth = 1;
      let inQuote = null;
      while (i < str.length && depth > 0) {
        const c = str[i];
        if (inQuote) {
          if (c === '\\' && i + 1 < str.length) {
            i += 2;
            continue;
          }
          if (c === inQuote) {
            inQuote = null;
          }
          i++;
          continue;
        }
        if ((c === '"' || c === "'") && canStartStringLiteral(i > 0 ? str[i - 1] : undefined)) {
          inQuote = c;
          i++;
          continue;
        }
        if (str.startsWith(start, i)) {
          depth++;
          i += start.length;
          continue;
        }
        if (str.startsWith(end, i)) {
          depth--;
          i += end.length;
          continue;
        }
        i++;
      }
      if (depth === 0) {
        const match = str.slice(open, i);
        // Keep empty `{}` / `<<<<>>>>` as literal text (no empty-key rule).
        if (match.length > start.length + end.length) {
          matches.push({ match, index: open });
        }
        continue;
      }
      // Unclosed quote / nested brace: still surface through the first end
      // delimiter so malformed templates like `{args['x}` stay visible to
      // validators via getInterpolationKeys (same span the legacy regex matched).
      const close = str.indexOf(end, open + start.length);
      if (close >= 0) {
        const match = str.slice(open, close + end.length);
        if (match.length > start.length + end.length) {
          matches.push({ match, index: open });
        }
        i = close + end.length;
      }
    }
    return matches.length ? this.extractRules(matches) : [];
  }

  extractRules(matches) {
    return matches.map(({ match, index }) => {
      const inner = this.removeDelimiter(match);
      const colonIdx = this.findTopLevelDefaultColon(inner);
      const fallback = splitFallbackOperator(inner);
      // Prefer Mesh `:default` when an unquoted top-level colon appears before
      // `??` / `?!`, so `{missing:what ?? now}` keeps the legacy default text.
      // Otherwise prefer `??` / `?!` so quoted RHS colons (`"http://h:4000"`) stay intact.
      const trimOffset = inner.length - inner.trimStart().length;
      const useFallback =
        fallback != null && (colonIdx < 0 || colonIdx > trimOffset + fallback.opIndex);
      if (useFallback) {
        // `|modifiers` after the whole coalesce (`… ?? "x"|uppercase`) peel from RHS.
        // Left is a selection path (quotes only inside brackets). Right may be a
        // quoted literal, so double quotes still hide `|` / nested coalesce text.
        const rightMode = this.fallbackPipeQuoteMode(fallback.right);
        // Left is a selection path: quotes only inside `[...]`.
        const leftModifiers = this.getModifiersFromBody(fallback.left, 'brackets');
        const rightModifiers = this.getModifiersFromBody(fallback.right, rightMode);
        const leftBody = this.stripPipeModifiers(fallback.left, 'brackets');
        const rightBody = this.stripPipeModifiers(fallback.right, rightMode);
        const { key, arrowMethods } = splitArrowMethods(leftBody);
        return {
          key,
          replace: match,
          index,
          modifiers: leftModifiers.length ? leftModifiers : rightModifiers,
          alternativeText: '',
          arrowMethods,
          fallbackOp: fallback.op,
          fallbackRight: rightBody,
        };
      }
      // Quote-aware `:default` / `|modifier` so `|` inside `['x|tenant']` stays in the key.
      const alternativeText = this.getAlternativeTextFromBody(inner);
      const modifiers = this.getModifiersFromBody(inner);
      const { key, arrowMethods } = splitArrowMethods(this.getKeyFromBody(inner));
      return {
        key,
        replace: match,
        index,
        modifiers,
        alternativeText,
        arrowMethods,
      };
    });
  }

  /**
   * Index of a matching unescaped closer for a quote that opens at `openIdx`,
   * or -1 when the quote is unpaired.
   */
  findMatchingQuoteCloser(body, openIdx) {
    const q = body[openIdx];
    for (let j = openIdx + 1; j < body.length; j++) {
      if (body[j] === '\\') {
        j++;
        continue;
      }
      if (body[j] === q) {
        return j;
      }
    }
    return -1;
  }

  /**
   * Whether `'` can open a string literal on a fallback RHS path expression.
   * Allows `'a|b'` after `??` / `?!` (and optional spaces), but not dotted
   * apostrophes such as `x+'tenant`.
   */
  canStartFallbackSingleQuotedLiteral(prev) {
    if (prev == null || /\s/.test(prev)) {
      return true;
    }
    // After fallback ops / grouping / separators; exclude path punctuation like `+`.
    return '([{,:=!?'.includes(prev);
  }

  /**
   * Index of the first top-level `ch` (`:` or `|`).
   *
   * quoteMode:
   * - `brackets`: quotes count only inside `[...]` (selection / `:default`
   *   separator). Dotted apostrophes (`x'tenant:it's missing`) stay literal so
   *   the colon is still found.
   * - `defaults`: bracket quotes, plus paired quote spans outside brackets so
   *   legacy default text keeps `"a|b"` while unpaired `Tell 'em|uppercase`
   *   still sees `|`.
   * - `paths`: `"` opens when it can start a literal; `'` opens after fallback
   *   ops / whitespace (nested `?? 'a|b'|mod`) but not after path punctuation
   *   such as `+` in `x+'tenant`.
   * - `literals`: both quotes open when they can start a literal.
   */
  findTopLevelChar(body, ch, quoteMode) {
    let depth = 0;
    let bracketDepth = 0;
    for (let i = 0; i < body.length; i++) {
      const c = body[i];
      const prev = i > 0 ? body[i - 1] : undefined;
      if (c === '"' || c === "'") {
        let openQuote = false;
        if (quoteMode === 'brackets') {
          openQuote = bracketDepth > 0;
        } else if (quoteMode === 'defaults') {
          openQuote = bracketDepth > 0 || this.findMatchingQuoteCloser(body, i) >= 0;
        } else if (quoteMode === 'paths') {
          openQuote =
            bracketDepth > 0 ||
            (c === '"' && canStartStringLiteral(prev)) ||
            (c === "'" && this.canStartFallbackSingleQuotedLiteral(prev));
        } else {
          openQuote = bracketDepth > 0 || canStartStringLiteral(prev);
        }
        if (openQuote) {
          const closer = this.findMatchingQuoteCloser(body, i);
          if (closer >= 0) {
            i = closer;
            continue;
          }
          // Declared open but unpaired: skip this character and keep scanning.
          continue;
        }
      }
      if (c === '(' || c === '[' || c === '{') {
        depth++;
        if (c === '[') {
          bracketDepth++;
        }
      } else if (c === ')' || c === ']' || c === '}') {
        depth--;
        if (c === ']') {
          bracketDepth = Math.max(0, bracketDepth - 1);
        }
      } else if (depth === 0 && c === ch) {
        return i;
      }
    }
    return -1;
  }

  /**
   * Index of the first unquoted top-level `:` used as Mesh `:default`.
   * Selection paths only treat quotes inside `[...]` as strings.
   */
  findTopLevelDefaultColon(body) {
    return this.findTopLevelChar(body, ':', 'brackets');
  }

  /**
   * Index of the first `|` outside the active quote mode / brackets / parens.
   * Defaults to legacy default-text rules (paired quotes outside brackets).
   */
  findPipeModifierIndex(body, quoteMode = 'defaults') {
    return this.findTopLevelChar(body, '|', quoteMode);
  }

  /** Quote mode for a fallback side: paths stay bracket-quoted; leading `'` is a literal. */
  fallbackPipeQuoteMode(body) {
    const trimmed = body.trim();
    if (trimmed.startsWith("'")) {
      return 'literals';
    }
    if (
      trimmed.startsWith('"') ||
      trimmed.startsWith('{') ||
      trimmed.startsWith('[') ||
      trimmed.startsWith('$') ||
      trimmed.includes('??') ||
      trimmed.includes('?!')
    ) {
      return 'paths';
    }
    return 'brackets';
  }

  stripPipeModifiers(body, quoteMode = 'brackets') {
    const idx = this.findPipeModifierIndex(body, quoteMode);
    return (idx > 0 ? body.slice(0, idx) : body).trim();
  }

  getModifiersFromBody(body, quoteMode = 'brackets') {
    const idx = this.findPipeModifierIndex(body, quoteMode);
    if (idx > 0) {
      const strModifiers = body.slice(idx + 1).split(',');
      return strModifiers.map(modifier => this.getModifier(modifier.toLowerCase()));
    }
    return [];
  }

  /** Key body before a top-level `:default` or `|modifier` (quote / depth aware). */
  getKeyFromBody(inner) {
    const colonIdx = this.findTopLevelDefaultColon(inner);
    const pipeIdx = this.findPipeModifierIndex(inner);
    let end = inner.length;
    if (colonIdx >= 0) {
      end = Math.min(end, colonIdx);
    }
    if (pipeIdx >= 0) {
      end = Math.min(end, pipeIdx);
    }
    return inner.slice(0, end).trim();
  }

  getKeyFromMatch(match) {
    return this.getKeyFromBody(this.removeDelimiter(match));
  }

  getAlternativeTextFromBody(inner) {
    const colonIdx = this.findTopLevelDefaultColon(inner);
    if (colonIdx < 0) {
      return '';
    }
    let alt = inner.slice(colonIdx + 1);
    const pipeIdx = this.findPipeModifierIndex(alt);
    if (pipeIdx > 0) {
      alt = alt.slice(0, pipeIdx);
    }
    return alt;
  }

  removeDelimiter(val) {
    // Outer delimiters only: preserve braces inside fallback literals / JSON RHS.
    const start = this.delimiterStart();
    const end = this.delimiterEnd();
    let out = val;
    if (out.startsWith(start)) {
      out = out.slice(start.length);
    }
    if (out.endsWith(end)) {
      out = out.slice(0, out.length - end.length);
    }
    return out;
  }

  removeAfter(str, val) {
    return str.substring(0, str.indexOf(val));
  }

  extractAfter(str, val) {
    return str.substring(str.indexOf(val) + 1);
  }

  getAlternativeText(str) {
    return this.getAlternativeTextFromBody(this.removeDelimiter(str));
  }

  getModifiers(str) {
    return this.getModifiersFromBody(this.removeDelimiter(str));
  }

  /**
   * Expand standalone `$("…")` / `$(42)` outside braces. Braced templates keep
   * inner `$()` for `??` / `?!` / `:default` evaluation.
   */
  expandOutsideBraces(str) {
    if (str == null) {
      return str;
    }
    return expandConnectorsLiteralsOutsideBraces(String(str));
  }

  parse(str, data = {}) {
    if (str == null) {
      return str;
    }
    // Parse braced rules on the original string first so `$("a{b}")` contents
    // are not treated as placeholders. Expand standalone `$()` only in the
    // original template's literal spans — never on substituted values.
    const rules = this.parseRules(str);
    if (rules && rules.length > 0) {
      return this.parseFromRules(str, data, rules);
    }
    return this.expandOutsideBraces(str);
  }

  parseFromRules(str, data, rules) {
    // Sole whole-string placeholder: preserve typed returns (arrays, undefined, …).
    if (rules.length === 1 && str === rules[0].replace) {
      return this.applyRule(str, rules[0], data, str);
    }
    // Multi-placeholder templates: splice from each rule's recorded source index so
    // a later `{b}` is not confused with `{b}` text inside an earlier `$("a{b}")`.
    // Expand `$()` only on original template slices between rules.
    let result = '';
    let lastIndex = 0;
    for (const rule of rules) {
      const idx =
        typeof rule.index === 'number' ? rule.index : str.indexOf(rule.replace, lastIndex);
      if (idx < 0 || idx < lastIndex) {
        continue;
      }
      result += this.expandOutsideBraces(str.slice(lastIndex, idx));
      result += this.formatEmbeddedRuleValue(rule, this.resolveRuleValue(rule, data));
      lastIndex = idx + rule.replace.length;
    }
    result += this.expandOutsideBraces(str.slice(lastIndex));
    return result;
  }

  resolveRuleValue(rule, data) {
    const dataToReplace = this.resolveSelectionValue(rule, data);
    if (dataToReplace !== undefined) {
      // Empty `$request.headers` lists are "missing" for Mesh `:default`.
      if (
        Array.isArray(dataToReplace) &&
        dataToReplace.length === 0 &&
        rule.alternativeText &&
        isRequestHeadersKey(rule.key)
      ) {
        return this.applyModifiers(
          rule.modifiers,
          this.expandDefaultText(rule.alternativeText),
          data,
        );
      }
      return this.applyModifiers(rule.modifiers, dataToReplace, data);
    }
    if (rule.alternativeText) {
      return this.applyModifiers(
        rule.modifiers,
        this.expandDefaultText(rule.alternativeText),
        data,
      );
    }
    // Missing `$request.headers…->first` (etc.) must stay empty in embeds; do not
    // fall through to modifying the lookup key text (`|uppercase` on the path).
    if (isRequestHeadersKey(rule.key)) {
      return undefined;
    }
    const defaultModifier = this.applyModifiers(rule.modifiers, rule.key, data);
    return defaultModifier === rule.key ? undefined : defaultModifier;
  }

  /** Expand `$("x")` / `$(4001)` Mesh `:default` text; otherwise return as-is. */
  expandDefaultText(text) {
    const expanded = expandWholeConnectorsLiteral(text);
    return expanded != null ? typedConnectorsLiteral(expanded) : text;
  }

  /**
   * Look up the left-hand selection (with `->` methods), then apply `??` / `?!`
   * when present. RHS may be a literal or another selection (including nested
   * fallbacks), evaluated via the same helpers as JSONSelection `$()`.
   */
  resolveSelectionValue(rule, data) {
    const left = this.evalSelectionKey(rule.key, rule.arrowMethods || [], data, rule);
    if (!rule.fallbackOp) {
      return left;
    }
    if (!needsFallback(rule.fallbackOp, left)) {
      return left;
    }
    return this.evalFallbackRight(rule.fallbackRight, data, rule);
  }

  /**
   * Resolve a selection key. `$request.headers…` and simple paths use Mesh lookup;
   * remaining `->` method chains (`->split` / `->get` / `->match`, …) use shared
   * JSONSelection `evalPath` so Connect HTTP templates and Mesh templates share one path.
   */
  evalSelectionKey(key, arrowMethods, data, rule) {
    if (rule) {
      rule.resolvedSourceKey = key;
    }
    if (isRequestHeadersKey(key)) {
      const prefix = matchRequestHeaderPrefix(key);
      if (prefix) {
        if (rule) {
          // Keep header-list formatting for embeds even after method chains.
          rule.resolvedSourceKey = key.slice(0, key.length - prefix.remainder.length);
        }
        let value = getRequestHeaderValues(data, prefix.name);
        if (prefix.remainder.startsWith('#')) {
          try {
            value = JsonPointer.get(value, prefix.remainder.slice(1));
          } catch (e) {
            if (e.message.startsWith('Invalid reference')) {
              value = undefined;
            } else {
              throw e;
            }
          }
          return applyArrowMethods(arrowMethods, value);
        }
        if (prefix.remainder.startsWith('->')) {
          // Full remaining chain (including methods with args) via evalPath, then
          // any trailing no-arg methods peeled by splitArrowMethods (`->first`).
          const evaluated = evalPath(`$${prefix.remainder}`, value, {
            vars: selectionVarsFromData(data, key),
          });
          return applyArrowMethods(arrowMethods, evaluated);
        }
        return applyArrowMethods(arrowMethods, value);
      }
      if (matchRequestHeaderName(key) != null) {
        return applyArrowMethods(arrowMethods, this.applyData(key, data));
      }
    }
    if (needsConnectorsPathEval(key)) {
      const vars = selectionVarsFromData(data, key);
      const evaluated = evalPath(toConnectorsEvalPath(key), vars.thisValue ?? {}, { vars });
      return applyArrowMethods(arrowMethods, evaluated);
    }
    return applyArrowMethods(arrowMethods, this.applyData(key, data));
  }

  evalFallbackRight(right, data, rule) {
    if (right == null || right === '') {
      if (rule) {
        rule.resolvedSourceKey = undefined;
      }
      return undefined;
    }
    const nested = splitFallbackOperator(right);
    if (nested) {
      const leftVal = this.evalFallbackRight(nested.left, data, rule);
      if (!needsFallback(nested.op, leftVal)) {
        return leftVal;
      }
      return this.evalFallbackRight(nested.right, data, rule);
    }
    const trimmed = right.trim();
    // `$("unknown")` / `$(4001)` Connectors literals (kept intact inside `{…}`).
    const dollarLiteral = expandWholeConnectorsLiteral(trimmed);
    if (dollarLiteral != null) {
      if (rule) {
        rule.resolvedSourceKey = undefined;
      }
      return typedConnectorsLiteral(dollarLiteral);
    }
    // Quoted / JSON literals share parseConnectorsLiteralArg with JSONSelection.
    if (isFallbackLiteral(trimmed)) {
      if (rule) {
        rule.resolvedSourceKey = undefined;
      }
      return parseConnectorsLiteralArg(trimmed);
    }
    const { key, arrowMethods } = splitArrowMethods(trimmed);
    return this.evalSelectionKey(key, arrowMethods, data, rule);
  }

  /**
   * Selection keys referenced from a fallback RHS (and nested coalesce arms),
   * excluding quoted / JSON / Connectors `$()` literals. Used by getInterpolationKeys.
   */
  collectFallbackSelectionKeys(right) {
    const keys = [];
    const walk = expr => {
      const nested = splitFallbackOperator(expr);
      if (nested) {
        walk(nested.left);
        walk(nested.right);
        return;
      }
      const trimmed = this.stripPipeModifiers(expr).trim();
      if (!trimmed || isFallbackLiteral(trimmed) || expandWholeConnectorsLiteral(trimmed) != null) {
        return;
      }
      const { key } = splitArrowMethods(trimmed);
      if (key) {
        keys.push(key);
      }
    };
    walk(right);
    return keys;
  }

  formatEmbeddedRuleValue(rule, value) {
    if (value === undefined) {
      return '';
    }
    // Join header lists from the selected branch (left or fallback RHS), not
    // only when rule.key itself is a `$request.headers…` path.
    const sourceKey = rule.resolvedSourceKey ?? rule.key;
    if (Array.isArray(value) && isRequestHeadersKey(sourceKey)) {
      return value.join(', ');
    }
    if (typeof value === 'object' && value !== null) {
      return JSON.stringify(value);
    }
    return String(value);
  }

  applyRule(str, rule, data = {}, originalStr = str) {
    const dataToReplace = this.resolveSelectionValue(rule, data);
    const isSoleOriginalPlaceholder = originalStr === rule.replace;
    // Explicit `null` keeps returning `null` (pre-existing sole-placeholder
    // behavior). Only `undefined` missing selections honor `:default`.
    // Empty `$request.headers` lists are also "missing" for Mesh `:default`.
    const emptyRequestHeaders =
      Array.isArray(dataToReplace) &&
      dataToReplace.length === 0 &&
      isRequestHeadersKey(rule.key) &&
      !!rule.alternativeText;
    if (dataToReplace === null && isSoleOriginalPlaceholder && !emptyRequestHeaders) {
      return dataToReplace;
    }
    if ((dataToReplace == null || emptyRequestHeaders) && isSoleOriginalPlaceholder) {
      // Whole-string missing selection: honor `:default` when present.
      if (rule.alternativeText) {
        return this.applyModifiers(
          rule.modifiers,
          this.expandDefaultText(rule.alternativeText),
          data,
        );
      }
      return dataToReplace;
    }
    if (dataToReplace !== undefined && !emptyRequestHeaders) {
      const modifiedData = this.applyModifiers(rule.modifiers, dataToReplace, data);
      // If the original template was just this placeholder, return the value
      if (isSoleOriginalPlaceholder) {
        return modifiedData;
      }
      return str.replace(rule.replace, () => this.formatEmbeddedRuleValue(rule, modifiedData));
    } else if (rule.alternativeText) {
      return str.replace(rule.replace, () =>
        this.applyModifiers(rule.modifiers, this.expandDefaultText(rule.alternativeText), data),
      );
    }

    const defaultModifier = this.applyModifiers(rule.modifiers, rule.key, data);
    if (defaultModifier === rule.key) {
      return str.replace(rule.replace, () => '');
    }
    return str.replace(rule.replace, () => defaultModifier);
  }

  getFromAlias(key) {
    return this.aliases.find(alias => alias.key.toLowerCase() === key.toLowerCase());
  }

  applyData(key, data) {
    const [prop, ptr] = splitKeyAndJsonPointer(key);
    // `$request.headers.<name>` / `request.headers.<name>` reads the incoming
    // client request headers. Prefer Fetch `Headers.get()` over lodash paths;
    // always a value list (`[]` when missing).
    const requestHeaderName = matchRequestHeaderName(prop);
    if (requestHeaderName != null) {
      const headerValues = getRequestHeaderValues(data, requestHeaderName);
      if (ptr) {
        try {
          return JsonPointer.get(headerValues, ptr);
        } catch (e) {
          if (e.message.startsWith('Invalid reference')) {
            return undefined;
          }
          throw e;
        }
      }
      return headerValues;
    }
    let propData = lodashGet(data, prop);
    if (propData === undefined) {
      // `$env` / `$args` / `$context` fall back to the unprefixed resolver-data root.
      // `$this` is an alias of `root` (the parent object), not a `this` property.
      if (/^\$this(?:[.[]|$)/.test(prop)) {
        propData = lodashGet(data, 'root' + prop.slice(5));
      } else if (/^\$(?:env|args|context)(?:[.[]|$)/.test(prop)) {
        propData = lodashGet(data, prop.slice(1));
      }
    }
    if (ptr) {
      try {
        return JsonPointer.get(propData, ptr);
      } catch (e) {
        if (e.message.startsWith('Invalid reference')) {
          return undefined;
        }
        throw e;
      }
    }
    return propData;
  }

  getModifier(key) {
    return this.modifiers.find(modifier => modifier.key === key);
  }

  applyModifiers(modifiers, str, rawData) {
    try {
      const transformers = modifiers.map(modifier => modifier && modifier.transform);
      return transformers.reduce(
        (str, transform) => (transform ? transform(str, rawData) : str),
        str,
      );
    } catch (e) {
      console.error(`An error occurred while applying modifiers`, e);
      return str;
    }
  }

  addAlias(key, ref) {
    if (typeof ref === 'function') {
      this.aliases.push({ key, ref: ref() });
    } else {
      this.aliases.push({ key, ref });
    }
    return this;
  }

  removeAlias(key) {
    this.aliases = this.aliases.filter(alias => alias.key !== key);
    return this;
  }
}
