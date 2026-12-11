import { conservativePolicy, tiedAlternatives } from "./policy";
// The KinMerge engine: every KinMergeEngine method, on a Relate Db.
import { ancestorPath, computeFlags, flagKey, newlyRefused, refusalReason } from "./checks";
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
  recordContradictions,
  relativeFromRow,
  revalidateGraph,
  refreshOpen,
  resolveId,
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
  Flag,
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
  a.given AS givenA, b.given AS givenB, a.gx AS gxA, b.gx AS gxB, a.by AS bornA, b.by AS bornB,
  a.nk AS nameKeysA, b.nk AS nameKeysB`;

/**
 * Words that make a statement write or reach outside the graph. Checked only
 * in code: string literals and comments are removed first, and a word right
 * after '.' or ':' (a property or label) or after AS (an alias) is a name, not a keyword.
 */
const WRITE_WORDS = /\b(CREATE|MERGE|SET|DELETE|DETACH|REMOVE|DROP|LOAD|FOREACH|CALL|INSERT|ALTER|GRANT|DENY|REVOKE|TERMINATE)\b/gi;

/**
 * Replace string literals, quoted names and comments with blanks, in one
 * left-to-right pass, so a "//" inside a string cannot hide code from the
 * check and a quote inside a comment cannot hide a keyword either.
 */
export function stripLiterals(cypher: string): string {
  let out = "";
  let i = 0;
  while (i < cypher.length) {
    const ch = cypher[i];
    const next = cypher[i + 1];
    if (ch === "'" || ch === '"' || ch === "`") {
      let j = i + 1;
      while (j < cypher.length && cypher[j] !== ch) j += cypher[j] === "\\" && ch !== "`" ? 2 : 1;
      out += ch === "`" ? " `name` " : " '' ";
      i = j + 1;
    } else if (ch === "/" && next === "/") {
      while (i < cypher.length && cypher[i] !== "\n") i++;
      out += " ";
    } else if (ch === "/" && next === "*") {
      const end = cypher.indexOf("*/", i + 2);
      i = end < 0 ? cypher.length : end + 2;
      out += " ";
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

/** Throws when `cypher` could write. Conservative: a write keyword anywhere in code refuses. */
export function assertReadOnly(cypher: string): void {
  const code = stripLiterals(cypher);
  const semi = code.indexOf(";");
  if (semi >= 0 && code.slice(semi + 1).trim() !== "") {
    throw new Error("Read-only queries only: one statement, nothing after ';'");
  }
  for (const m of code.matchAll(WRITE_WORDS)) {
    const before = code.slice(0, m.index).replace(/\s+$/, "");
    if (/[.:]$/.test(before) || /\bAS$/i.test(before)) continue; // p.set, (n:Create), AS delete
    throw new Error(`Read-only queries only: ${m[1].toUpperCase()} is not allowed`);
  }
}

/** Evaluation result plus the truth pairs whose xrefs are not loaded. */
export interface EvalWithUnknown extends EvalResult {
  /**
   * Truth pairs whose A or B xref names no loaded record (a typo, '@I1@' instead
   * of 'I1', another file version). They are left out of falseNegatives and
   * recall and listed here instead, so a bad truth file does not look like a miss.
   * Present only when there is at least one such pair.
   */
  unknownPairs?: TruthPair[];
}

export function createEngine(db: Db): KinMergeEngine {
  let limitedSearch = new Set<string>();
  // Name reseeding does not repeat the family searches made during confirmation.
  const limitedRelatives = new Set<string>();
  let reports: Partial<Record<TreeId, LoadReport>> = {};
  /** Flags by key; null until first asked for, then kept current by accept, reject and undo. */
  let flagCache: Map<string, Flag> | null = null;
  // Only reaccepting a split pair or confirming a relative of a pending
  // review can restore support. Update these caches only after commit.
  const undone = new Set<string>();
  let reviewNeighbours = new Set<string>();
  ensureIndexes(db);

  /** Bring the flag cache up to date after a change to these clusters (no-op while there is no cache). */
  function refreshFlags(touched: string[]): Flag[] {
    const fresh = computeFlags(db, touched);
    if (flagCache) {
      const t = new Set(touched);
      for (const [k, f] of flagCache) if (f.cids.some((c) => t.has(c))) flagCache.delete(k);
      for (const f of fresh) flagCache.set(flagKey(f), f);
    }
    return fresh;
  }

  function allFlags(): Flag[] {
    if (!flagCache) flagCache = new Map(computeFlags(db).map((f) => [flagKey(f), f]));
    return [...flagCache.values()];
  }

  /** The clusters of these person ids. */
  const cidsOf = (ids: string[]): string[] =>
    db.run("UNWIND $ids AS pid MATCH (p:Person {id: pid}) RETURN DISTINCT p.cid AS cid", { ids }).map((r) => r.cid as string);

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
    // A pair whose records contradict each other is still merged when the user
    // asks (it is their decision), but the result says what was overridden.
    const against = recordContradictions(db, c.a.id, c.b.id);
    const cid = c.a.cid;
    // Flags touching either cluster before, renamed to the merged cluster id.
    const before = new Set(
      computeFlags(db, [c.a.cid, c.b.cid]).map((f) =>
        flagKey({ ...f, cids: f.cids.map((x) => (x === c.b.cid ? cid : x)) }),
      ),
    );
    const touched = new Set([c.a.cid, c.b.cid]);
    const limited = new Set<string>();
    const result = inTransaction(db, () => {
      db.run(
        `MATCH (a:Person {id: $a}), (b:Person {id: $b})
         CREATE (a)-[:SAME_AS]->(b), (b)-[:SAME_AS]->(a)`,
        { a: c.a.id, b: c.b.id },
      );
      db.run("MATCH (m:Person {cid: $old}) SET m.cid = $cid", { old: c.b.cid, cid });
      const anchor = c.anchor && resolveId(db, c.anchor);
      const depth = anchor ? db.run(
        "MATCH (:Person {id: $a})-[m:MAYBE_SAME]->(:Person {id: $b}) RETURN m.depth + 1 AS depth", anchor,
      )[0].depth : 0;
      db.run(
        "MATCH (:Person {id: $a})-[m:MAYBE_SAME]->(:Person {id: $b}) SET m.status = 'accepted', m.auto = null, m.autoReason = null, m.depth = $depth",
        { a: c.a.id, b: c.b.id, depth },
      );
      // Other open candidates of a or b can no longer be accepted (one record per tree per person).
      // The accepted id is kept on the edge so undo() can reopen exactly these.
      const competing = [
        ...db.run(
          `MATCH (a:Person {id: $a})-[m:MAYBE_SAME {status: 'open'}]->(b:Person)
           WHERE b.id <> $b
           SET m.status = 'rejected', m.auto = $id, m.autoReason = $a + ' is already merged with ' + $b
           RETURN a.cid AS ca, b.cid AS cb`,
          { a: c.a.id, b: c.b.id, id },
        ),
        ...db.run(
          `MATCH (b:Person {id: $b})<-[m:MAYBE_SAME {status: 'open'}]-(a:Person)
           WHERE a.id <> $a
           SET m.status = 'rejected', m.auto = $id, m.autoReason = $b + ' is already merged with ' + $a
           RETURN a.cid AS ca, b.cid AS cb`,
          { a: c.a.id, b: c.b.id, id },
        ),
      ];
      for (const r of competing) {
        touched.add(r.ca as string);
        touched.add(r.cb as string);
      }
      // Open candidates that would now make someone their own ancestor are rejected too.
      for (const r of newlyRefused(db, cid)) {
        db.run(
          `MATCH (a:Person {id: $a})-[m:MAYBE_SAME {status: 'open'}]->(b:Person {id: $b})
           SET m.status = 'rejected', m.auto = $id, m.autoReason = $reason`,
          { a: r.a, b: r.b, id, reason: r.reason },
        );
        for (const x of cidsOf([r.a, r.b])) touched.add(x);
      }
      const recheck = undone.has(id) || reviewNeighbours.has(c.a.id) || (c.source === "graph" && c.status !== "open");
      const check = recheck ? revalidateGraph(db) : null;
      const result = { created: [] as Candidate[], rescored: 0, neighbours: check?.neighbours ?? reviewNeighbours };
      if (withPropagation && (!check || check.supported.has(id))) {
        for (const anchor of [c, ...(check?.restored ?? [])]) {
          const propagated = propagate(db, anchor.a.cid, anchor.id);
          for (const pid of propagated.limited) limited.add(pid);
          result.created.push(...propagated.created);
          result.rescored += propagated.rescored;
        }
      }
      return result;
    });
    // Publish only after the transaction commits. The conservative policy
    // reads this same set again before making its next decision.
    for (const pid of limited) {
      limitedRelatives.add(pid);
      limitedSearch.add(pid);
    }
    undone.delete(id);
    reviewNeighbours = result.neighbours;
    // A restored anchor can reopen a parent suggestion far from this merge,
    // clearing a cached two-parents flag for any of those parents' children.
    if (flagCache) {
      for (const pair of result.created) {
        touched.add(pair.a.cid);
        touched.add(pair.b.cid);
      }
    }
    touched.add(cid);
    const fresh = refreshFlags([...touched]);
    const flags = fresh.filter((f) => f.cids.includes(cid) && !before.has(flagKey(f)));
    const out: AcceptResult = { ok: true, cid, newCandidates: result.created, rescored: result.rescored, flags };
    if (against.length > 0) {
      out.warnings = against.map((r) => `Merged although the records contradict each other: ${r}`);
    }
    return out;
  }

  function reject(id: string): void {
    const c = getCandidate(db, id);
    if (!c) {
      splitId(id); // throws on a malformed id
      return;
    }
    if (c.status === "accepted") {
      throw new Error(`${id} is already accepted (merged); use undo("${id}") to split the merge`);
    }
    if (c.status !== "open") return;
    db.run(
      "MATCH (:Person {id: $a})-[m:MAYBE_SAME]->(:Person {id: $b}) WHERE m.status = 'open' SET m.status = 'rejected'",
      { a: c.a.id, b: c.b.id },
    );
    // A rejection can turn "parents still under review" into a two-fathers flag.
    if (flagCache) refreshFlags([c.a.cid, c.b.cid]);
  }

  /**
   * The accepted candidate that makes a reopened pair impossible again, found
   * from the refusal: a merged cluster of either record, or a SAME_AS step on the ancestry path.
   */
  function blockerOf(a: string, b: string): string | null {
    const rows = db.run(
      `UNWIND [$a, $b] AS pid
       MATCH (p:Person {id: pid})
       MATCH (x:Person {cid: p.cid})-[m:MAYBE_SAME {status: 'accepted'}]->(y:Person)
       WHERE x.cid = y.cid
       RETURN x.id + '|' + y.id AS id LIMIT 1`,
      { a, b },
    );
    if (rows.length > 0) return rows[0].id as string;
    const [ca, cb] = [cidsOf([a])[0], cidsOf([b])[0]];
    const path = ancestorPath(db, ca, cb) ?? ancestorPath(db, cb, ca) ?? [];
    for (let i = 0; i + 1 < path.length; i++) {
      const [x, y] = [path[i], path[i + 1]];
      if (x.startsWith("A:") && y.startsWith("B:")) return `${x}|${y}`;
      if (x.startsWith("B:") && y.startsWith("A:")) return `${y}|${x}`;
    }
    return null;
  }

  function undo(id: string, reopen = false): { ok: boolean; error?: string } {
    const c = getCandidate(db, id);
    if (!c) return { ok: false, error: `unknown candidate ${id}` };
    if (c.status !== "accepted") return { ok: false, error: `${id} is ${c.status}, not accepted; only an accepted merge can be undone` };
    const oldCid = c.a.cid;
    reviewNeighbours = inTransaction(db, () => {
      db.run("MATCH (:Person {id: $a})-[s:SAME_AS]-(:Person {id: $b}) DELETE s", { a: c.a.id, b: c.b.id });
      // Split the cluster: records still joined by other SAME_AS edges stay together.
      const members = db.run("MATCH (p:Person {cid: $cid}) RETURN p.id AS id, p.tree AS tree", { cid: oldCid });
      const links = db.run(
        "MATCH (p:Person {cid: $cid})-[:SAME_AS]->(q:Person {cid: $cid}) RETURN p.id AS p, q.id AS q",
        { cid: oldCid },
      );
      const parent = new Map(members.map((m) => [m.id as string, m.id as string]));
      const find = (x: string): string => (parent.get(x) === x ? x : find(parent.get(x)!));
      for (const l of links) parent.set(find(l.p as string), find(l.q as string));
      const groups = new Map<string, string[]>();
      for (const m of members) {
        const root = find(m.id as string);
        groups.set(root, [...(groups.get(root) ?? []), m.id as string]);
      }
      const rows: { id: string; cid: string }[] = [];
      for (const ids of groups.values()) {
        // The cluster id is a member's own id, tree A first, as after loading.
        const cid = ids.includes(oldCid) ? oldCid : [...ids].sort()[0];
        for (const x of ids) rows.push({ id: x, cid });
      }
      db.run("UNWIND $rows AS r MATCH (p:Person {id: r.id}) SET p.cid = r.cid", { rows });
      db.run(
        "MATCH (:Person {id: $a})-[m:MAYBE_SAME]->(:Person {id: $b}) SET m.status = $status, m.auto = null, m.autoReason = null, m.needsReview = null",
        { a: c.a.id, b: c.b.id, status: reopen ? "open" : "rejected" },
      );
      // Reopen what this merge rejected automatically; re-reject what another merge still blocks.
      const reopened = db.run(
        `MATCH (a:Person)-[m:MAYBE_SAME {status: 'rejected'}]->(b:Person) WHERE m.auto = $id
         SET m.status = 'open', m.auto = null, m.autoReason = null
         RETURN a.id AS a, b.id AS b`,
        { id },
      );
      for (const r of reopened) {
        const reason = refusalReason(db, r.a as string, r.b as string);
        if (!reason) continue;
        db.run(
          `MATCH (:Person {id: $a})-[m:MAYBE_SAME]->(:Person {id: $b})
           SET m.status = 'rejected', m.auto = $blocker, m.autoReason = $reason`,
          { a: r.a, b: r.b, blocker: blockerOf(r.a as string, r.b as string) ?? "unknown", reason },
        );
      }
      const check = revalidateGraph(db);
      refreshOpen(db, check, c, reopened.flatMap((r) => [r.a as string, r.b as string]));
      return check.neighbours;
    });
    undone.add(id);
    flagCache = null; // Suggestions can change beyond the split cluster.
    return { ok: true };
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
      undone.clear();
      reviewNeighbours.clear();
      limitedSearch.clear();
      limitedRelatives.clear();
      flagCache = null;
    },

    loadTree(tree, fileName, text) {
      const doc = parseGedcom(text);
      const present = db.run("MATCH (n) WHERE n.tree = $tree RETURN count(n) AS n", { tree })[0].n as number;
      const warnings = [...doc.warnings];
      if (present > 0) {
        // Replacing a tree: every merge and rejection is dropped, for both trees, and the user is told.
        const dropped = removeTree(db, tree);
        undone.clear();
        reviewNeighbours.clear();
        if (dropped.accepted + dropped.rejected > 0) {
          warnings.unshift(
            `Tree ${tree} was already loaded and has been replaced. All earlier decisions were cleared for both trees ` +
              `(${dropped.accepted} merge${dropped.accepted === 1 ? "" : "s"} and ${dropped.rejected} rejection${dropped.rejected === 1 ? "" : "s"}); ` +
              "find candidates again to continue.",
          );
        }
      }
      flagCache = null;
      limitedSearch.clear();
      limitedRelatives.clear();
      const counts = loadDoc(db, tree, doc);
      const report: LoadReport = { tree, fileName, ...counts, unsupported: doc.unsupported, warnings };
      reports[tree] = report;
      return report;
    },

    seedCandidates: () => {
      const limited = new Set<string>();
      const n = inTransaction(db, () => seed(db, limited));
      for (const id of limitedRelatives) limited.add(id);
      limitedSearch = limited;
      flagCache = null; // open candidates changed: "parents under review" may differ
      return n;
    },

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
        const anchor = resolveId(db, c.anchor) ?? splitId(c.anchor);
        const p = { ax: anchor.a, bx: anchor.b, a: c.a.id, b: c.b.id };
        evidence.push({ title: `Found through ${c.anchorLabel ?? c.anchor}`, cypher: ANCHOR_CYPHER, params: p, rows: db.run(ANCHOR_CYPHER, p) });
      }
      if (c.source === "name") {
        evidence.push({
          title: "Name blocking (Soundex of surname and given name, on any recorded name)",
          cypher: SEED_EVIDENCE_CYPHER,
          params: confParams,
          rows: db.run(SEED_EVIDENCE_CYPHER, confParams),
        });
      }
      return {
        ...c,
        ...tiedAlternatives(db, c),
        left: neighbourhood(relRows, c.a.id, "B"),
        right: neighbourhood(relRows, c.b.id, "A"),
        evidence,
      };
    },

    accept: (id) => accept(id, true),

    reject,

    undo,

    flags: () => allFlags(),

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
      return { people, candidates, clusters, limitedSearchPeople: limitedSearch.size, flags: allFlags().length };
    },

    exportGedcom: () => exportMerged(db, [reports.A, reports.B].filter((r): r is LoadReport => !!r)),

    /** See EvalWithUnknown: truth pairs naming records that are not loaded are reported, not counted as misses. */
    evaluate(truth: TruthPair[]): EvalWithUnknown {
      const merged = new Set(
        db
          .run("MATCH (a:Person {tree: 'A'}) MATCH (b:Person {tree: 'B', cid: a.cid}) RETURN a.xref AS a, b.xref AS b")
          .map((r) => `${r.a}|${r.b}`),
      );
      const known = { A: new Set<string>(), B: new Set<string>() };
      for (const r of db.run("MATCH (p:Person) RETURN p.tree AS tree, p.xref AS xref")) known[r.tree as TreeId].add(r.xref as string);
      // The parser rewrites characters outside [A-Za-z0-9_-] in xrefs to "_" (gedcom.ts), so a
      // truth file written against the original ids ("P|7") is matched against "P_7" as well.
      const local = (tree: TreeId, x: string): string | null => {
        if (known[tree].has(x)) return x;
        const clean = x.replace(/[^A-Za-z0-9_-]/g, "_");
        return known[tree].has(clean) ? clean : null;
      };
      const unknownPairs = truth.filter((t) => local("A", t.a) === null || local("B", t.b) === null);
      const truthSet = new Set(
        truth.flatMap((t) => {
          const a = local("A", t.a);
          const b = local("B", t.b);
          return a !== null && b !== null ? [`${a}|${b}`] : [];
        }),
      );
      let tp = 0;
      for (const k of merged) if (truthSet.has(k)) tp++;
      const fp = merged.size - tp;
      const fn = truthSet.size - tp;
      return {
        precision: merged.size === 0 ? null : tp / merged.size,
        recall: truthSet.size === 0 ? null : tp / truthSet.size,
        truePositives: tp,
        falsePositives: fp,
        falseNegatives: fn,
        ...(unknownPairs.length > 0 ? { unknownPairs } : {}),
      };
    },

    autoMerge(mode, threshold, policy = "legacy") {
      let accepted = 0;
      if (policy === "conservative") {
        const { eligible, trusted } = conservativePolicy(db, mode, limitedSearch);
        for (;;) {
          const next = eligible(threshold).find(({ a, b }) => accept(`${a}|${b}`, mode === "graph").ok);
          if (!next) break;
          if (mode === "graph") trusted.set(next.a, next.b);
          accepted++;
        }
        flagCache = null;
        return { accepted };
      }
      if (mode === "attribute") {
        // Name candidates only, scored once, no propagation: the name-only baseline.
        const list = listCandidates(db, { status: "open" }).filter(
          (c) => c.source === "name" && c.score.total >= threshold,
        );
        for (const c of list) if (accept(c.id, false).ok) accepted++;
        flagCache = null;
        return { accepted };
      }
      // Every pass either accepts or rejects the best open candidate, so the loop always ends;
      // the `tried` set is a second guard in case a candidate's status cannot be changed.
      const tried = new Set<string>();
      for (;;) {
        const best: Candidate | undefined = listCandidates(db, { status: "open", limit: 1 })[0];
        if (!best || best.score.total < threshold || tried.has(best.id)) break;
        tried.add(best.id);
        const res = accept(best.id, true);
        if (res.ok) {
          accepted++;
          continue;
        }
        db.run(
          `MATCH (:Person {id: $a})-[m:MAYBE_SAME {status: 'open'}]->(:Person {id: $b})
           SET m.status = 'rejected', m.auto = 'autoMerge', m.autoReason = $reason`,
          { a: best.a.id, b: best.b.id, reason: res.error ?? "refused" },
        );
      }
      flagCache = null;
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
