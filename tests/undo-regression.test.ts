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
