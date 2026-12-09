// Candidate generation: name seeding, scoring, propagation from confirmed pairs
// (PLAN.md "Matching" 1, 5). Relate does the graph work; score.ts does the arithmetic.
import { SCORE, scorePair, type ScorePerson, type ScoreRelative } from "./score";
import type { Candidate, CandidateSource, CandidateStatus, Db, PersonView, Role, Row, ScoreBreakdown } from "./types";

/** The person fields every query returns, as a map projection of `p`. */
export const PERSON = (v: string) =>
  `${v} {.id, .tree, .xref, .given, .surname, .sex, .by, .bp, .dy, .dp, .cid}`;

export function toView(r: Row): PersonView {
  return {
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
}

function toScorePerson(r: Row): ScorePerson {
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
  };
}

export const label = (p: { given: string; surname: string; birthYear?: number | null; by?: number | null }) => {
  const y = p.birthYear ?? p.by ?? null;
  return `${p.given} ${p.surname}`.trim() + (y !== null ? ` (${y})` : "");
};

// ----------------------------------------------------------------- queries --

/** Name blocking: equal surname and given Soundex, birth years within ±2 or unknown. */
export const SEED_CYPHER = `MATCH (a:Person {tree: 'A'})
MATCH (b:Person {tree: 'B', sx: a.sx})
WHERE a.sx <> '' AND a.gx = b.gx AND a.cid <> b.cid
  AND (a.by IS NULL OR b.by IS NULL OR abs(a.by - b.by) <= 2)
  AND (a.sex = b.sex OR a.sex = 'U' OR b.sex = 'U')
  AND NOT (a)-[:MAYBE_SAME]->(b)
RETURN a.id AS a, b.id AS b`;

/** Parents, spouses and children of each person, with the trees present in each relative's cluster. */
export const RELATIVES_CYPHER = `UNWIND $ids AS pid
MATCH (p:Person {id: pid})-[r:PARENT_OF|SPOUSE_OF]-(q:Person)
MATCH (o:Person {cid: q.cid})
RETURN pid,
  CASE WHEN type(r) = 'SPOUSE_OF' THEN 'spouse' WHEN startNode(r) = p THEN 'child' ELSE 'parent' END AS rel,
  ${PERSON("q")} AS q,
  collect(DISTINCT o.tree) AS cidTrees`;

/** Relatives of a and b that are already confirmed as one person. */
export const CONFIRMED_CYPHER = `MATCH (a:Person {id: $a})-[ra:PARENT_OF|SPOUSE_OF]-(x:Person)
MATCH (b:Person {id: $b})-[rb:PARENT_OF|SPOUSE_OF]-(y:Person)
WHERE x.cid = y.cid
RETURN type(ra) AS rel, x.id AS aRelative, y.id AS bRelative, x.given + ' ' + x.surname AS name`;

/** The confirmed pair that unlocked a graph candidate and how both records hang off it. */
export const ANCHOR_CYPHER = `MATCH (x:Person {id: $ax})-[:SAME_AS]->(y:Person {id: $bx})
MATCH (x)-[r1:PARENT_OF|SPOUSE_OF]-(a:Person {id: $a})
MATCH (y)-[r2:PARENT_OF|SPOUSE_OF]-(b:Person {id: $b})
RETURN x.id AS anchorA, y.id AS anchorB, type(r1) AS relA, type(r2) AS relB, a.id AS a, b.id AS b`;

/**
 * Propagation: relatives of a confirmed cluster, paired by role and sex across
 * trees. No name blocking: a wife under her married name is found through her
 * confirmed husband, children through confirmed parents, parents through a
 * confirmed child.
 */
export const PROPAGATE_CYPHER = `MATCH (x:Person {cid: $cid, tree: 'A'})<-[:PARENT_OF]-(ra:Person)
MATCH (y:Person {cid: $cid, tree: 'B'})<-[:PARENT_OF]-(rb:Person)
WHERE ra.cid <> rb.cid AND (ra.sex = rb.sex OR ra.sex = 'U' OR rb.sex = 'U')
RETURN 'parent' AS role, ra.id AS a, rb.id AS b, x.id AS via
UNION ALL
MATCH (x:Person {cid: $cid, tree: 'A'})-[:PARENT_OF]->(ra:Person)
MATCH (y:Person {cid: $cid, tree: 'B'})-[:PARENT_OF]->(rb:Person)
WHERE ra.cid <> rb.cid AND (ra.sex = rb.sex OR ra.sex = 'U' OR rb.sex = 'U')
RETURN 'child' AS role, ra.id AS a, rb.id AS b, x.id AS via
UNION ALL
MATCH (x:Person {cid: $cid, tree: 'A'})-[:SPOUSE_OF]-(ra:Person)
MATCH (y:Person {cid: $cid, tree: 'B'})-[:SPOUSE_OF]-(rb:Person)
WHERE ra.cid <> rb.cid AND (ra.sex = rb.sex OR ra.sex = 'U' OR rb.sex = 'U')
RETURN 'spouse' AS role, ra.id AS a, rb.id AS b, x.id AS via`;

const CANDIDATE_RETURN = `RETURN ${PERSON("a")} AS a, ${PERSON("b")} AS b, m {.*} AS m`;

// ----------------------------------------------------------------- helpers --

export interface RelativeRow {
  of: string;
  role: Role;
  person: PersonView;
  cidTrees: string[];
}

/** Turn one row of RELATIVES_CYPHER into a relative with its role. */
export function relativeFromRow(r: Row): RelativeRow {
  const q = r.q as Row;
  const rel = r.rel as "spouse" | "child" | "parent";
  const role: Role = rel !== "parent" ? rel : q.sex === "M" ? "father" : q.sex === "F" ? "mother" : "parent";
  return { of: r.pid as string, role, person: toView(q), cidTrees: r.cidTrees as string[] };
}

export function fetchRelatives(db: Db, ids: string[]): RelativeRow[] {
  if (ids.length === 0) return [];
  return db.run(RELATIVES_CYPHER, { ids }).map(relativeFromRow);
}

function fetchPeople(db: Db, ids: string[]): Map<string, Row> {
  const rows = db.run(`UNWIND $ids AS pid MATCH (p:Person {id: pid}) RETURN ${PERSON("p")} AS p`, { ids });
  return new Map(rows.map((r) => [(r.p as Row).id as string, r.p as Row]));
}

const asScoreRelative = (r: RelativeRow): ScoreRelative => ({
  ...toScorePerson({
    id: r.person.id,
    tree: r.person.tree,
    given: r.person.given,
    surname: r.person.surname,
    sex: r.person.sex,
    by: r.person.birthYear,
    bp: r.person.birthPlace,
    dy: r.person.deathYear,
    dp: r.person.deathPlace,
    cid: r.person.cid,
  }),
  role: r.role,
  cidTrees: r.cidTrees,
});

/** Score many pairs with two batched queries (people, relatives). */
export function scorePairs(db: Db, pairs: { a: string; b: string }[]): Map<string, ScoreBreakdown> {
  const ids = [...new Set(pairs.flatMap((p) => [p.a, p.b]))];
  const people = fetchPeople(db, ids);
  const rels = new Map<string, ScoreRelative[]>();
  for (const r of fetchRelatives(db, ids)) {
    const list = rels.get(r.of) ?? [];
    list.push(asScoreRelative(r));
    rels.set(r.of, list);
  }
  const out = new Map<string, ScoreBreakdown>();
  for (const { a, b } of pairs) {
    const pa = people.get(a);
    const pb = people.get(b);
    if (!pa || !pb) continue;
    out.set(`${a}|${b}`, scorePair(toScorePerson(pa), toScorePerson(pb), rels.get(a) ?? [], rels.get(b) ?? []));
  }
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
  if (list.length === 0) return;
  db.run(
    `UNWIND $rows AS r
     MATCH (a:Person {id: r.a}), (b:Person {id: r.b})
     CREATE (a)-[:MAYBE_SAME {score: r.total, attr: r.attr, ctx: r.ctx, reasons: r.reasons,
       source: r.source, status: 'open', anchor: r.anchor, anchorLabel: r.anchorLabel}]->(b)`,
    {
      rows: list.map((c) => ({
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

function updateScores(db: Db, list: { a: string; b: string; score: ScoreBreakdown }[]): void {
  if (list.length === 0) return;
  db.run(
    `UNWIND $rows AS r
     MATCH (:Person {id: r.a})-[m:MAYBE_SAME]->(:Person {id: r.b})
     SET m.score = r.total, m.attr = r.attr, m.ctx = r.ctx, m.reasons = r.reasons`,
    {
      rows: list.map((c) => ({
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
  };
}

export function splitId(id: string): { a: string; b: string } {
  const i = id.indexOf("|");
  if (i < 0) throw new Error(`bad candidate id ${id}`);
  return { a: id.slice(0, i), b: id.slice(i + 1) };
}

export function listCandidates(db: Db, filter: { status?: CandidateStatus; limit?: number } = {}): Candidate[] {
  const where = filter.status ? "WHERE m.status = $status" : "";
  const limit = filter.limit !== undefined ? `LIMIT ${Math.max(0, Math.floor(filter.limit))}` : "";
  const rows = db.run(
    `MATCH (a:Person)-[m:MAYBE_SAME]->(b:Person) ${where} ${CANDIDATE_RETURN} ORDER BY m.score DESC, m.attr DESC, a.id, b.id ${limit}`,
    filter.status ? { status: filter.status } : {},
  );
  return rows.map(rowToCandidate);
}

export function getCandidate(db: Db, id: string): Candidate | null {
  const { a, b } = splitId(id);
  const rows = db.run(`MATCH (a:Person {id: $a})-[m:MAYBE_SAME]->(b:Person {id: $b}) ${CANDIDATE_RETURN}`, { a, b });
  return rows.length > 0 ? rowToCandidate(rows[0]) : null;
}

const getMany = (db: Db, ids: string[]): Candidate[] =>
  ids.map((id) => getCandidate(db, id)).filter((c): c is Candidate => c !== null);

// ------------------------------------------------------------------- seeding --

/** Name seeding. Returns the number of new open candidates. */
export function seed(db: Db): number {
  const pairs = db.run(SEED_CYPHER).map((r) => ({ a: r.a as string, b: r.b as string }));
  const scores = scorePairs(db, pairs);
  createCandidates(
    db,
    pairs.map((p) => ({
      ...p,
      score: scores.get(`${p.a}|${p.b}`)!,
      source: "name" as const,
      anchor: null,
      anchorLabel: null,
    })),
  );
  return pairs.length;
}

// --------------------------------------------------------------- propagation --

const ROLE_WORD: Record<string, string> = { parent: "parent", child: "child", spouse: "spouse" };

/**
 * After cluster `cid` was confirmed by `anchor` (a candidate id), create graph
 * candidates for its relatives and rescore open candidates touching them.
 * Idempotent: a second call creates nothing and changes no score.
 */
export function propagate(db: Db, cid: string, anchor: string): { created: Candidate[]; rescored: number } {
  const found = db.run(PROPAGATE_CYPHER, { cid }).map((r) => ({
    role: r.role as string,
    a: r.a as string,
    b: r.b as string,
    via: r.via as string,
  }));
  const relIds = db
    .run("MATCH (:Person {cid: $cid})-[:PARENT_OF|SPOUSE_OF]-(r:Person) RETURN DISTINCT r.id AS id", { cid })
    .map((r) => r.id as string);

  // Existing edges and cluster settlement for the found pairs.
  const unique = new Map<string, (typeof found)[number]>();
  for (const f of found) if (!unique.has(`${f.a}|${f.b}`)) unique.set(`${f.a}|${f.b}`, f);
  const pairs = [...unique.values()];
  const existing = new Set(
    db
      .run(
        `UNWIND $pairs AS pr
         MATCH (:Person {id: pr.a})-[m:MAYBE_SAME]->(:Person {id: pr.b})
         RETURN pr.a + '|' + pr.b AS id`,
        { pairs: pairs.map(({ a, b }) => ({ a, b })) },
      )
      .map((r) => r.id as string),
  );
  const settled = new Set(
    db
      .run(
        `UNWIND $ids AS pid
         MATCH (p:Person {id: pid}), (o:Person {cid: p.cid})
         WHERE o.tree <> p.tree
         RETURN DISTINCT pid`,
        { ids: [...new Set(pairs.flatMap((p) => [p.a, p.b]))] },
      )
      .map((r) => r.pid as string),
  );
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
  const open = db
    .run(
      `MATCH (a:Person)-[m:MAYBE_SAME {status: 'open'}]->(b:Person)
       WHERE a.id IN $ids OR b.id IN $ids
       RETURN a.id AS a, b.id AS b, m.score AS score`,
      { ids: relIds },
    )
    .map((r) => ({ a: r.a as string, b: r.b as string, old: r.score as number }))
    .filter((r) => !createdIds.has(`${r.a}|${r.b}`));
  const rescores = scorePairs(db, open);
  const changed = open
    .map((o) => ({ ...o, score: rescores.get(`${o.a}|${o.b}`)! }))
    .filter((o) => o.score && o.score.total !== o.old);
  updateScores(db, changed);
  return { created: getMany(db, [...createdIds]), rescored: changed.length };
}
