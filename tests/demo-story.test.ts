// Keeps docs/DEMO-SCRIPT.md true: the shipped demo (public/demo, seed 1) must
// tell the story the video shows. If make-demo.ts or the scores change, rerun
// `npx tsx scripts/make-demo.ts 1` and update the script and this test together.
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { createEngine } from "../src/core/engine";
import { createNodeDb } from "../src/core/node-relate";
import { SCORE } from "../src/core/score";
import type { AcceptResult, KinMergeEngine } from "../src/core/types";
import { DEMO } from "../src/ui/demo";

const demo = (f: string) => readFileSync(new URL(`../public/demo/${f}`, import.meta.url), "utf8");

const RICHARD = DEMO.richard; // Richard Baker (1857-1913), both trees
const MARY = DEMO.mary; // his wife, Mary Holt = Mary Baker
const GEORGE = DEMO.george; // George Baker (1894-1939), both trees
const COUSIN_TRAPS = [DEMO.cousin, "A:I72|B:I1075"]; // the two George Bakers born 1894, crossed

describe("demo story (seed 1)", () => {
  let engine: KinMergeEngine;
  let seeded: number;
  let first: AcceptResult;
  let trapsBefore: number[];

  beforeAll(() => {
    engine = createEngine(createNodeDb());
    engine.loadTree("A", "tree-a.ged", demo("tree-a.ged"));
    engine.loadTree("B", "tree-b.ged", demo("tree-b.ged"));
    seeded = engine.seedCandidates();
    trapsBefore = COUSIN_TRAPS.map((id) => engine.candidate(id).score.total);
    first = engine.accept(RICHARD);
  });

  it("the app opens the guided demo on Richard Baker, a strong name match", () => {
    const richard = engine.candidate(RICHARD);
    expect(`${richard.a.given} ${richard.a.surname} ${richard.a.birthYear}-${richard.a.deathYear}`).toBe("Richard Baker 1857-1913");
    expect(richard.source).toBe("name");
  });

  it("name seeding finds a set of strong matches", () => {
    expect(seeded).toBe(242);
    const open = engine.candidates({ status: "open" });
    expect(open.filter((c) => c.score.total >= SCORE.strong).length).toBeGreaterThanOrEqual(90);
  });

  it("the cousin trap looks plausible by name but scores low", () => {
    for (const id of COUSIN_TRAPS) {
      const c = engine.candidate(id);
      expect(c.a.given + c.a.surname + c.a.birthYear).toBe(c.b.given + c.b.surname + c.b.birthYear);
      expect(c.score.attr).toBeGreaterThan(0.85);
    }
    for (const t of trapsBefore) expect(t).toBeLessThan(SCORE.suggest);
  });

  it("accepting Richard Baker unlocks his wife under her married name", () => {
    expect(first.ok).toBe(true);
    expect(first.rescored).toBe(10);
    // The app opens the best unlocked candidate next: Mary must be the top one.
    const best = [...first.newCandidates].sort((x, y) => y.score.total - x.score.total)[0];
    expect(best.id).toBe(MARY);
    const wife = first.newCandidates.find((c) => c.id === MARY)!;
    expect(wife.source).toBe("graph");
    expect(`${wife.a.given} ${wife.a.surname}`).toBe("Mary Holt");
    expect(`${wife.b.given} ${wife.b.surname}`).toBe("Mary Baker");
    expect(wife.score.total).toBeGreaterThanOrEqual(SCORE.strong);
    expect(wife.anchorLabel).toBe("spouse of confirmed Richard Baker (1857)");
  });

  it("the confirmed father pushes the cousin trap further down", () => {
    COUSIN_TRAPS.forEach((id, i) => {
      const c = engine.candidate(id);
      expect(c.score.total).toBeLessThan(trapsBefore[i]);
      expect(c.score.reasons).toContain("fathers confirmed as different people");
    });
  });

  it("confirming Mary needs no new pairs: her relatives are already in the queue", () => {
    const r = engine.accept(MARY);
    expect(r.ok).toBe(true);
    expect(r.newCandidates).toEqual([]);
    expect(engine.candidate(GEORGE).status).toBe("open");
    expect(engine.candidate(GEORGE).score.total).toBeGreaterThanOrEqual(SCORE.strong);
  });

  it("accepting George Baker unlocks his wife and retires the trap", () => {
    const r = engine.accept(GEORGE);
    expect([...r.newCandidates].sort((x, y) => y.score.total - x.score.total)[0].id).toBe(DEMO.margaret);
    const wife = r.newCandidates.find((c) => c.id === DEMO.margaret)!;
    expect(`${wife.a.given} ${wife.a.surname} = ${wife.b.given} ${wife.b.surname}`).toBe("Margaret Taylor = Margaret Baker");
    for (const id of COUSIN_TRAPS) expect(engine.candidate(id).status).toBe("rejected");
    const output = engine.exportGedcom();
    expect(output.text.match(/^0 @.+@ INDI$/gm)).toHaveLength(485);
    expect(output.warnings).toEqual([expect.stringContaining("Richard Baker")]);
    const fresh = createEngine(createNodeDb());
    const report = fresh.loadTree("A", "kinmerge.ged", output.text);
    expect(report.people).toBe(485);
    expect(fresh.stats().clusters).toBe(485);
  });
});
