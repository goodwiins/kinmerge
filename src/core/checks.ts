// Pre-accept refusals and post-accept review flags (PLAN.md "Matching" 6).
import { chunks } from "./load";
import { SCORE, yearGap, yearRange } from "./score";
import type { Db, Flag, FlagKind, Row } from "./types";

/**
 * Directed ancestry across clusters: PARENT_OF edges forward, SAME_AS edges
 * (stored in both directions) to step between records of one cluster.
 * Following PARENT_OF only forward means cousin marriages and ordinary
 * siblings never look like a cycle. shortestPath keeps it a breadth-first
 * search; on a 400-person pair of trees it runs in a few milliseconds.
 */
export const ANCESTOR_CYPHER = `MATCH (x:Person {cid: $from}), (y:Person {cid: $to})
MATCH p = shortestPath((x)-[:PARENT_OF|SAME_AS*1..60]->(y))
RETURN [n IN nodes(p) | n.id] AS path
LIMIT 1`;

/** Returns the path ids when cluster `from` is an ancestor of cluster `to`. */
export function ancestorPath(db: Db, from: string, to: string): string[] | null {
  if (from === to) return null;
  const rows = db.run(ANCESTOR_CYPHER, { from, to });
  return rows.length > 0 ? (rows[0].path as string[]) : null;
}

/** Why accepting a=b must be refused, or null when it is allowed. */
export function refusalReason(db: Db, aId: string, bId: string): string | null {
  const rows = db.run(
    `MATCH (a:Person {id: $a}), (b:Person {id: $b})
     MATCH (m:Person) WHERE m.cid = a.cid OR m.cid = b.cid
     RETURN a.cid AS ca, b.cid AS cb, m.tree AS tree, collect(m.id) AS ids`,
    { a: aId, b: bId },
  );
  if (rows.length === 0) return `unknown person ${aId} or ${bId}`;
  const ca = rows[0].ca as string;
  const cb = rows[0].cb as string;
  if (ca === cb) return null;
  for (const r of rows) {
    const ids = r.ids as string[];
    if (ids.length > 1) return `the merged person would hold two records of tree ${r.tree}: ${ids.join(", ")}`;
  }
  if (ancestorPath(db, cb, ca)) return `${bId} is already an ancestor of ${aId}`;
  if (ancestorPath(db, ca, cb)) return `${aId} is already an ancestor of ${bId}`;
  return null;
}

/** Ancestor clusters of `cid` along PARENT_OF (the cluster itself included), at most `max`. */
function ancestors(db: Db, cid: string, max = 5000): Set<string> {
  const seen = new Set<string>([cid]);
  let frontier = [cid];
  for (let depth = 0; depth < 60 && frontier.length > 0 && seen.size < max; depth++) {
    const next: string[] = [];
    for (const part of chunks(frontier)) {
      for (const r of db.run(
        "UNWIND $cids AS c MATCH (x:Person {cid: c}) MATCH (x)<-[:PARENT_OF]-(p:Person) RETURN DISTINCT p.cid AS cid",
        { cids: part },
      )) {
        const c = r.cid as string;
        if (!seen.has(c)) {
          seen.add(c);
          next.push(c);
        }
      }
    }
    frontier = next;
  }
  return seen;
}

/**
 * Open candidates that accepting into cluster `cid` has made impossible because
 * merging them would now make someone their own ancestor. Such a pair has one
 * record among the cluster's ancestors and the other among its descendants, so
 * only open candidates of the ancestors are looked at, and each one only when
 * its other record descends from the cluster (one shortest-path query).
 */
export function newlyRefused(db: Db, cid: string): { a: string; b: string; reason: string }[] {
  const up = ancestors(db, cid);
  up.delete(cid);
  if (up.size === 0) return [];
  const pairs = new Map<string, { a: string; b: string; qc: string }>();
  for (const part of chunks([...up])) {
    for (const r of db.run(
      `UNWIND $cids AS c
       MATCH (p:Person {cid: c})-[m:MAYBE_SAME {status: 'open'}]-(q:Person)
       RETURN startNode(m).id AS a, endNode(m).id AS b, q.cid AS qc`,
      { cids: part },
    )) {
      const qc = r.qc as string;
      if (qc === cid || up.has(qc)) continue;
      pairs.set(`${r.a}|${r.b}`, { a: r.a as string, b: r.b as string, qc });
    }
  }
  const out: { a: string; b: string; reason: string }[] = [];
  const descends = new Map<string, boolean>();
  for (const p of pairs.values()) {
    if (!descends.has(p.qc)) descends.set(p.qc, ancestorPath(db, cid, p.qc) !== null);
    if (!descends.get(p.qc)) continue;
    const reason = refusalReason(db, p.a, p.b);
    if (reason) out.push({ a: p.a, b: p.b, reason });
  }
  return out;
}

// ------------------------------------------------------------- merged facts --

/** One record's value of a fact, for merging. Records are given tree A first. */
export interface FactValue<T> {
  value: T | null;
  tree: string;
  /** The DATE text as written in the file, when there is one. */
  raw?: string | null;
}

/**
 * How precise a GEDCOM DATE is: 3 for day, month and year, 2 for month and
 * year, 1 for a year alone, 0 for a qualified or ranged date (ABT, BEF, BET ...).
 * A missing year is -1. Without the original text, a year counts as 1.
 */
export function datePrecision(raw: string | null | undefined, year: number | null): number {
  if (year === null) return -1;
  if (!raw) return 1;
  const v = raw.toUpperCase().replace(/^@#D[^@]*@\s*/, "").trim();
  if (/^(ABT|ABOUT|EST|CAL|BEF|AFT|BET|FROM|TO|INT)\b|^\(|\bAND\b|\//.test(v)) return 0;
  const words = v.split(/\s+/).filter(Boolean);
  if (words.length >= 3 && /^\d{1,2}$/.test(words[0])) return 3;
  if (words.length >= 2) return 2;
  return 1;
}

/** The most precise date among the records; a tie keeps the first record (tree A). */
export function pickDate(values: FactValue<number>[]): FactValue<number> | null {
  let best: FactValue<number> | null = null;
  let bestP = -1;
  for (const v of values) {
    const p = datePrecision(v.raw, v.value);
    if (v.value !== null && p > bestP) {
      best = v;
      bestP = p;
    }
  }
  return best;
}

const placeKey = (p: string) => p.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * The most precise place: a longer place that contains the chosen one wins
 * ("Saint Ulric Parish, Dunmore" over "Dunmore"); otherwise the first record (tree A) wins.
 */
export function pickPlace(values: FactValue<string>[]): FactValue<string> | null {
  let best: FactValue<string> | null = null;
  for (const v of values) {
    if (v.value === null || v.value === "") continue;
    if (!best) best = v;
    else if (placeKey(v.value).length > placeKey(best.value!).length && placeKey(v.value).includes(placeKey(best.value!))) best = v;
  }
  return best;
}

/** The distinct non-null values, with the trees that hold each, in record order. */
export function distinctValues<T>(values: FactValue<T>[], key: (v: T) => string = String): { value: T; trees: string[] }[] {
  const out = new Map<string, { value: T; trees: string[] }>();
  for (const v of values) {
    if (v.value === null || v.value === "") continue;
    const k = key(v.value);
    const e = out.get(k) ?? { value: v.value, trees: [] };
    if (!e.trees.includes(v.tree)) e.trees.push(v.tree);
    out.set(k, e);
  }
  return [...out.values()];
}

/** Human text for disagreeing values, e.g. "1820 (tree A) / 1822 (tree B)". */
export const describeValues = <T>(list: { value: T; trees: string[] }[]): string =>
  list.map((d) => `${d.value} (tree ${d.trees.join(", ")})`).join(" / ");

/** Keep qualified dates legible while showing exact dates at year precision. */
export function yearLabel(date: FactValue<number> | null) {
  return date && datePrecision(date.raw, date.value) === 0 ? date.raw : date?.value;
}

/** Only disjoint ranges can disagree. Compare the closest possible years. */
export function conflictingYears(values: FactValue<number>[], minGap: number) {
  const ranges = values.map(v => yearRange(v.value, v.raw));
  const conflicts = values.filter((_, i) => ranges.some(range => (yearGap(ranges[i], range) ?? 0) >= minGap));
  return distinctValues(conflicts.map(v => ({ tree: v.tree, value: String(yearLabel(v)) })));
}

export const placeDiffKey = placeKey;

// -------------------------------------------------------------------- flags --

/**
 * The Cypher behind each parent-child flag kind; each returns rows {cids, detail}.
 * Parents are found through their family role (HUSB is the father, WIFE the
 * mother), never through SEX, and only birth links count: a child recorded in
 * an adoptive, foster or step family (FAMC PEDI) is not checked against those
 * parents. `start` binds `ch` to the children to check: every person, or the
 * persons of the clusters in `$cids`.
 */
const START_ALL = "MATCH (ch:Person)";
const START_SCOPED = "UNWIND $cids AS cc MATCH (ch:Person {cid: cc})";

/**
 * Two fathers (mothers): the birth parents in one role of one child cluster
 * fall in clusters that will not be merged, because both hold a record of the
 * same tree, or because no open candidate links them (never suggested, or
 * rejected). Parents still waiting for review (an open MAYBE_SAME between the
 * two clusters) are not flagged.
 */
const twoParents = (role: "HUSB" | "WIFE") => (start: string) => `${start}
MATCH (ch)-[ci:CHILD_IN]->(:Family)<-[:SPOUSE_IN {role: '${role}'}]-(f:Person)
WHERE ci.pedi IS NULL
WITH DISTINCT ch.cid AS child, f.cid AS parent
MATCH (o:Person {cid: parent})
OPTIONAL MATCH (o)-[:MAYBE_SAME {status: 'open'}]-(q:Person)
WITH child, parent, collect(DISTINCT o.tree) AS trees, collect(DISTINCT q.cid) AS open
WITH child, collect({cid: parent, trees: trees, open: open}) AS ps
WHERE any(x IN ps WHERE any(y IN ps WHERE x.cid < y.cid
  AND (any(t IN x.trees WHERE t IN y.trees) OR NOT y.cid IN x.open)))
RETURN [child] + [x IN ps | x.cid] AS cids, size(ps) AS detail`;

const parentDates = (role: string | null, cond: string, agg: string) => (start: string) => `${start}
MATCH (ch)-[ci:CHILD_IN]->(:Family)<-[:SPOUSE_IN${role ? ` {role: '${role}'}` : ""}]-(p:Person)
WHERE ci.pedi IS NULL
WITH DISTINCT p.cid AS pc, ch.cid AS cc
MATCH (pp:Person {cid: pc}), (c2:Person {cid: cc})
WHERE ${cond}
RETURN [pc, cc] AS cids, ${agg} AS detail`;

type ParentChildKind = "two-fathers" | "two-mothers" | "child-before-parent-12" | "born-after-father-death" | "born-after-mother-death";

const PARENT_CHILD: Record<ParentChildKind, (start: string) => string> = {
  "two-fathers": twoParents("HUSB"),
  "two-mothers": twoParents("WIFE"),
  "child-before-parent-12": parentDates(
    null,
    "pp.by IS NOT NULL AND c2.by IS NOT NULL AND c2.by - pp.by < 12",
    "min(c2.by - pp.by)",
  ),
  "born-after-father-death": parentDates("HUSB", "pp.dy IS NOT NULL AND c2.by IS NOT NULL AND c2.by > pp.dy + 1", "max(c2.by - pp.dy)"),
  "born-after-mother-death": parentDates("WIFE", "pp.dy IS NOT NULL AND c2.by IS NOT NULL AND c2.by > pp.dy", "max(c2.by - pp.dy)"),
};

/** The records of merged clusters (two or more records), for the per-person checks. */
const CLUSTER_FACTS = (start: string) => `${start}
WITH ch.cid AS cid, collect(ch {.tree, .given, .surname, .by, .dy, .bd, .dd}) AS ps
WHERE size(ps) > 1
RETURN cid, ps`;

/**
 * The Cypher behind each flag kind, over the whole graph. impossible-lifespan
 * and conflicting-facts read CLUSTER_FACTS and are decided in computeFlags.
 */
export const FLAG_CYPHER: Record<FlagKind, string> = {
  ...(Object.fromEntries(Object.entries(PARENT_CHILD).map(([k, q]) => [k, q(START_ALL)])) as Record<ParentChildKind, string>),
  "impossible-lifespan": CLUSTER_FACTS(START_ALL),
  "conflicting-facts": CLUSTER_FACTS(START_ALL),
};

/** A lifespan longer than this many years is flagged (the same limit scoring uses as a contradiction). */
export const MAX_LIFESPAN = SCORE.maxLifespan;
/** Merged records whose birth (or death) years are this many years apart or more are flagged as conflicting. */
export const CONFLICT_YEARS = 2;

function clusterNames(db: Db, cids: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of chunks(cids)) {
    const rows = db.run(
      `UNWIND $cids AS c MATCH (p:Person {cid: c})
       RETURN p.cid AS cid, p.given AS given, p.surname AS surname, p.by AS by, p.tree AS tree ORDER BY tree`,
      { cids: part },
    );
    for (const r of rows) {
      const cid = r.cid as string;
      if (!out.has(cid)) out.set(cid, `${r.given} ${r.surname}${r.by !== null ? ` (${r.by})` : ""}`.trim());
    }
  }
  return out;
}

function message(kind: ParentChildKind, n: string[], detail: number): string {
  switch (kind) {
    case "two-fathers":
      return `${n[0]} has ${detail} different fathers: ${n.slice(1).join(", ")}`;
    case "two-mothers":
      return `${n[0]} has ${detail} different mothers: ${n.slice(1).join(", ")}`;
    case "child-before-parent-12":
      return `${n[1]} was born when parent ${n[0]} was ${detail}`;
    case "born-after-father-death":
      return `${n[1]} was born ${detail} years after father ${n[0]} died`;
    case "born-after-mother-death":
      return `${n[1]} was born ${detail} years after mother ${n[0]} died`;
  }
}

/** Per-person flags of one merged cluster: impossible lifespan and conflicting years. */
function personFlags(cid: string, ps: Row[]): Flag[] {
  const sorted = [...ps].sort((x, y) => String(x.tree).localeCompare(String(y.tree)));
  const name = `${sorted[0].given ?? ""} ${sorted[0].surname ?? ""}`.trim() || cid;
  const births: FactValue<number>[] = sorted.map((p) => ({ value: (p.by as number | null) ?? null, tree: p.tree as string, raw: p.bd as string | null }));
  const deaths: FactValue<number>[] = sorted.map((p) => ({ value: (p.dy as number | null) ?? null, tree: p.tree as string, raw: p.dd as string | null }));
  const out: Flag[] = [];
  const birth = pickDate(births)?.value ?? null;
  const death = pickDate(deaths)?.value ?? null;
  if (birth !== null && death !== null) {
    if (death < birth) {
      out.push({ kind: "impossible-lifespan", cids: [cid], message: `${name}: the merged record dies in ${death}, before the birth in ${birth}` });
    } else if (death - birth > MAX_LIFESPAN) {
      out.push({
        kind: "impossible-lifespan",
        cids: [cid],
        message: `${name}: the merged record lives ${death - birth} years (${birth}-${death})`,
      });
    }
  }
  // Years one apart are common (baptism year, old calendars) and only reach the export warning.
  const parts: string[] = [];
  const by = conflictingYears(births, CONFLICT_YEARS);
  if (by.length > 1) parts.push(`birth year ${describeValues(by)}`);
  const dy = conflictingYears(deaths, CONFLICT_YEARS);
  if (dy.length > 1) parts.push(`death year ${describeValues(dy)}`);
  if (parts.length > 0) {
    out.push({ kind: "conflicting-facts", cids: [cid], message: `${name}: the merged records disagree on ${parts.join("; ")}` });
  }
  return out;
}

/** The clusters whose parent-child links touch any cluster in `scope`: the scope and its children. */
function expandScope(db: Db, scope: string[]): string[] {
  const out = new Set(scope);
  for (const part of chunks(scope)) {
    for (const r of db.run(
      "UNWIND $cids AS c MATCH (x:Person {cid: c}) MATCH (x)-[:PARENT_OF]->(k:Person) RETURN DISTINCT k.cid AS cid",
      { cids: part },
    )) {
      out.add(r.cid as string);
    }
  }
  return [...out];
}

/** Review flags in the current graph; with `scope`, only those touching these cluster ids. */
export function computeFlags(db: Db, scope: string[] | null = null): Flag[] {
  const raw: { kind: ParentChildKind; cids: string[]; detail: number }[] = [];
  const person: Flag[] = [];
  const runAll = (fn: (start: string) => string, params: Record<string, unknown>[]) =>
    params.flatMap((p) => db.run(fn(scope === null ? START_ALL : START_SCOPED), p));
  const childParams = scope === null ? [{}] : chunks(expandScope(db, scope)).map((cids) => ({ cids }));
  for (const kind of Object.keys(PARENT_CHILD) as ParentChildKind[]) {
    for (const r of runAll(PARENT_CHILD[kind], childParams)) raw.push({ kind, cids: r.cids as string[], detail: r.detail as number });
  }
  const clusterParams = scope === null ? [{}] : chunks(scope).map((cids) => ({ cids }));
  for (const r of runAll(CLUSTER_FACTS, clusterParams)) person.push(...personFlags(r.cid as string, r.ps as Row[]));
  // A scoped run can report one parent-child row twice (two chunks); keep one.
  const seen = new Set<string>();
  const unique = raw.filter((f) => {
    const k = `${f.kind}|${f.cids.join(",")}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const names = clusterNames(db, [...new Set(unique.flatMap((f) => f.cids))]);
  const pc: Flag[] = unique.map((f) => ({
    kind: f.kind,
    cids: f.cids,
    message: message(
      f.kind,
      f.cids.map((c) => names.get(c) ?? c),
      f.detail,
    ),
  }));
  return [...pc, ...person];
}

export const flagKey = (f: Flag): string => `${f.kind}|${[...f.cids].sort().join(",")}`;
