import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { ancestorPath, refusalReason } from "../src/core/checks";
import { createEngine } from "../src/core/engine";
import { parseGedcom } from "../src/core/gedcom";
import { loadDoc } from "../src/core/load";
import { propagate } from "../src/core/match";
import { createNodeDb } from "../src/core/node-relate";
import { contextScore, SCORE, scorePair, type ScoreRelative } from "../src/core/score";
import type { Db, GedcomDoc, GFam, GIndi, KinMergeEngine, TruthPair } from "../src/core/types";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const TREE_A = fixture("tree-a.ged");
const TREE_B = fixture("tree-b.ged");
const TRUTH = JSON.parse(fixture("truth.json")) as TruthPair[];

let db: Db;
let engine: KinMergeEngine;

function loadBoth() {
  engine.loadTree("A", "tree-a.ged", TREE_A);
  engine.loadTree("B", "tree-b.ged", TREE_B);
}

/** Insert a candidate directly, for pairs name seeding would never suggest. */
function forceCandidate(a: string, b: string) {
  db.run(
    `MATCH (a:Person {id: $a}), (b:Person {id: $b})
     CREATE (a)-[:MAYBE_SAME {score: 0.9, attr: 0.9, ctx: 0, reasons: [], source: 'name', status: 'open',
       anchor: null, anchorLabel: null}]->(b)`,
    { a, b },
  );
  return `${a}|${b}`;
}

beforeEach(() => {
  db = createNodeDb();
  engine = createEngine(db);
});

describe("load and seed", () => {
  it("loads both trees with reports", () => {
    loadBoth();
    const s = engine.stats();
    expect(s.people).toEqual({ A: 10, B: 8 });
    expect(s.clusters).toBe(18);
    const parents = db.run("MATCH (:Person {id: 'A:I1'})-[:PARENT_OF]->(c) RETURN c.id AS id ORDER BY id");
    expect(parents.map((r) => r.id)).toEqual(["A:I3", "A:I4"]);
    expect(db.run("MATCH (:Person {id: 'B:I101'})-[:SPOUSE_OF]-(w) RETURN w.id AS id")[0].id).toBe("B:I102");
  });

  it("reloading a tree replaces it", () => {
    loadBoth();
    const r = engine.loadTree("A", "tree-a.ged", TREE_A);
    expect(r.people).toBe(10);
    expect(engine.stats().people).toEqual({ A: 10, B: 8 });
  });

  it("name seeding finds the easy duplicates, not the married-name wife", () => {
    loadBoth();
    const n = engine.seedCandidates();
    expect(n).toBeGreaterThan(0);
    const ids = engine.candidates({ status: "open" }).map((c) => c.id);
    expect(ids).toContain("A:I1|B:I101"); // Jno = John
    expect(ids).toContain("A:I5|B:I105"); // Wm = William
    expect(ids).toContain("A:I3|B:I103");
    expect(ids).toContain("A:I3|B:I107"); // cousin trap is seeded too
    expect(ids).not.toContain("A:I2|B:I102"); // Baker vs Miller
    expect(engine.seedCandidates()).toBe(0); // idempotent
  });
});

describe("propagation", () => {
  beforeEach(() => {
    loadBoth();
    engine.seedCandidates();
  });

  it("accepting the husband unlocks the wife as a graph candidate", () => {
    const res = engine.accept("A:I1|B:I101");
    expect(res.ok).toBe(true);
    const wife = res.newCandidates.find((c) => c.id === "A:I2|B:I102");
    expect(wife).toBeDefined();
    expect(wife!.source).toBe("graph");
    expect(wife!.anchor).toBe("A:I1|B:I101");
    expect(wife!.anchorLabel).toBe("spouse of confirmed John Miller (1820)");
    expect(wife!.score.total).toBeGreaterThanOrEqual(SCORE.suggest);
    expect(wife!.score.reasons.some((r) => r.startsWith("spouse already merged"))).toBe(true);
    // The mother is found through her confirmed son, under a different surname.
    expect(res.newCandidates.map((c) => c.id)).toContain("A:I6|B:I106");
    expect(res.rescored).toBeGreaterThan(0);
  });

  it("the cousin trap is resolved by context", () => {
    engine.accept("A:I1|B:I101");
    const right = engine.candidates().find((c) => c.id === "A:I3|B:I103")!;
    const trap = engine.candidates().find((c) => c.id === "A:I3|B:I107")!;
    expect(right.score.total).toBeGreaterThan(trap.score.total);
  });

  it("re-propagating is idempotent", () => {
    const res = engine.accept("A:I1|B:I101");
    const before = engine.candidates();
    const again = propagate(db, res.cid!, "A:I1|B:I101");
    expect(again.created).toHaveLength(0);
    expect(again.rescored).toBe(0);
    expect(engine.candidates()).toEqual(before);
  });

  it("candidate detail has neighbourhoods and the Cypher evidence", () => {
    engine.accept("A:I1|B:I101");
    const d = engine.candidate("A:I2|B:I102");
    expect(d.left.person.id).toBe("A:I2");
    const husband = d.left.relatives.find((r) => r.role === "spouse")!;
    expect(husband.person.id).toBe("A:I1");
    expect(husband.matchedInOtherTree).toBe(true);
    expect(d.right.relatives.filter((r) => r.role === "child")).toHaveLength(2);
    const titles = d.evidence.map((e) => e.title);
    expect(titles).toContain("Relatives already confirmed as the same person");
    expect(d.evidence.find((e) => e.title.startsWith("Found through"))!.rows).toHaveLength(1);
    for (const e of d.evidence) expect(engine.query(e.cypher, e.params)).toEqual(e.rows);
  });
});

describe("context score", () => {
  const rel = (id: string, role: ScoreRelative["role"], given: string, by: number | null, cid = id, cidTrees = [id[0]]) =>
    ({ id, tree: id[0], given, surname: "Smith", sex: role === "mother" ? "F" : "M", by, bp: null, dy: null, dp: null, cid, role, cidTrees }) as ScoreRelative;

  it("a same-surname couple counts one parent when only the father matches", () => {
    const a = [rel("A:F", "father", "John", 1800, "X", ["A", "B"]), rel("A:M", "mother", "Mary", 1802)];
    const b = [rel("B:F", "father", "John", 1800, "X", ["A", "B"]), rel("B:M", "mother", "Mary", null)];
    expect(contextScore(a, b).ctx).toBe(0.25);
  });

  it("each relative is used once", () => {
    const a = [rel("A:C1", "child", "Ann", 1850), rel("A:C2", "child", "Ann", 1851)];
    const b = [rel("B:C1", "child", "Ann", 1850)];
    expect(contextScore(a, b).ctx).toBe(SCORE.fuzzy);
  });

  it("fathers confirmed as different people are a conflict", () => {
    const a = [rel("A:F", "father", "John", 1800, "X", ["A", "B"])];
    const b = [rel("B:F", "father", "Robert", 1790, "Y", ["A", "B"])];
    expect(contextScore(a, b).ctx).toBe(SCORE.conflict);
  });

  it("siblings of a confirmed couple stay apart: shared parents cannot outvote a different given name", () => {
    const parents = (t: string) => [rel(`${t}:F`, "father", "John", 1800, "X", ["A", "B"]), rel(`${t}:M`, "mother", "Mary", 1802, "Y", ["A", "B"])];
    const kid = (id: string, given: string, by: number) => ({ ...rel(id, "child", given, by), role: undefined });
    const same = scorePair(kid("A:K", "William", 1830), kid("B:K", "William", 1830), parents("A"), parents("B"));
    const sibling = scorePair(kid("A:K", "William", 1830), kid("B:K", "Thomas", 1832), parents("A"), parents("B"));
    expect(same.total).toBe(1);
    expect(sibling.total).toBeLessThan(SCORE.minKeep);
    expect(sibling.reasons[0]).toBe("given names differ: William / Thomas");
  });

  it("a married-name wife with a confirmed husband is still suggested", () => {
    const wifeA = { ...rel("A:W", "spouse", "Mary", 1805), surname: "Baker", sex: "F" };
    const wifeB = { ...rel("B:W", "spouse", "Mary", 1805), surname: "Miller", sex: "F" };
    const husband = (t: string) => [rel(`${t}:H`, "spouse", "John", 1800, "X", ["A", "B"])];
    expect(scorePair(wifeA, wifeB, husband("A"), husband("B")).total).toBeGreaterThanOrEqual(SCORE.suggest);
  });
});

describe("checks", () => {
  beforeEach(() => {
    loadBoth();
    engine.seedCandidates();
  });

  it("refuses a merge that makes someone their own ancestor", () => {
    expect(engine.accept("A:I1|B:I101").ok).toBe(true);
    // B:I105 is John's father in tree B; A:I10 is John's grandson in tree A.
    const id = forceCandidate("A:I10", "B:I105");
    const res = engine.accept(id);
    expect(res.ok).toBe(false);
    expect(res.error).toBe("B:I105 is already an ancestor of A:I10");
  });

  it("refuses a cluster with two records of one tree", () => {
    expect(engine.accept("A:I3|B:I103").ok).toBe(true);
    const id = forceCandidate("A:I7", "B:I103");
    expect(refusalReason(db, "A:I7", "B:I103")).toMatch(/two records of tree A/);
    expect(engine.accept(id).ok).toBe(false);
  });

  it("no false cycle for siblings or a cousin marriage", () => {
    expect(engine.accept("A:I1|B:I101").ok).toBe(true);
    expect(engine.accept("A:I3|B:I103").ok).toBe(true);
    expect(engine.accept(forceCandidate("A:I4", "B:I104")).ok).toBe(true); // Thomas's sister
    expect(engine.accept("A:I7|B:I107").ok).toBe(true); // Ann's cousin and husband
    expect(engine.accept("A:I8|B:I108").ok).toBe(true);
    expect(ancestorPath(db, "A:I4", "A:I7")).toBeNull();
    expect(ancestorPath(db, "A:I7", "A:I4")).toBeNull();
    expect(ancestorPath(db, "A:I1", "A:I10")).not.toBeNull();
  });

  it("flags two fathers after a wrong merge", () => {
    engine.accept("A:I1|B:I101");
    expect(engine.flags()).toEqual([]); // parents still under review are not flagged
    engine.accept("A:I8|B:I108");
    const res = engine.accept(forceCandidate("A:I3", "B:I107"));
    expect(res.ok).toBe(true);
    expect(res.flags.map((f) => f.kind)).toEqual(["two-fathers"]);
    expect(res.flags[0].message).toMatch(/Thomas Miller \(1845\) has 2 different fathers/);
    expect(engine.flags().length).toBe(1);
  });

  it("flags impossible dates", () => {
    const e = createEngine(createNodeDb());
    e.loadTree(
      "A",
      "dates.ged",
      `0 HEAD
0 @P1@ INDI
1 NAME Old /Parent/
1 SEX M
1 BIRT
2 DATE 1850
1 DEAT
2 DATE 1860
1 FAMS @F1@
0 @P2@ INDI
1 NAME Young /Parent/
1 SEX F
1 BIRT
2 DATE 1830
1 DEAT
2 DATE 1855
1 FAMS @F1@
0 @C1@ INDI
1 NAME Early /Parent/
1 SEX F
1 BIRT
2 DATE 1855
1 FAMC @F1@
0 @C2@ INDI
1 NAME Late /Parent/
1 SEX M
1 BIRT
2 DATE 1862
1 FAMC @F1@
0 @F1@ FAM
1 HUSB @P1@
1 WIFE @P2@
1 CHIL @C1@
1 CHIL @C2@
0 TRLR
`,
    );
    const kinds = e.flags().map((f) => `${f.kind} ${f.cids.join(",")}`).sort();
    expect(kinds).toEqual([
      "born-after-father-death A:P1,A:C2",
      "born-after-mother-death A:P2,A:C2",
      "child-before-parent-12 A:P1,A:C1",
    ]);
  });
});

describe("export", () => {
  it("round-trips: re-import gives one person per cluster and no dangling xrefs", () => {
    loadBoth();
    engine.seedCandidates();
    engine.autoMerge("graph", SCORE.suggest);
    const clusters = engine.stats().clusters;
    const out = engine.exportGedcom();
    expect(out.warnings.some((w) => w.includes("NOTE"))).toBe(true);
    expect(out.warnings.some((w) => w.includes("SOUR"))).toBe(true);
    const doc = parseGedcom(out.text);
    expect(doc.warnings).toEqual([]);
    expect(doc.indis).toHaveLength(clusters);
    const indis = new Set(doc.indis.map((i) => i.xref));
    const fams = new Set(doc.fams.map((f) => f.xref));
    for (const i of doc.indis) for (const f of [...i.famc, ...i.fams]) expect(fams.has(f)).toBe(true);
    for (const f of doc.fams) for (const p of [f.husb, f.wife, ...f.children]) if (p) expect(indis.has(p)).toBe(true);
    // The merged John keeps tree A's death year and the longer name.
    const john = doc.indis.find((i) => i.given === "John" && i.birthYear === 1820)!;
    expect(john.deathYear).toBe(1880);
    // Re-import into a fresh engine.
    const e2 = createEngine(createNodeDb());
    expect(e2.loadTree("A", "merged.ged", out.text).people).toBe(clusters);
    expect(e2.loadTree("B", "merged.ged", out.text).warnings).toEqual([]);
  });
});

/** A small GEDCOM: people [xref, "Given /Surname/", sex, birth year] and families. */
function miniGed(
  people: [string, string, "M" | "F" | "U", number][],
  fams: { x: string; h?: string; w?: string; c?: string[]; m?: number }[],
): string {
  const lines = ["0 HEAD", "1 CHAR UTF-8"];
  for (const [x, name, sex, by] of people) lines.push(`0 @${x}@ INDI`, `1 NAME ${name}`, `1 SEX ${sex}`, "1 BIRT", `2 DATE ${by}`);
  for (const f of fams) {
    lines.push(`0 @${f.x}@ FAM`);
    if (f.h) lines.push(`1 HUSB @${f.h}@`);
    if (f.w) lines.push(`1 WIFE @${f.w}@`);
    for (const c of f.c ?? []) lines.push(`1 CHIL @${c}@`);
    if (f.m) lines.push("1 MARR", `2 DATE ${f.m}`);
  }
  lines.push("0 TRLR");
  return lines.join("\n");
}

describe("export parent roles and extra parents", () => {
  const UNRELATED = miniGed([["X", "Someone /Else/", "M", 1700]], []);

  for (const sex of ["U", "M", "F"] as const) {
    it(`keeps one family per couple when both parents have sex ${sex}`, () => {
      engine.loadTree(
        "A",
        "a.ged",
        miniGed(
          [
            ["I1", "Alex /Smith/", sex, 1800],
            ["I2", "Sam /Smith/", sex, 1801],
            ["I3", "Kim /Smith/", "U", 1830],
          ],
          [{ x: "F1", h: "I2", w: "I1", c: ["I3"], m: 1825 }],
        ),
      );
      engine.loadTree("B", "b.ged", UNRELATED);
      const doc = parseGedcom(engine.exportGedcom().text);
      const xref = (given: string) => doc.indis.find((i) => i.given === given)!.xref;
      expect(doc.fams).toEqual([
        { xref: "F1", husb: xref("Sam"), wife: xref("Alex"), children: [xref("Kim")], marriageYear: 1825 },
      ]);
    });
  }

  it("a couple recorded with swapped roles in the two trees stays one family", () => {
    const people: [string, string, "M" | "F" | "U", number][] = [
      ["P1", "Alex /Smith/", "U", 1800],
      ["P2", "Sam /Smith/", "U", 1801],
      ["C", "Kim /Smith/", "U", 1830],
    ];
    engine.loadTree("A", "a.ged", miniGed(people, [{ x: "F1", h: "P1", w: "P2", c: ["C"], m: 1825 }]));
    engine.loadTree("B", "b.ged", miniGed(people, [{ x: "F1", h: "P2", w: "P1", c: ["C"] }]));
    for (const x of ["P1", "P2", "C"]) expect(engine.accept(forceCandidate(`A:${x}`, `B:${x}`)).ok).toBe(true);
    const out = engine.exportGedcom();
    const doc = parseGedcom(out.text);
    expect(doc.fams).toHaveLength(1);
    expect(doc.fams[0].children).toHaveLength(1);
    expect(doc.fams[0].marriageYear).toBe(1825);
    expect(out.warnings).toEqual([]);
  });

  it("different fathers in the two trees: flagged, and both links survive the export", () => {
    engine.loadTree(
      "A",
      "a.ged",
      miniGed([["F1", "John /Smith/", "M", 1800], ["C", "Tom /Smith/", "M", 1830]], [{ x: "FA", h: "F1", c: ["C"] }]),
    );
    engine.loadTree(
      "B",
      "b.ged",
      miniGed([["F2", "Peter /Jones/", "M", 1790], ["C", "Tom /Smith/", "M", 1830]], [{ x: "FB", h: "F2", c: ["C"] }]),
    );
    engine.seedCandidates();
    const res = engine.accept("A:C|B:C");
    expect(res.ok).toBe(true);
    expect(res.newCandidates).toEqual([]); // no candidate links John and Peter
    expect(res.flags.map((f) => f.kind)).toEqual(["two-fathers"]);
    expect(res.flags[0].message).toMatch(/Tom Smith \(1830\) has 2 different fathers/);

    const out = engine.exportGedcom();
    const doc = parseGedcom(out.text);
    const tom = doc.indis.find((i) => i.given === "Tom")!;
    const fathers = tom.famc.map((x) => doc.fams.find((f) => f.xref === x)!.husb);
    const names = fathers.map((x) => doc.indis.find((i) => i.xref === x)!.given).sort();
    expect(names).toEqual(["John", "Peter"]);
    expect(out.warnings.some((w) => /second family as a child.*Tom Smith \(1830\)/.test(w))).toBe(true);
  });

  it("a rejected candidate between the fathers is flagged; an open one is not", () => {
    const people = (given: string): [string, string, "M" | "F" | "U", number][] => [
      ["F", `${given} /Smith/`, "M", 1800],
      ["C", "Tom /Smith/", "M", 1830],
    ];
    engine.loadTree("A", "a.ged", miniGed(people("John"), [{ x: "FA", h: "F", c: ["C"] }]));
    engine.loadTree("B", "b.ged", miniGed(people("Jon"), [{ x: "FB", h: "F", c: ["C"] }]));
    engine.seedCandidates();
    expect(engine.candidates({ status: "open" }).map((c) => c.id)).toContain("A:F|B:F");
    expect(engine.accept("A:C|B:C").flags).toEqual([]); // fathers still waiting for review
    engine.reject("A:F|B:F");
    expect(engine.flags().map((f) => f.kind)).toEqual(["two-fathers"]);
  });

  it("a second family inside one tree (birth and adoptive parents) is kept", () => {
    engine.loadTree(
      "A",
      "a.ged",
      miniGed(
        [
          ["B1", "Ann /Birth/", "F", 1800],
          ["B2", "Bob /Birth/", "M", 1798],
          ["D1", "Dora /Adopt/", "F", 1795],
          ["D2", "Dan /Adopt/", "M", 1790],
          ["C", "Tom /Birth/", "M", 1830],
        ],
        [
          { x: "F1", h: "B2", w: "B1", c: ["C"] },
          { x: "F2", h: "D2", w: "D1", c: ["C"] },
        ],
      ),
    );
    engine.loadTree("B", "b.ged", UNRELATED);
    const doc = parseGedcom(engine.exportGedcom().text);
    expect(doc.indis.find((i) => i.given === "Tom")!.famc).toHaveLength(2);
  });
});

describe("evaluate and autoMerge", () => {
  beforeEach(() => {
    loadBoth();
    engine.seedCandidates();
  });

  it("evaluate() math", () => {
    engine.accept("A:I1|B:I101");
    engine.accept(forceCandidate("A:I3", "B:I107")); // wrong
    const r = engine.evaluate(TRUTH);
    expect(r).toEqual({ precision: 0.5, recall: 1 / 8, truePositives: 1, falsePositives: 1, falseNegatives: 7 });
  });

  it("attribute mode merges name matches only", () => {
    const { accepted } = engine.autoMerge("attribute", SCORE.suggest);
    expect(accepted).toBeGreaterThan(0);
    const r = engine.evaluate(TRUTH);
    expect(r.recall).toBeLessThan(1);
    expect(engine.stats().candidates.viaGraph).toBe(0);
  });

  it("graph mode finds everyone, cousins included", () => {
    const attr = createEngine(createNodeDb());
    attr.loadTree("A", "a", TREE_A);
    attr.loadTree("B", "b", TREE_B);
    attr.seedCandidates();
    attr.autoMerge("attribute", SCORE.suggest);
    const base = attr.evaluate(TRUTH);

    engine.autoMerge("graph", SCORE.suggest);
    const r = engine.evaluate(TRUTH);
    expect(r).toMatchObject({ precision: 1, recall: 1 });
    expect(r.recall).toBeGreaterThan(base.recall!);
    expect(engine.stats().candidates.viaGraph).toBeGreaterThan(0);
  });
});

describe("query", () => {
  it("rejects writes and allows reads", () => {
    loadBoth();
    for (const q of [
      "CREATE (n:X)",
      "match (n) set n.x = 1",
      "MATCH (n) DETACH DELETE n",
      "MATCH (n) REMOVE n.given",
      "MERGE (n:X {id: 1})",
      "CALL dbms.components()",
      "DROP INDEX foo",
      "LOAD CSV FROM 'x' AS r RETURN r",
    ]) {
      expect(() => engine.query(q), q).toThrow(/Read-only/);
    }
    expect(engine.query("MATCH (n:Person) WHERE n.given = 'CREATE' RETURN count(n) AS n")).toEqual([{ n: 0 }]);
    expect(engine.query("MATCH (n:Person {tree: $t}) RETURN count(n) AS n", { t: "B" })).toEqual([{ n: 8 }]);
    expect(engine.stats().people).toEqual({ A: 10, B: 8 });
  });
});

describe("performance", () => {
  /** A synthetic tree: person i has parents 2i and 2i+1 (a full pedigree), n people. */
  function pedigree(n: number, offset: number): GedcomDoc {
    const indis: GIndi[] = [];
    const fams: GFam[] = [];
    for (let i = 1; i <= n; i++) {
      indis.push({
        xref: `I${i}`,
        given: `G${i + offset}`,
        surname: `S${i}`,
        sex: i % 2 === 0 ? "M" : "F",
        birthYear: 2000 - 25 * Math.floor(Math.log2(i)),
        birthPlace: null,
        deathYear: null,
        deathPlace: null,
        famc: 2 * i + 1 <= n ? [`F${i}`] : [],
        fams: i > 1 ? [`F${Math.floor(i / 2)}`] : [],
      });
      if (2 * i + 1 <= n) fams.push({ xref: `F${i}`, husb: `I${2 * i}`, wife: `I${2 * i + 1}`, children: [`I${i}`], marriageYear: null });
    }
    return { indis, fams, unsupported: {}, warnings: [] };
  }

  it("the Cypher ancestor check is fast on a 400-person graph", () => {
    loadDoc(db, "A", pedigree(200, 0));
    loadDoc(db, "B", pedigree(200, 1000));
    // Confirm the two root persons, then ask about the deepest pair both ways.
    engine.accept(forceCandidate("A:I1", "B:I1"));
    const t0 = performance.now();
    const down = ancestorPath(db, "B:I199", "A:I1");
    const none = ancestorPath(db, "A:I1", "B:I199");
    const reason = refusalReason(db, "A:I150", "B:I199");
    const ms = performance.now() - t0;
    console.log(`ancestor checks on 400 people: ${ms.toFixed(1)} ms`);
    expect(down).not.toBeNull();
    expect(none).toBeNull();
    expect(reason).toBeNull();
    expect(ms).toBeLessThan(200);
  });
});
