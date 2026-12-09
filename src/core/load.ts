// Load a parsed GEDCOM document into the KinMerge graph model (see PLAN.md "Graph model").
import { inTransaction } from "./db";
import { normalizeGiven, normalizeSurname, soundex } from "./names";
import type { Db, GedcomDoc, TreeId } from "./types";

const INDEXES = [
  "CREATE INDEX FOR (p:Person) ON (p.id)",
  "CREATE INDEX FOR (p:Person) ON (p.cid)",
  "CREATE INDEX FOR (p:Person) ON (p.sx)",
  "CREATE INDEX FOR (f:Family) ON (f.id)",
];

/** Create the indexes once per connection. Safe to call again. */
export function ensureIndexes(db: Db): void {
  for (const q of INDEXES) {
    try {
      db.run(q);
    } catch {
      // Index already exists.
    }
  }
}

export const personId = (tree: TreeId, xref: string): string => `${tree}:${xref}`;

/** Remove one tree and every match decision, so the other tree starts unmerged again. */
export function removeTree(db: Db, tree: TreeId): void {
  inTransaction(db, () => {
    db.run("MATCH ()-[m:MAYBE_SAME]->() DELETE m");
    db.run("MATCH ()-[s:SAME_AS]->() DELETE s");
    db.run("MATCH (p:Person) SET p.cid = p.id");
    db.run("MATCH (n) WHERE n.tree = $tree DETACH DELETE n", { tree });
  });
}

/** Write people, families and the derived PARENT_OF / SPOUSE_OF edges in one transaction. */
export function loadDoc(db: Db, tree: TreeId, doc: GedcomDoc): { people: number; families: number } {
  ensureIndexes(db);
  const known = new Set(doc.indis.map((i) => i.xref));
  const people = doc.indis.map((i) => {
    const id = personId(tree, i.xref);
    return {
      id,
      tree,
      xref: i.xref,
      given: i.given,
      surname: i.surname,
      sex: i.sex,
      by: i.birthYear,
      bp: i.birthPlace,
      dy: i.deathYear,
      dp: i.deathPlace,
      sx: soundex(normalizeSurname(i.surname)),
      gx: soundex(normalizeGiven(i.given)),
      cid: id,
    };
  });
  const families = doc.fams.map((f) => ({
    id: personId(tree, f.xref),
    tree,
    xref: f.xref,
    my: f.marriageYear,
  }));
  const spouseIn: { p: string; f: string; role: "HUSB" | "WIFE" }[] = [];
  const childIn: { p: string; f: string }[] = [];
  const parentOf: { p: string; c: string }[] = [];
  const spouseOf: { h: string; w: string }[] = [];
  const seenParent = new Set<string>();
  for (const f of doc.fams) {
    const fid = personId(tree, f.xref);
    const husb = f.husb && known.has(f.husb) ? personId(tree, f.husb) : null;
    const wife = f.wife && known.has(f.wife) ? personId(tree, f.wife) : null;
    if (husb) spouseIn.push({ p: husb, f: fid, role: "HUSB" });
    if (wife) spouseIn.push({ p: wife, f: fid, role: "WIFE" });
    if (husb && wife) spouseOf.push({ h: husb, w: wife });
    for (const c of new Set(f.children)) {
      if (!known.has(c)) continue;
      const cid = personId(tree, c);
      childIn.push({ p: cid, f: fid });
      for (const par of [husb, wife]) {
        const key = `${par}>${cid}`;
        if (par && !seenParent.has(key)) {
          seenParent.add(key);
          parentOf.push({ p: par, c: cid });
        }
      }
    }
  }
  inTransaction(db, () => {
    db.run(
      `UNWIND $rows AS r
       CREATE (:Person {id: r.id, tree: r.tree, xref: r.xref, given: r.given, surname: r.surname,
         sex: r.sex, by: r.by, bp: r.bp, dy: r.dy, dp: r.dp, sx: r.sx, gx: r.gx, cid: r.cid})`,
      { rows: people },
    );
    db.run("UNWIND $rows AS r CREATE (:Family {id: r.id, tree: r.tree, xref: r.xref, my: r.my})", {
      rows: families,
    });
    db.run(
      `UNWIND $rows AS r MATCH (p:Person {id: r.p}), (f:Family {id: r.f})
       CREATE (p)-[:SPOUSE_IN {role: r.role}]->(f)`,
      { rows: spouseIn },
    );
    db.run("UNWIND $rows AS r MATCH (p:Person {id: r.p}), (f:Family {id: r.f}) CREATE (p)-[:CHILD_IN]->(f)", {
      rows: childIn,
    });
    db.run("UNWIND $rows AS r MATCH (p:Person {id: r.p}), (c:Person {id: r.c}) CREATE (p)-[:PARENT_OF]->(c)", {
      rows: parentOf,
    });
    db.run("UNWIND $rows AS r MATCH (h:Person {id: r.h}), (w:Person {id: r.w}) MERGE (h)-[:SPOUSE_OF]->(w)", {
      rows: spouseOf,
    });
  });
  return { people: people.length, families: families.length };
}
