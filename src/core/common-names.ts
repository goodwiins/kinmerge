import { bounded, yearGap, type YearBounds } from "./score";

export interface SeedPerson {
  id: string;
  bounds: YearBounds | null;
  death: YearBounds | null;
  place: string | null;
  sex: string;
  cid: string;
  given: string;
  swapped?: boolean;
}

type Bucket = { people: SeedPerson[]; next: number };
type Interval = { lo: number; hi: number; max: number; bucket: Bucket; left?: Interval; right?: Interval };

/** Balanced interval index. Identical ranges share one rotating bucket, so a
 * 5,000-way tie doesn't require enumerating millions of pairs. */
function index(sorted: Interval[], start = 0, end = sorted.length): Interval | undefined {
  if (start === end) return;
  const mid = (start + end) >>> 1;
  const node = sorted[mid];
  node.left = index(sorted, start, mid);
  node.right = index(sorted, mid + 1, end);
  node.max = Math.max(node.hi, node.left?.max ?? -Infinity, node.right?.max ?? -Infinity);
  return node;
}

function add(groups: Map<string, Bucket>, key: string, p: SeedPerson) {
  const bucket = groups.get(key) ?? { people: [], next: 0 };
  bucket.people.push(p);
  groups.set(key, bucket);
}

/** Prefer exact written names before considering phonetic alternatives.
 * Each index holds one sex and one spelling orientation. */
function lookup(people: SeedPerson[], years: number) {
  const dates = new Map<string, Bucket>();
  const places = new Map<string, Bucket>();
  const undated = new Map<string, Bucket>();
  for (const p of people) {
    if (bounded(p.bounds)) add(dates, p.bounds.join(","), p);
    else if (p.place) add(undated, p.place, p);
    if (p.place) add(places, p.place, p);
  }
  const root = index([...dates.values()].map(bucket => {
    const [lo, hi] = bucket.people[0].bounds!;
    return { lo, hi, max: hi, bucket };
  }).sort((x, y) => x.lo - y.lo));

  return (p: SeedPerson, take: (q: SeedPerson) => boolean) => {
    function visit(bucket?: Bucket) {
      if (!bucket) return true;
      const n = bucket.people.length;
      for (let i = 0; i < n; i++) {
        const q = bucket.people[(bucket.next + i) % n];
        if (!take(q)) {
          bucket.next = (bucket.next + 1) % n;
          return false;
        }
      }
      return true;
    }
    if (!bounded(p.bounds)) {
      if (p.place) visit(places.get(p.place));
      return;
    }
    const [lo, hi] = p.bounds;
    // Expand only until the nearest window fills the shortlist.
    function search(node: Interval | undefined, gap: number): boolean {
      if (!node || node.max < lo - gap) return true;
      if (!search(node.left, gap)) return false;
      if (node.lo > hi + gap) return true;
      if (Math.max(0, node.lo - hi, lo - node.hi) === gap && !visit(node.bucket)) return false;
      return search(node.right, gap);
    }
    for (let gap = 0; gap <= years; gap++) if (!search(root, gap)) return;
    if (p.place) visit(undated.get(p.place));
  };
}

export function largeBlock(
  A: SeedPerson[], B: SeedPerson[], years: number, limit: number, limited: Set<string>,
  consider: (a: SeedPerson, b: SeedPerson) => void,
) {
  // Build shortlists from both sides. Count a person once even when multiple
  // alternate names hit the same cap. Mark missing dates that require a fallback.
  const proposals = new Map<string, { a: SeedPerson; b: SeedPerson; rank: number }>();
  function propose(from: SeedPerson[], to: SeedPerson[], reverse: boolean) {
    const groups = new Map<string, Bucket>();
    for (const q of to) {
      const prefix = q.sex + (q.swapped ? "!" : "=");
      add(groups, prefix, q);
      add(groups, prefix + q.given, q);
    }
    const indices = new Map([...groups].map(([key, group]) => [key, lookup(group.people, years)]));
    for (const p of from) {
      if (!bounded(p.bounds)) limited.add(p.id);
      const choices = new Set<string>();
      const take = (q: SeedPerson) => {
        if (p.cid === q.cid || choices.has(q.id)) return true;
        const gap = yearGap(p.bounds, q.bounds);
        if (gap !== null && gap > years) return true;
        choices.add(q.id);
        if (choices.size > limit) {
          limited.add(p.id);
          return false;
        }
        const [a,b] = reverse ? [q,p] : [p,q];
        const distance = bounded(p.bounds) && bounded(q.bounds) ? gap! : years + 1;
        proposals.set(a.id + "|" + b.id, { a, b, rank: (a.given === b.given ? 0 : years + 2) + distance });
        return true;
      };
      for (const name of [p.given, ""]) {
        for (const sex of p.sex === "U" ? ["U","M","F"] : [p.sex,"U"]) {
          for (const orientation of p.swapped ? ["="] : ["=","!"]) {
            if (choices.size <= limit) indices.get(sex + orientation + name)?.(p, take);
          }
        }
      }
    }
  }
  propose(A, B, false);
  propose(B, A, true);
  const counts = new Map<string, number>();
  for (const {a,b} of [...proposals.values()].sort((x,y) => x.rank - y.rank)) {
    const x = counts.get(a.id) ?? 0;
    const y = counts.get(b.id) ?? 0;
    if (x >= limit || y >= limit) {
      limited.add(a.id);
      limited.add(b.id);
      continue;
    }
    counts.set(a.id, x + 1);
    counts.set(b.id, y + 1);
    consider(a,b);
  }
}
