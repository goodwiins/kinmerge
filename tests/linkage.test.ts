import { expect, it } from "vitest";
import { household, person, trees } from "./fixtures/linkage";

it("reports no denominator separately from zero successes", () => {
  const engine = trees(household("Jones"), household("Taylor"));
  expect(engine.evaluate([])).toMatchObject({ precision: null, recall: null, falsePositives: 0 });
  expect(engine.accept("A:H|B:H").ok).toBe(true);
  expect(engine.accept("A:W|B:W").ok).toBe(true);
  expect(engine.evaluate([])).toMatchObject({ precision: 0, recall: null, falsePositives: 2 });
});

it("counts a disconnected relative missed by blocking", () => {
  const e = trees([household("Jones"), person("D", "1888", "", "Hazel /Peters/")].join("\n"),
    [household("Taylor"), person("D", "1888", "", "Hazel /Green/")].join("\n"));
  const truth = ["H","W","D"].map(x => ({a:x,b:x}));
  expect(e.evaluate(truth)).toMatchObject({ precision: null, recall: 0 });
  e.accept("A:H|B:H");
  e.accept("A:W|B:W");
  expect(e.evaluate(truth)).toMatchObject({ precision: 1, recall: 2/3, falseNegatives: 1 });
});

it("distinguishes the forced error from subsequent incorrect merges", () => {
  const e = trees(household("Jones"), household("Taylor"));
  expect(e.accept("A:H|B:H").ok).toBe(true);
  const before = e.evaluate([]).falsePositives;
  e.autoMerge("graph", 0.5);
  expect(before).toBe(1);
  expect(e.evaluate([]).falsePositives - before).toBe(1);
});
