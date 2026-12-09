// Pre-accept refusals and post-accept review flags (PLAN.md "Matching" 6).
import type { Db, Flag, FlagKind } from "./types";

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

/**
 * Two fathers (mothers): the parents of one cluster fall in clusters that
 * will not be merged, because both hold a record of the same tree, or because
 * no open candidate links them (never suggested, or rejected). Parents still
 * waiting for review (an open MAYBE_SAME between the two clusters) are not
 * flagged.
 */
const twoParents = (sex: "M" | "F") => `MATCH (f:Person {sex: '${sex}'})-[:PARENT_OF]->(c:Person)
WHERE $scope IS NULL OR c.cid IN $scope OR f.cid IN $scope
WITH DISTINCT c.cid AS child
MATCH (c:Person {cid: child})
MATCH (f:Person {sex: '${sex}'})-[:PARENT_OF]->(c)
WITH DISTINCT child, f.cid AS parent
MATCH (o:Person {cid: parent})
OPTIONAL MATCH (o)-[:MAYBE_SAME {status: 'open'}]-(q:Person)
WITH child, parent, collect(DISTINCT o.tree) AS trees, collect(DISTINCT q.cid) AS open
WITH child, collect({cid: parent, trees: trees, open: open}) AS ps
WHERE any(x IN ps WHERE any(y IN ps WHERE x.cid < y.cid
  AND (any(t IN x.trees WHERE t IN y.trees) OR NOT y.cid IN x.open)))
RETURN [child] + [x IN ps | x.cid] AS cids, size(ps) AS detail`;

/**
 * The Cypher behind each flag kind; each returns rows {cids, detail}.
 * `$scope` is null for every flag, or a list of cluster ids to check only
 * the parent-child links that touch them (used after an accept).
 */
export const FLAG_CYPHER: Record<FlagKind, string> = {
  "two-fathers": twoParents("M"),
  "two-mothers": twoParents("F"),
  "child-before-parent-12": `MATCH (p:Person)-[:PARENT_OF]->(c:Person)
WHERE $scope IS NULL OR p.cid IN $scope OR c.cid IN $scope
WITH DISTINCT p.cid AS pc, c.cid AS cc
MATCH (pp:Person {cid: pc}), (ch:Person {cid: cc})
WHERE pp.by IS NOT NULL AND ch.by IS NOT NULL AND ch.by - pp.by < 12
RETURN [pc, cc] AS cids, min(ch.by - pp.by) AS detail`,
  "born-after-father-death": `MATCH (p:Person {sex: 'M'})-[:PARENT_OF]->(c:Person)
WHERE $scope IS NULL OR p.cid IN $scope OR c.cid IN $scope
WITH DISTINCT p.cid AS pc, c.cid AS cc
MATCH (pp:Person {cid: pc}), (ch:Person {cid: cc})
WHERE pp.dy IS NOT NULL AND ch.by IS NOT NULL AND ch.by > pp.dy + 1
RETURN [pc, cc] AS cids, max(ch.by - pp.dy) AS detail`,
  "born-after-mother-death": `MATCH (p:Person {sex: 'F'})-[:PARENT_OF]->(c:Person)
WHERE $scope IS NULL OR p.cid IN $scope OR c.cid IN $scope
WITH DISTINCT p.cid AS pc, c.cid AS cc
MATCH (pp:Person {cid: pc}), (ch:Person {cid: cc})
WHERE pp.dy IS NOT NULL AND ch.by IS NOT NULL AND ch.by > pp.dy
RETURN [pc, cc] AS cids, max(ch.by - pp.dy) AS detail`,
};

function clusterNames(db: Db, cids: string[]): Map<string, string> {
  const rows = db.run(
    `MATCH (p:Person) WHERE p.cid IN $cids
     RETURN p.cid AS cid, p.given AS given, p.surname AS surname, p.by AS by ORDER BY p.tree`,
    { cids },
  );
  const out = new Map<string, string>();
  for (const r of rows) {
    const cid = r.cid as string;
    if (!out.has(cid)) out.set(cid, `${r.given} ${r.surname}${r.by !== null ? ` (${r.by})` : ""}`.trim());
  }
  return out;
}

function message(kind: FlagKind, n: string[], detail: number): string {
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

/** Review flags in the current graph; with `scope`, only those touching these cluster ids. */
export function computeFlags(db: Db, scope: string[] | null = null): Flag[] {
  const raw: { kind: FlagKind; cids: string[]; detail: number }[] = [];
  for (const kind of Object.keys(FLAG_CYPHER) as FlagKind[]) {
    for (const r of db.run(FLAG_CYPHER[kind], { scope })) {
      raw.push({ kind, cids: r.cids as string[], detail: r.detail as number });
    }
  }
  const names = clusterNames(db, [...new Set(raw.flatMap((f) => f.cids))]);
  return raw.map((f) => ({
    kind: f.kind,
    cids: f.cids,
    message: message(
      f.kind,
      f.cids.map((c) => names.get(c) ?? c),
      f.detail,
    ),
  }));
}

export const flagKey = (f: Flag): string => `${f.kind}|${[...f.cids].sort().join(",")}`;
