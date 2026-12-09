// Edge cases from the confirmed edge-case report, one block per finding.
// All data is synthetic.
import { beforeEach, describe, expect, it } from "vitest";
import { assertReadOnly, createEngine, type EvalWithUnknown } from "../src/core/engine";
import { parseGedcom, writeGedcom } from "../src/core/gedcom";
import { SCORE } from "../src/core/score";
import { loadDoc } from "../src/core/load";
import { splitIds } from "../src/core/match";
import { createNodeDb } from "../src/core/node-relate";
import type { Db, GedcomDoc, GIndi, KinMergeEngine, Params, Row } from "../src/core/types";

type P = { x: string; g: string; s: string; sex?: string; by?: number; dy?: number; bp?: string; extra?: string[] };
type F = { x: string; h?: string; w?: string; c?: string[]; my?: number };

/** A small GEDCOM file; FAMC/FAMS on the INDI side match the FAM records. */
function ged(ps: P[], fs: F[]): string {
  const L = ["0 HEAD", "1 GEDC", "2 VERS 5.5.1", "1 CHAR UTF-8"];
  for (const p of ps) {
    L.push(`0 @${p.x}@ INDI`, `1 NAME ${p.g} /${p.s}/`, ...(p.extra ?? []), `1 SEX ${p.sex ?? "M"}`);
    if (p.by || p.bp) {
      L.push("1 BIRT");
      if (p.by) L.push(`2 DATE ${p.by}`);
      if (p.bp) L.push(`2 PLAC ${p.bp}`);
    }
    if (p.dy) L.push("1 DEAT", `2 DATE ${p.dy}`);
    for (const f of fs) {
      if (f.h === p.x || f.w === p.x) L.push(`1 FAMS @${f.x}@`);
      if (f.c?.includes(p.x)) L.push(`1 FAMC @${f.x}@`);
    }
  }
  for (const f of fs) {
    L.push(`0 @${f.x}@ FAM`);
    if (f.h) L.push(`1 HUSB @${f.h}@`);
    if (f.w) L.push(`1 WIFE @${f.w}@`);
    for (const c of f.c ?? []) L.push(`1 CHIL @${c}@`);
    if (f.my) L.push("1 MARR", `2 DATE ${f.my}`);
  }
  L.push("0 TRLR");
  return L.join("\n") + "\n";
}

const EMPTY = ged([{ x: "Z1", g: "Nobody", s: "Else", by: 1700 }], []);

let db: Db;
let engine: KinMergeEngine;
beforeEach(() => {
  db = createNodeDb();
  engine = createEngine(db);
});

const load = (a: string, b: string) => {
  engine.loadTree("A", "a.ged", a);
  engine.loadTree("B", "b.ged", b);
};
const status = (id: string) => engine.candidates().find((c) => c.id === id)?.status;

/** Check an exported file: every FAMC/FAMS is mirrored by its FAM, and no xref dangles. */
function audit(text: string) {
  const doc = parseGedcom(text);
  const famById = new Map(doc.fams.map((f) => [f.xref, f]));
  const indiIds = new Set(doc.indis.map((i) => i.xref));
  const problems: string[] = [];
  for (const i of doc.indis) {
    for (const f of i.famc) if (!famById.get(f)?.children.includes(i.xref)) problems.push(`${i.xref} FAMC ${f}`);
    for (const f of i.fams) if (famById.get(f)?.husb !== i.xref && famById.get(f)?.wife !== i.xref) problems.push(`${i.xref} FAMS ${f}`);
  }
  for (const f of doc.fams) {
    for (const p of [f.husb, f.wife, ...f.children]) if (p && !indiIds.has(p)) problems.push(`${f.xref} -> ${p}`);
    for (const c of f.children) if (!doc.indis.find((i) => i.xref === c)?.famc.includes(f.xref)) problems.push(`${f.xref} CHIL ${c}`);
  }
  return { doc, problems, warnings: doc.warnings };
}

// ------------------------------------------------------- engine-state-pipe-in-xref-hang --

/** A parsed document built by hand, so xrefs the parser would clean up reach the engine. */
function doc(indis: Partial<GIndi>[]): GedcomDoc {
  return {
    indis: indis.map((i) => ({
      xref: i.xref!,
      given: i.given ?? "",
      surname: i.surname ?? "",
      sex: i.sex ?? "F",
      birthYear: i.birthYear ?? null,
      birthPlace: null,
      deathYear: null,
      deathPlace: null,
      famc: [],
      fams: [],
    })),
    fams: [],
    unsupported: {},
    warnings: [],
  };
}

describe("a '|' inside an xref (engine-state-pipe-in-xref-hang)", () => {
  it("splits candidate ids at the boundary before the B id", () => {
    expect(splitIds("A:P|7|B:Q|9")).toEqual([{ a: "A:P|7", b: "B:Q|9" }]);
    expect(splitIds("A:X|B:Y|B:Z")).toEqual([
      { a: "A:X", b: "B:Y|B:Z" },
      { a: "A:X|B:Y", b: "B:Z" },
    ]);
  });

  it("accepts, rejects and details a candidate whose xrefs contain '|'", () => {
    loadDoc(db, "A", doc([{ xref: "P|7", given: "Ottoline", surname: "Brisk", birthYear: 1840 }, { xref: "X|B:Y", given: "Mabel", surname: "Brisk", birthYear: 1850 }]));
    loadDoc(db, "B", doc([{ xref: "Q|9", given: "Ottoline", surname: "Brisk", birthYear: 1840 }, { xref: "Z", given: "Mabel", surname: "Brisk", birthYear: 1850 }]));
    engine.seedCandidates();
    expect(engine.candidate("A:P|7|B:Q|9").a.id).toBe("A:P|7");
    expect(engine.candidate("A:X|B:Y|B:Z").b.id).toBe("B:Z"); // ambiguous text, resolved against the graph
    engine.reject("A:X|B:Y|B:Z");
    expect(status("A:X|B:Y|B:Z")).toBe("rejected");
    expect(engine.accept("A:P|7|B:Q|9").ok).toBe(true);
    expect(status("A:P|7|B:Q|9")).toBe("accepted");
  });

  it("autoMerge('graph') always ends, also when the best candidate is refused", () => {
    loadDoc(db, "A", doc([{ xref: "P|7", given: "Ottoline", surname: "Brisk", birthYear: 1840 }]));
    loadDoc(db, "B", doc([{ xref: "Q9", given: "Ottoline", surname: "Brisk", birthYear: 1840 }, { xref: "Q8", given: "Ottoline", surname: "Brisk", birthYear: 1840 }]));
    engine.seedCandidates();
    // Force a refusal: B:Q8 already merged with B:Q9 is impossible, so merge Q9 with P|7 through the
    // graph by hand and leave P|7|B:Q8 open; autoMerge must reject it instead of looping.
    db.run("MATCH ()-[m:MAYBE_SAME]->(:Person {id: 'B:Q9'}) SET m.score = 0.99");
    expect(engine.autoMerge("graph", 0.1)).toEqual({ accepted: 1 });
    expect(engine.candidates({ status: "open" })).toEqual([]);
  });
});

// -------------------------------- engine-state-export-drops-families, gedcom-family-links-dropped, scale-ui-export-silent-loss --

describe("export keeps every family (export-drops-families, family-links-dropped, export-silent-loss)", () => {
  const A = ged(
    [
      { x: "S1", g: "Wystan", s: "Pellow", by: 1850 },
      { x: "S2", g: "Odile", s: "Pellow", sex: "F", by: 1852 },
      { x: "W1", g: "Tamsin", s: "Grue", sex: "F", by: 1830 },
      { x: "H1", g: "Edric", s: "Vane", by: 1820 },
      { x: "H2", g: "Bram", s: "Quarrie", by: 1815 },
      { x: "W2", g: "Cora", s: "Quarrie", sex: "F", by: 1818 },
      { x: "K1", g: "Ned", s: "Quarrie", by: 1845 },
    ],
    [
      { x: "F1", c: ["S1", "S2"] }, // siblings, parents unknown
      { x: "F2", w: "W1", my: 1855 }, // widow's marriage, husband unknown, no children
      { x: "F3", h: "H1" }, // single-spouse family
      { x: "F4", h: "H2", w: "W2", c: ["K1"], my: 1840 },
    ],
  );

  it("round-trips sibling-only, single-spouse and couple families with no dangling links", () => {
    load(A, EMPTY);
    const ex = engine.exportGedcom();
    const { doc: back, problems } = audit(ex.text);
    expect(problems).toEqual([]);
    expect(back.indis.length).toBe(8);
    expect(back.fams.length).toBe(4);
    const byName = (g: string) => back.indis.find((i) => i.given === g)!;
    // The siblings share one parentless family.
    expect(byName("Wystan").famc).toEqual(byName("Odile").famc);
    expect(byName("Wystan").famc.length).toBe(1);
    // The widow keeps her marriage year; the lone husband keeps his family.
    const widowFam = back.fams.find((f) => f.xref === byName("Tamsin").fams[0])!;
    expect(widowFam.marriageYear).toBe(1855);
    expect(widowFam.husb).toBeNull();
    expect(byName("Edric").fams.length).toBe(1);
    expect(back.fams.find((f) => f.xref === byName("Ned").famc[0])!.marriageYear).toBe(1840);
  });

  it("a re-import keeps the INDI and FAM counts and the links", () => {
    load(A, EMPTY);
    const first = engine.exportGedcom().text;
    const again = createEngine(createNodeDb());
    again.loadTree("A", "first.ged", first);
    const second = audit(again.exportGedcom().text);
    const one = audit(first);
    expect(second.problems).toEqual([]);
    expect(second.doc.indis.length).toBe(one.doc.indis.length);
    expect(second.doc.fams.length).toBe(one.doc.fams.length);
    const links = (d: GedcomDoc) => d.indis.map((i) => `${i.given}:${i.famc.length}/${i.fams.length}`).sort();
    expect(links(second.doc)).toEqual(links(one.doc));
  });

  it("does not add a parentless family when a merged family already holds the siblings", () => {
    const B = ged(
      [
        { x: "P", g: "Jory", s: "Pellow", by: 1820 },
        { x: "S1", g: "Wystan", s: "Pellow", by: 1850 },
        { x: "S2", g: "Odile", s: "Pellow", sex: "F", by: 1852 },
      ],
      [{ x: "F9", h: "P", c: ["S1", "S2"] }],
    );
    load(A, B);
    engine.seedCandidates();
    expect(engine.accept("A:S1|B:S1").ok).toBe(true);
    expect(engine.accept("A:S2|B:S2").ok).toBe(true);
    const { doc: back, problems } = audit(engine.exportGedcom().text);
    expect(problems).toEqual([]);
    expect(back.indis.find((i) => i.given === "Wystan")!.famc.length).toBe(1);
  });

  it("keeps alternate names, prefix, suffix, nickname, raw dates and PEDI", () => {
    const text = `0 HEAD
0 @I1@ INDI
1 NAME Lt. Josiah "Jos" /Harrowgate/ Jr.
2 NPFX Lt.
2 GIVN Josiah
2 NICK Jos
2 SURN Harrowgate
2 NSFX Jr.
1 NAME Joss /Harrogate/
2 TYPE aka
1 SEX M
1 BIRT
2 DATE BEF 12 MAR 1850
1 FAMC @F1@
2 PEDI adopted
0 @I2@ INDI
1 NAME Silas /Bray/
1 SEX M
1 FAMS @F1@
0 @F1@ FAM
1 HUSB @I2@
1 CHIL @I1@
1 MARR
2 DATE ABT 1840
2 PLAC Eastwick
0 TRLR
`;
    load(text, EMPTY);
    const out = engine.exportGedcom().text;
    expect(out).toContain("2 NPFX Lt.");
    expect(out).toContain("2 NSFX Jr.");
    expect(out).toContain("2 NICK Jos");
    expect(out).toMatch(/1 NAME Joss \/Harrogate\//);
    expect(out).toContain("2 DATE BEF 12 MAR 1850");
    expect(out).toContain("2 PEDI adopted");
    expect(out).toContain("2 DATE ABT 1840");
    expect(out).toContain("2 PLAC Eastwick");
    expect(audit(out).problems).toEqual([]);
  });
});

// ------------------------------------------------------- critic-merge-conflicting-facts-dropped --

describe("conflicting facts on merge (critic-merge-conflicting-facts-dropped)", () => {
  const A = ged([{ x: "I1", g: "Johanna", s: "Brisk", sex: "F", by: 1820, bp: "Dunmore", dy: 1880, extra: [] }], []);
  const B = `0 HEAD
0 @I1@ INDI
1 NAME Johanna /Brisk/
1 SEX F
1 BIRT
2 DATE 12 MAR 1822
2 PLAC Saint Ulric Parish, Dunmore, Kelvar County, Aldmark
1 DEAT
2 DATE 1883
2 PLAC Port Hessel, Aldmark
0 TRLR
`;

  it("keeps the more precise value, warns with both values and flags the person", () => {
    load(A, B);
    engine.seedCandidates();
    const res = engine.accept("A:I1|B:I1");
    expect(res.ok).toBe(true);
    expect(res.flags.map((f) => f.kind)).toEqual(["conflicting-facts"]);
    expect(res.flags[0].message).toMatch(/birth year 1820 \(tree A\) \/ 1822 \(tree B\)/);
    const ex = engine.exportGedcom();
    const out = ex.text;
    expect(out).toContain("2 DATE 12 MAR 1822"); // exact date over a bare year
    expect(out).toContain("2 PLAC Saint Ulric Parish, Dunmore, Kelvar County, Aldmark"); // contains "Dunmore"
    expect(out).toContain("2 DATE 1880"); // tie: tree A
    const warning = ex.warnings.join("\n");
    expect(warning).toMatch(/1 merged person has conflicting facts/);
    expect(warning).toMatch(/birth year 1820 \(tree A\) \/ 1822 \(tree B\), kept 1822/);
    expect(warning).toMatch(/death year 1880 \(tree A\) \/ 1883 \(tree B\), kept 1880/);
    expect(out).toContain("2 PLAC Port Hessel, Aldmark"); // only tree B has a death place
  });
});

// ------------------------------------------------------- engine-state-no-undo-after-accept --

describe("undo after accept (engine-state-no-undo-after-accept)", () => {
  const A = ged(
    [
      { x: "S", g: "Silas", s: "Penrose", by: 1851 },
      { x: "F", g: "Jago", s: "Penrose", by: 1820 },
    ],
    [{ x: "F1", h: "F", c: ["S"] }],
  );
  const B = ged(
    [
      { x: "S1", g: "Silas", s: "Penrose", by: 1850 },
      { x: "S2", g: "Silas", s: "Penrose", by: 1851 },
      { x: "F", g: "Jago", s: "Penrose", by: 1820 },
    ],
    [{ x: "F1", h: "F", c: ["S2"] }],
  );

  beforeEach(() => {
    load(A, B);
    engine.seedCandidates();
  });

  it("reject() on an accepted candidate tells the caller to use undo", () => {
    expect(engine.accept("A:S|B:S1").ok).toBe(true);
    expect(() => engine.reject("A:S|B:S1")).toThrow(/use undo/);
    expect(status("A:S|B:S1")).toBe("accepted");
  });

  it("splits the cluster, reopens the auto-rejected pair and lets the true pair merge", () => {
    expect(engine.accept("A:S|B:S1").ok).toBe(true);
    expect(status("A:S|B:S2")).toBe("rejected");
    expect(engine.accept("A:S|B:S2").ok).toBe(false);
    expect(engine.undo("A:S|B:S1")).toEqual({ ok: true });
    expect(status("A:S|B:S1")).toBe("rejected");
    expect(status("A:S|B:S2")).toBe("open");
    expect(db.run("MATCH ()-[s:SAME_AS]->() RETURN count(s) AS n")[0].n).toBe(0);
    expect(db.run("MATCH (p:Person) WHERE p.cid <> p.id RETURN count(p) AS n")[0].n).toBe(0);
    expect(engine.accept("A:S|B:S2").ok).toBe(true);
    expect(engine.stats().clusters).toBe(4);
  });

  it("undo(id, true) reopens the pair, drops open graph candidates it created, and recomputes flags", () => {
    const res = engine.accept("A:F|B:F");
    expect(res.ok).toBe(true);
    const graphIds = engine.candidates({ status: "open" }).filter((c) => c.anchor === "A:F|B:F").map((c) => c.id);
    expect(engine.flags()).toEqual([]);
    expect(engine.undo("A:F|B:F", true)).toEqual({ ok: true });
    expect(status("A:F|B:F")).toBe("open");
    for (const id of graphIds) {
      const c = engine.candidates().find((x) => x.id === id);
      expect(c === undefined || c.source === "name").toBe(true);
    }
    expect(engine.stats().flags).toBe(engine.flags().length);
  });

  it("re-rejects a reopened pair that another merge still blocks", () => {
    expect(engine.accept("A:S|B:S1").ok).toBe(true);
    // Force a second accepted merge that also holds B:S1's competitor slot: A:F with B:S2 is silly but allowed.
    db.run(
      `MATCH (a:Person {id: 'A:F'}), (b:Person {id: 'B:S2'})
       CREATE (a)-[:MAYBE_SAME {score: 0.9, attr: 0.9, ctx: 0, reasons: [], source: 'name', status: 'open', anchor: null, anchorLabel: null}]->(b)`,
    );
    expect(engine.accept("A:F|B:S2").ok).toBe(true);
    expect(engine.undo("A:S|B:S1").ok).toBe(true);
    // A:S|B:S2 was rejected by the first merge, but B:S2 is now merged with A:F.
    expect(status("A:S|B:S2")).toBe("rejected");
    expect(engine.undo("A:S|B:S2").ok).toBe(false); // not accepted: nothing to undo
  });
});

// ------------------------------------------------------- engine-state-refused-stay-open --

describe("refused candidates leave the queue (engine-state-refused-stay-open)", () => {
  it("rejects open pairs that would make someone their own ancestor, with the reason", () => {
    const line = (t: string) =>
      ged(
        [1, 2, 3, 4].map((i) => ({ x: `I${i}`, g: "Lemuel", s: "Harrowgate" })),
        [
          { x: "F1", h: "I1", c: ["I2"] },
          { x: "F2", h: "I2", c: ["I3"] },
          { x: "F3", h: "I3", c: ["I4"] },
        ],
      ) + t;
    load(line(""), line(""));
    engine.seedCandidates();
    expect(engine.accept("A:I2|B:I1").ok).toBe(true);
    const open = engine.candidates({ status: "open" }).map((c) => c.id);
    expect(open).not.toContain("A:I1|B:I2");
    expect(open).not.toContain("A:I1|B:I3");
    const reasons = db.run(
      "MATCH (:Person {id: 'A:I1'})-[m:MAYBE_SAME]->(:Person {id: 'B:I2'}) RETURN m.status AS s, m.autoReason AS r, m.auto AS by",
    )[0];
    expect(reasons).toEqual({ s: "rejected", r: "A:I1 is already an ancestor of B:I2", by: "A:I2|B:I1" });
    // Every remaining open candidate can still be accepted.
    for (const id of open) {
      const c = engine.candidate(id);
      expect(c.status).toBe("open");
    }
  });
});

// ------------------------------------------------------- critic-impossible-lifespan-merge-unflagged --

describe("impossible lifespan after a merge (critic-impossible-lifespan-merge-unflagged)", () => {
  it("flags death before birth and a lifespan over 110 years, and refuses nothing", () => {
    const A = ged(
      [
        { x: "I1", g: "Ezekiel", s: "Varnholt", by: 1820 },
        { x: "I2", g: "Obadiah", s: "Pellingham", by: 1700 },
      ],
      [],
    );
    const B = ged(
      [
        { x: "I1", g: "Ezekiel", s: "Varnholt", dy: 1790 },
        { x: "I2", g: "Obadiah", s: "Pellingham", dy: 1890 },
      ],
      [],
    );
    load(A, B);
    engine.seedCandidates();
    const r1 = engine.accept("A:I1|B:I1");
    const r2 = engine.accept("A:I2|B:I2");
    expect(r1.ok && r2.ok).toBe(true);
    expect(r1.flags.map((f) => f.message)).toEqual(["Ezekiel Varnholt: the merged record dies in 1790, before the birth in 1820"]);
    expect(r2.flags.map((f) => f.message)).toEqual(["Obadiah Pellingham: the merged record lives 190 years (1700-1890)"]);
    expect(engine.flags().map((f) => f.kind)).toEqual(["impossible-lifespan", "impossible-lifespan"]);
  });

  it("does not flag one unmerged record", () => {
    load(ged([{ x: "I1", g: "Ezekiel", s: "Varnholt", by: 1820, dy: 1790 }], []), EMPTY);
    expect(engine.flags()).toEqual([]);
  });
});

// ------------------------------------------------------- genealogy-unknown-sex-parent-no-flag, gedcom-pedi-adopted-misflag --

describe("parent roles come from HUSB/WIFE and birth links (unknown-sex-parent, pedi-adopted)", () => {
  it("flags two fathers when the HUSB has SEX U", () => {
    const A = ged(
      [
        { x: "F", g: "Amos", s: "Rudd", by: 1820, dy: 1850 },
        { x: "C", g: "Tabitha", s: "Rudd", sex: "F", by: 1858 },
      ],
      [{ x: "X", h: "F", c: ["C"] }],
    );
    const B = ged(
      [
        { x: "F", g: "Jethro", s: "Rudd", sex: "U", by: 1830 },
        { x: "C", g: "Tabitha", s: "Rudd", sex: "F", by: 1858 },
      ],
      [{ x: "X", h: "F", c: ["C"] }],
    );
    load(A, B);
    engine.seedCandidates();
    const r = engine.accept("A:C|B:C");
    engine.reject("A:F|B:F");
    const all = engine.flags().map((f) => f.message);
    expect(r.flags.map((f) => f.kind).concat(all.length ? [] : [])).toBeDefined();
    expect(all).toContain("Tabitha Rudd (1858) has 2 different fathers: Amos Rudd (1820), Jethro Rudd (1830)");
  });

  it("an adoptive family is not a second father, and the export keeps PEDI and blames no second tree", () => {
    const text = `0 HEAD
0 @I1@ INDI
1 NAME Silas /Bray/
1 SEX M
1 FAMS @F1@
0 @I2@ INDI
1 NAME Hugo /Penrith/
1 SEX M
1 FAMS @F2@
0 @I3@ INDI
1 NAME Kit /Bray/
1 SEX M
1 FAMC @F1@
2 PEDI birth
1 FAMC @F2@
2 PEDI adopted
0 @F1@ FAM
1 HUSB @I1@
1 CHIL @I3@
0 @F2@ FAM
1 HUSB @I2@
1 CHIL @I3@
0 TRLR
`;
    load(text, EMPTY);
    expect(engine.flags()).toEqual([]);
    const ex = engine.exportGedcom();
    expect(ex.text).toContain("2 PEDI adopted");
    expect(ex.warnings.join(" ")).not.toMatch(/two trees/);
  });

  it("two birth fathers inside one tree are worded as that tree's own data", () => {
    const A = ged(
      [
        { x: "F1", g: "Silas", s: "Bray" },
        { x: "F2", g: "Hugo", s: "Penrith" },
        { x: "K", g: "Kit", s: "Bray" },
      ],
      [
        { x: "X1", h: "F1", c: ["K"] },
        { x: "X2", h: "F2", c: ["K"] },
      ],
    );
    load(A, EMPTY);
    expect(engine.flags().map((f) => f.kind)).toEqual(["two-fathers"]);
    const w = engine.exportGedcom().warnings.join(" ");
    expect(w).toMatch(/because tree A itself names more than one set of birth parents: Kit Bray/);
    expect(w).not.toMatch(/two trees/);
  });
});

// ------------------------------------------------------- critic-sex-typo-blocks-spouse-merge --

describe("a wife typed as SEX M is still paired through her family role (critic-sex-typo-blocks-spouse-merge)", () => {
  const fam = (wifeSex: string) => `0 HEAD
0 @I1@ INDI
1 NAME Cedric /Thistlewood/
1 SEX M
1 BIRT
2 DATE 1848
2 PLAC Harrowgate Mills
0 @I2@ INDI
1 NAME Marion /Pell/
1 SEX ${wifeSex}
1 BIRT
2 DATE 1850
2 PLAC Harrowgate Mills
1 DEAT
2 DATE 1921
0 @I3@ INDI
1 NAME Agnes /Thistlewood/
1 SEX F
1 BIRT
2 DATE 1875
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 CHIL @I3@
0 TRLR
`;

  it("suggests the wife after the husband is confirmed, with the sex difference as a reason, and no two-fathers flag", () => {
    load(fam("F"), fam("M"));
    engine.seedCandidates();
    const res = engine.accept("A:I1|B:I1");
    const wife = res.newCandidates.find((c) => c.id === "A:I2|B:I2");
    expect(wife?.source).toBe("graph");
    expect(wife?.score.reasons.join(" ")).toMatch(/sex/);
    engine.accept("A:I3|B:I3");
    expect(engine.flags().filter((f) => f.kind === "two-fathers")).toEqual([]);
    expect(engine.accept("A:I2|B:I2").ok).toBe(true);
    const { doc: back, problems } = audit(engine.exportGedcom().text);
    expect(problems).toEqual([]);
    expect(back.indis.filter((i) => i.given === "Marion").length).toBe(1);
  });
});

// ------------------------------------------------------- genealogy-silent-drop-names-suffix-pedi (engine side) --

describe("alternate names take part in seeding (genealogy-silent-drop-names-suffix-pedi)", () => {
  it("seeds a married-name record against the other tree's alternate NAME", () => {
    const A = ged([{ x: "H", g: "Hester", s: "Bramwell", sex: "F", by: 1830, extra: ["1 NAME Hester /Tilley/", "2 TYPE married"] }], []);
    const B = ged([{ x: "H", g: "Hester", s: "Tilley", sex: "F", by: 1830 }], []);
    load(A, B);
    expect(engine.seedCandidates()).toBe(1);
    const c = engine.candidates()[0];
    expect(c.id).toBe("A:H|B:H");
    expect(c.a.altNames).toEqual(["Hester Tilley"]);
  });

  it("the merged person keeps both surnames on export", () => {
    const A = ged([{ x: "H", g: "Hester", s: "Tilley", sex: "F", by: 1830 }], []);
    const B = ged([{ x: "H", g: "Hester", s: "Grout", sex: "F", by: 1830 }], []);
    load(A, B);
    db.run(
      `MATCH (a:Person {id: 'A:H'}), (b:Person {id: 'B:H'})
       CREATE (a)-[:MAYBE_SAME {score: 0.9, attr: 0.9, ctx: 0, reasons: [], source: 'name', status: 'open', anchor: null, anchorLabel: null}]->(b)`,
    );
    expect(engine.accept("A:H|B:H").ok).toBe(true);
    const out = engine.exportGedcom().text;
    expect(out).toMatch(/1 NAME Hester \/Tilley\//);
    expect(out).toMatch(/1 NAME Hester \/Grout\//);
  });
});

// ---------------------------------------- variant-aware blocking (integration of names.ts keys) --

describe("seeding uses variant-aware name keys (genealogy-initials-middle-names-missed)", () => {
  it("pairs spelling variants and particle surnames that plain Soundex keeps apart", () => {
    const A = ged(
      [
        { x: "K1", g: "Moshe", s: "Kohen", by: 1850 },
        { x: "K2", g: "Katharina", s: "Weber", sex: "F", by: 1851 },
        { x: "K3", g: "Pieter", s: "van der Berg", by: 1852 },
        { x: "K4", g: "Yusuf", s: "Al-Rashid", by: 1853 },
      ],
      [],
    );
    const B = ged(
      [
        { x: "K1", g: "Moshe", s: "Cohen", by: 1850 },
        { x: "K2", g: "Catharina", s: "Weber", sex: "F", by: 1851 },
        { x: "K3", g: "Pieter", s: "Berg", by: 1852 },
        { x: "K4", g: "Yusuf", s: "Rashid", by: 1853 },
      ],
      [],
    );
    load(A, B);
    expect(engine.seedCandidates()).toBe(4);
    expect(engine.candidates().map((c) => c.id).sort()).toEqual(["A:K1|B:K1", "A:K2|B:K2", "A:K3|B:K3", "A:K4|B:K4"]);
  });

  it("does not seed placeholder given names on the surname alone", () => {
    const A = ged([{ x: "L1", g: "Living", s: "Marsh", sex: "F" }, { x: "L2", g: "Private", s: "Marsh" }], []);
    const B = ged([{ x: "L1", g: "Living", s: "Marsh", sex: "F" }, { x: "L2", g: "Private", s: "Marsh" }], []);
    load(A, B);
    expect(engine.seedCandidates()).toBe(0);
  });
});

// ------------------------------------------------------- engine-state-query-guard-comment-order --

describe("query() write guard (engine-state-query-guard-comment-order)", () => {
  it.each([
    "WITH '//' AS s CREATE (n:Evil {k:1}) RETURN 1 AS r",
    "WITH '/*' AS s CREATE (n:Evil {k:2}) WITH '*/' AS t RETURN 1 AS r",
    "MATCH (p:Person) WITH p, '//' AS s SET p.given = 'HACKED' RETURN p.given AS g",
    "MATCH (p:Person) WITH p, '//' AS s DETACH DELETE p RETURN 1 AS r",
    "RETURN '\\'' AS s, 1 AS r // ' \nCREATE (n:Evil {k:6})",
    "RETURN 1 AS r; MATCH (n) RETURN n",
    "CALL db.labels()",
    "MATCH (n) FOREACH (x IN [1] | SET n.k = x)",
    "LOAD CSV FROM 'x' AS row RETURN row",
    "create (n) return n",
  ])("refuses %s", (q) => {
    expect(() => assertReadOnly(q)).toThrow(/Read-only queries only/);
  });

  it.each([
    "MATCH (p) RETURN p.start AS x",
    "MATCH (p:Person) RETURN p.id AS use",
    "MATCH (p:Person) RETURN p.set AS s, p.id AS create",
    "MATCH (p:Person) WHERE p.given = 'CREATE // DELETE' RETURN p",
    "MATCH (p:Person) RETURN p // SET in a comment\n",
    "RETURN 1 AS r;",
  ])("allows %s", (q) => {
    expect(() => assertReadOnly(q)).not.toThrow();
  });

  it("refused writes never reach the graph", () => {
    load(ged([{ x: "I1", g: "Odo", s: "Fenn" }], []), EMPTY);
    expect(() => engine.query("WITH '//' AS s CREATE (n:Evil {k:1}) RETURN 1 AS r")).toThrow();
    expect(engine.query("MATCH (n:Evil) RETURN count(n) AS n")).toEqual([{ n: 0 }]);
  });
});

// ------------------------------------------------------- engine-state-reload-wipes-decisions --

describe("reloading a tree (engine-state-reload-wipes-decisions)", () => {
  it("says in the load report how many decisions were cleared, for both trees", () => {
    const A = ged([{ x: "I1", g: "Ada", s: "Quill", sex: "F", by: 1800 }, { x: "I2", g: "Bea", s: "Quill", sex: "F", by: 1802 }], []);
    load(A, A);
    engine.seedCandidates();
    expect(engine.accept("A:I1|B:I1").ok).toBe(true);
    engine.reject("A:I2|B:I2");
    const r = engine.loadTree("A", "a2.ged", A);
    expect(r.warnings[0]).toBe(
      "Tree A was already loaded and has been replaced. All earlier decisions were cleared for both trees (1 merge and 1 rejection); find candidates again to continue.",
    );
    const s = engine.stats();
    expect(s.candidates).toEqual({ open: 0, accepted: 0, rejected: 0, viaGraph: 0 });
    expect(s.clusters).toBe(4);
  });
});

// ------------------------------------------------------- engine-state-evaluate-unknown-xrefs --

describe("evaluate() with unknown xrefs (engine-state-evaluate-unknown-xrefs)", () => {
  it("lists truth pairs that name no loaded record instead of counting them as misses", () => {
    const P = ged([{ x: "P7", g: "Ottoline", s: "Brisk", sex: "F", by: 1840 }], []);
    load(P, P);
    engine.seedCandidates();
    engine.accept("A:P7|B:P7");
    const r = engine.evaluate([
      { a: "NOPE1", b: "NOPE2" },
      { a: "P7", b: "P7" },
    ]) as EvalWithUnknown;
    expect(r).toMatchObject({ precision: 1, recall: 1, truePositives: 1, falsePositives: 0, falseNegatives: 0 });
    expect(r.unknownPairs).toEqual([{ a: "NOPE1", b: "NOPE2" }]);
  });
  it("matches truth xrefs written with characters the parser rewrote ('P|7' was loaded as 'P_7')", () => {
    const A = "0 HEAD\n0 @P|7@ INDI\n1 NAME Ottoline /Brisk/\n1 SEX F\n1 BIRT\n2 DATE 1840\n0 TRLR\n";
    load(A, A);
    engine.seedCandidates();
    expect(engine.accept("A:P_7|B:P_7").ok).toBe(true);
    const r = engine.evaluate([{ a: "P|7", b: "P|7" }]) as EvalWithUnknown;
    expect(r).toMatchObject({ precision: 1, recall: 1, truePositives: 1, falsePositives: 0, falseNegatives: 0 });
    expect(r.unknownPairs).toBeUndefined();
  });
});

// ------------------------------------------------------- scale-ui-large-family-accept-impossible, scale-ui-seed-30k-fails --

/** One family with `n` children named apart, in GEDCOM text. */
function bigFamily(n: number, sameGiven = false): string {
  const L = "BCDFGJKLMNPRSTVZ";
  const nm = (i: number) => {
    let s = "A";
    let k = i;
    for (let j = 0; j < 4; j++) {
      s += L[k % 16] + "a";
      k = Math.floor(k / 16);
    }
    return s;
  };
  const indi = (x: string, name: string, sex: string, by: number) => `0 @${x}@ INDI\n1 NAME ${name}\n1 SEX ${sex}\n1 BIRT\n2 DATE ${by}\n`;
  let t = "0 HEAD\n" + indi("I0", "Rufus /Tamsett/", "M", 1700) + indi("W0", "Una /Tamsett/", "F", 1700);
  let f = "0 @F1@ FAM\n1 HUSB @I0@\n1 WIFE @W0@\n";
  for (let i = 1; i <= n; i++) {
    t += indi(`I${i}`, `${sameGiven ? "Kid" : nm(i)} /Tamsett/`, i % 2 ? "M" : "F", 1720 + (i % 200));
    f += `1 CHIL @I${i}@\n`;
  }
  return t + f + "0 TRLR\n";
}

describe("large families and large name blocks (scale-ui-large-family-accept-impossible, scale-ui-seed-30k-fails)", () => {
  it("accepting the parent of 1500 children propagates in bounded size", () => {
    const text = bigFamily(1500);
    load(text, text);
    const res = engine.accept(
      (db.run(
        `MATCH (a:Person {id: 'A:I0'}), (b:Person {id: 'B:I0'})
         CREATE (a)-[:MAYBE_SAME {score: 0.9, attr: 0.9, ctx: 0, reasons: [], source: 'name', status: 'open', anchor: null, anchorLabel: null}]->(b)
         RETURN 'A:I0|B:I0' AS id`,
      )[0].id as string),
    );
    expect(res.ok).toBe(true);
    // Each child is paired with a few look-alikes at most, never the full 1500 x 1500.
    expect(res.newCandidates.length).toBeGreaterThanOrEqual(1500);
    expect(res.newCandidates.length).toBeLessThanOrEqual(1500 * 5 + 1);
    expect(res.newCandidates.find((c) => c.id === "A:I7|B:I7")).toBeDefined();
  }, 60_000);

  it("a name key shared by hundreds of people only pairs known, close birth years", () => {
    // 450 children per tree with one given name: one block of 900 people.
    const text = bigFamily(450, true);
    load(text, text);
    const n = engine.seedCandidates();
    // Every child pairs with the other tree's children born within 2 years (same sex); never all 450 x 450.
    expect(n).toBeGreaterThan(450);
    expect(n).toBeLessThan(450 * 10);
  }, 60_000);

  it("a large block where everyone shares one birth year keeps a bounded number of partners, same name first", () => {
    // 600 children per tree, Kid1..Kid600 (one name code), all born 1730.
    const indi = (x: string, name: string, sex: string) => `0 @${x}@ INDI\n1 NAME ${name}\n1 SEX ${sex}\n1 BIRT\n2 DATE 1730\n`;
    let t = "0 HEAD\n";
    for (let i = 1; i <= 600; i++) t += indi(`I${i}`, `Kid${i} /Tamsett/`, i % 2 ? "M" : "F");
    load(t + "0 TRLR\n", t + "0 TRLR\n");
    const n = engine.seedCandidates();
    // Without the cap this is 2 x 300 x 300 = 180000 same-sex pairs.
    expect(n).toBeLessThanOrEqual(600 * 5);
    // The record with the same written given name is always among the partners kept.
    for (const i of [1, 2, 299, 600]) expect(engine.candidate(`A:I${i}|B:I${i}`).id).toBe(`A:I${i}|B:I${i}`);
  }, 60_000);
});

// ------------------------------------------------------- scale-ui-per-decision-latency --

/** Wrap a Db and record every statement it runs. */
function counting(inner: Db): Db & { log: string[] } {
  const log: string[] = [];
  return {
    log,
    run: (q: string, p?: Params): Row[] => {
      log.push(q);
      return inner.run(q, p);
    },
    begin: () => inner.begin(),
    commit: () => inner.commit(),
    rollback: () => inner.rollback(),
    clear: () => inner.clear(),
  };
}

describe("per-decision cost (scale-ui-per-decision-latency)", () => {
  const A = ged(
    [
      { x: "F", g: "Amos", s: "Rudd", by: 1820 },
      { x: "C", g: "Tabitha", s: "Rudd", sex: "F", by: 1858 },
      { x: "D", g: "Dorcas", s: "Rudd", sex: "F", by: 1860 },
    ],
    [{ x: "X", h: "F", c: ["C", "D"] }],
  );

  it("stats() reuses the cached flags instead of scanning the graph again", () => {
    const cdb = counting(createNodeDb());
    const e = createEngine(cdb);
    e.loadTree("A", "a.ged", A);
    e.loadTree("B", "b.ged", A);
    e.seedCandidates();
    e.flags();
    cdb.log.length = 0;
    e.stats();
    e.stats();
    expect(cdb.log.filter((q) => q.includes("CHILD_IN"))).toEqual([]);
  });

  it("accept() checks flags only for the touched clusters and keeps flags() current", () => {
    const cdb = counting(createNodeDb());
    const e = createEngine(cdb);
    e.loadTree("A", "a.ged", A);
    e.loadTree("B", "b.ged", A);
    e.seedCandidates();
    e.flags();
    cdb.log.length = 0;
    expect(e.accept("A:C|B:C").ok).toBe(true);
    // Every flag query after the accept is scoped to a list of clusters, none is a full scan.
    const flagQueries = cdb.log.filter((q) => q.includes("ci.pedi IS NULL"));
    expect(flagQueries.length).toBeGreaterThan(0);
    expect(flagQueries.every((q) => q.includes("UNWIND $cids"))).toBe(true);
    // The cache matches a fresh computation.
    const fresh = createEngine(cdb);
    expect(e.flags().map((f) => f.message).sort()).toEqual(fresh.flags().map((f) => f.message).sort());
  });

  it("candidates({ limit }) returns the best ones in order", () => {
    load(A, A);
    engine.seedCandidates();
    const all = engine.candidates({ status: "open" });
    expect(engine.candidates({ status: "open", limit: 2 })).toEqual(all.slice(0, 2));
  });
});

// =================================================================== round 2 --

/** Every line of an exported file has a level number and a tag; no raw line break slipped through. */
const malformed = (text: string) => text.split("\n").filter((l) => l !== "" && !/^\d+ (@[^@]+@ )?\S+( .*)?$/.test(l));

/** Accept a pair even when name seeding did not create it (a user's explicit choice). */
const forcePair = (a: string, b: string) =>
  db.run(
    `MATCH (a:Person {id: $a}), (b:Person {id: $b})
     CREATE (a)-[:MAYBE_SAME {score: 0.4, attr: 0.4, ctx: 0, reasons: [], source: 'name', status: 'open', anchor: null, anchorLabel: null}]->(b)`,
    { a, b },
  );

// ------------------------------------------------------- gedcom-level2-silent-loss (variant: CONT) --

describe("CONT and long values on export (gedcom-level2-silent-loss)", () => {
  const long = "Parish of Saint Wexdale the Lesser, " + "Brackmoor Hundred, ".repeat(20) + "End";
  const text = `0 HEAD
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Hedda /Brackmoor/
1 SEX F
1 BIRT
2 DATE 1801
2 PLAC ${long.slice(0, 200)}
3 CONC ${long.slice(200)}
1 DEAT
2 DATE 1870
2 PLAC Upper Brackmoor
3 CONT Wexdale Parish
0 TRLR
`;

  it("writes a newline back as a CONT line and a long value as CONC lines, and reads both back", () => {
    load(text, EMPTY);
    const out = engine.exportGedcom().text;
    expect(malformed(out)).toEqual([]);
    expect(out).toContain("2 PLAC Upper Brackmoor\n3 CONT Wexdale Parish\n");
    expect(out).toMatch(/\n3 CONC /);
    for (const l of out.split("\n")) expect(l.length).toBeLessThanOrEqual(255);
    const back = parseGedcom(out).indis[0];
    expect(back.deathPlace).toBe("Upper Brackmoor\nWexdale Parish");
    expect(back.birthPlace).toBe(long);
  });

  it("writeGedcom round-trips values with line breaks, empty lines and long text", () => {
    const value = `First line\n\n${"x".repeat(600)}\nlast`;
    const p: GIndi = {
      xref: "I1", given: "Ada", surname: "Quell", sex: "F", birthYear: 1800, birthPlace: value,
      deathYear: null, deathPlace: null, famc: [], fams: [],
    };
    const out = writeGedcom({ indis: [p], fams: [] });
    expect(malformed(out)).toEqual([]);
    expect(out.split("\n").every((l) => l.length <= 255)).toBe(true);
    expect(parseGedcom(out).indis[0].birthPlace).toBe(value);
  });
});

// ------------------------------------------------------- gedcom-date-qualifier-export (variant) --

describe("dates without a usable year on the engine export (gedcom-date-qualifier-export)", () => {
  const person = (x: string, tag: string, date: string) => `0 @${x}@ INDI\n1 NAME P${x} /Romanus/\n1 SEX M\n1 ${tag}\n2 DATE ${date}\n`;
  const dates = [
    ["I1", "DEAT", "(died young)"],
    ["I2", "BIRT", "500 B.C."],
    ["I3", "BIRT", "@#DROMAN@ 2500"],
    ["I4", "BIRT", "EST 1750"],
    ["I5", "DEAT", "AFT 1810"],
    ["I6", "BIRT", "INT 1755 (about the time of the flood)"],
    ["I7", "BIRT", "FROM 1800 TO 1810"],
    ["I8", "BIRT", "CAL 1780"],
  ];

  it("keeps the raw DATE text, never drops the event and never writes null", () => {
    load(`0 HEAD\n${dates.map(([x, t, d]) => person(x, t, d)).join("")}0 TRLR\n`, EMPTY);
    const out = engine.exportGedcom().text;
    for (const [, tag, d] of dates) expect(out).toContain(`1 ${tag}\n2 DATE ${d}\n`);
    expect(out).not.toMatch(/null/);
    expect(malformed(out)).toEqual([]);
  });

  it("keeps a yearless date of one record when the other merged record has none", () => {
    const A = `0 HEAD\n${person("I1", "DEAT", "(died young)")}0 TRLR\n`;
    const B = "0 HEAD\n0 @I1@ INDI\n1 NAME PI1 /Romanus/\n1 SEX M\n0 TRLR\n";
    load(A, B);
    forcePair("A:I1", "B:I1");
    expect(engine.accept("A:I1|B:I1").ok).toBe(true);
    expect(engine.exportGedcom().text).toContain("1 DEAT\n2 DATE (died young)\n");
  });
});

// ------------------------------------------------------- gedcom-name-value-quirks (no slashes) --

describe("a NAME without slashes (gedcom-name-value-quirks)", () => {
  it("reads every word as a given name, warns, and does not invent a surname on export", () => {
    const A = "0 HEAD\n0 @I1@ INDI\n1 NAME Mary Ann\n1 SEX F\n1 BIRT\n2 DATE 1850\n0 TRLR\n";
    const B = "0 HEAD\n0 @I1@ INDI\n1 NAME Mary /Ann/\n1 SEX F\n1 BIRT\n2 DATE 1850\n0 TRLR\n";
    const rep = engine.loadTree("A", "a.ged", A);
    engine.loadTree("B", "b.ged", B);
    expect(rep.warnings.join()).toMatch(/1 NAME without \/surname\/ slashes.*@I1@ "Mary Ann"/);
    // An empty surname has no key: "Mary Ann" is not suggested as "Mary /Ann/".
    expect(engine.seedCandidates()).toBe(0);
    const out = engine.exportGedcom().text;
    expect(out).toContain("1 NAME Mary Ann //\n2 GIVN Mary Ann\n");
    expect(parseGedcom(out).indis.find((i) => i.given === "Mary Ann")?.surname).toBe("");
  });
});

// ------------------------------------------------------- genealogy-silent-drop-names-suffix-pedi (variant) --

describe("name types and the primary name after a merge (genealogy-silent-drop-names-suffix-pedi)", () => {
  const A = `0 HEAD
0 @I1@ INDI
1 NAME Marian /Gale/
2 TYPE birth
1 NAME Marian /Prowse/
2 TYPE married
1 NAME Marian /Lindqvist/
2 TYPE married
1 NAME Marian /Prowse/
1 SEX F
1 BIRT
2 DATE 1861
0 TRLR
`;
  const B = "0 HEAD\n0 @I1@ INDI\n1 NAME Marian /Lindqvist/\n1 SEX F\n1 BIRT\n2 DATE 1861\n0 TRLR\n";
  const names = (text: string) =>
    text.split("\n").flatMap((l, i, all) => (l.startsWith("1 NAME") ? [`${l.slice(7)}${all[i + 1].startsWith("2 TYPE") ? ` [${all[i + 1].slice(7)}]` : ""}`] : []));

  it("keeps the record's own primary name first with its TYPE, and writes each name once", () => {
    load(A, B);
    expect(engine.seedCandidates()).toBe(1);
    expect(engine.accept("A:I1|B:I1").ok).toBe(true);
    const out = engine.exportGedcom().text;
    expect(names(out)).toEqual(["Marian /Gale/ [birth]", "Marian /Prowse/ [married]", "Marian /Lindqvist/ [married]"]);
    expect(parseGedcom(out).indis[0]).toMatchObject({ given: "Marian", surname: "Gale" });
  });

  it("keeps TYPE birth without a merge too", () => {
    load(A, EMPTY);
    expect(names(engine.exportGedcom().text).slice(0, 1)).toEqual(["Marian /Gale/ [birth]"]);
  });

  it("still uses another record's fuller form of the same name", () => {
    load(
      "0 HEAD\n0 @I1@ INDI\n1 NAME Mary /Rowe/\n1 SEX F\n1 BIRT\n2 DATE 1850\n0 TRLR\n",
      "0 HEAD\n0 @I1@ INDI\n1 NAME Mary Ann /Rowe/\n1 SEX F\n1 BIRT\n2 DATE 1850\n0 TRLR\n",
    );
    engine.seedCandidates();
    expect(engine.accept("A:I1|B:I1").ok).toBe(true);
    expect(names(engine.exportGedcom().text)).toEqual(["Mary Ann /Rowe/", "Mary /Rowe/"]);
  });
});

// ------------------------------------------------------- genealogy-same-name-sibling-strong (variant a) --

describe("a same-named sibling with qualified dates (genealogy-same-name-sibling-strong)", () => {
  const fam = (kids: P[]) =>
    ged(
      [{ x: "F", g: "Ezra", s: "Pellow", by: 1820 }, { x: "M", g: "Ann", s: "Pellow", sex: "F", by: 1822 }, ...kids],
      [{ x: "F1", h: "F", w: "M", c: kids.map((k) => k.x) }],
    );
  const afterFather = (death: string[]) => {
    load(
      fam([{ x: "J1", g: "Mary", s: "Pellow", sex: "F", extra: ["1 BIRT", "2 DATE ABT 1850", ...death] }]),
      fam([{ x: "J", g: "Mary", s: "Pellow", sex: "F", by: 1853 }]),
    );
    engine.seedCandidates();
    engine.accept("A:F|B:F");
    return engine.candidates().find((x) => x.id === "A:J1|B:J");
  };

  it("a sister who died 'BEF 1852' is not suggested for the one born 1853 once the father is merged", () => {
    // Without the death date the same pair is a graph suggestion ...
    expect(afterFather([])?.score.total).toBeGreaterThanOrEqual(SCORE.suggest);
    // ... with it, the records contradict each other and the pair is not kept (below minKeep).
    db = createNodeDb();
    engine = createEngine(db);
    expect(afterFather(["1 DEAT", "2 DATE BEF 1852"])).toBeUndefined();
  });
});

// ------------------------------------------------------- critic-impossible-lifespan-merge-unflagged (variant) --

describe("a lifespan over 110 years is a contradiction before the merge (critic-impossible-lifespan-merge-unflagged)", () => {
  it("scores the Obadiah and Jory pairs below suggest", () => {
    load(
      ged([{ x: "I1", g: "Obadiah", s: "Pellingham", by: 1700 }, { x: "I2", g: "Jory", s: "Pellingham", by: 1700 }], []),
      ged([{ x: "I1", g: "Obadiah", s: "Pellingham", dy: 1890 }, { x: "I2", g: "Jory", s: "Pellingham", dy: 1815 }], []),
    );
    engine.seedCandidates();
    for (const id of ["A:I1|B:I1", "A:I2|B:I2"]) {
      const c = engine.candidate(id);
      expect(c.score.total).toBeLessThan(SCORE.suggest);
      expect(c.score.reasons.join()).toMatch(/lifespan of at least/);
    }
  });
});

// ------------------------------------------------------- critic-sex-typo-blocks-spouse-merge (variant) --

describe("a husband typed SEX F in one tree (critic-sex-typo-blocks-spouse-merge)", () => {
  const couple = (husbandSex: string) => `0 HEAD
0 @I1@ INDI
1 NAME Leslie /Varcoe/
1 SEX ${husbandSex}
1 BIRT
2 DATE 1840
2 PLAC Polwenna
1 DEAT
2 DATE 1901
1 FAMS @F1@
0 @I2@ INDI
1 NAME Jenefer /Varcoe/
1 SEX F
1 BIRT
2 DATE 1843
1 FAMS @F1@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
0 TRLR
`;

  it("is still suggested after the wife is accepted, below strong, with the reason", () => {
    load(couple("M"), couple("F"));
    engine.seedCandidates();
    const res = engine.accept("A:I2|B:I2");
    const husband = res.newCandidates.find((c) => c.id === "A:I1|B:I1");
    expect(husband?.source).toBe("graph");
    expect(husband!.score.total).toBeGreaterThanOrEqual(SCORE.suggest);
    expect(husband!.score.total).toBeLessThan(SCORE.strong);
    expect(husband!.score.reasons).toContain("sex differs: M / F (score lowered)");
    expect(engine.accept("A:I1|B:I1").ok).toBe(true);
    const { doc: back, problems } = audit(engine.exportGedcom().text);
    expect(problems).toEqual([]);
    expect([back.indis.length, back.fams.length]).toEqual([2, 1]);
  });
});

// ------------------------------------------------------- critic-living-private-placeholders-matched (variant) --

describe("placeholder given names in other forms (critic-living-private-placeholders-matched)", () => {
  it("seeds none of them", () => {
    const forms = ["Mrs.", "Not Known", "Unbekannt", "Dau.", "Twin", "Inconnu", "Desconocido", "Onbekend", "Sconosciuto", "Baby Girl", "LNU", "X", "-", "..."];
    const ps = (by: number) => forms.map((g, i) => ({ x: `P${i}`, g, s: "Trevail", sex: "F", by }));
    load(ged(ps(1850), []), ged(ps(1850), []));
    expect(engine.seedCandidates()).toBe(0);
  });
});

// ------------------------------------------------------- genealogy-first-given-token-only / jr-sr (explicit accept) --

describe("accepting a pair whose records contradict each other (crossed twins, Sr / Jr)", () => {
  it("is allowed, but the result carries a warning", () => {
    load(
      ged([{ x: "T1", g: "Mary Ann", s: "Polglase", sex: "F", by: 1860 }, { x: "S", g: "Josiah", s: "Polglase", by: 1830, extra: ["2 NSFX Sr."] }], []),
      ged([{ x: "T2", g: "Mary Jane", s: "Polglase", sex: "F", by: 1860 }, { x: "S", g: "Josiah", s: "Polglase", by: 1830, extra: ["2 NSFX Jr."] }], []),
    );
    engine.seedCandidates();
    const twins = engine.accept("A:T1|B:T2");
    expect(twins.ok).toBe(true);
    expect(twins.warnings?.join()).toMatch(/Merged although the records contradict each other: middle names differ/);
    const srjr = engine.accept("A:S|B:S");
    expect(srjr.ok).toBe(true);
    expect(srjr.warnings?.join()).toMatch(/name suffixes differ: Sr\. \/ Jr\./);
  });

  it("an ordinary accept has no warnings", () => {
    load(ged([{ x: "I1", g: "Ada", s: "Polglase", by: 1860 }], []), ged([{ x: "I1", g: "Ada", s: "Polglase", by: 1860 }], []));
    engine.seedCandidates();
    expect(engine.accept("A:I1|B:I1").warnings).toBeUndefined();
  });
});

// ------------------------------------------------------- spell.ts: joined particles and swapped names --

describe("weak seeding keys (joined particles, family name first)", () => {
  it("seeds 'van der Berg' against 'Vandenberg' and 'Vanderberg', and 'Wang /Xiuying/' against 'Xiuying /Wang/'", () => {
    load(
      ged([{ x: "V", g: "Pieter", s: "van der Berg", by: 1870 }, { x: "W", g: "Wang", s: "Xiuying", sex: "F", by: 1901 }], []),
      ged(
        [
          { x: "V1", g: "Pieter", s: "Vandenberg", by: 1870 },
          { x: "V2", g: "Pieter", s: "Vanderberg", by: 1871 },
          { x: "W", g: "Xiuying", s: "Wang", sex: "F", by: 1901 },
        ],
        [],
      ),
    );
    engine.seedCandidates();
    const ids = engine.candidates().map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["A:V|B:V1", "A:V|B:V2", "A:W|B:W"]));
    const w = engine.candidate("A:W|B:W");
    expect(w.score.total).toBeGreaterThanOrEqual(SCORE.suggest);
    expect(w.score.total).toBeLessThan(SCORE.strong);
  });

  it("two swapped keys never pair on their own", () => {
    load(ged([{ x: "I1", g: "Jimmy", s: "Baker" }], []), ged([{ x: "I1", g: "John", s: "Baker" }], []));
    expect(engine.seedCandidates()).toBe(0);
  });
});

// ------------------------------------------------------- sex typo on a child (round-3 variant) --

describe("a daughter typed SEX M in one tree", () => {
  const fam = (childSex: string) =>
    ged(
      [
        { x: "F", g: "Jacob", s: "Pendrell", by: 1830, bp: "Lanreath" },
        { x: "M", g: "Grace", s: "Pendrell", sex: "F", by: 1833, bp: "Lanreath" },
        { x: "C", g: "Loveday", s: "Pendrell", sex: childSex, by: 1858, dy: 1920, bp: "Lanreath" },
      ],
      [{ x: "F1", h: "F", w: "M", c: ["C"] }],
    );

  it("is suggested after both parents are accepted, below strong, and merges cleanly", () => {
    load(fam("F"), fam("M"));
    engine.seedCandidates();
    expect(engine.accept("A:F|B:F").ok).toBe(true);
    expect(engine.accept("A:M|B:M").ok).toBe(true);
    const child = engine.candidates().find((c) => c.id === "A:C|B:C");
    expect(child?.status).toBe("open");
    expect(child!.score.total).toBeGreaterThanOrEqual(SCORE.suggest);
    expect(child!.score.total).toBeLessThan(SCORE.strong);
    expect(engine.accept("A:C|B:C").ok).toBe(true);
    const { doc: back, problems } = audit(engine.exportGedcom().text);
    expect(problems).toEqual([]);
    expect([back.indis.length, back.fams.length]).toEqual([3, 1]);
  });

  it("does not pair a son with a differently named daughter", () => {
    const two = (dSex: string) =>
      ged(
        [
          { x: "F", g: "Jacob", s: "Pendrell", by: 1830 },
          { x: "M", g: "Grace", s: "Pendrell", sex: "F", by: 1833 },
          { x: "S", g: "Walter", s: "Pendrell", by: 1856 },
          { x: "D", g: "Loveday", s: "Pendrell", sex: dSex, by: 1858 },
        ],
        [{ x: "F1", h: "F", w: "M", c: ["S", "D"] }],
      );
    load(two("F"), two("M"));
    engine.seedCandidates();
    engine.accept("A:F|B:F");
    engine.accept("A:M|B:M");
    const ids = engine.candidates({ status: "open" }).map((c) => c.id);
    expect(ids).not.toContain("A:S|B:D");
  });
});
