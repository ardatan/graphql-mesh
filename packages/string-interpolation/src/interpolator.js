import JsonPointer from 'json-pointer';
import lodashGet from 'lodash.get';
import { defaultModifiers } from './modifiers/index.js';
import { defaultOptions } from './statics/DefaultOptions.js';

const ARROW_METHODS = new Set(['first', 'last', 'size']);

/**
 * Peel trailing Connectors-style `->first` / `->last` / `->size` (no args) from a key.
 * Kept local to string-interpolation: transport-connect already depends on this package,
 * so sharing applySelection would create a circular dependency.
 */
function splitArrowMethods(rawKey) {
  const methods = [];
  let key = rawKey;
  while (true) {
    const idx = key.lastIndexOf('->');
    if (idx < 0) {
      break;
    }
    const method = key.slice(idx + 2);
    if (!ARROW_METHODS.has(method)) {
      break;
    }
    methods.unshift(method);
    key = key.slice(0, idx);
  }
  return { key, arrowMethods: methods };
}

function applyArrowMethods(methods, value) {
  return methods.reduce((val, method) => {
    if (method === 'first') {
      return Array.isArray(val) ? val[0] : val;
    }
    if (method === 'last') {
      return Array.isArray(val) ? (val.length ? val[val.length - 1] : undefined) : val;
    }
    if (method === 'size') {
      if (Array.isArray(val)) {
        return val.length;
      }
      if (val && typeof val === 'object') {
        return Object.keys(val).length;
      }
      if (typeof val === 'string') {
        return val.length;
      }
      return 0;
    }
    return val;
  }, value);
}

/**
 * Match `$request.headers.<name>` / `request.headers.<name>` (and bracket form).
 * Other `$request…` / `request…` shapes are out of scope for Mesh string interpolation.
 */
function matchRequestHeaderName(prop) {
  const match = /^\$?request\.headers(?:\.([^.[\]]+)|\[(["'])([^"'[\]]+)\2\])$/.exec(prop);
  if (!match) {
    return null;
  }
  return match[1] ?? match[3];
}

function isRequestHeadersKey(key) {
  return /^\$?request\.headers(?:\.|\[|$)/.test(key);
}

/** Normalize a header value into an Apollo-style multi-value array (`[]` when missing). */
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
    const regex = `${this.delimiterStart()}([^}]+)${this.delimiterEnd()}`;
    const execRegex = new RegExp(regex, 'gi');
    const matches = str.match(execRegex);

    // const parsableMatches = matches.map((match) => ({ key: removeDelimiter(match), replaceWith: match }));
    return matches ? this.extractRules(matches) : [];
  }

  extractRules(matches) {
    return matches.map(match => {
      const alternativeText = this.getAlternativeText(match);
      const modifiers = this.getModifiers(match);
      const { key, arrowMethods } = splitArrowMethods(this.getKeyFromMatch(match));
      return {
        key,
        replace: match,
        modifiers,
        alternativeText,
        arrowMethods,
      };
    });
  }

  getKeyFromMatch(match) {
    const removeReservedSymbols = [':', '|'];
    return this.removeDelimiter(
      removeReservedSymbols.reduce(
        (val, sym) => (val.indexOf(sym) > 0 ? this.removeAfter(val, sym) : val),
        match,
      ),
    );
  }

  removeDelimiter(val) {
    return val
      .replace(new RegExp(this.delimiterStart(), 'g'), '')
      .replace(new RegExp(this.delimiterEnd(), 'g'), '');
  }

  removeAfter(str, val) {
    return str.substring(0, str.indexOf(val));
  }

  extractAfter(str, val) {
    return str.substring(str.indexOf(val) + 1);
  }

  getAlternativeText(str) {
    if (str.indexOf(':') > 0) {
      const altText = this.removeDelimiter(this.extractAfter(str, ':'));
      if (altText.indexOf('|') > 0) {
        return this.removeAfter(altText, '|');
      }
      return altText;
    }

    return '';
  }

  getModifiers(str) {
    if (str.indexOf('|') > 0) {
      const strModifiers = this.removeDelimiter(this.extractAfter(str, '|')).split(',');
      return strModifiers.map(modifier => this.getModifier(modifier.toLowerCase()));
    }

    return [];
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
    const dataToReplace = applyArrowMethods(
      rule.arrowMethods || [],
      this.applyData(rule.key, data),
    );
    if (dataToReplace !== undefined) {
      return this.applyModifiers(rule.modifiers, dataToReplace, data);
    }
    if (rule.alternativeText) {
      return this.applyModifiers(rule.modifiers, rule.alternativeText, data);
    }
    const defaultModifier = this.applyModifiers(rule.modifiers, rule.key, data);
    return defaultModifier === rule.key ? undefined : defaultModifier;
  }

  formatEmbeddedRuleValue(rule, value) {
    if (value === undefined) {
      return '';
    }
    if (Array.isArray(value) && isRequestHeadersKey(rule.key)) {
      return value.join(', ');
    }
    if (typeof value === 'object' && value !== null) {
      return JSON.stringify(value);
    }
    return String(value);
  }

  applyRule(str, rule, data = {}, originalStr = str) {
    const dataToReplace = applyArrowMethods(
      rule.arrowMethods || [],
      this.applyData(rule.key, data),
    );
    const isSoleOriginalPlaceholder = originalStr === rule.replace;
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
    const [prop, ptr] = key.split('#');
    // `$request.headers.<name>` / `request.headers.<name>` reads the incoming
    // client request headers (Apollo Connectors `$request.headers`). Prefer
    // Fetch `Headers.get()` over lodash paths; always a value list (`[]` when missing).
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
