// Load a parsed GEDCOM document into the KinMerge graph model (see PLAN.md "Graph model").
import { inTransaction } from "./db";
import { givenKey, normalizeGiven, normalizeSurname, soundex, surnameKey, surnameKeys } from "./names";
import type { Db, GedcomDoc, Row, TreeId } from "./types";

const INDEXES = [
  "CREATE INDEX FOR (p:Person) ON (p.id)",
  "CREATE INDEX FOR (p:Person) ON (p.cid)",
  "CREATE INDEX FOR (p:Person) ON (p.sx)",
  "CREATE INDEX FOR (f:Family) ON (f.id)",
];

/** Rows per UNWIND statement, so no single parameter or result value grows too large. */
export const CHUNK = 2000;

/** Split a list into pieces of at most `size` items. */
export function chunks<T>(list: T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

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

/**
 * The blocking key of one name: the variant-aware Soundex of the surname and of the
 * first given name (surnameKey and givenKey in names.ts). Particles are dropped and
 * Kohen/Cohen, Katharina/Catharina share a key. Seeding pairs records that share any
 * key (primary or alternate name). Placeholder given names (Living, Private, N.N.)
 * give an empty given part, and seed() skips such keys.
 */
/** Marks a swapped name key (see nameKeys). */
export const SWAPPED = "~";

export const nameKey = (given: string, surname: string): string =>
  `${surnameKey(surname)}|${givenKey(given)}`;

/**
 * Every seeding key of one name: nameKey, the weaker surname keys of
 * surnameKeys (particles joined or apart: "van der Berg" / "Vandenberg"),
 * and a swapped key that reads the given name as the surname and the other
 * way round, so "Wang /Xiuying/" meets "Xiuying /Wang/" (family name first).
 * A swapped key starts with SWAPPED; seeding pairs it only with the other
 * tree's plain keys, never with another swapped key (two swapped keys would
 * just be a looser version of the plain key). scorePair recognises a swapped
 * pair and keeps it below strong.
 */
export function nameKeys(given: string, surname: string): string[] {
  const g = givenKey(given);
  const keys = new Set([nameKey(given, surname), ...surnameKeys(surname).map((s) => `${s}|${g}`)]);
  if (g && normalizeSurname(surname)) keys.add(`${SWAPPED}${surnameKey(given)}|${givenKey(surname)}`);
  return [...keys];
}

/** What removeTree threw away, so the caller can tell the user. */
export interface RemovedDecisions {
  accepted: number;
  rejected: number;
}

/**
 * Remove one tree and every match decision, so the other tree starts unmerged again.
 * Merges always involve both trees, so decisions are dropped for both trees together;
 * the counts are returned so the load report can say so.
 */
export function removeTree(db: Db, tree: TreeId): RemovedDecisions {
  return inTransaction(db, () => {
    const counts: RemovedDecisions = { accepted: 0, rejected: 0 };
    for (const r of db.run("MATCH ()-[m:MAYBE_SAME]->() RETURN m.status AS s, count(*) AS n")) {
      if (r.s === "accepted") counts.accepted += r.n as number;
      if (r.s === "rejected") counts.rejected += r.n as number;
    }
    db.run("MATCH ()-[m:MAYBE_SAME]->() DELETE m");
    db.run("MATCH ()-[s:SAME_AS]->() DELETE s");
    db.run("MATCH (p:Person) WHERE p.cid <> p.id SET p.cid = p.id");
    db.run("MATCH (n) WHERE n.tree = $tree DETACH DELETE n", { tree });
    return counts;
  });
}

/** A pedigree value as stored: null means a birth link. */
const pediOf = (value: string | undefined | null): string | null => {
  const v = (value ?? "").trim().toLowerCase();
  return v === "" || v === "birth" ? null : v;
};

/** Write people, families and the derived PARENT_OF / SPOUSE_OF edges in one transaction. */
export function loadDoc(db: Db, tree: TreeId, doc: GedcomDoc): { people: number; families: number } {
  ensureIndexes(db);
  const known = new Set(doc.indis.map((i) => i.xref));
  const pediByIndi = new Map(doc.indis.map((i) => [i.xref, i.famcPedi ?? {}]));
  const people: Row[] = doc.indis.map((i) => {
    const id = personId(tree, i.xref);
    const alts = (i.altNames ?? []).filter((n) => n && (n.given || n.surname));
    const keys = new Set([...nameKeys(i.given, i.surname), ...alts.flatMap((n) => nameKeys(n.given, n.surname))]);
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
      // Every name key, primary first; empty surname codes are left out of seeding later.
      nk: [...keys],
      npfx: i.namePrefix ?? null,
      nsfx: i.nameSuffix ?? null,
      nick: i.nickname ?? null,
      ntype: i.nameType ?? null,
      // Alternate names as JSON text: graph properties cannot hold a list of maps.
      alts: alts.length > 0 ? JSON.stringify(alts.map((n) => ({ given: n.given, surname: n.surname, type: n.type ?? null }))) : null,
      bd: i.birthDate ?? null,
      dd: i.deathDate ?? null,
      cid: id,
    };
  });
  const families = doc.fams.map((f) => ({
    id: personId(tree, f.xref),
    tree,
    xref: f.xref,
    my: f.marriageYear,
    md: f.marriageDate ?? null,
    mp: f.marriagePlace ?? null,
  }));
  const spouseIn: { p: string; f: string; role: "HUSB" | "WIFE" }[] = [];
  const childIn: { p: string; f: string; pedi: string | null }[] = [];
  const parentOf: { p: string; c: string; pedi: string | null }[] = [];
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
      const pedi = pediOf(pediByIndi.get(c)?.[f.xref]);
      childIn.push({ p: cid, f: fid, pedi });
      for (const par of [husb, wife]) {
        const key = `${par}>${cid}`;
        if (par && !seenParent.has(key)) {
          seenParent.add(key);
          parentOf.push({ p: par, c: cid, pedi });
        }
      }
    }
  }
  inTransaction(db, () => {
    for (const rows of chunks(people)) {
      db.run(
        `UNWIND $rows AS r
         CREATE (:Person {id: r.id, tree: r.tree, xref: r.xref, given: r.given, surname: r.surname,
           sex: r.sex, by: r.by, bp: r.bp, dy: r.dy, dp: r.dp, sx: r.sx, gx: r.gx, nk: r.nk,
           npfx: r.npfx, nsfx: r.nsfx, nick: r.nick, ntype: r.ntype, alts: r.alts, bd: r.bd, dd: r.dd, cid: r.cid})`,
        { rows },
      );
    }
    for (const rows of chunks(families)) {
      db.run(
        "UNWIND $rows AS r CREATE (:Family {id: r.id, tree: r.tree, xref: r.xref, my: r.my, md: r.md, mp: r.mp})",
        { rows },
      );
    }
    for (const rows of chunks(spouseIn)) {
      db.run(
        `UNWIND $rows AS r MATCH (p:Person {id: r.p}), (f:Family {id: r.f})
         CREATE (p)-[:SPOUSE_IN {role: r.role}]->(f)`,
        { rows },
      );
    }
    for (const rows of chunks(childIn)) {
      db.run(
        "UNWIND $rows AS r MATCH (p:Person {id: r.p}), (f:Family {id: r.f}) CREATE (p)-[:CHILD_IN {pedi: r.pedi}]->(f)",
        { rows },
      );
    }
    for (const rows of chunks(parentOf)) {
      db.run(
        "UNWIND $rows AS r MATCH (p:Person {id: r.p}), (c:Person {id: r.c}) CREATE (p)-[:PARENT_OF {pedi: r.pedi}]->(c)",
        { rows },
      );
    }
    for (const rows of chunks(spouseOf)) {
      db.run("UNWIND $rows AS r MATCH (h:Person {id: r.h}), (w:Person {id: r.w}) MERGE (h)-[:SPOUSE_OF]->(w)", {
        rows,
      });
    }
  });
  return { people: people.length, families: families.length };
}
