import { expect, it } from "vitest";
import { createEngine } from "../src/core/engine";
import { createNodeDb } from "../src/core/node-relate";

// The daughter has a married surname in one tree. Either parent can reveal her.
function tree(surname: string) {
  return `0 HEAD
1 CHAR UTF-8
0 @F@ INDI
1 NAME John /Banks/
1 SEX M
0 @M@ INDI
1 NAME Helen /Shaw/
1 SEX F
0 @C@ INDI
1 NAME Alice /${surname}/
1 SEX F
1 BIRT
2 DATE 1910
0 @F1@ FAM
1 HUSB @F@
1 WIFE @M@
1 CHIL @C@
0 TRLR`;
}

const father = "A:F|B:F";
const mother = "A:M|B:M";
const child = "A:C|B:C";

function confirmParents() {
  const engine = createEngine(createNodeDb());
  engine.loadTree("A", "A.ged", tree("Banks"));
  engine.loadTree("B", "B.ged", tree("Jones"));
  engine.seedCandidates();
  expect(engine.accept(father).ok).toBe(true);
  expect(engine.candidate(child).anchor).toBe(father);
  expect(engine.accept(mother).ok).toBe(true);
  return engine;
}

it("undoing the first confirmed parent keeps the daughter suggested through the second", () => {
  const engine = confirmParents();
  expect(engine.undo(father, true).ok).toBe(true);
  expect(engine.candidate(child)).toMatchObject({
    status: "open",
    anchor: mother,
    anchorLabel: expect.stringContaining("Helen"),
  });
  expect(engine.undo(mother, true).ok).toBe(true);
  expect(engine.candidates().some((c) => c.id === child)).toBe(false);
});

it("undoing a parent preserves an explicit rejection of the daughter", () => {
  const engine = confirmParents();
  engine.reject(child);
  expect(engine.undo(father, true).ok).toBe(true);
  expect(engine.candidate(child).status).toBe("rejected");
});

const husband = "A:H|B:H";
const wife = "A:W|B:W";

function household(surname: string) {
  return `0 HEAD
1 CHAR UTF-8
0 @H@ INDI
1 NAME Morgan /Ellis/
1 SEX M
1 BIRT
2 DATE 1908
0 @W@ INDI
1 NAME Alice /${surname}/
1 SEX F
1 BIRT
2 DATE 1910
0 @F@ FAM
1 HUSB @H@
1 WIFE @W@
0 TRLR`;
}

function confirmHousehold(db = createNodeDb()) {
  const engine = createEngine(db);
  engine.loadTree("A", "A.ged", household("Jones"));
  engine.loadTree("B", "B.ged", household("Taylor"));
  expect(engine.seedCandidates()).toBe(1);
  expect(engine.accept(husband).ok).toBe(true);
  expect(engine.accept(wife).ok).toBe(true);
  return engine;
}

it("keeps the wife's merge but warns when the namesake husband is undone", () => {
  const engine = confirmHousehold();
  expect(engine.undo(husband, true).ok).toBe(true);
  expect(engine.candidate(wife)).toMatchObject({
    status: "accepted", source: "graph", anchor: null, anchorLabel: null, needsReview: true,
  });
  expect(engine.exportGedcom().warnings.join(" ")).toContain("Alice");
});

function expectReview(engine: ReturnType<typeof createEngine>, id: string) {
  const detail = engine.candidate(id);
  const listed = engine.candidates({ status: "accepted" }).find((c) => c.id === id);
  for (const c of [detail, listed]) {
    expect(c).toMatchObject({
      status: "accepted", source: "graph", anchor: null, anchorLabel: null, needsReview: true,
    });
    expect(c!.score.reasons.join(" ")).not.toMatch(/already merged|confirmed/);
  }
  expect(detail.evidence.some((e) => e.title.startsWith("Found through"))).toBe(false);
  expect(detail.evidence.find((e) => e.title.startsWith("Relatives already"))!.rows).toEqual([]);
}

it("changes an accepted daughter's anchor, then flags her only when her last parent is undone", () => {
  const engine = confirmParents();
  expect(engine.accept(child).ok).toBe(true);
  expect(engine.undo(father, true).ok).toBe(true);
  const detail = engine.candidate(child);
  expect(detail).toMatchObject({ anchor: mother, anchorLabel: "child of confirmed Helen Shaw" });
  expect(detail.needsReview).toBeFalsy();
  expect(detail.score.reasons.join(" ")).not.toContain("father already merged");
  expect(detail.evidence.find((e) => e.title.startsWith("Found through"))!.rows).toEqual([
    expect.objectContaining({ anchorA: "A:M", anchorB: "B:M" }),
  ]);
  expect(engine.accept(father).ok).toBe(true);
  expect(engine.candidate(child).anchor).toBe(mother); // two equally close parents
  expect(engine.undo(father).ok).toBe(true);
  expect(engine.undo(mother).ok).toBe(true);
  expectReview(engine, child);
  expect(engine.accept(father).ok).toBe(true);
  expect(engine.candidate(child).anchor).toBe(father);
  expect(engine.candidate(child).needsReview).toBeFalsy();
  expect(engine.exportGedcom().warnings.join(" ")).not.toContain("Review after undo");
});

const grandchild = "A:G|B:G";
const greatGrandchild = "A:D|B:D";

// A husband, his wife and her child from a different family. The graph-only
// wife and child can each point at the other, but neither is a name seed.
function chain(surname: string, last = surname) {
  return household(surname).replace("0 TRLR", `0 @G@ INDI
1 NAME Laura /${surname}/
1 SEX F
1 BIRT
2 DATE 1935
0 @D@ INDI
1 NAME Diana /${last}/
1 SEX F
1 BIRT
2 DATE 1960
0 @F2@ FAM
1 WIFE @W@
1 CHIL @G@
0 @F3@ FAM
1 WIFE @G@
1 CHIL @D@
0 TRLR`);
}

function confirmChain(last?: string) {
  const engine = createEngine(createNodeDb());
  engine.loadTree("A", "A.ged", chain("Jones", last));
  engine.loadTree("B", "B.ged", chain("Taylor", last));
  engine.seedCandidates();
  for (const id of [husband, wife, grandchild]) expect(engine.accept(id).ok).toBe(true);
  return engine;
}

it("breaks circular support, withdraws open descendants and restores the chain on reaccept", () => {
  const engine = confirmChain();
  const before = engine.exportGedcom();
  expect(engine.candidate(greatGrandchild).anchor).toBe(grandchild);
  expect(engine.undo(husband, true).ok).toBe(true);
  expectReview(engine, wife);
  expectReview(engine, grandchild);
  expect(engine.candidates().some((c) => c.id === greatGrandchild)).toBe(false);
  expect(engine.exportGedcom().warnings.filter((w) => w.includes("Review after undo"))).toHaveLength(2);
  expect(engine.accept(husband).ok).toBe(true);
  expect(engine.candidate(wife).anchor).toBe(husband);
  expect(engine.candidate(grandchild).anchor).toBe(wife);
  expect(engine.candidate(greatGrandchild).anchor).toBe(grandchild);
  expect(engine.exportGedcom()).toEqual(before);
});

it("keeps an open name seed and can reverse a chain from a newly confirmed descendant", () => {
  const engine = confirmChain("Young");
  expect(engine.undo(husband).ok).toBe(true);
  const open = engine.candidate(greatGrandchild);
  expect(open).toMatchObject({ status: "open", source: "name" });
  expect(open.score.reasons.join(" ")).not.toContain("already merged");
  expect(engine.accept(greatGrandchild).ok).toBe(true);
  expect(engine.candidate(grandchild).anchor).toBe(greatGrandchild);
  expect(engine.candidate(wife).anchor).toBe(grandchild);
  expect(engine.accept(husband).ok).toBe(true);
  expect(engine.candidate(wife).anchor).toBe(husband); // shorter path wins
});

it("rolls back the split, decisions, evidence and warnings if revalidation fails", () => {
  const db = createNodeDb();
  const engine = confirmHousehold(db);
  const before = engine.candidates();
  const original = db.run;
  db.run = (query, params) => {
    const result = original(query, params);
    if (query.includes("m.needsReview = r.needsReview")) throw new Error("simulated write failure");
    return result;
  };
  expect(() => engine.undo(husband, true)).toThrow("simulated write failure");
  db.run = original;
  expect(engine.candidates()).toEqual(before);
  expect(engine.exportGedcom().warnings.join(" ")).not.toContain("Review after undo");
  expect(engine.undo(husband, true).ok).toBe(true);
  expectReview(engine, wife);
});

it("does not substitute a confirmed child's incompatible parent slots for a lost spouse anchor", () => {
  const engine = createEngine(createNodeDb());
  engine.loadTree("A", "A.ged", chain("Jones").replace("Laura /Jones/", "Laura /Root/"));
  engine.loadTree("B", "B.ged", chain("Taylor")
    .replace("Laura /Taylor/", "Laura /Root/")
    .replace("1 WIFE @W@\n1 CHIL @G@", "1 HUSB @W@\n1 CHIL @G@"));
  engine.seedCandidates();
  for (const id of [husband, wife, grandchild]) expect(engine.accept(id).ok).toBe(true);
  expect(engine.undo(husband, true).ok).toBe(true);
  expectReview(engine, wife);
});

const parent = "A:P|B:P";

function extendedHousehold(surname: string, parentSurname: string) {
  return household(surname).replace("0 TRLR", `0 @P@ INDI
1 NAME Louis /${parentSurname}/
1 SEX M
1 BIRT
2 DATE 1880
0 @M@ INDI
1 NAME Helen /Wood/
1 SEX F
1 BIRT
2 DATE 1881
0 @FP@ FAM
1 HUSB @P@
1 CHIL @W@
0 @FM@ FAM
1 HUSB @P@
1 WIFE @M@
0 TRLR`);
}

function extendedEngine(otherParentSurname: string) {
  const engine = createEngine(createNodeDb());
  engine.loadTree("A", "A.ged", extendedHousehold("Jones", "Jones"));
  engine.loadTree("B", "B.ged", extendedHousehold("Taylor", otherParentSurname));
  engine.seedCandidates();
  expect(engine.accept(husband).ok).toBe(true);
  return engine;
}

it("clears cached two-fathers flags when restoring a wife's parent suggestion", () => {
  const engine = extendedEngine("Taylor");
  expect(engine.accept(wife).ok).toBe(true);
  expect(engine.candidate(parent)).toMatchObject({ status: "open", anchor: wife });
  expect(engine.undo(husband, true).ok).toBe(true);
  expect(engine.flags().map((f) => f.kind)).toContain("two-fathers");
  expect(engine.accept(husband).ok).toBe(true);
  expect(engine.candidate(parent)).toMatchObject({ status: "open", anchor: wife });
  expect(engine.flags()).toEqual([]);
});

it("refreshes open reasons when restored support leaves the total capped at one", () => {
  const engine = extendedEngine("Jones");
  expect(engine.accept(mother).ok).toBe(true);
  expect(engine.accept(wife).ok).toBe(true);
  expect(engine.undo(husband, true).ok).toBe(true);
  expect(engine.candidate(parent).score).toMatchObject({ total: 1, ctx: 0.33 });
  const result = engine.accept(husband);
  expect(result).toMatchObject({ ok: true, rescored: 0 });
  const detail = engine.candidate(parent);
  expect(detail.evidence.find((e) => e.title.startsWith("Relatives already"))!.rows).toHaveLength(2);
  expect(detail.score).toMatchObject({ total: 1, ctx: 0.5 });
  expect(detail.score.reasons).toContain("child already merged: Alice Jones");
  expect(detail.score.reasons.join(" ")).not.toContain("child looks alike");
});

it("does not use descendants as confirmations after undoing an unrelated pair", () => {
  const engine = createEngine(createNodeDb());
  const other = "A:I|B:I";
  for (const side of ["A", "B"] as const) {
    engine.loadTree(side, side+".ged", chain(side === "A" ? "Jones" : "Taylor").replace("0 TRLR", `0 @I@ INDI
1 NAME Isidore /Rodriguez/
1 BIRT
2 DATE 1889
0 TRLR`));
  }
  engine.seedCandidates();
  const before = engine.candidate(husband).score;
  for (const id of [husband, wife, grandchild, other]) expect(engine.accept(id).ok).toBe(true);
  expect(engine.undo(other, true).ok).toBe(true);
  const confirmed = (id: string) => engine.candidate(id).evidence.find(e => e.title.startsWith("Relatives already"))!.rows;
  expect(engine.candidate(husband).score).toEqual(before);
  expect(confirmed(husband)).toEqual([]);
  expect(engine.candidate(wife).score.reasons.join()).not.toContain("child already merged");
  expect(confirmed(wife)).toEqual([expect.objectContaining({ aRelative: "A:H" })]);
  expect(confirmed(grandchild)).toEqual([expect.objectContaining({ aRelative: "A:W" })]);
});

it("retains confirmations from relatives who matched independently by name", () => {
  const engine = confirmParents();
  expect(engine.accept(child).ok).toBe(true);
  expect(engine.undo(child, true).ok).toBe(true);
  const detail = engine.candidate(father);
  expect(detail.score.reasons).toContain("spouse already merged: Helen Shaw");
  expect(detail.evidence.find(e => e.title.startsWith("Relatives already"))!.rows)
    .toEqual([expect.objectContaining({ aRelative: "A:M" })]);
});

it("excludes confirmations from a graph pair at the same depth", () => {
  const engine = confirmChain("Young");
  expect(engine.accept(greatGrandchild).ok).toBe(true);
  expect(engine.undo(husband).ok).toBe(true);
  expect(engine.accept(husband).ok).toBe(true);
  const detail = engine.candidate(wife);
  expect(detail.anchor).toBe(husband);
  expect(engine.candidate(grandchild).anchor).toBe(greatGrandchild);
  expect(detail.score.reasons.join()).not.toContain("child already merged");
  expect(detail.evidence.find(e => e.title.startsWith("Relatives already"))!.rows)
    .toEqual([expect.objectContaining({ aRelative: "A:H" })]);
});
