// Merged GEDCOM export: one INDI per cluster, families rebuilt at cluster level.
import { conflictingYears, describeValues, yearLabel, distinctValues, pickDate, pickPlace, placeDiffKey, type FactValue } from "./checks";
import { writeGedcom } from "./gedcom";
import { label, parseAlts } from "./match";
import type { Db, ExportResult, GFam, GIndi, LoadReport, Row } from "./types";

/** One source record with every field the export writes. */
interface Rec {
  id: string;
  tree: string;
  cid: string;
  given: string;
  surname: string;
  sex: "M" | "F" | "U";
  by: number | null;
  bp: string | null;
  dy: number | null;
  dp: string | null;
  bd: string | null;
  dd: string | null;
  npfx: string | null;
  nsfx: string | null;
  nick: string | null;
  /** TYPE of the record's primary NAME ("birth", "married" ...). */
  ntype: string | null;
  alts: { given: string; surname: string; type: string | null }[];
}

interface SourceFam {
  tree: string;
  h: string | null;
  w: string | null;
  my: number | null;
  md: string | null;
  mp: string | null;
  /** Child clusters with their pedigree (null is a birth link). */
  children: { cid: string; pedi: string | null }[];
}

interface ClusterFam {
  husb: string | null;
  wife: string | null;
  children: string[];
  /** Pedigree of a child in this family, when it is not a birth link. */
  pedi: Map<string, string>;
  my: number | null;
  md: string | null;
  mp: string | null;
}

const PEOPLE_CYPHER = `MATCH (p:Person)
RETURN p {.id, .tree, .cid, .given, .surname, .sex, .by, .bp, .dy, .dp, .bd, .dd, .npfx, .nsfx, .nick, .ntype, .alts} AS p
ORDER BY p.tree, p.id`;

/** Source families with their members at cluster level. Parent slots follow HUSB/WIFE, never sex. */
const FAMILIES_CYPHER = `MATCH (f:Family)
OPTIONAL MATCH (h:Person)-[:SPOUSE_IN {role: 'HUSB'}]->(f)
OPTIONAL MATCH (w:Person)-[:SPOUSE_IN {role: 'WIFE'}]->(f)
OPTIONAL MATCH (c:Person)-[ci:CHILD_IN]->(f)
RETURN f.tree AS tree, f.id AS id, f.my AS my, f.md AS md, f.mp AS mp, h.cid AS h, w.cid AS w,
  collect(DISTINCT {cid: c.cid, pedi: ci.pedi}) AS children
ORDER BY tree, id`;

const toRec = (r: Row): Rec => ({
  id: r.id as string,
  tree: r.tree as string,
  cid: r.cid as string,
  given: (r.given as string) ?? "",
  surname: (r.surname as string) ?? "",
  sex: ((r.sex as string) ?? "U") as Rec["sex"],
  by: (r.by as number | null) ?? null,
  bp: (r.bp as string | null) ?? null,
  dy: (r.dy as number | null) ?? null,
  dp: (r.dp as string | null) ?? null,
  bd: (r.bd as string | null) ?? null,
  dd: (r.dd as string | null) ?? null,
  npfx: (r.npfx as string | null) ?? null,
  nsfx: (r.nsfx as string | null) ?? null,
  nick: (r.nick as string | null) ?? null,
  ntype: (r.ntype as string | null) ?? null,
  alts: parseAlts(r.alts),
});

const fullName = (n: { given: string; surname: string }) => `${n.given} ${n.surname}`.trim();
const nameKey = (n: { given: string; surname: string }) => `${n.given.toLowerCase().trim()}|${n.surname.toLowerCase().trim()}`;
const nameWords = (n: { given: string; surname: string }) => fullName(n).toLowerCase().split(/\s+/).filter(Boolean);
const isBirthType = (t: string | null) => t !== null && /^(birth|maiden)$/i.test(t);
/** True when `longer` holds every word of `shorter` and more ("Mary Ann Smith" extends "Mary Smith"). */
const extendsName = (longer: Rec, shorter: Rec) => {
  const l = nameWords(longer);
  const s = nameWords(shorter);
  return l.length > s.length && s.every((w) => l.includes(w));
};

/**
 * The record whose primary NAME becomes the merged primary NAME: tree A's
 * own primary name. Another record's primary name is used instead only when
 * tree A has none, when it is typed birth or maiden and tree A's is not (the
 * reader prefers such a name too), or when it is the same name written more
 * fully ("Mary Ann Smith" for "Mary Smith"). A name that matched only through
 * an alternate NAME (a married name) is never promoted.
 */
function primaryRecord(members: Rec[]): Rec {
  let named = members.find((m) => fullName(m) !== "") ?? members[0];
  if (!isBirthType(named.ntype)) named = members.find((m) => fullName(m) !== "" && isBirthType(m.ntype)) ?? named;
  for (const m of members) if (m !== named && extendsName(m, named) && !(isBirthType(named.ntype) && !isBirthType(m.ntype) && m.ntype !== null)) named = m;
  return named;
}

type Merged = Omit<GIndi, "xref" | "famc" | "fams" | "famcPedi">;

/**
 * Merge the records of one cluster. `members` is ordered tree A first.
 * Names: see primaryRecord for the main NAME, which keeps its TYPE; every
 * other name of every record is kept as an alternate NAME with its TYPE, and
 * a name that repeats one already kept is written once. Dates: the most precise wins (an exact
 * date over a year, a plain year over ABT/BEF/ranges), a tie keeps tree A.
 * Places: a longer place that contains the other wins, otherwise tree A.
 * `conflicts` lists the facts on which the records disagree, for the export warning.
 */
function mergePeople(members: Rec[]): { person: Merged; conflicts: string[] } {
  const named = primaryRecord(members);
  // A fuller spelling can inherit a TYPE from the shorter form of the same name.
  // Word count alone would transfer "married" from Mary Baker to Mary Ann Holt.
  let mainType = named.ntype;
  const ordered = [named, ...members.filter((m) => m !== named)];
  const firstOf = <T>(get: (m: Rec) => T | null): T | null => ordered.map(get).find((v) => v !== null && v !== "") ?? null;

  const alt = new Map<string, { given: string; surname: string; type: string | null }>();
  const mainKey = nameKey(named);
  for (const m of members) {
    const names = [...(m === named ? [] : [{ given: m.given, surname: m.surname, type: m.ntype }]), ...m.alts];
    for (const n of names) {
      const k = nameKey(n);
      if (!fullName(n)) continue;
      if (k === mainKey) {
        mainType ??= n.type;
        continue;
      }
      const old = alt.get(k);
      if (old) {
        if (old.type === null && n.type !== null) alt.set(k, { ...old, type: n.type });
        continue;
      }
      alt.set(k, { given: n.given, surname: n.surname, type: n.type });
    }
  }

  mainType ??= members.find((m) => m.ntype && fullName(m) && extendsName(named, m))?.ntype ?? null;

  const births: FactValue<number>[] = members.map((m) => ({ value: m.by, tree: m.tree, raw: m.bd }));
  const deaths: FactValue<number>[] = members.map((m) => ({ value: m.dy, tree: m.tree, raw: m.dd }));
  const bplaces: FactValue<string>[] = members.map((m) => ({ value: m.bp, tree: m.tree }));
  const dplaces: FactValue<string>[] = members.map((m) => ({ value: m.dp, tree: m.tree }));
  // A DATE with no usable year (a phrase, a B.C. date, another calendar) is
  // still written back as it was, when no record has a date with a year.
  const rawOnly = (list: FactValue<number>[]) => {
    const v = list.find((x) => x.raw);
    return v ? { value: null, tree: v.tree, raw: v.raw } : null;
  };
  const birth = pickDate(births) ?? rawOnly(births);
  const death = pickDate(deaths) ?? rawOnly(deaths);
  const bp = pickPlace(bplaces);
  const dp = pickPlace(dplaces);

  const conflicts: string[] = [];
  const note = (what: string, list: { value: unknown; trees: string[] }[], kept: unknown) => {
    if (list.length > 1) conflicts.push(`${what} ${describeValues(list)}, kept ${kept}`);
  };
  note("birth year", conflictingYears(births, 1), yearLabel(birth));
  note("birth place", distinctValues(bplaces, placeDiffKey), bp?.value);
  note("death year", conflictingYears(deaths, 1), yearLabel(death));
  note("death place", distinctValues(dplaces, placeDiffKey), dp?.value);

  return {
    person: {
      given: named.given,
      surname: named.surname,
      nameType: mainType,
      sex: members.find((m) => m.sex !== "U")?.sex ?? "U",
      birthYear: birth?.value ?? null,
      birthDate: birth?.raw ?? null,
      birthPlace: bp?.value ?? null,
      deathYear: death?.value ?? null,
      deathDate: death?.raw ?? null,
      deathPlace: dp?.value ?? null,
      namePrefix: firstOf((m) => m.npfx),
      nameSuffix: firstOf((m) => m.nsfx),
      nickname: firstOf((m) => m.nick),
      altNames: [...alt.values()],
    },
    conflicts,
  };
}

/** Limit on per-person warning lines; the rest are counted. */
const MAX_LISTED = 100;

export function exportMerged(db: Db, reports: LoadReport[]): ExportResult {
  const people = db.run(PEOPLE_CYPHER).map((r) => toRec(r.p as Row));
  const clusters = new Map<string, Rec[]>();
  for (const p of people) {
    const list = clusters.get(p.cid) ?? [];
    list.push(p);
    clusters.set(p.cid, list);
  }
  const xrefOf = new Map<string, string>();
  [...clusters.keys()].forEach((cid, i) => xrefOf.set(cid, `I${i + 1}`));
  const merged = new Map([...clusters.entries()].map(([cid, members]) => [cid, mergePeople(members)]));
  const nameOf = (cid: string) => {
    const p = merged.get(cid)!.person;
    return label({ given: p.given, surname: p.surname, birthYear: p.birthYear });
  };

  const sources: SourceFam[] = db.run(FAMILIES_CYPHER).map((r) => {
    const h = (r.h as string | null) ?? null;
    let w = (r.w as string | null) ?? null;
    if (w === h) w = null; // both spouses already merged into one cluster
    const kids = new Map<string, string | null>();
    for (const c of (r.children as Row[]) ?? []) {
      const cid = c.cid as string | null;
      if (cid && !kids.has(cid)) kids.set(cid, (c.pedi as string | null) ?? null);
    }
    return {
      tree: r.tree as string,
      h,
      w,
      my: (r.my as number | null) ?? null,
      md: (r.md as string | null) ?? null,
      mp: (r.mp as string | null) ?? null,
      children: [...kids].map(([cid, pedi]) => ({ cid, pedi })),
    };
  });

  // Families keyed by the unordered set of parent clusters; roles from the first source seen.
  const fams = new Map<string, ClusterFam>();
  const famFor = (husb: string | null, wife: string | null, src: SourceFam | null, key?: string): ClusterFam => {
    const k = key ?? [husb, wife].filter((x): x is string => !!x).sort().join("|");
    let f = fams.get(k);
    if (!f) {
      f = { husb, wife, children: [], pedi: new Map(), my: null, md: null, mp: null };
      fams.set(k, f);
    }
    if (src) {
      // Marriage facts: the first family that has them; the raw date goes with its year.
      if (f.my === null && src.my !== null) {
        f.my = src.my;
        f.md = src.md;
      } else if (f.my === null && f.md === null && src.md) {
        f.md = src.md; // a date with no usable year is still written back as it was
      }
      f.mp ??= src.mp;
    }
    return f;
  };
  const addChild = (f: ClusterFam, child: string, pedi: string | null) => {
    if (f.children.includes(child)) return;
    f.children.push(child);
    if (pedi) f.pedi.set(child, pedi);
  };

  // Couples first, so their xrefs come first and every later lookup reuses them.
  for (const s of sources) if (s.h && s.w) famFor(s.h, s.w, s);

  // Each child cluster's source families with parents: birth links and other links (adopted, foster, step).
  const birthOf = new Map<string, SourceFam[]>();
  const otherOf = new Map<string, { s: SourceFam; pedi: string }[]>();
  for (const s of sources) {
    if (!s.h && !s.w) continue; // parentless sibling groups are handled below
    for (const c of s.children) {
      if (c.pedi) otherOf.set(c.cid, [...(otherOf.get(c.cid) ?? []), { s, pedi: c.pedi }]);
      else birthOf.set(c.cid, [...(birthOf.get(c.cid) ?? []), s]);
    }
  }
  /** Children that keep a second set of birth parents, with the trees that named them. */
  const extraParents = new Map<string, Set<string>>();
  for (const [child, list] of birthOf) {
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
    addChild(famFor(husb, wife, primary ?? ordered.find((s) => s.h === husb || s.w === wife) ?? null), child, null);
    // Parents that do not fit the one-father-one-mother slots keep their own family (a second FAMC).
    for (const s of ordered) {
      const extra = [s.h, s.w].filter((p): p is string => !!p && !placed.has(p));
      if (extra.length === 0) continue;
      addChild(famFor(s.h, s.w, s), child, null);
      const trees = extraParents.get(child) ?? new Set<string>();
      for (const t of ordered) trees.add(t.tree);
      extraParents.set(child, trees);
    }
  }
  // Adoptive, foster and step families: their own family, with the pedigree written back.
  for (const [child, list] of otherOf) {
    for (const { s, pedi } of list) addChild(famFor(s.h, s.w, s), child, pedi);
  }
  // Single-spouse families without children (a marriage whose partner is unknown).
  for (const s of sources) if ((s.h || s.w) && !(s.h && s.w) && s.children.length === 0) famFor(s.h, s.w, s);
  // Parentless sibling groups, unless one exported family already holds all of these children.
  for (const s of sources) {
    if (s.h || s.w || s.children.length === 0) continue;
    const kids = s.children.map((c) => c.cid);
    const covered = [...fams.values()].some((f) => kids.every((k) => f.children.includes(k)));
    if (covered) continue;
    const f = famFor(null, null, s, `sib:${[...kids].sort().join("|")}`);
    for (const c of s.children) addChild(f, c.cid, c.pedi);
  }

  const famc = new Map<string, string[]>();
  const famcPedi = new Map<string, Record<string, string>>();
  const famsOf = new Map<string, string[]>();
  const gfams: GFam[] = [];
  [...fams.values()].forEach((f, i) => {
    const xref = `F${i + 1}`;
    for (const c of f.children) {
      famc.set(c, [...(famc.get(c) ?? []), xref]);
      const pedi = f.pedi.get(c);
      if (pedi) famcPedi.set(c, { ...(famcPedi.get(c) ?? {}), [xref]: pedi });
    }
    for (const s of [f.husb, f.wife]) if (s) famsOf.set(s, [...(famsOf.get(s) ?? []), xref]);
    gfams.push({
      xref,
      husb: f.husb ? xrefOf.get(f.husb)! : null,
      wife: f.wife ? xrefOf.get(f.wife)! : null,
      children: f.children.map((c) => xrefOf.get(c)!),
      marriageYear: f.my,
      marriageDate: f.md,
      marriagePlace: f.mp,
    });
  });
  const indis: GIndi[] = [...clusters.keys()].map((cid) => {
    const out: GIndi = {
      xref: xrefOf.get(cid)!,
      ...merged.get(cid)!.person,
      famc: famc.get(cid) ?? [],
      fams: famsOf.get(cid) ?? [],
    };
    const pedi = famcPedi.get(cid);
    if (pedi) out.famcPedi = pedi;
    return out;
  });

  const warnings: string[] = [];
  for (const r of db.run(
    "MATCH (a:Person)-[:MAYBE_SAME {status: 'accepted', needsReview: true}]->(b:Person) RETURN a.cid AS cid",
  )) {
    const names = clusters.get(r.cid as string)!.map((p) => label(p) || p.id);
    warnings.push(`Review after undo — ${names.join(" = ")}. No independently confirmed relative still supports this merge.`);
  }
  for (const rep of reports) {
    for (const [tag, n] of Object.entries(rep.unsupported)) {
      warnings.push(`Dropped ${n} unsupported ${tag} line${n === 1 ? "" : "s"} from tree ${rep.tree} (${rep.fileName})`);
    }
  }
  const list = (cids: string[]) => cids.slice(0, 5).map(nameOf).join(", ") + (cids.length > 5 ? ", ..." : "");
  const keeps = (n: number) => `${n} ${n === 1 ? "person keeps" : "people keep"} a second family as a child (extra FAMC)`;
  const oneTree = new Map<string, string[]>();
  const bothTrees: string[] = [];
  for (const [cid, trees] of extraParents) {
    if (trees.size === 1) {
      const t = [...trees][0];
      oneTree.set(t, [...(oneTree.get(t) ?? []), cid]);
    } else bothTrees.push(cid);
  }
  if (bothTrees.length > 0) {
    warnings.push(`${keeps(bothTrees.length)}, because the two trees name parents that are not merged: ${list(bothTrees)}`);
  }
  for (const [t, cids] of oneTree) {
    warnings.push(`${keeps(cids.length)}, because tree ${t} itself names more than one set of birth parents: ${list(cids)}`);
  }
  const conflicted = [...merged.entries()].filter(([, m]) => m.conflicts.length > 0);
  if (conflicted.length > 0) {
    warnings.push(
      `${conflicted.length} merged ${conflicted.length === 1 ? "person has" : "people have"} conflicting facts. ` +
        "The more precise value was kept (an exact date over a qualified one, a longer place that contains the shorter one, otherwise tree A):",
    );
    for (const [cid, m] of conflicted.slice(0, MAX_LISTED)) warnings.push(`${nameOf(cid)}: ${m.conflicts.join("; ")}`);
    if (conflicted.length > MAX_LISTED) warnings.push(`... and ${conflicted.length - MAX_LISTED} more people with conflicting facts`);
  }
  return { text: writeGedcom({ indis, fams: gfams }), warnings };
}
