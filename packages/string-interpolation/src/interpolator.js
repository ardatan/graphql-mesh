import JsonPointer from 'json-pointer';
import lodashGet from 'lodash.get';
import {
  applyArrowMethods,
  canStartStringLiteral,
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
 */
function getRequestHeaderValues(data, name) {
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
    return headerValuesFromFetchHeaders(requestHeaders, name);
  }

  if (context.headers != null && typeof context.headers === 'object') {
    return headerValuesFromPlainObject(context.headers, name);
  }

  return [];
}

/** Fetch `Headers.get()` is case-insensitive; wrap the joined string as a one-element list. */
function headerValuesFromFetchHeaders(headers, name) {
  const value = headers.get(name);
  return value == null ? [] : [value];
}

function headerValuesFromPlainObject(headers, name) {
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
    const start = this.delimiterStart();
    const end = this.delimiterEnd();
    const matches = [];
    let i = 0;
    while (i < str.length) {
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
          matches.push(match);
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
          matches.push(match);
        }
        i = close + end.length;
      }
    }
    return matches.length ? this.extractRules(matches) : [];
  }

  extractRules(matches) {
    return matches.map(match => {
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

  parse(str, data = {}) {
    if (str == null) {
      return str;
    }
    const rules = this.parseRules(str);
    if (rules && rules.length > 0) {
      return this.parseFromRules(str, data, rules);
    }
    return str;
  }

  parseFromRules(str, data, rules) {
    // Sole whole-string placeholder: preserve typed returns (arrays, undefined, …).
    if (rules.length === 1 && str === rules[0].replace) {
      return this.applyRule(str, rules[0], data, str);
    }
    // Multi-placeholder templates: splice replacements from original positions so
    // inserted values (including text that looks like `{…}`) are never reprocessed.
    let result = '';
    let lastIndex = 0;
    for (const rule of rules) {
      const idx = str.indexOf(rule.replace, lastIndex);
      if (idx < 0) {
        continue;
      }
      result += str.slice(lastIndex, idx);
      result += this.formatEmbeddedRuleValue(rule, this.resolveRuleValue(rule, data));
      lastIndex = idx + rule.replace.length;
    }
    result += str.slice(lastIndex);
    return result;
  }

  resolveRuleValue(rule, data) {
    const dataToReplace = this.resolveSelectionValue(rule, data);
    if (dataToReplace !== undefined) {
      return this.applyModifiers(rule.modifiers, dataToReplace, data);
    }
    if (rule.alternativeText) {
      return this.applyModifiers(rule.modifiers, rule.alternativeText, data);
    }
    // Missing `$request.headers…->first` (etc.) must stay empty in embeds; do not
    // fall through to modifying the lookup key text (`|uppercase` on the path).
    if (isRequestHeadersKey(rule.key)) {
      return undefined;
    }
    const defaultModifier = this.applyModifiers(rule.modifiers, rule.key, data);
    return defaultModifier === rule.key ? undefined : defaultModifier;
  }

  /**
   * Look up the left-hand selection (with `->` methods), then apply `??` / `?!`
   * when present. RHS may be a literal or another selection (including nested
   * fallbacks), evaluated via the same helpers as JSONSelection `$()`.
   */
  resolveSelectionValue(rule, data) {
    const left = applyArrowMethods(rule.arrowMethods || [], this.applyData(rule.key, data));
    if (!rule.fallbackOp) {
      rule.resolvedSourceKey = rule.key;
      return left;
    }
    if (!needsFallback(rule.fallbackOp, left)) {
      rule.resolvedSourceKey = rule.key;
      return left;
    }
    return this.evalFallbackRight(rule.fallbackRight, data, rule);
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
    // Quoted / JSON literals share parseConnectorsLiteralArg with JSONSelection.
    if (isFallbackLiteral(trimmed)) {
      if (rule) {
        rule.resolvedSourceKey = undefined;
      }
      return parseConnectorsLiteralArg(trimmed);
    }
    const { key, arrowMethods } = splitArrowMethods(trimmed);
    if (rule) {
      rule.resolvedSourceKey = key;
    }
    return applyArrowMethods(arrowMethods, this.applyData(key, data));
  }

  /**
   * Selection keys referenced from a fallback RHS (and nested coalesce arms),
   * excluding quoted / JSON literals. Used by getInterpolationKeys.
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
      if (!trimmed || isFallbackLiteral(trimmed)) {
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
    if (dataToReplace === null && isSoleOriginalPlaceholder) {
      return dataToReplace;
    }
    if (dataToReplace == null && isSoleOriginalPlaceholder) {
      // Whole-string missing selection: honor `:default` when present.
      if (rule.alternativeText) {
        return this.applyModifiers(rule.modifiers, rule.alternativeText, data);
      }
      return dataToReplace;
    }
    if (dataToReplace !== undefined) {
      const modifiedData = this.applyModifiers(rule.modifiers, dataToReplace, data);
      // If the original template was just this placeholder, return the value
      if (isSoleOriginalPlaceholder) {
        return modifiedData;
      }
      return str.replace(rule.replace, () => this.formatEmbeddedRuleValue(rule, modifiedData));
    } else if (rule.alternativeText) {
      return str.replace(rule.replace, () =>
        this.applyModifiers(rule.modifiers, rule.alternativeText, data),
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
