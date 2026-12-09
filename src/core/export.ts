// Merged GEDCOM export: one INDI per cluster, families rebuilt at cluster level.
import { writeGedcom } from "./gedcom";
import { PERSON, toView } from "./match";
import type { Db, ExportResult, GFam, GIndi, LoadReport, PersonView, Row } from "./types";

interface SourceFam {
  h: string | null;
  w: string | null;
  my: number | null;
  children: string[];
}

interface ClusterFam {
  husb: string | null;
  wife: string | null;
  children: string[];
  my: number | null;
}

const firstNonNull = <T>(values: (T | null)[]): T | null => values.find((v) => v !== null) ?? null;

/** Merge the records of one cluster. `members` is ordered tree A first. */
function mergePeople(members: PersonView[]): Omit<GIndi, "xref" | "famc" | "fams"> {
  // Keep the longer full-name variant as is; tree A wins a tie.
  let named = members[0];
  for (const m of members) {
    if (`${m.given} ${m.surname}`.trim().length > `${named.given} ${named.surname}`.trim().length) named = m;
  }
  return {
    given: named.given,
    surname: named.surname,
    sex: members.find((m) => m.sex !== "U")?.sex ?? "U",
    birthYear: firstNonNull(members.map((m) => m.birthYear)),
    birthPlace: firstNonNull(members.map((m) => m.birthPlace)),
    deathYear: firstNonNull(members.map((m) => m.deathYear)),
    deathPlace: firstNonNull(members.map((m) => m.deathPlace)),
  };
}

export function exportMerged(db: Db, reports: LoadReport[]): ExportResult {
  const people = db.run(`MATCH (p:Person) RETURN ${PERSON("p")} AS p ORDER BY p.tree, p.id`).map((r) => toView(r.p as Row));
  const clusters = new Map<string, PersonView[]>();
  for (const p of people) {
    const list = clusters.get(p.cid) ?? [];
    list.push(p);
    clusters.set(p.cid, list);
  }
  const xrefOf = new Map<string, string>();
  [...clusters.keys()].forEach((cid, i) => xrefOf.set(cid, `I${i + 1}`));

  // Source families at cluster level, tree A first. Parent slots follow the
  // GEDCOM roles (HUSB/WIFE), never sex, so same-sex couples, unknown sex and
  // a HUSB recorded as F all export as recorded.
  const sourceRows = db.run(
    `MATCH (f:Family)
     OPTIONAL MATCH (h:Person)-[:SPOUSE_IN {role: 'HUSB'}]->(f)
     OPTIONAL MATCH (w:Person)-[:SPOUSE_IN {role: 'WIFE'}]->(f)
     OPTIONAL MATCH (c:Person)-[:CHILD_IN]->(f)
     RETURN f.tree AS tree, f.id AS id, f.my AS my, h.cid AS h, w.cid AS w, collect(DISTINCT c.cid) AS children
     ORDER BY tree, id`,
  );
  const sources: SourceFam[] = sourceRows.map((r) => {
    const h = (r.h as string | null) ?? null;
    let w = (r.w as string | null) ?? null;
    if (w === h) w = null; // both spouses already merged into one cluster
    return { h, w, my: (r.my as number | null) ?? null, children: (r.children as string[]) ?? [] };
  });

  // Families keyed by the unordered set of parent clusters; roles from the first source seen.
  const fams = new Map<string, ClusterFam>();
  const famFor = (husb: string | null, wife: string | null, my: number | null): ClusterFam => {
    const key = [husb, wife].filter((x): x is string => !!x).sort().join("|");
    let f = fams.get(key);
    if (!f) {
      f = { husb, wife, children: [], my: null };
      fams.set(key, f);
    }
    f.my ??= my;
    return f;
  };
  // Couples first, so their xrefs come first and every later lookup reuses them.
  for (const s of sources) if (s.h && s.w) famFor(s.h, s.w, s.my);

  // Each child cluster's source families, two-parent families first (stable: tree A first).
  const ofChild = new Map<string, SourceFam[]>();
  for (const s of sources) {
    if (!s.h && !s.w) continue; // no parents recorded: nothing to export for the children
    for (const c of s.children) ofChild.set(c, [...(ofChild.get(c) ?? []), s]);
  }
  const extraParents: string[] = [];
  for (const [child, list] of ofChild) {
    const ordered = [...list].sort((x, y) => Number(!!y.h && !!y.w) - Number(!!x.h && !!x.w));
    // Primary family: the first couple, completed by role from single-parent families.
    let husb: string | null = null;
    let wife: string | null = null;
    let primary: SourceFam | null = null;
    for (const s of ordered) {
      if (s.h && s.w && !primary) {
        primary = s;
        husb = s.h;
        wife = s.w;
      } else if (!s.h || !s.w) {
        if (s.h && !husb && s.h !== wife) husb = s.h;
        if (s.w && !wife && s.w !== husb) wife = s.w;
      }
    }
    const placed = new Set([husb, wife].filter(Boolean));
    const used = new Set<string>();
    const add = (f: ClusterFam) => {
      const key = `${f.husb}|${f.wife}`;
      if (used.has(key)) return;
      used.add(key);
      f.children.push(child);
    };
    add(famFor(husb, wife, primary?.my ?? ordered.find((s) => s.h === husb || s.w === wife)?.my ?? null));
    // Parents that do not fit the one-father-one-mother slots keep their own family (a second FAMC).
    for (const s of ordered) {
      const extra = [s.h, s.w].filter((p): p is string => !!p && !placed.has(p));
      if (extra.length === 0) continue;
      add(famFor(s.h, s.w, s.my));
      extraParents.push(child);
    }
  }

  const famc = new Map<string, string[]>();
  const famsOf = new Map<string, string[]>();
  const gfams: GFam[] = [];
  [...fams.values()].forEach((f, i) => {
    const xref = `F${i + 1}`;
    for (const c of f.children) famc.set(c, [...(famc.get(c) ?? []), xref]);
    for (const s of [f.husb, f.wife]) if (s) famsOf.set(s, [...(famsOf.get(s) ?? []), xref]);
    gfams.push({
      xref,
      husb: f.husb ? xrefOf.get(f.husb)! : null,
      wife: f.wife ? xrefOf.get(f.wife)! : null,
      children: f.children.map((c) => xrefOf.get(c)!),
      marriageYear: f.my,
    });
  });
  const indis: GIndi[] = [...clusters.entries()].map(([cid, members]) => ({
    xref: xrefOf.get(cid)!,
    ...mergePeople(members),
    famc: famc.get(cid) ?? [],
    fams: famsOf.get(cid) ?? [],
  }));

  const warnings: string[] = [];
  for (const rep of reports) {
    for (const [tag, n] of Object.entries(rep.unsupported)) {
      warnings.push(`Dropped ${n} unsupported ${tag} line${n === 1 ? "" : "s"} from tree ${rep.tree} (${rep.fileName})`);
    }
  }
  const twice = [...new Set(extraParents)];
  if (twice.length > 0) {
    const names = twice.slice(0, 5).map((cid) => {
      const p = mergePeople(clusters.get(cid)!);
      return `${p.given} ${p.surname}`.trim() + (p.birthYear !== null ? ` (${p.birthYear})` : "");
    });
    warnings.push(
      `${twice.length} ${twice.length === 1 ? "person keeps" : "people keep"} a second family as a child (extra FAMC), ` +
        `because the two trees name parents that are not merged: ${names.join(", ")}${twice.length > 5 ? ", ..." : ""}`,
    );
  }
  return { text: writeGedcom({ indis, fams: gfams }), warnings };
}
