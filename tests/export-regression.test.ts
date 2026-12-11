import { describe, expect, it } from "vitest";
import { createEngine } from "../src/core/engine";
import { parseGedcom } from "../src/core/gedcom";
import { createNodeDb } from "../src/core/node-relate";

function mergedPerson(a: string, b: string) {
  const engine = createEngine(createNodeDb());
  for (const [tree, names] of [["A", a], ["B", b]] as const) {
    engine.loadTree(tree, tree + ".ged", `0 HEAD\n0 @I1@ INDI\n1 NAME ${names}\n1 SEX F\n1 BIRT\n2 DATE 1850\n0 TRLR\n`);
  }
  expect(engine.seedCandidates()).toBe(1);
  expect(engine.accept("A:I1|B:I1").ok).toBe(true);
  return engine.exportGedcom().text;
}

describe("GEDCOM name types after merging", () => {
  it("does not label a longer maiden name as married just because another surname has fewer words", () => {
    const p = parseGedcom(mergedPerson("Mary Ann /Holt/\n1 NAME Mary /Baker/", "Mary /Baker/\n2 TYPE married")).indis[0];
    expect(p.surname).toBe("Holt");
    expect(p.nameType).toBeUndefined();
    expect(p.altNames).toEqual([{ given: "Mary", surname: "Baker", type: "married" }]);
  });

  it("keeps the type of a duplicate name when only the second record supplies it", () => {
    const p = parseGedcom(mergedPerson("Mary /Baker/", "Mary /Baker/\n2 TYPE married")).indis[0];
    expect(p.nameType).toBe("married");
  });

  it("keeps the type when a second record supplies a middle name", () => {
    const text = mergedPerson("Mary /Holt/\n2 TYPE birth", "Mary Ann /Holt/");
    expect(text).toContain("1 NAME Mary Ann /Holt/\n2 TYPE birth");
  });
});
