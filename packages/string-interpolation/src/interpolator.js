import JsonPointer from 'json-pointer';
import lodashGet from 'lodash.get';
import { defaultModifiers } from './modifiers/index.js';
import { defaultOptions } from './statics/DefaultOptions.js';

/**
 * Match `$request.headers.<name>` / `$request.headers['name']` and return the header name.
 * Other `$request…` shapes are out of scope for Mesh string interpolation.
 */
function matchRequestHeaderName(prop) {
  const match = /^\$request\.headers(?:\.([^.[\]]+)|\[(["'])([^"'[\]]+)\2\])$/.exec(prop);
  if (!match) {
    return null;
  }
  return match[1] ?? match[3];
}

/** Apollo `$request.headers.x` is a list; Mesh braced form returns the first value. */
function firstHeaderValue(value) {
  if (value == null) {
    return undefined;
  }
  if (Array.isArray(value)) {
    return value.length ? value[0] : undefined;
  }
  return value;
}

/**
 * Case-insensitive header lookup from Fetch `Headers` (`context.request.headers`)
 * or a legacy plain-object `context.headers`.
 */
function getRequestHeaderValue(data, name) {
  // Exact `$request…` on resolver data wins (same as `$env` / `$context` overrides).
  const explicit = lodashGet(data, `$request.headers`);
  if (explicit != null) {
    if (typeof explicit.get === 'function') {
      const fromHeaders = explicit.get(name);
      return fromHeaders == null ? undefined : firstHeaderValue(fromHeaders);
    }
    if (typeof explicit === 'object') {
      const fromExplicit = getHeaderFromPlainObject(explicit, name);
      if (fromExplicit !== undefined) {
        return fromExplicit;
      }
    }
  }

  const context = data.context ?? data.$context;
  if (context == null || typeof context !== 'object') {
    return undefined;
  }

  const requestHeaders = context.request?.headers;
  if (requestHeaders != null && typeof requestHeaders.get === 'function') {
    const fromRequest = requestHeaders.get(name);
    return fromRequest == null ? undefined : firstHeaderValue(fromRequest);
  }

  if (context.headers != null && typeof context.headers === 'object') {
    return getHeaderFromPlainObject(context.headers, name);
  }

  return undefined;
}

function getHeaderFromPlainObject(headers, name) {
  if (Object.prototype.hasOwnProperty.call(headers, name)) {
    return firstHeaderValue(headers[name]);
  }
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) {
      return firstHeaderValue(headers[key]);
    }
  }
  return undefined;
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
      return {
        key: this.getKeyFromMatch(match),
        replace: match,
        modifiers,
        alternativeText,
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
    return rules.reduce((reducedStr, rule) => this.applyRule(reducedStr, rule, data), str);
  }

  applyRule(str, rule, data = {}) {
    const dataToReplace = this.applyData(rule.key, data);
    if (dataToReplace == null && str === rule.replace) {
      return dataToReplace;
    }
    if (dataToReplace !== undefined) {
      const modifiedData = this.applyModifiers(rule.modifiers, dataToReplace, data);
      // If the entire string is just the placeholder, return the value
      if (str === rule.replace) {
        return modifiedData;
      }
      // For objects embedded in a larger string, JSON stringify them
      if (typeof modifiedData === 'object' && modifiedData !== null) {
        return str.replace(rule.replace, JSON.stringify(modifiedData));
      }
      return str.replace(rule.replace, modifiedData);
    } else if (rule.alternativeText) {
      return str.replace(
        rule.replace,
        this.applyModifiers(rule.modifiers, rule.alternativeText, data),
      );
    }

    const defaultModifier = this.applyModifiers(rule.modifiers, rule.key, data);
    if (defaultModifier === rule.key) {
      return str.replace(rule.replace, '');
    }
    return str.replace(rule.replace, defaultModifier);
  }

  getFromAlias(key) {
    return this.aliases.find(alias => alias.key.toLowerCase() === key.toLowerCase());
  }

  applyData(key, data) {
    const [prop, ptr] = key.split('#');
    // `$request.headers.<name>` reads the incoming client request headers
    // (Apollo Connectors `$request.headers`). Prefer Fetch `Headers.get()`
    // over lodash paths; Mesh returns the first value when a header is a list.
    const requestHeaderName = matchRequestHeaderName(prop);
    if (requestHeaderName != null) {
      const headerValue = getRequestHeaderValue(data, requestHeaderName);
      if (ptr) {
        try {
          return JsonPointer.get(headerValue, ptr);
        } catch (e) {
          if (e.message.startsWith('Invalid reference')) {
            return undefined;
          }
          throw e;
        }
      }
      return headerValue;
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
