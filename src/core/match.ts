// Candidate generation: name seeding, scoring, propagation from confirmed pairs
// (PLAN.md "Matching" 1, 5). Relate does the graph work; score.ts does the arithmetic.
import { largeBlock, type SeedPerson } from "./common-names";
import { CHUNK, chunks, SWAPPED } from "./load";
import { diedBefore, specificPlace, yearGap, yearRange, type YearBounds, pairContradictions, SCORE, scorePair, type ScorePerson, type ScoreRelative } from "./score";
import type { Candidate, CandidateSource, CandidateStatus, Db, PersonView, Role, Row, ScoreBreakdown } from "./types";

/** The person fields every query returns, as a map projection of `p`. */
export const PERSON = (v: string) =>
  `${v} {.id, .tree, .xref, .given, .surname, .sex, .by, .bp, .dy, .dp, .cid, .nsfx, .alts, .bd, .dd}`;

/** Alternate names stored as JSON text on the Person node (see load.ts). */
export function parseAlts(raw: unknown): { given: string; surname: string; type: string | null }[] {
  if (typeof raw !== "string" || raw === "") return [];
  try {
    const list = JSON.parse(raw) as { given?: string; surname?: string; type?: string | null }[];
    return list.map((n) => ({ given: n.given ?? "", surname: n.surname ?? "", type: n.type ?? null }));
  } catch {
    return [];
  }
}

export function toView(r: Row): PersonView {
  const view: PersonView = {
    id: r.id as string,
    tree: r.tree as PersonView["tree"],
    xref: r.xref as string,
    given: (r.given as string) ?? "",
    surname: (r.surname as string) ?? "",
    sex: (r.sex as PersonView["sex"]) ?? "U",
    birthYear: (r.by as number | null) ?? null,
    birthPlace: (r.bp as string | null) ?? null,
    deathYear: (r.dy as number | null) ?? null,
    deathPlace: (r.dp as string | null) ?? null,
    cid: r.cid as string,
  };
  // Optional fields are only set when the file has them, so plain records look as before.
  if (r.bd) view.birthDate = r.bd as string;
  if (r.dd) view.deathDate = r.dd as string;
  if (r.nsfx) view.nameSuffix = r.nsfx as string;
  const alts = parseAlts(r.alts);
  if (alts.length > 0) view.altNames = alts.map((n) => `${n.given} ${n.surname}`.trim());
  return view;
}

export function toScorePerson(r: Row): ScorePerson {
  return {
    id: r.id as string,
    tree: r.tree as string,
    given: (r.given as string) ?? "",
    surname: (r.surname as string) ?? "",
    sex: (r.sex as string) ?? "U",
    by: (r.by as number | null) ?? null,
    bp: (r.bp as string | null) ?? null,
    dy: (r.dy as number | null) ?? null,
    dp: (r.dp as string | null) ?? null,
    cid: r.cid as string,
    suffix: (r.nsfx as string | null) ?? null,
    bd: (r.bd as string | null) ?? null,
    dd: (r.dd as string | null) ?? null,
  };
}

export const label = (p: { given: string; surname: string; birthYear?: number | null; by?: number | null }) => {
  const y = p.birthYear ?? p.by ?? null;
  return `${p.given} ${p.surname}`.trim() + (y !== null ? ` (${y})` : "");
};

// ----------------------------------------------------------------- queries --

/** The fields name seeding reads for every person. Blocking itself runs in seed(). */
export const SEED_ROWS_CYPHER = `MATCH (p:Person)
RETURN p.id AS id, p.tree AS tree, p.nk AS nk, p.sx AS sx, p.gx AS gx, p.by AS by, p.bd AS bd, p.bp AS bp, p.dy AS dy, p.dd AS dd, p.sex AS sex, p.cid AS cid,
       p.given AS given`;

/**
 * Parents, spouses and children of each person, with the trees present in each
 * relative's cluster. `slot` is the parent's GEDCOM role (HUSB or WIFE) in a family
 * where the person is a child, so father and mother do not depend on SEX.
 */
export const RELATIVES_CYPHER = `UNWIND $ids AS pid
MATCH (p:Person {id: pid})-[r:PARENT_OF|SPOUSE_OF]-(q:Person)
OPTIONAL MATCH (q)-[s:SPOUSE_IN]->(:Family)<-[:CHILD_IN]-(p)
WITH pid, p, r, q, collect(s.role) AS slots
MATCH (o:Person {cid: q.cid})
OPTIONAL MATCH (q)-[m:MAYBE_SAME {needsReview: true}]-(:Person)
RETURN pid, m.needsReview AS needsReview,
  CASE WHEN type(r) = 'SPOUSE_OF' THEN 'spouse' WHEN startNode(r) = p THEN 'child' ELSE 'parent' END AS rel,
  CASE WHEN size(slots) > 0 THEN slots[0] ELSE null END AS slot,
  ${PERSON("q")} AS q,
  collect(DISTINCT o.tree) AS cidTrees`;

/** Relatives of a and b that are already confirmed as one person. */
export const CONFIRMED_CYPHER = `MATCH (a:Person {id: $a})-[ra:PARENT_OF|SPOUSE_OF]-(x:Person)
MATCH (b:Person {id: $b})-[rb:PARENT_OF|SPOUSE_OF]-(y:Person)
MATCH (a)-[pair:MAYBE_SAME]->(b)
MATCH (x)-[m:MAYBE_SAME {status: 'accepted'}]->(y)
WHERE x.cid = y.cid AND m.needsReview IS NULL AND pair.needsReview IS NULL
  AND (pair.status <> 'accepted' OR m.source = 'name' OR m.depth < pair.depth)
RETURN type(ra) AS rel, x.id AS aRelative, y.id AS bRelative, x.given + ' ' + x.surname AS name`;

/** The confirmed pair that unlocked a graph candidate and how both records hang off it. */
export const ANCHOR_CYPHER = `MATCH (x:Person {id: $ax})-[:SAME_AS]->(y:Person {id: $bx})
MATCH (x)-[r1:PARENT_OF|SPOUSE_OF]-(a:Person {id: $a})
MATCH (y)-[r2:PARENT_OF|SPOUSE_OF]-(b:Person {id: $b})
RETURN x.id AS anchorA, y.id AS anchorB, type(r1) AS relA, type(r2) AS relB, a.id AS a, b.id AS b`;

/**
 * Propagation: the relatives of a confirmed cluster, one row per record and
 * relative, on each side. Parents and spouses carry their GEDCOM family role
 * (HUSB or WIFE) in `slot`, so pairing across trees follows the role and not
 * SEX (a wife typed as SEX M is still paired with the other tree's wife). No
 * name blocking: a wife under her married name is found through her confirmed
 * husband, children through confirmed parents, parents through a confirmed child.
 * Pairing happens in propagate(), so the result is linear in family size.
 */
export const PROPAGATE_CYPHER = `MATCH (x:Person {cid: $cid})-[:CHILD_IN]->(:Family)<-[s:SPOUSE_IN]-(r:Person)
RETURN 'parent' AS role, x.tree AS side, s.role AS slot, x.id AS via, r.id AS id, r.sex AS sex, r.by AS by, r.bd AS bd, r.dy AS dy, r.dd AS dd, r.gx AS gx, r.cid AS cid, r.given AS given
UNION ALL
MATCH (x:Person {cid: $cid})-[:SPOUSE_IN]->(:Family)<-[s:SPOUSE_IN]-(r:Person)
WHERE r.id <> x.id
RETURN 'spouse' AS role, x.tree AS side, s.role AS slot, x.id AS via, r.id AS id, r.sex AS sex, r.by AS by, r.bd AS bd, r.dy AS dy, r.dd AS dd, r.gx AS gx, r.cid AS cid, r.given AS given
UNION ALL
MATCH (x:Person {cid: $cid})-[:PARENT_OF]->(r:Person)
RETURN 'child' AS role, x.tree AS side, null AS slot, x.id AS via, r.id AS id, r.sex AS sex, r.by AS by, r.bd AS bd, r.dy AS dy, r.dd AS dd, r.gx AS gx, r.cid AS cid, r.given AS given`;

const CANDIDATE_RETURN = `RETURN ${PERSON("a")} AS a, ${PERSON("b")} AS b, m {.*} AS m`;

// ----------------------------------------------------------------- helpers --

export interface RelativeRow {
  of: string;
  role: Role;
  person: PersonView;
  cidTrees: string[];
}

/** Turn one row of RELATIVES_CYPHER into a relative with its role (family role first, then sex). */
export function relativeFromRow(r: Row): RelativeRow {
  const q = r.q as Row;
  const rel = r.rel as "spouse" | "child" | "parent";
  let role: Role = rel;
  if (rel === "parent") {
    const slot = r.slot as string | null | undefined;
    role =
      slot === "HUSB" ? "father" : slot === "WIFE" ? "mother" : q.sex === "M" ? "father" : q.sex === "F" ? "mother" : "parent";
  }
  // A merge under review still exists, but cannot count as a confirmation
  // (or a confirmed conflict) when scoring its relatives.
  const person = toView(q);
  const cidTrees = r.needsReview ? [person.tree] : r.cidTrees as string[];
  return { of: r.pid as string, role, person, cidTrees };
}

export function fetchRelatives(db: Db, ids: string[]): RelativeRow[] {
  const out: RelativeRow[] = [];
  for (const part of chunks(ids)) out.push(...db.run(RELATIVES_CYPHER, { ids: part }).map(relativeFromRow));
  return out;
}

/**
 * What the two records themselves say against being one person (different
 * given names, Jr / Sr, years too far apart ...), read from the graph now.
 * Empty when they agree or a record is missing.
 */
export function recordContradictions(db: Db, a: string, b: string): string[] {
  const people = fetchPeople(db, [a, b]);
  const pa = people.get(a);
  const pb = people.get(b);
  return pa && pb ? pairContradictions(toScorePerson(pa), toScorePerson(pb)) : [];
}

function fetchPeople(db: Db, ids: string[]): Map<string, Row> {
  const out = new Map<string, Row>();
  for (const part of chunks(ids)) {
    for (const r of db.run(`UNWIND $ids AS pid MATCH (p:Person {id: pid}) RETURN ${PERSON("p")} AS p`, { ids: part })) {
      out.set((r.p as Row).id as string, r.p as Row);
    }
  }
  return out;
}

const asScoreRelative = (r: RelativeRow): ScoreRelative => ({
  ...toScorePerson({
    id: r.person.id,
    tree: r.person.tree,
    given: r.person.given,
    surname: r.person.surname,
    sex: r.person.sex,
    by: r.person.birthYear,
    bd: r.person.birthDate,
    bp: r.person.birthPlace,
    dy: r.person.deathYear,
    dp: r.person.deathPlace,
    cid: r.cidTrees.length === 1 ? r.person.id : r.person.cid,
    nsfx: r.person.nameSuffix ?? null,
  }),
  role: r.role,
  cidTrees: r.cidTrees,
});

interface ScoredPair {
  a: string;
  b: string;
  maxDepth?: number;
}

/**
 * Score many pairs. People and relatives are fetched in chunks of at most
 * CHUNK ids, so no query result grows with the total number of pairs.
 */
export function scorePairs(db: Db, pairs: ScoredPair[], depths?: ReadonlyMap<string, number>): Map<string, ScoreBreakdown> {
  const out = new Map<string, ScoreBreakdown>();
  let group: ScoredPair[] = [];
  let ids = new Set<string>();
  const flush = () => {
    if (group.length === 0) return;
    const list = [...ids];
    const people = fetchPeople(db, list);
    const rels = new Map<string, ScoreRelative[]>();
    for (const r of fetchRelatives(db, list)) {
      const l = rels.get(r.of) ?? [];
      l.push(asScoreRelative(r));
      rels.set(r.of, l);
    }
    // Keep fuzzy evidence, but hide confirmations and conflicts from
    // relatives whose own support could depend on this pair.
    const context = (id: string, maxDepth?: number) => {
      const relatives = rels.get(id) ?? [];
      if (!depths || maxDepth === undefined) return relatives;
      return relatives.map(r => (depths.get(r.cid) ?? Infinity) <= maxDepth
        ? r : { ...r, cid: r.id, cidTrees: [r.tree] });
    };
    for (const { a, b, maxDepth } of group) {
      const pa = people.get(a);
      const pb = people.get(b);
      if (!pa || !pb) continue;
      out.set(`${a}|${b}`, scorePair(toScorePerson(pa), toScorePerson(pb), context(a, maxDepth), context(b, maxDepth)));
    }
    group = [];
    ids = new Set();
  };
  for (const p of pairs) {
    if (ids.size + 2 > CHUNK) flush();
    group.push(p);
    ids.add(p.a);
    ids.add(p.b);
  }
  flush();
  return out;
}

interface NewCandidate {
  a: string;
  b: string;
  score: ScoreBreakdown;
  source: CandidateSource;
  anchor: string | null;
  anchorLabel: string | null;
}

function createCandidates(db: Db, list: NewCandidate[]): void {
  for (const part of chunks(list)) {
    db.run(
      `UNWIND $rows AS r
       MATCH (a:Person {id: r.a}), (b:Person {id: r.b})
       CREATE (a)-[:MAYBE_SAME {score: r.total, attr: r.attr, ctx: r.ctx, reasons: r.reasons,
         source: r.source, status: 'open', anchor: r.anchor, anchorLabel: r.anchorLabel}]->(b)`,
      {
        rows: part.map((c) => ({
          a: c.a,
          b: c.b,
          total: c.score.total,
          attr: c.score.attr,
          ctx: c.score.ctx,
          reasons: c.score.reasons,
          source: c.source,
          anchor: c.anchor,
          anchorLabel: c.anchorLabel,
        })),
      },
    );
  }
}

function updateScores(db: Db, list: { a: string; b: string; score: ScoreBreakdown }[]): void {
  for (const part of chunks(list)) {
    db.run(
      `UNWIND $rows AS r
       MATCH (x:Person {id: r.a}) MATCH (x)-[m:MAYBE_SAME]->(y:Person {id: r.b})
       SET m.score = r.total, m.attr = r.attr, m.ctx = r.ctx, m.reasons = r.reasons`,
      {
        rows: part.map((c) => ({
          a: c.a,
          b: c.b,
          total: c.score.total,
          attr: c.score.attr,
          ctx: c.score.ctx,
          reasons: c.score.reasons,
        })),
      },
    );
  }
}

export function rowToCandidate(r: Row): Candidate {
  const a = toView(r.a as Row);
  const b = toView(r.b as Row);
  const m = r.m as Row;
  return {
    id: `${a.id}|${b.id}`,
    a,
    b,
    score: {
      attr: m.attr as number,
      ctx: m.ctx as number,
      total: m.score as number,
      reasons: (m.reasons as string[]) ?? [],
    },
    source: m.source as CandidateSource,
    status: m.status as CandidateStatus,
    anchor: (m.anchor as string | null) ?? null,
    anchorLabel: (m.anchorLabel as string | null) ?? null,
    ...(m.needsReview ? { needsReview: true } : {}),
  };
}

/**
 * Every way to read a candidate id `${a.id}|${b.id}` as an A id and a B id.
 * Person ids start with their tree ("A:", "B:") and an xref may itself contain
 * '|', so the split is at a "|B:" boundary. Usually there is exactly one; an
 * xref such as "X|B:Y" gives more than one, and callers try each against the graph.
 */
export function splitIds(id: string): { a: string; b: string }[] {
  const out: { a: string; b: string }[] = [];
  if (!id.startsWith("A:")) return out;
  for (let i = id.indexOf("|B:"); i >= 0; i = id.indexOf("|B:", i + 1)) {
    out.push({ a: id.slice(0, i), b: id.slice(i + 1) });
  }
  return out;
}

/** The first reading of a candidate id (see splitIds). Throws on an id that is not a candidate id. */
export function splitId(id: string): { a: string; b: string } {
  const all = splitIds(id);
  if (all.length === 0) throw new Error(`bad candidate id ${id}`);
  return all[0];
}

/**
 * The (a, b) record ids of an existing candidate edge, or null when no reading
 * of `id` names one. Throws on an id that is not a candidate id at all.
 */
export function resolveId(db: Db, id: string): { a: string; b: string } | null {
  const all = splitIds(id);
  if (all.length === 0) throw new Error(`bad candidate id ${id}`);
  for (const p of all) {
    const n = db.run("MATCH (:Person {id: $a})-[m:MAYBE_SAME]->(:Person {id: $b}) RETURN count(m) AS n", p)[0].n;
    if ((n as number) > 0) return p;
  }
  return null;
}

export function listCandidates(db: Db, filter: { status?: CandidateStatus; limit?: number } = {}): Candidate[] {
  const where = filter.status ? "WHERE m.status = $status" : "";
  const limit = filter.limit !== undefined ? `LIMIT ${Math.max(0, Math.floor(filter.limit))}` : "";
  // Sort and cut on the edge first; build the person maps only for the rows returned.
  const rows = db.run(
    `MATCH (a:Person)-[m:MAYBE_SAME]->(b:Person) ${where}
     WITH a, b, m ORDER BY m.score DESC, m.attr DESC, a.id, b.id ${limit}
     ${CANDIDATE_RETURN}`,
    filter.status ? { status: filter.status } : {},
  );
  return rows.map(rowToCandidate);
}

export function getCandidate(db: Db, id: string): Candidate | null {
  for (const { a, b } of splitIds(id)) {
    const rows = db.run(`MATCH (a:Person {id: $a})-[m:MAYBE_SAME]->(b:Person {id: $b}) ${CANDIDATE_RETURN}`, { a, b });
    if (rows.length > 0) return rowToCandidate(rows[0]);
  }
  return null;
}

/** Candidates for known (a, b) pairs, fetched in chunks, best first. */
function getMany(db: Db, pairs: { a: string; b: string }[]): Candidate[] {
  const out: Candidate[] = [];
  for (const part of chunks(pairs)) {
    const rows = db.run(
      `UNWIND $pairs AS pr
       MATCH (a:Person {id: pr.a})-[m:MAYBE_SAME]->(b:Person {id: pr.b})
       ${CANDIDATE_RETURN}`,
      { pairs: part },
    );
    out.push(...rows.map(rowToCandidate));
  }
  return out.sort((x, y) => y.score.total - x.score.total || y.score.attr - x.score.attr || (x.id < y.id ? -1 : 1));
}

// ------------------------------------------------------------------- seeding --

/** Seeding limits. A name key shared by more people than `bigBlock` uses bounded date and place searches. */
export const SEED = {
  /** Birth years within this many years, or unknown, may pair. */
  years: 2,
  /** Above this many people (both trees) with one name key, unknown dates require a specific matching place. */
  bigBlock: 400,
  /**
   * In a block above bigBlock, each record keeps at most this many partners from the other
   * tree: the same written given name first, then the closest birth year. Without this cap a
   * family whose 5000 children share a name code and a birth year would make 25 million pairs. Propagation uses the same limit (PROPAGATE.perRelative).
   */
  perPerson: 5,
} as const;

const sexOk = (a: string, b: string) => a === b || a === "U" || b === "U";

/**
 * Name seeding. Blocking: equal Soundex of surname and of given name, on the
 * primary name or any alternate name (married name, aka), including the weaker
 * keys of nameKeys in load.ts (particles joined or apart, given name and
 * surname swapped; two swapped keys never pair), birth years within
 * ±2 or unknown, compatible sex. The blocking runs in one pass over the
 * people, grouped by name key, so it is linear in the number of people per
 * key and not a self-join over all of them. A key shared by more than
 * SEED.bigBlock people (one-name studies, generated data) uses date windows or a specific place, and each record keeps at most
 * SEED.perPerson partners (same written given name first), so the number of
 * pairs stays linear in the block size.
 * Scoring and writing run in chunks. Returns the number of new open candidates.
 */
export function seed(db: Db, limited = new Set<string>()): number {
  const blocks = new Map<string, { A: SeedPerson[]; B: SeedPerson[] }>();
  for (const r of db.run(SEED_ROWS_CYPHER)) {
    const keys = new Set<string>((r.nk as string[] | null) ?? [`${r.sx}|${r.gx}`]);
    const p: SeedPerson = {
      id: r.id as string,
      bounds: yearRange((r.by as number | null) ?? null, r.bd as string | null),
      death: yearRange((r.dy as number | null) ?? null, r.dd as string | null),
      place: specificPlace(r.bp as string | null),
      sex: (r.sex as string) ?? "U",
      cid: r.cid as string,
      given: String(r.given ?? "").trim().toLowerCase(),
    };
    const plain = new Set([...keys].filter((k) => !k.startsWith(SWAPPED)));
    for (const raw of keys) {
      const swapped = raw.startsWith(SWAPPED);
      const k = swapped ? raw.slice(SWAPPED.length) : raw;
      // No surname code, or no given-name code (placeholders such as "Living"): too weak to block on.
      if (k.startsWith("|") || k.endsWith("|")) continue;
      if (swapped && plain.has(k)) continue; // already in this block through a plain key
      const block = blocks.get(k) ?? { A: [], B: [] };
      block[r.tree === "A" ? "A" : "B"].push(swapped ? { ...p, swapped: true } : p);
      blocks.set(k, block);
    }
  }
  const existing = new Set(
    db.run("MATCH (a:Person)-[:MAYBE_SAME]->(b:Person) RETURN a.id AS a, b.id AS b").map((r) => `${r.a}|${r.b}`),
  );
  const found = new Map<string, { a: string; b: string }>();
  const consider = (a: SeedPerson, b: SeedPerson) => {
    // A widened birth window must not pair siblings when one certainly died
    // before the other's birth. Leave missing birth years available for review.
    if (a.bounds && b.bounds && (diedBefore(a.death, b.bounds) || diedBefore(b.death, a.bounds))) return;
    if (a.cid === b.cid || !sexOk(a.sex, b.sex) || (a.swapped && b.swapped)) return;
    const key = `${a.id}|${b.id}`;
    if (existing.has(key) || found.has(key)) return;
    found.set(key, { a: a.id, b: b.id });
  };
  for (const { A, B } of blocks.values()) {
    if (A.length === 0 || B.length === 0) continue;
    if (A.length + B.length <= SEED.bigBlock) {
      for (const a of A) {
        for (const b of B) {
          if ((yearGap(a.bounds, b.bounds) ?? 0) <= SEED.years) consider(a, b);
        }
      }
      continue;
    }
    largeBlock(A, B, SEED.years, SEED.perPerson, limited, consider);
  }
  const pairs = [...found.values()];
  for (const part of chunks(pairs)) {
    const scores = scorePairs(db, part);
    createCandidates(
      db,
      part.map((p) => ({
        ...p,
        score: scores.get(`${p.a}|${p.b}`)!,
        source: "name" as const,
        anchor: null,
        anchorLabel: null,
      })),
    );
  }
  return pairs.length;
}

// --------------------------------------------------------------- propagation --

const ROLE_WORD: Record<string, string> = { parent: "parent", child: "child", spouse: "spouse" };

/** Pairing limits for propagation. */
export const PROPAGATE = {
  /** Up to this many A x B pairs per role, every pair is scored (the normal case). */
  allPairs: 2500,
  /** In larger families each A relative keeps at most this many B relatives, the closest first. */
  perRelative: 5,
} as const;

interface SideRow {
  role: string;
  side: string;
  slot: string | null;
  via: string;
  id: string;
  sex: string;
  bounds: YearBounds | null;
  death: YearBounds | null;
  gx: string | null;
  cid: string;
  /** The given name as written, lower case; an exact match ranks first in very large families. */
  given: string;
}

/** Shared by discovery and revalidation of pairs that are already merged. */
function compatible(a: SideRow, b: SideRow): boolean {
  if (a.role !== b.role || diedBefore(a.death, b.bounds) || diedBefore(b.death, a.bounds)) return false;
  if (a.role !== "child" && a.slot && b.slot) return a.slot === b.slot;
  // Allow a child's sex typo if the given names look alike.
  return sexOk(a.sex, b.sex) || (a.role === "child" && !!a.gx && a.gx === b.gx);
}

/** Pair the A and B relatives of one role; the output stays linear even for huge families. */
function pairRelatives(as: SideRow[], bs: SideRow[], limited: Set<string>): { a: SideRow; b: SideRow }[] {
  const fits = (a: SideRow, b: SideRow) => a.cid !== b.cid && compatible(a, b);
  const out: { a: SideRow; b: SideRow }[] = [];
  if (as.length * bs.length <= PROPAGATE.allPairs) {
    for (const a of as) for (const b of bs) if (fits(a, b)) out.push({ a, b });
    return out;
  }
  // Either endpoint could have an omitted rival, even when it has only one
  // visible candidate. Report the reduced search on both sides.
  for (const p of as) limited.add(p.id);
  for (const p of bs) limited.add(p.id);
  // A very large family: only look-alikes (same given-name code, or birth years within the gate),
  // the same written given name first, then the same name code, then the closest birth year.
  for (const a of as) {
    const near: { b: SideRow; rank: number }[] = [];
    for (const b of bs) {
      if (!fits(a, b)) continue;
      const sameName = !!a.gx && a.gx === b.gx;
      const gap = yearGap(a.bounds, b.bounds);
      if (!sameName && (gap === null || gap > SCORE.yearGate)) continue;
      const sameGiven = a.given !== "" && a.given === b.given;
      near.push({ b, rank: (sameGiven ? 0 : 2000) + (sameName ? 0 : 1000) + (gap ?? 500) });
    }
    near.sort((x, y) => x.rank - y.rank);
    for (const n of near.slice(0, PROPAGATE.perRelative)) out.push({ a, b: n.b });
  }
  return out;
}

/** Open candidates that touch any of these person ids. */
function openTouching(db: Db, ids: string[]) {
  const seen = new Map<string, { a: string; b: string; old: number; anchor: string | null; source: CandidateSource }>();
  for (const part of chunks(ids)) {
    for (const r of db.run(
      `UNWIND $ids AS pid
       MATCH (x:Person {id: pid}) MATCH (x)-[m:MAYBE_SAME {status: 'open'}]-(:Person)
       RETURN startNode(m).id AS a, endNode(m).id AS b, m.score AS score, m.anchor AS anchor, m.source AS source`,
      { ids: part },
    )) {
      seen.set(`${r.a}|${r.b}`, {
        a: r.a as string,
        b: r.b as string,
        old: r.score as number,
        anchor: r.anchor as string | null,
        source: r.source as CandidateSource,
      });
    }
  }
  return [...seen.values()];
}

/** Refresh all evidence, but count only changes to the displayed total. */
export function rescoreAround(db: Db, ids: string[], skip: Set<string> = new Set()): number {
  const open = openTouching(db, ids).filter((r) => !skip.has(`${r.a}|${r.b}`));
  const rescores = refreshScores(db, open);
  return open.filter((o) => rescores.get(`${o.a}|${o.b}`)!.total !== o.old).length;
}

function propagationRows(db: Db, cid: string): SideRow[] {
  return db.run(PROPAGATE_CYPHER, { cid }).map((r) => ({
    role: r.role as string,
    side: r.side as string,
    slot: (r.slot as string | null) ?? null,
    via: r.via as string,
    id: r.id as string,
    sex: (r.sex as string) ?? "U",
    bounds: yearRange((r.by as number | null) ?? null, r.bd as string | null),
    death: yearRange((r.dy as number | null) ?? null, r.dd as string | null),
    gx: (r.gx as string | null) ?? null,
    cid: r.cid as string,
    given: String(r.given ?? "").trim().toLowerCase(),
  }));
}

/**
 * After cluster `cid` was confirmed by `anchor` (a candidate id), create graph
 * candidates for its relatives and rescore open candidates touching them.
 * Idempotent: a second call creates nothing and changes no score.
 */
export function propagate(db: Db, cid: string, anchor: string, restore?: ReadonlySet<string>) {
  const limited = new Set<string>();
  const rows = propagationRows(db, cid);
  const relIds = [...new Set(rows.map((r) => r.id))];

  // Pair per role, A side with B side. A relative reached through two families counts once per role.
  const found = new Map<string, { role: string; a: string; b: string; via: string }>();
  for (const role of ["parent", "child", "spouse"]) {
    const side = (t: "A" | "B") => {
      const m = new Map<string, SideRow>();
      for (const r of rows) if (r.role === role && r.side === t) m.set(`${r.id}|${r.slot}`, r);
      return [...m.values()];
    };
    for (const { a, b } of pairRelatives(side("A"), side("B"), limited)) {
      const key = `${a.id}|${b.id}`;
      if (!found.has(key)) found.set(key, { role, a: a.id, b: b.id, via: a.via });
    }
  }
  // Undo only restores displaced suggestions. It rescores the affected
  // neighbourhood once after all alternative anchors have been checked.
  const pairs = restore ? [...found.values()].filter((p) => restore.has(`${p.a}|${p.b}`)) : [...found.values()];

  // Existing edges and cluster settlement for the found pairs.
  const existing = new Set<string>();
  for (const part of chunks(pairs)) {
    for (const r of db.run(
      `UNWIND $pairs AS pr
       MATCH (x:Person {id: pr.a}) MATCH (x)-[m:MAYBE_SAME]->(y:Person {id: pr.b})
       RETURN pr.a + '|' + pr.b AS id`,
      { pairs: part.map(({ a, b }) => ({ a, b })) },
    )) {
      existing.add(r.id as string);
    }
  }
  const settled = new Set<string>();
  for (const part of chunks([...new Set(pairs.flatMap((p) => [p.a, p.b]))])) {
    for (const r of db.run(
      `UNWIND $ids AS pid
       MATCH (p:Person {id: pid}), (o:Person {cid: p.cid})
       WHERE o.tree <> p.tree
       RETURN DISTINCT pid`,
      { ids: part },
    )) {
      settled.add(r.pid as string);
    }
  }
  const fresh = pairs.filter((p) => !existing.has(`${p.a}|${p.b}`) && !settled.has(p.a) && !settled.has(p.b));
  const anchorPerson = fetchPeople(db, [...new Set(fresh.map((p) => p.via))]);
  const scores = scorePairs(db, fresh);
  const toCreate: NewCandidate[] = [];
  for (const p of fresh) {
    const score = scores.get(`${p.a}|${p.b}`);
    if (!score || score.total < SCORE.minKeep) continue;
    const via = anchorPerson.get(p.via);
    toCreate.push({
      a: p.a,
      b: p.b,
      score,
      source: "graph",
      anchor,
      anchorLabel: `${ROLE_WORD[p.role]} of confirmed ${via ? label(toView(via)) : p.via}`,
    });
  }
  createCandidates(db, toCreate);
  const createdIds = new Set(toCreate.map((c) => `${c.a}|${c.b}`));

  // Rescore open candidates that touch any relative of the cluster.
  const rescored = restore ? 0 : rescoreAround(db, relIds, createdIds);
  return { created: getMany(db, toCreate.map(({ a, b }) => ({ a, b }))), rescored, limited };
}

function relativeIds(db: Db, ids: string[]): Set<string> {
  const relatives = new Set<string>();
  for (const part of chunks(ids)) {
    for (const r of db.run(
      `UNWIND $ids AS pid MATCH (x:Person {id: pid})-[:PARENT_OF|SPOUSE_OF]-(r:Person)
       RETURN DISTINCT r.id AS id`,
      { ids: part },
    )) relatives.add(r.id as string);
  }
  return relatives;
}

// Recompute reasons even when the displayed score stays capped at 1.
function refreshScores(db: Db, pairs: ScoredPair[], depths?: ReadonlyMap<string, number>) {
  const scores = scorePairs(db, pairs, depths);
  updateScores(db, pairs.map((p) => ({ ...p, score: scores.get(`${p.a}|${p.b}`)! })));
  return scores;
}

/**
 * Walk out from all accepted name matches one layer at a time. Only a pair
 * reached in an earlier layer can support another pair, so a family cannot
 * confirm itself in a circle. Accepted pairs need compatible roles, not the
 * score and size gates used when proposing a new pair.
 */
export function revalidateGraph(db: Db) {
  const accepted = listCandidates(db, { status: "accepted" });
  const byCluster = new Map(accepted.map((c) => [c.a.cid, c]));
  let layer = accepted.filter((c) => c.source === "name");
  const supported = new Set(layer.map((c) => c.id));
  const depths = new Map(layer.map(c => [c.a.cid, 0]));
  let depth = 0;
  const anchors = new Map<string, { anchor: string; anchorLabel: string }>();
  while (layer.length && supported.size < accepted.length) {
    const next = new Set<Candidate>();
    for (const root of layer) {
      const rows = propagationRows(db, root.a.cid);
      const left = new Map<string, SideRow[]>();
      for (const r of rows) {
        if (r.side !== "A") continue;
        const relatives = left.get(r.cid) ?? [];
        relatives.push(r);
        left.set(r.cid, relatives);
      }
      for (const r of rows) {
        const pair = byCluster.get(r.cid);
        if (r.side !== "B" || !pair || supported.has(pair.id)) continue;
        if (next.has(pair) && pair.anchor !== root.id) continue;
        if (!left.get(r.cid)?.some((a) => compatible(a, r))) continue;
        next.add(pair);
        anchors.set(pair.id, { anchor: root.id, anchorLabel: `${ROLE_WORD[r.role]} of confirmed ${label(root.a)}` });
      }
    }
    layer = [...next];
    depth++;
    for (const c of layer) {
      supported.add(c.id);
      depths.set(c.a.cid, depth);
    }
  }

  const restored: Candidate[] = [];
  const changes = [];
  for (const c of accepted) {
    if (c.source !== "graph") continue;
    const evidence = anchors.get(c.id);
    const anchor = evidence?.anchor ?? null;
    const anchorLabel = evidence?.anchorLabel ?? null;
    if (c.needsReview && evidence) restored.push(c);
    changes.push({ a: c.a.id, b: c.b.id, anchor, anchorLabel, depth: depths.get(c.a.cid) ?? null, needsReview: evidence ? null : true });
  }
  for (const rows of chunks(changes)) {
    db.run(
      `UNWIND $rows AS r
       MATCH (:Person {id: r.a})-[m:MAYBE_SAME]->(:Person {id: r.b})
       SET m.anchor = r.anchor, m.anchorLabel = r.anchorLabel, m.needsReview = r.needsReview, m.depth = r.depth`,
      { rows },
    );
  }
  // Name roots can corroborate one another. Graph pairs require an earlier
  // layer, and an unreachable pair (depth absent) gets no confirmations.
  refreshScores(db, accepted.map(c => ({
    a: c.a.id, b: c.b.id, maxDepth: c.source === "name" ? 0 : (depths.get(c.a.cid) ?? 0) - 1,
  })), depths);
  const unsupported = accepted.filter((c) => !supported.has(c.id));
  const neighbours = relativeIds(db, unsupported.flatMap((c) => [c.a.id, c.b.id]));
  return { supported, restored, neighbours };
}

/** Recheck open suggestions, including auto-rejections reopened by this undo. */
export function refreshOpen(
  db: Db,
  check: ReturnType<typeof revalidateGraph>,
  split: Candidate,
  reopened: string[],
) {
  const ids = [split.a.id, split.b.id];
  const affected = new Set([...ids, ...relativeIds(db, ids), ...check.neighbours, ...reopened]);
  const displaced: { a: string; b: string }[] = [];
  const keep: { a: string; b: string }[] = [];
  for (const { a, b, source, anchor } of openTouching(db, [...affected])) {
    if (source === "graph" && (!anchor || !check.supported.has(anchor))) displaced.push({ a, b });
    else keep.push({ a, b });
  }
  const restore = new Map<string, { cid: string; pairs: Set<string> }>();
  for (const rows of chunks(displaced)) {
    const alternatives = db.run(
      `UNWIND $rows AS r
       MATCH (a:Person {id: r.a})-[:PARENT_OF|SPOUSE_OF]-(x:Person)-[:SAME_AS]->(y:Person)-[:PARENT_OF|SPOUSE_OF]-(b:Person {id: r.b})
       RETURN DISTINCT a.id AS a, b.id AS b, x.id AS x, y.id AS y, x.cid AS cid`,
      { rows },
    );
    for (const r of alternatives) {
      const anchor = `${r.x}|${r.y}`;
      if (!check.supported.has(anchor)) continue;
      const group = restore.get(anchor) ?? { cid: r.cid as string, pairs: new Set<string>() };
      group.pairs.add(`${r.a}|${r.b}`);
      restore.set(anchor, group);
    }
    db.run(
      `UNWIND $rows AS r MATCH (:Person {id: r.a})-[m:MAYBE_SAME {status: 'open'}]->(:Person {id: r.b}) DELETE m`,
      { rows },
    );
  }
  for (const [anchor, { cid, pairs }] of restore) propagate(db, cid, anchor, pairs);
  refreshScores(db, keep);
}
