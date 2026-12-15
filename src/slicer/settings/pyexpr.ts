/**
 * A small Python-expression evaluator for Cura setting formulas
 * ("value", "resolve", "enabled" in *.def.json). Supports literals, names,
 * arithmetic (/, //, %, **), comparisons (chained), and/or/not, `in`,
 * conditional expressions, calls, attribute access, indexing, list/tuple
 * literals and generator expressions inside calls (`all(p != 'x' for p in xs)`).
 */

export type PyValue = number | string | boolean | null | PyValue[] | ((...a: PyValue[]) => PyValue) | { [k: string]: PyValue };

type Node =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'name'; v: string }
  | { t: 'list'; items: Node[] }
  | { t: 'un'; op: string; a: Node }
  | { t: 'bin'; op: string; a: Node; b: Node }
  | { t: 'cmp'; ops: string[]; items: Node[] }
  | { t: 'and' | 'or'; a: Node; b: Node }
  | { t: 'if'; c: Node; a: Node; b: Node }
  | { t: 'call'; f: Node; args: Node[] }
  | { t: 'attr'; o: Node; name: string }
  | { t: 'idx'; o: Node; i: Node }
  | { t: 'gen'; e: Node; v: string; it: Node; cond?: Node };

interface Tok {
  k: 'num' | 'str' | 'name' | 'op' | 'end';
  v: string;
}

const OPS = ['**', '//', '==', '!=', '<=', '>=', '<', '>', '+', '-', '*', '/', '%', '(', ')', '[', ']', ',', '.', ':', '{', '}'];

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(\d+\.?\d*(e[+-]?\d+)?|\.\d+(e[+-]?\d+)?)/i.exec(src.slice(i))!;
      out.push({ k: 'num', v: m[0] });
      i += m[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1, s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < src.length) { s += src[j + 1] === 'n' ? '\n' : src[j + 1]; j += 2; continue; }
        s += src[j++];
      }
      out.push({ k: 'str', v: s });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z_0-9]*/.exec(src.slice(i))!;
      out.push({ k: 'name', v: m[0] });
      i += m[0].length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new Error(`Unexpected '${c}' in ${src}`);
    out.push({ k: 'op', v: op });
    i += op.length;
  }
  out.push({ k: 'end', v: '' });
  return out;
}

class Parser {
  i = 0;
  constructor(private toks: Tok[]) {}
  peek() { return this.toks[this.i]!; }
  next() { return this.toks[this.i++]!; }
  isOp(v: string) { const t = this.peek(); return t.k === 'op' && t.v === v; }
  isKw(v: string) { const t = this.peek(); return t.k === 'name' && t.v === v; }
  expect(v: string) {
    const t = this.next();
    if (t.v !== v) throw new Error(`Expected '${v}' but found '${t.v}'`);
  }
  parse(): Node {
    const n = this.expr();
    if (this.peek().k !== 'end') throw new Error(`Unexpected '${this.peek().v}'`);
    return n;
  }
  expr(): Node {
    const a = this.or();
    if (this.isKw('if')) {
      this.next();
      const c = this.or();
      this.expect('else');
      const b = this.expr();
      return { t: 'if', c, a, b };
    }
    return a;
  }
  or(): Node {
    let a = this.and();
    while (this.isKw('or')) { this.next(); a = { t: 'or', a, b: this.and() }; }
    return a;
  }
  and(): Node {
    let a = this.not();
    while (this.isKw('and')) { this.next(); a = { t: 'and', a, b: this.not() }; }
    return a;
  }
  not(): Node {
    if (this.isKw('not')) { this.next(); return { t: 'un', op: 'not', a: this.not() }; }
    return this.cmp();
  }
  cmp(): Node {
    const first = this.arith();
    const ops: string[] = [], items = [first];
    for (;;) {
      const t = this.peek();
      if (t.k === 'op' && ['==', '!=', '<', '>', '<=', '>='].includes(t.v)) { this.next(); ops.push(t.v); }
      else if (this.isKw('in')) { this.next(); ops.push('in'); }
      else if (this.isKw('not') && this.toks[this.i + 1]?.v === 'in') { this.i += 2; ops.push('not in'); }
      else if (this.isKw('is')) {
        this.next();
        if (this.isKw('not')) { this.next(); ops.push('!='); } else ops.push('==');
      } else break;
      items.push(this.arith());
    }
    return ops.length ? { t: 'cmp', ops, items } : first;
  }
  arith(): Node {
    let a = this.term();
    while (this.isOp('+') || this.isOp('-')) { const op = this.next().v; a = { t: 'bin', op, a, b: this.term() }; }
    return a;
  }
  term(): Node {
    let a = this.unary();
    while (this.isOp('*') || this.isOp('/') || this.isOp('//') || this.isOp('%')) { const op = this.next().v; a = { t: 'bin', op, a, b: this.unary() }; }
    return a;
  }
  unary(): Node {
    if (this.isOp('-') || this.isOp('+')) { const op = this.next().v; return { t: 'un', op, a: this.unary() }; }
    return this.power();
  }
  power(): Node {
    const a = this.postfix();
    if (this.isOp('**')) { this.next(); return { t: 'bin', op: '**', a, b: this.unary() }; }
    return a;
  }
  postfix(): Node {
    let n = this.atom();
    for (;;) {
      if (this.isOp('(')) {
        this.next();
        const args: Node[] = [];
        while (!this.isOp(')')) {
          let e = this.expr();
          if (this.isKw('for')) e = this.gen(e);
          args.push(e);
          if (this.isOp(',')) this.next();
          else break;
        }
        this.expect(')');
        n = { t: 'call', f: n, args };
      } else if (this.isOp('[')) {
        this.next();
        const i = this.expr();
        this.expect(']');
        n = { t: 'idx', o: n, i };
      } else if (this.isOp('.')) {
        this.next();
        n = { t: 'attr', o: n, name: this.next().v };
      } else return n;
    }
  }
  gen(e: Node): Node {
    this.expect('for');
    const v = this.next().v;
    this.expect('in');
    const it = this.or();
    let cond: Node | undefined;
    if (this.isKw('if')) { this.next(); cond = this.or(); }
    return { t: 'gen', e, v, it, cond };
  }
  atom(): Node {
    const t = this.next();
    if (t.k === 'num') return { t: 'num', v: Number(t.v) };
    if (t.k === 'str') {
      let v = t.v;
      while (this.peek().k === 'str') v += this.next().v; // implicit concatenation
      return { t: 'str', v };
    }
    if (t.k === 'name') return { t: 'name', v: t.v };
    if (t.k === 'op' && (t.v === '(' || t.v === '[')) {
      const close = t.v === '(' ? ')' : ']';
      const items: Node[] = [];
      let tuple = false;
      while (!this.isOp(close)) {
        let e = this.expr();
        if (this.isKw('for')) e = this.gen(e);
        items.push(e);
        if (this.isOp(',')) { this.next(); tuple = true; } else break;
      }
      this.expect(close);
      if (close === ')' && items.length === 1 && !tuple) return items[0]!;
      if (items.length === 1 && items[0]!.t === 'gen') return items[0]!;
      return { t: 'list', items };
    }
    throw new Error(`Unexpected '${t.v}'`);
  }
}

const cache = new Map<string, Node>();
export function parsePy(src: string): Node {
  let n = cache.get(src);
  if (!n) {
    n = new Parser(tokenize(src)).parse();
    cache.set(src, n);
  }
  return n;
}

export const truthy = (v: PyValue): boolean => {
  if (Array.isArray(v)) return v.length > 0;
  if (v === null || v === undefined) return false;
  if (typeof v === 'object') return true;
  return !!v;
};

function eq(a: PyValue, b: PyValue): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => eq(x, b[i]!));
  if (typeof a === 'boolean' && typeof b === 'number') return Number(a) === b;
  if (typeof b === 'boolean' && typeof a === 'number') return a === Number(b);
  return a === b;
}

const num = (v: PyValue): number => (typeof v === 'boolean' ? Number(v) : typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && !isNaN(+v) ? +v : NaN);

function pyRound(x: number, n = 0) {
  const k = 10 ** n;
  const y = x * k;
  const r = Math.round(y);
  // banker's rounding on exact halves, like Python 3
  const res = Math.abs(y % 1) === 0.5 ? (r % 2 === 0 ? r : r - 1) : r;
  return res / k;
}

const listOf = (v: PyValue): PyValue[] => (Array.isArray(v) ? v : typeof v === 'string' ? [...v] : v && typeof v === 'object' ? Object.keys(v) : []);

const BUILTINS: Record<string, PyValue> = {
  True: true,
  False: false,
  None: null,
  min: ((...a: PyValue[]) => Math.min(...(a.length === 1 ? listOf(a[0]!) : a).map(num))) as PyValue,
  max: ((...a: PyValue[]) => Math.max(...(a.length === 1 ? listOf(a[0]!) : a).map(num))) as PyValue,
  abs: ((x: PyValue) => Math.abs(num(x))) as PyValue,
  round: ((x: PyValue, n?: PyValue) => pyRound(num(x), n === undefined ? 0 : num(n))) as PyValue,
  int: ((x: PyValue) => (typeof x === 'string' ? parseInt(x, 10) : Math.trunc(num(x)))) as PyValue,
  float: ((x: PyValue) => num(x)) as PyValue,
  str: ((x: PyValue) => (typeof x === 'boolean' ? (x ? 'True' : 'False') : String(x))) as PyValue,
  bool: ((x: PyValue) => truthy(x)) as PyValue,
  len: ((x: PyValue) => listOf(x).length) as PyValue,
  sum: ((x: PyValue) => listOf(x).reduce<number>((s, v) => s + num(v), 0)) as PyValue,
  any: ((x: PyValue) => listOf(x).some(truthy)) as PyValue,
  all: ((x: PyValue) => listOf(x).every(truthy)) as PyValue,
  list: ((x: PyValue) => listOf(x)) as PyValue,
  map: ((f: PyValue, x: PyValue) => listOf(x).map((v) => (f as (a: PyValue) => PyValue)(v))) as PyValue,
  math: {
    sqrt: ((x: PyValue) => Math.sqrt(num(x))) as PyValue,
    ceil: ((x: PyValue) => Math.ceil(num(x))) as PyValue,
    floor: ((x: PyValue) => Math.floor(num(x))) as PyValue,
    log: ((x: PyValue, b?: PyValue) => (b === undefined ? Math.log(num(x)) : Math.log(num(x)) / Math.log(num(b)))) as PyValue,
    tan: ((x: PyValue) => Math.tan(num(x))) as PyValue,
    sin: ((x: PyValue) => Math.sin(num(x))) as PyValue,
    cos: ((x: PyValue) => Math.cos(num(x))) as PyValue,
    atan: ((x: PyValue) => Math.atan(num(x))) as PyValue,
    radians: ((x: PyValue) => (num(x) * Math.PI) / 180) as PyValue,
    degrees: ((x: PyValue) => (num(x) * 180) / Math.PI) as PyValue,
    pi: Math.PI,
  },
};

export type Lookup = (name: string) => PyValue;

/** Evaluates a parsed expression; `lookup` resolves names that are not builtins. */
export function evalPy(n: Node, lookup: Lookup, locals: Record<string, PyValue> = {}): PyValue {
  const ev = (x: Node): PyValue => evalPy(x, lookup, locals);
  switch (n.t) {
    case 'num':
    case 'str':
      return n.v;
    case 'name':
      if (n.v in locals) return locals[n.v]!;
      if (n.v in BUILTINS) return BUILTINS[n.v]!;
      return lookup(n.v);
    case 'list':
      return n.items.map(ev);
    case 'un': {
      const a = ev(n.a);
      if (n.op === 'not') return !truthy(a);
      return n.op === '-' ? -num(a) : num(a);
    }
    case 'and': {
      const a = ev(n.a);
      return truthy(a) ? ev(n.b) : a;
    }
    case 'or': {
      const a = ev(n.a);
      return truthy(a) ? a : ev(n.b);
    }
    case 'if':
      return truthy(ev(n.c)) ? ev(n.a) : ev(n.b);
    case 'bin': {
      const a = ev(n.a), b = ev(n.b);
      switch (n.op) {
        case '+':
          if (typeof a === 'string' || typeof b === 'string') return String(a) + String(b);
          if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
          return num(a) + num(b);
        case '-': return num(a) - num(b);
        case '*':
          if (typeof a === 'string') return a.repeat(Math.max(0, num(b)));
          if (Array.isArray(a)) return Array.from({ length: Math.max(0, num(b)) }, () => a).flat();
          return num(a) * num(b);
        case '/': { const d = num(b); if (d === 0) throw new Error('Division by zero'); return num(a) / d; }
        case '//': { const d = num(b); if (d === 0) throw new Error('Division by zero'); return Math.floor(num(a) / d); }
        case '%': { const x = num(a), y = num(b); if (y === 0) throw new Error('Division by zero'); return ((x % y) + y) % y; }
        case '**': return num(a) ** num(b);
      }
      throw new Error(`Unknown operator ${n.op}`);
    }
    case 'cmp': {
      let left = ev(n.items[0]!);
      for (let i = 0; i < n.ops.length; i++) {
        const right = ev(n.items[i + 1]!);
        const op = n.ops[i]!;
        let ok: boolean;
        if (op === '==') ok = eq(left, right);
        else if (op === '!=') ok = !eq(left, right);
        else if (op === 'in' || op === 'not in') {
          const has = typeof right === 'string' ? right.includes(String(left)) : listOf(right).some((x) => eq(x, left));
          ok = op === 'in' ? has : !has;
        } else {
          const x = typeof left === 'string' && typeof right === 'string' ? left : num(left);
          const y = typeof left === 'string' && typeof right === 'string' ? right : num(right);
          ok = op === '<' ? x < y : op === '>' ? x > y : op === '<=' ? x <= y : x >= y;
        }
        if (!ok) return false;
        left = right;
      }
      return true;
    }
    case 'call': {
      if (n.f.t === 'attr') {
        const o = ev(n.f.o);
        const args = n.args.map(ev);
        if (typeof o === 'string') {
          const m = n.f.name;
          if (m === 'lower') return o.toLowerCase();
          if (m === 'upper') return o.toUpperCase();
          if (m === 'strip') return o.trim();
          if (m === 'startswith') return o.startsWith(String(args[0]));
          if (m === 'endswith') return o.endsWith(String(args[0]));
          if (m === 'replace') return o.split(String(args[0])).join(String(args[1]));
          if (m === 'split') return o.split(args[0] === undefined ? /\s+/ : String(args[0]));
        }
        if (o && typeof o === 'object' && !Array.isArray(o)) {
          const f = (o as Record<string, PyValue>)[n.f.name];
          if (typeof f === 'function') return f(...args);
        }
        throw new Error(`Unknown method ${n.f.name}`);
      }
      const f = ev(n.f);
      if (typeof f !== 'function') throw new Error(`Not callable`);
      return f(...n.args.map(ev));
    }
    case 'attr': {
      const o = ev(n.o);
      if (o && typeof o === 'object' && !Array.isArray(o)) return (o as Record<string, PyValue>)[n.name] ?? null;
      throw new Error(`No attribute ${n.name}`);
    }
    case 'idx': {
      const o = ev(n.o), i = ev(n.i);
      if (Array.isArray(o) || typeof o === 'string') {
        let k = num(i);
        if (k < 0) k += o.length;
        return (o as PyValue[])[k] ?? null;
      }
      if (o && typeof o === 'object') return (o as Record<string, PyValue>)[String(i)] ?? null;
      throw new Error('Not indexable');
    }
    case 'gen': {
      const out: PyValue[] = [];
      for (const v of listOf(ev(n.it))) {
        const l = { ...locals, [n.v]: v };
        if (n.cond && !truthy(evalPy(n.cond, lookup, l))) continue;
        out.push(evalPy(n.e, lookup, l));
      }
      return out;
    }
  }
}

/** Python-style text of a value (what Cura sends to CuraEngine). */
export function pyStr(v: PyValue): string {
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (v === null) return 'None';
  if (Array.isArray(v)) return `[${v.map((x) => (typeof x === 'string' ? `'${x}'` : pyStr(x))).join(', ')}]`;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '0';
    return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(12)));
  }
  return String(v);
}
