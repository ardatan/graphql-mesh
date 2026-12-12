/**
 * Narrow JSON response tape for an eligibility-gated stitch backbone experiment.
 * Pattern adapted from Hive Gateway router-runtime ResponseTape: tokenize subgraph
 * JSON once, link object/list values on merge, write projected bytes without building
 * a JS object tree on the happy path.
 *
 * Kept under backbone/tape/ so the experiment stays out of buildStitchPlan /
 * executeStitchPlan / fetchNode.
 */

export const K_OBJ = 1;
export const K_ARR = 2;
export const K_STR = 3;
export const K_PRIM = 4;
export const K_KEY = 5;
const SLOTS = 6;

function hashKey(body: Uint8Array, start: number, end: number): number {
  const length = end - start;
  const b1 = start + 1 < end ? body[start + 1]! : 0;
  const b2 = start + 2 < end ? body[start + 2]! : 0;
  const b3 = start + 3 < end ? body[start + 3]! : 0;
  const last = end - 2 > start ? body[end - 2]! : 0;
  return (
    (Math.imul(length, 0x9e3779b1) ^ (b1 | (b2 << 8) | (b3 << 16)) ^ Math.imul(last, 0x85ebca6b)) |
    0
  );
}

export interface TapeKey {
  name: string;
  id: number;
}

const MAX_KEY_IDS = 1 << 16;
const MAX_ID_KEY_LENGTH = 64;
const keyIdTable = new Int32Array(MAX_KEY_IDS * 2).fill(-1);
const keyIdBytes: Uint8Array[] = [];
const idStamps = new Int32Array(MAX_KEY_IDS);
const idValues = new Int32Array(MAX_KEY_IDS);
let idStamp = 0;
const typenamesById: (string | undefined)[] = [];
const tokenized = new WeakMap<Uint8Array, Int32Array>();
const quotedKeys = new Map<string, TapeKey>();
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const latin1 = new TextDecoder('latin1');

export function keyId(body: Uint8Array, start: number, end: number): number {
  const hash = hashKey(body, start, end);
  const length = end - start;
  if (length > MAX_ID_KEY_LENGTH) {
    return hash | 0x80000000;
  }
  const mask = keyIdTable.length - 1;
  let slot = Math.imul(hash, 0x9e3779b1) >>> 15;
  for (let probe = 0; probe < 32; probe++) {
    const id = keyIdTable[slot]!;
    if (id === -1) {
      if (keyIdBytes.length === MAX_KEY_IDS) {
        return hash | 0x80000000;
      }
      keyIdTable[slot] = keyIdBytes.length;
      keyIdBytes.push(body.slice(start, end));
      return keyIdBytes.length - 1;
    }
    const known = keyIdBytes[id]!;
    if (known.length === length) {
      let j = 0;
      while (j < length && known[j] === body[start + j]) {
        j++;
      }
      if (j === length) {
        return id;
      }
    }
    slot = (slot + 1) & mask;
  }
  return hash | 0x80000000;
}

function byteString(body: Uint8Array, start: number, end: number): string {
  const length = end - start;
  if (length > 64) {
    return latin1.decode(body.subarray(start, end));
  }
  let s = '';
  for (let i = start; i < end; i++) {
    s += String.fromCharCode(body[i]!);
  }
  return s;
}

export function quotedKey(key: string): TapeKey {
  let quoted = quotedKeys.get(key);
  if (!quoted) {
    const bytes = encoder.encode(JSON.stringify(key));
    quoted = { name: key, id: keyId(bytes, 0, bytes.length) };
    if (quoted.id >= 0 && quotedKeys.size < MAX_KEY_IDS) {
      quotedKeys.set(key, quoted);
    }
  }
  return quoted;
}

const VALUE = 0;
const FIRST_KEY = 1;
const KEY = 2;
const COLON = 3;
const FIRST_ITEM = 4;
const SEPARATOR = 5;

function isDigit(byte: number | undefined): boolean {
  return byte! >= 48 && byte! <= 57;
}

function afterEscape(body: Uint8Array, slash: number): number {
  const escaped = body[slash + 1];
  switch (escaped) {
    case 34:
    case 47:
    case 92:
    case 98:
    case 102:
    case 110:
    case 114:
    case 116:
      return slash + 2;
    case 117:
      for (let i = slash + 2; i < slash + 6; i++) {
        const byte = body[i];
        if (!isDigit(byte) && !((byte! | 32) >= 97 && (byte! | 32) <= 102)) {
          return -1;
        }
      }
      return slash + 6;
    default:
      return -1;
  }
}

export class ResponseTape {
  tape = new Int32Array(1 << 12);
  length = 0;
  bodies: Uint8Array[] = [];
  unsharedBodies = 0;
  private stack = new Int32Array(64);
  private cursors = new Int32Array(256);
  private cursorTop = 0;
  private index = new Int32Array(1 << 12);
  private indexTop = 0;
  private foldResult = -1;
  private foldKind = 0;

  add(body: Uint8Array, shared = false): number {
    if (!shared) {
      this.unsharedBodies++;
    }
    const bodyIndex = this.bodies.length;
    this.bodies.push(body);
    const top = this.length;
    const segment = shared ? tokenized.get(body) : undefined;
    if (segment) {
      return this.copySegment(segment, bodyIndex);
    }
    const added = this.tokenize(body, bodyIndex);
    if (shared && added !== -1) {
      const copy = this.tape.slice(top, this.length);
      for (let k = 0; k < copy.length; k += SLOTS) {
        copy[k + 3]! -= top;
      }
      tokenized.set(body, copy);
    }
    return added;
  }

  copyValue(node: number): number {
    return this.copySegment(
      this.tape.subarray(node, this.tape[node + 3]!),
      this.tape[node + 4]!,
      node,
    );
  }

  private copySegment(segment: Int32Array, bodyIndex: number, offset = 0): number {
    const top = this.length;
    while (top + segment.length > this.tape.length) {
      const grown = new Int32Array(this.tape.length * 2);
      grown.set(this.tape);
      this.tape = grown;
    }
    const tape = this.tape;
    tape.set(segment, top);
    for (let k = top; k < top + segment.length; k += SLOTS) {
      tape[k + 3]! += top - offset;
      tape[k + 4] = bodyIndex;
      if (tape[k] !== K_KEY) {
        tape[k + 5] = -1;
      }
    }
    this.length += segment.length;
    return top;
  }

  private tokenize(body: Uint8Array, bodyIndex: number): number {
    let tape = this.tape;
    let capacity = tape.length;
    let length = this.length;
    let stack = this.stack;
    const top = length;
    let depth = 0;
    let state = VALUE;
    const n = body.length;
    const offset = body.byteOffset;
    const words = new Int32Array(body.buffer, 0, body.buffer.byteLength >> 2);
    const lastWord = (offset + n) >> 2;
    for (let i = 0; i < n; i++) {
      const c = body[i]!;
      if (c === 32 || c === 10 || c === 13 || c === 9) {
        continue;
      }
      if (c === 58 && state === COLON) {
        state = VALUE;
        continue;
      }
      if (c === 44 && depth && state === SEPARATOR) {
        state = tape[stack[depth - 1]!] === K_OBJ ? KEY : VALUE;
        continue;
      }
      if (c === 125 || c === 93) {
        if (!depth) {
          return -1;
        }
        const open = stack[--depth]!;
        if (
          c === 125
            ? tape[open] !== K_OBJ || (state !== FIRST_KEY && state !== SEPARATOR)
            : tape[open] !== K_ARR || (state !== FIRST_ITEM && state !== SEPARATOR)
        ) {
          return -1;
        }
        tape[open + 2] = i + 1;
        tape[open + 3] = length;
        state = SEPARATOR;
        continue;
      }
      const keyNext = state === KEY || state === FIRST_KEY;
      if (keyNext ? c !== 34 : state !== VALUE && state !== FIRST_ITEM) {
        return -1;
      }
      if (length + SLOTS > capacity) {
        const grown = new Int32Array(capacity * 2);
        grown.set(tape);
        this.tape = tape = grown;
        capacity = grown.length;
      }
      const at = length;
      if (c === 123 || c === 91) {
        if (depth === stack.length) {
          const grown = new Int32Array(stack.length * 2);
          grown.set(stack);
          this.stack = stack = grown;
        }
        stack[depth++] = at;
        tape[at] = c === 123 ? K_OBJ : K_ARR;
        tape[at + 1] = i;
        tape[at + 4] = bodyIndex;
        tape[at + 5] = -1;
        length += SLOTS;
        state = c === 123 ? FIRST_KEY : FIRST_ITEM;
      } else if (keyNext) {
        const start = i++;
        let escaped = false;
        while (i < n && body[i] !== 34) {
          if (body[i]! < 32) {
            return -1;
          }
          if (body[i] === 92) {
            escaped = true;
            i = afterEscape(body, i);
            if (i === -1) {
              return -1;
            }
          } else {
            i++;
          }
        }
        if (i >= n) {
          return -1;
        }
        tape[at] = K_KEY;
        tape[at + 1] = start;
        tape[at + 2] = i + 1;
        tape[at + 3] = at + SLOTS;
        tape[at + 4] = bodyIndex;
        if (escaped) {
          const key = JSON.parse(decoder.decode(body.subarray(start, i + 1)));
          const canonical = encoder.encode(JSON.stringify(key));
          tape[at + 5] = keyId(canonical, 0, canonical.length);
        } else {
          tape[at + 5] = keyId(body, start, i + 1);
        }
        length += SLOTS;
        state = COLON;
      } else {
        const start = i;
        let kind: number;
        if (c === 34) {
          kind = K_STR;
          i++;
          for (;;) {
            while (i < n && ((i + offset) & 3) !== 0) {
              const d = body[i]!;
              if (d === 34 || d === 92 || d < 32) {
                break;
              }
              i++;
            }
            if (i < n && ((i + offset) & 3) === 0) {
              let k = (i + offset) >> 2;
              while (k < lastWord) {
                const x = words[k]!;
                const q = x ^ 0x22222222;
                const e = x ^ 0x5c5c5c5c;
                if (
                  (((q - 0x01010101) & ~q) | ((e - 0x01010101) & ~e) | ((x - 0x20202020) & ~x)) &
                  0x80808080
                ) {
                  break;
                }
                k++;
              }
              i = k * 4 - offset;
              while (i < n) {
                const d = body[i]!;
                if (d === 34 || d === 92 || d < 32) {
                  break;
                }
                i++;
              }
            }
            if (body[i] !== 92) {
              break;
            }
            i = afterEscape(body, i);
            if (i === -1) {
              return -1;
            }
          }
          if (body[i] !== 34) {
            return -1;
          }
        } else {
          kind = K_PRIM;
          const literal = c === 110 ? 'null' : c === 116 ? 'true' : c === 102 ? 'false' : undefined;
          if (literal) {
            for (let d = 1; d < literal.length; d++) {
              if (body[++i] !== literal.charCodeAt(d)) {
                return -1;
              }
            }
          } else {
            if (c === 45) {
              i++;
            }
            if (body[i] === 48) {
              i++;
            } else {
              if (!isDigit(body[i])) {
                return -1;
              }
              while (isDigit(body[++i])) {}
            }
            if (body[i] === 46) {
              if (!isDigit(body[++i])) {
                return -1;
              }
              while (isDigit(body[++i])) {}
            }
            if ((body[i]! | 32) === 101) {
              i++;
              if (body[i] === 43 || body[i] === 45) {
                i++;
              }
              if (!isDigit(body[i])) {
                return -1;
              }
              while (isDigit(body[++i])) {}
            }
            i--;
          }
        }
        tape[at] = kind;
        tape[at + 1] = start;
        tape[at + 2] = i + 1;
        tape[at + 3] = at + SLOTS;
        tape[at + 4] = bodyIndex;
        tape[at + 5] = -1;
        length += SLOTS;
        state = SEPARATOR;
      }
    }
    if (depth || state !== SEPARATOR) {
      return -1;
    }
    this.length = length;
    return top;
  }

  kind(node: number): number {
    return this.tape[node]!;
  }

  isNull(node: number): boolean {
    return (
      this.tape[node] === K_PRIM && this.bodies[this.tape[node + 4]!]![this.tape[node + 1]!] === 110
    );
  }

  isScalar(node: number): boolean {
    const kind = this.tape[node]!;
    return kind === K_STR || kind === K_PRIM;
  }

  isMerged(node: number): boolean {
    return this.tape[node + 5] !== -1;
  }

  follows(value: number, next: number): boolean {
    return this.tape[value + 3] === next - SLOTS;
  }

  member(obj: number, key: TapeKey): number {
    const tape = this.tape;
    const end = tape[obj + 3]!;
    const id = key.id;
    for (let k = obj + SLOTS; k < end;) {
      if (tape[k + 5] === id && (id >= 0 || this.string(k) === key.name)) {
        return k + SLOTS;
      }
      k = tape[k + SLOTS + 3]!;
    }
    return -1;
  }

  private memberFrom(obj: number, key: TapeKey, from: number): number {
    const tape = this.tape;
    const end = tape[obj + 3]!;
    const id = key.id;
    for (let pass = 0; pass < 2; pass++) {
      const stop = pass === 0 ? end : from;
      for (let k = pass === 0 ? from : obj + SLOTS; k < stop;) {
        if (tape[k + 5] === id && (id >= 0 || this.string(k) === key.name)) {
          return k + SLOTS;
        }
        k = tape[k + SLOTS + 3]!;
      }
    }
    return -1;
  }

  openCursors(view: number): number {
    const base = this.cursorTop;
    for (let p = view; p !== -1; p = this.tape[p + 5]!) {
      if (this.cursorTop === this.cursors.length) {
        const grown = new Int32Array(this.cursors.length * 2);
        grown.set(this.cursors);
        this.cursors = grown;
      }
      this.cursors[this.cursorTop++] = p + SLOTS;
    }
    return base;
  }

  closeCursors(base: number) {
    this.cursorTop = base;
  }

  memberAt(view: number, key: TapeKey, base: number): number {
    const tape = this.tape;
    const cursors = this.cursors;
    if (tape[view + 5] === -1) {
      if (tape[view] !== K_OBJ) {
        return -1;
      }
      const from = cursors[base]! < tape[view + 3]! ? cursors[base]! : view + SLOTS;
      const found = this.memberFrom(view, key, from);
      if (found !== -1) {
        cursors[base] = tape[found + 3]!;
      }
      return found;
    }
    this.foldResult = -1;
    this.foldKind = 0;
    let c = base;
    for (let p = view; p !== -1; p = tape[p + 5]!, c++) {
      if (tape[p] !== K_OBJ) {
        continue;
      }
      const from = cursors[c]! < tape[p + 3]! ? cursors[c]! : p + SLOTS;
      const found = this.memberFrom(p, key, from);
      if (found !== -1) {
        cursors[c] = tape[found + 3]!;
        this.fold(found);
      }
    }
    return this.foldResult;
  }

  firstItem(list: number): number {
    const k = list + SLOTS;
    return k < this.tape[list + 3]! ? k : -1;
  }

  nextItem(list: number, item: number): number {
    const k = this.tape[item + 3]!;
    return k < this.tape[list + 3]! ? k : -1;
  }

  item(list: number, index: number): number {
    const tape = this.tape;
    const end = tape[list + 3]!;
    let k = list + SLOTS;
    for (let i = 0; i < index && k < end; i++) {
      k = tape[k + 3]!;
    }
    return k < end ? k : -1;
  }

  forEachItem(list: number, fn: (item: number, index: number) => void) {
    const tape = this.tape;
    const merged = tape[list + 5] !== -1;
    const end = tape[list + 3]!;
    let index = 0;
    for (let k = list + SLOTS; k < end; k = tape[k + 3]!, index++) {
      fn(merged ? this.itemOf(list, index) : k, index);
    }
  }

  private inChain(from: number, node: number) {
    for (let p = from; p !== -1; p = this.tape[p + 5]!) {
      if (p === node) {
        return true;
      }
    }
    return false;
  }

  link(target: number, node: number) {
    if (this.inChain(target, node) || this.inChain(node, target)) {
      return;
    }
    let p = target;
    while (this.tape[p + 5] !== -1) {
      p = this.tape[p + 5]!;
    }
    this.tape[p + 5] = node;
  }

  resolve(view: number, keys: TapeKey[]): number {
    const tape = this.tape;
    if (++idStamp === 0x7fffffff) {
      idStamps.fill(0);
      idStamp = 1;
    }
    const stamp = idStamp;
    for (let p = view; p !== -1; p = tape[p + 5]!) {
      if (tape[p] !== K_OBJ) {
        continue;
      }
      for (let k = p + SLOTS, end = tape[p + 3]!; k < end; k = tape[k + SLOTS + 3]!) {
        const id = tape[k + 5]!;
        if (id < 0) {
          continue;
        }
        if (idStamps[id] === stamp) {
          idValues[id] = this.foldPair(idValues[id]!, k + SLOTS);
        } else {
          idStamps[id] = stamp;
          idValues[id] = k + SLOTS;
        }
      }
    }
    const base = this.indexTop;
    const top = base + keys.length;
    if (top > this.index.length) {
      let size = this.index.length * 2;
      while (size < top) {
        size *= 2;
      }
      const grown = new Int32Array(size);
      grown.set(this.index.subarray(0, base));
      this.index = grown;
    }
    const index = this.index;
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      const id = key.id;
      index[base + i] =
        id < 0 ? this.memberOf(view, key) : idStamps[id] === stamp ? idValues[id]! : -1;
    }
    this.indexTop = top;
    return base;
  }

  resolved(at: number): number {
    return this.index[at]!;
  }

  closeIndex(base: number) {
    this.indexTop = base;
  }

  get(view: number, key: TapeKey): number {
    return this.tape[view + 5] === -1
      ? this.tape[view] === K_OBJ
        ? this.member(view, key)
        : -1
      : this.memberOf(view, key);
  }

  private foldPair(target: number, value: number): number {
    const tape = this.tape;
    if (this.isNull(value)) {
      return target;
    }
    const kind = tape[value]!;
    if ((kind === K_OBJ || kind === K_ARR) && tape[target] === kind) {
      this.link(target, value);
      return target;
    }
    return value;
  }

  private fold(v: number) {
    const kind = this.tape[v]!;
    if (kind === K_PRIM && this.isNull(v)) {
      if (this.foldKind === 0) {
        this.foldKind = K_PRIM;
        this.foldResult = v;
      }
      return;
    }
    if ((kind === K_OBJ || kind === K_ARR) && this.foldKind === kind) {
      this.link(this.foldResult, v);
      return;
    }
    this.foldKind = kind === K_STR ? K_PRIM : kind;
    this.foldResult = v;
  }

  memberOf(view: number, key: TapeKey): number {
    const tape = this.tape;
    if (tape[view + 5] === -1) {
      return tape[view] === K_OBJ ? this.member(view, key) : -1;
    }
    this.foldResult = -1;
    this.foldKind = 0;
    for (let p = view; p !== -1; p = tape[p + 5]!) {
      if (tape[p] !== K_OBJ) {
        continue;
      }
      const v = this.member(p, key);
      if (v !== -1) {
        this.fold(v);
      }
    }
    return this.foldResult;
  }

  itemOf(view: number, index: number): number {
    const tape = this.tape;
    if (tape[view + 5] === -1) {
      return this.item(view, index);
    }
    this.foldResult = -1;
    this.foldKind = 0;
    for (let p = view; p !== -1; p = tape[p + 5]!) {
      if (tape[p] !== K_ARR) {
        continue;
      }
      const v = this.item(p, index);
      if (v !== -1) {
        this.fold(v);
      }
    }
    return this.foldResult;
  }

  typename(node: number): string | undefined {
    if (node === -1 || this.tape[node] !== K_STR) {
      return undefined;
    }
    const tape = this.tape;
    const id = keyId(this.bodies[tape[node + 4]!]!, tape[node + 1]!, tape[node + 2]!);
    if (id < 0) {
      return this.string(node);
    }
    let typename = typenamesById[id];
    if (typename === undefined) {
      typename = typenamesById[id] = this.string(node)!;
    }
    return typename;
  }

  string(node: number): string | undefined {
    if (node === -1 || (this.tape[node] !== K_STR && this.tape[node] !== K_KEY)) {
      return undefined;
    }
    const body = this.bodies[this.tape[node + 4]!]!;
    const start = this.tape[node + 1]! + 1;
    const end = this.tape[node + 2]! - 1;
    for (let i = start; i < end; i++) {
      if (body[i] === 92 || body[i]! > 127) {
        return JSON.parse(decoder.decode(body.subarray(start - 1, end + 1)));
      }
    }
    return byteString(body, start, end);
  }

  read(view: number): unknown {
    if (view === -1) {
      return undefined;
    }
    const kind = this.tape[view]!;
    if (kind === K_OBJ) {
      const out: Record<string, unknown> = {};
      for (let p = view; p !== -1; p = this.tape[p + 5]!) {
        if (this.tape[p] !== K_OBJ) {
          continue;
        }
        const end = this.tape[p + 3]!;
        for (let k = p + SLOTS; k < end; k = this.tape[k + SLOTS + 3]!) {
          const key = this.string(k)!;
          if (key === '__proto__' || Object.hasOwn(out, key)) {
            continue;
          }
          out[key] = this.read(this.memberOf(view, quotedKey(key)));
        }
      }
      return out;
    }
    if (kind === K_ARR) {
      const out: unknown[] = [];
      this.forEachItem(view, item => out.push(this.read(item)));
      return out;
    }
    if (kind === K_STR) {
      return this.string(view);
    }
    const body = this.bodies[this.tape[view + 4]!]!;
    return JSON.parse(latin1.decode(body.subarray(this.tape[view + 1]!, this.tape[view + 2]!)));
  }

  copyMembers(writer: ResponseWriter, first: number, last: number) {
    const tape = this.tape;
    writer.copy(this.bodies[tape[first + 4]!]!, tape[first - SLOTS + 1]!, tape[last + 2]!);
  }

  copyTo(writer: ResponseWriter, node: number) {
    const tape = this.tape;
    writer.copy(this.bodies[tape[node + 4]!]!, tape[node + 1]!, tape[node + 2]!);
  }

  reset() {
    this.length = 0;
    this.bodies = [];
    this.unsharedBodies = 0;
    this.cursorTop = 0;
    this.indexTop = 0;
  }
}

const nodeBufferCopy = (globalThis as { Buffer?: { prototype: { copy: Function } } }).Buffer
  ?.prototype.copy;

const quotedStrings = new Map<string, Uint8Array>();

function quotedString(s: string): Uint8Array {
  let quoted = quotedStrings.get(s);
  if (!quoted) {
    quoted = encoder.encode(JSON.stringify(s));
    if (quotedStrings.size < 10_000) {
      quotedStrings.set(s, quoted);
    }
  }
  return quoted;
}

export class ResponseWriter {
  out = new Uint8Array(1 << 14);
  length = 0;

  private ensure(extra: number) {
    if (this.length + extra <= this.out.length) {
      return;
    }
    let size = this.out.length * 2;
    while (size < this.length + extra) {
      size *= 2;
    }
    const grown = new Uint8Array(size);
    grown.set(this.out.subarray(0, this.length));
    this.out = grown;
  }

  byte(c: number) {
    this.ensure(1);
    this.out[this.length++] = c;
  }

  bytes(b: Uint8Array, from = 0) {
    const len = b.length - from;
    this.ensure(len);
    const at = this.length;
    if (len < 32) {
      const out = this.out;
      for (let k = 0; k < len; k++) {
        out[at + k] = b[from + k]!;
      }
    } else {
      this.out.set(from ? b.subarray(from) : b, at);
    }
    this.length = at + len;
  }

  copy(body: Uint8Array, start: number, end: number) {
    const len = end - start;
    this.ensure(len);
    if (len < 32) {
      const out = this.out;
      const at = this.length;
      for (let k = 0; k < len; k++) {
        out[at + k] = body[start + k]!;
      }
    } else if (nodeBufferCopy) {
      nodeBufferCopy.call(body, this.out, this.length, start, end);
    } else {
      this.out.set(body.subarray(start, end), this.length);
    }
    this.length += len;
  }

  null() {
    this.ensure(4);
    const out = this.out;
    out[this.length++] = 110;
    out[this.length++] = 117;
    out[this.length++] = 108;
    out[this.length++] = 108;
  }

  string(s: string) {
    this.bytes(quotedString(s));
  }

  take(): Uint8Array {
    return this.out.slice(0, this.length);
  }

  reset() {
    this.length = 0;
  }
}

export const EMPTY_OBJECT = encoder.encode('{}');
export const DATA_PREFIX = encoder.encode('{"data":');
export const textEncoder = encoder;
