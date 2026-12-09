// The KinMerge engine: every KinMergeEngine method, on a Relate Db.
import { computeFlags, flagKey, refusalReason } from "./checks";
import { inTransaction } from "./db";
import { exportMerged } from "./export";
import { parseGedcom } from "./gedcom";
import { ensureIndexes, loadDoc, removeTree } from "./load";
import {
  ANCHOR_CYPHER,
  CONFIRMED_CYPHER,
  RELATIVES_CYPHER,
  getCandidate,
  listCandidates,
  propagate,
  relativeFromRow,
  seed,
  splitId,
  toView,
  PERSON,
} from "./match";
import type {
  AcceptResult,
  Candidate,
  CandidateDetail,
  Db,
  EvalResult,
  Evidence,
  KinMergeEngine,
  LoadReport,
  Neighbourhood,
  Params,
  Row,
  Stats,
  TreeId,
  TruthPair,
} from "./types";

/** Name-blocking evidence for a seeded candidate. */
const SEED_EVIDENCE_CYPHER = `MATCH (a:Person {id: $a}), (b:Person {id: $b})
RETURN a.surname AS surnameA, b.surname AS surnameB, a.sx AS sxA, b.sx AS sxB,
  a.given AS givenA, b.given AS givenB, a.gx AS gxA, b.gx AS gxB, a.by AS bornA, b.by AS bornB`;

/** Words that make a statement write or reach outside the graph. Checked outside string literals. */
const WRITE_WORDS = /\b(CREATE|MERGE|SET|DELETE|DETACH|REMOVE|DROP|LOAD|FOREACH|CALL|ALTER|GRANT|DENY|REVOKE|USE|START|STOP|TERMINATE)\b/i;

/** Throws when `cypher` could write. Conservative: a keyword anywhere outside a string refuses. */
export function assertReadOnly(cypher: string): void {
  const code = cypher
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/[^\n]*/g, " ")
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/`[^`]*`/g, "``");
  const m = WRITE_WORDS.exec(code);
  if (m) throw new Error(`Read-only queries only: ${m[1].toUpperCase()} is not allowed`);
}

export function createEngine(db: Db): KinMergeEngine {
  let reports: Partial<Record<TreeId, LoadReport>> = {};
  ensureIndexes(db);

  function accept(id: string, withPropagation: boolean): AcceptResult {
    const fail = (error: string): AcceptResult => ({ ok: false, error, newCandidates: [], rescored: 0, flags: [] });
    const c = getCandidate(db, id);
    if (!c) return fail(`unknown candidate ${id}`);
    if (c.a.cid === c.b.cid) {
      db.run("MATCH (:Person {id: $a})-[m:MAYBE_SAME]->(:Person {id: $b}) SET m.status = 'accepted'", { a: c.a.id, b: c.b.id });
      return { ok: true, cid: c.a.cid, newCandidates: [], rescored: 0, flags: [] };
    }
    const refusal = refusalReason(db, c.a.id, c.b.id);
    if (refusal) return fail(refusal);
    const cid = c.a.cid;
    // Flags touching either cluster before, renamed to the merged cluster id.
    const before = new Set(
      computeFlags(db, [c.a.cid, c.b.cid]).map((f) =>
        flagKey({ ...f, cids: f.cids.map((x) => (x === c.b.cid ? cid : x)) }),
      ),
    );
    const result = inTransaction(db, () => {
      db.run(
        `MATCH (a:Person {id: $a}), (b:Person {id: $b})
         CREATE (a)-[:SAME_AS]->(b), (b)-[:SAME_AS]->(a)`,
        { a: c.a.id, b: c.b.id },
      );
      db.run("MATCH (m:Person {cid: $old}) SET m.cid = $cid", { old: c.b.cid, cid });
      db.run("MATCH (:Person {id: $a})-[m:MAYBE_SAME]->(:Person {id: $b}) SET m.status = 'accepted'", {
        a: c.a.id,
        b: c.b.id,
      });
      // Other open candidates of a or b can no longer be accepted (one record per tree per person).
      db.run(
        `MATCH (a:Person)-[m:MAYBE_SAME {status: 'open'}]->(b:Person)
         WHERE (a.id = $a) <> (b.id = $b)
         SET m.status = 'rejected'`,
        { a: c.a.id, b: c.b.id },
      );
      return withPropagation ? propagate(db, cid, id) : { created: [], rescored: 0 };
    });
    const flags = computeFlags(db, [cid]).filter((f) => !before.has(flagKey(f)));
    return { ok: true, cid, newCandidates: result.created, rescored: result.rescored, flags };
  }

  function reject(id: string): void {
    const { a, b } = splitId(id);
    db.run(
      "MATCH (:Person {id: $a})-[m:MAYBE_SAME]->(:Person {id: $b}) WHERE m.status = 'open' SET m.status = 'rejected'",
      { a, b },
    );
  }

  function neighbourhood(rows: Row[], personId: string, other: TreeId): Neighbourhood {
    const pr = db.run(`MATCH (p:Person {id: $id}) RETURN ${PERSON("p")} AS p`, { id: personId });
    return {
      person: toView(pr[0].p as Row),
      relatives: rows
        .map(relativeFromRow)
        .filter((r) => r.of === personId)
        .map((r) => ({ role: r.role, person: r.person, matchedInOtherTree: r.cidTrees.includes(other) })),
    };
  }

  return {
    reset() {
      db.clear();
      reports = {};
    },

    loadTree(tree, fileName, text) {
      const doc = parseGedcom(text);
      const present = db.run("MATCH (n) WHERE n.tree = $tree RETURN count(n) AS n", { tree })[0].n as number;
      if (present > 0) removeTree(db, tree);
      const counts = loadDoc(db, tree, doc);
      const report: LoadReport = { tree, fileName, ...counts, unsupported: doc.unsupported, warnings: doc.warnings };
      reports[tree] = report;
      return report;
    },

    seedCandidates: () => inTransaction(db, () => seed(db)),

    candidates: (filter) => listCandidates(db, filter),

    candidate(id): CandidateDetail {
      const c = getCandidate(db, id);
      if (!c) throw new Error(`unknown candidate ${id}`);
      const evidence: Evidence[] = [];
      const relParams = { ids: [c.a.id, c.b.id] };
      const relRows = db.run(RELATIVES_CYPHER, relParams);
      evidence.push({ title: "Relatives of both records", cypher: RELATIVES_CYPHER, params: relParams, rows: relRows });
      const confParams = { a: c.a.id, b: c.b.id };
      evidence.push({
        title: "Relatives already confirmed as the same person",
        cypher: CONFIRMED_CYPHER,
        params: confParams,
        rows: db.run(CONFIRMED_CYPHER, confParams),
      });
      if (c.anchor) {
        const anchor = splitId(c.anchor);
        const p = { ax: anchor.a, bx: anchor.b, a: c.a.id, b: c.b.id };
        evidence.push({ title: `Found through ${c.anchorLabel ?? c.anchor}`, cypher: ANCHOR_CYPHER, params: p, rows: db.run(ANCHOR_CYPHER, p) });
      }
      if (c.source === "name") {
        evidence.push({
          title: "Name blocking (Soundex of surname and given name)",
          cypher: SEED_EVIDENCE_CYPHER,
          params: confParams,
          rows: db.run(SEED_EVIDENCE_CYPHER, confParams),
        });
      }
      return {
        ...c,
        left: neighbourhood(relRows, c.a.id, "B"),
        right: neighbourhood(relRows, c.b.id, "A"),
        evidence,
      };
    },

    accept: (id) => accept(id, true),

    reject,

    flags: () => computeFlags(db),

    stats(): Stats {
      const people = { A: 0, B: 0 };
      for (const r of db.run("MATCH (p:Person) RETURN p.tree AS tree, count(*) AS n")) {
        people[r.tree as TreeId] = r.n as number;
      }
      const candidates = { open: 0, accepted: 0, rejected: 0, viaGraph: 0 };
      for (const r of db.run("MATCH ()-[m:MAYBE_SAME]->() RETURN m.status AS status, m.source AS source, count(*) AS n")) {
        candidates[r.status as "open" | "accepted" | "rejected"] += r.n as number;
        if (r.source === "graph") candidates.viaGraph += r.n as number;
      }
      const clusters = db.run("MATCH (p:Person) RETURN count(DISTINCT p.cid) AS n")[0].n as number;
      return { people, candidates, clusters, flags: computeFlags(db).length };
    },

    exportGedcom: () => exportMerged(db, [reports.A, reports.B].filter((r): r is LoadReport => !!r)),

    evaluate(truth: TruthPair[]): EvalResult {
      const merged = new Set(
        db
          .run("MATCH (a:Person {tree: 'A'}) MATCH (b:Person {tree: 'B', cid: a.cid}) RETURN a.xref AS a, b.xref AS b")
          .map((r) => `${r.a}|${r.b}`),
      );
      const truthSet = new Set(truth.map((t) => `${t.a}|${t.b}`));
      let tp = 0;
      for (const k of merged) if (truthSet.has(k)) tp++;
      const fp = merged.size - tp;
      const fn = truthSet.size - tp;
      return {
        precision: merged.size === 0 ? 1 : tp / merged.size,
        recall: truthSet.size === 0 ? 1 : tp / truthSet.size,
        truePositives: tp,
        falsePositives: fp,
        falseNegatives: fn,
      };
    },

    autoMerge(mode, threshold) {
      let accepted = 0;
      if (mode === "attribute") {
        // Name candidates only, scored once, no propagation: the name-only baseline.
        const list = listCandidates(db, { status: "open" }).filter(
          (c) => c.source === "name" && c.score.total >= threshold,
        );
        for (const c of list) if (accept(c.id, false).ok) accepted++;
        return { accepted };
      }
      for (;;) {
        const best: Candidate | undefined = listCandidates(db, { status: "open", limit: 1 })[0];
        if (!best || best.score.total < threshold) break;
        if (accept(best.id, true).ok) accepted++;
        else reject(best.id);
      }
      return { accepted };
    },

    query(cypher: string, params?: Params): Row[] {
      assertReadOnly(cypher);
      // Belt and braces: run inside a transaction that is always rolled back.
      db.begin();
      try {
        return db.run(cypher, params);
      } finally {
        db.rollback();
      }
    },
  };
}
