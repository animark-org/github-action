// Line based before / after summary of the diagram source.

export interface LineOp {
  kind: " " | "+" | "-";
  text: string;
}

export interface DslDiff {
  added: number;
  removed: number;
  connectionsAdded: number;
  connectionsRemoved: number;
  beforeLines: number;
  afterLines: number;
  /** Changed hunks with context, without the fence. Empty when nothing changed. */
  patch: string;
}

const MAX_LCS_CELLS = 4_000_000;
const CONTEXT = 2;
const CONNECTION = /-{1,2}>|<-{1,2}|==>|-\.->| -x /;

const lines = (s: string): string[] => (s === "" ? [] : s.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n"));

function diffLines(a: string[], b: string[]): LineOp[] {
  if (a.length * b.length > MAX_LCS_CELLS) {
    return [...a.map((text): LineOp => ({ kind: "-", text })), ...b.map((text): LineOp => ({ kind: "+", text }))];
  }
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  const at = (i: number, j: number): number => table[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) table[i * width + j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  }
  const ops: LineOp[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      ops.push({ kind: " ", text: a[i] ?? "" });
      i++;
      j++;
    } else if (i < a.length && (j >= b.length || at(i + 1, j) >= at(i, j + 1))) ops.push({ kind: "-", text: a[i++] ?? "" });
    else ops.push({ kind: "+", text: b[j++] ?? "" });
  }
  return ops;
}

export function diffDsl(before: string, after: string): DslDiff {
  const a = lines(before);
  const b = lines(after);
  const ops = diffLines(a, b);
  const count = (kind: LineOp["kind"], filter?: RegExp): number => ops.filter((o) => o.kind === kind && (!filter || filter.test(o.text))).length;

  const keep = new Set<number>();
  ops.forEach((o, i) => {
    if (o.kind !== " ") for (let k = Math.max(0, i - CONTEXT); k <= Math.min(ops.length - 1, i + CONTEXT); k++) keep.add(k);
  });
  const patch: string[] = [];
  let last = -1;
  for (const i of [...keep].sort((x, y) => x - y)) {
    if (i > last + 1 && patch.length) patch.push("@@");
    const op = ops[i];
    if (op) patch.push(`${op.kind}${op.text}`);
    last = i;
  }

  return {
    added: count("+"),
    removed: count("-"),
    connectionsAdded: count("+", CONNECTION),
    connectionsRemoved: count("-", CONNECTION),
    beforeLines: a.length,
    afterLines: b.length,
    patch: patch.join("\n"),
  };
}
