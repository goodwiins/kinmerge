import { createEngine } from "../../src/core/engine";
import { createNodeDb } from "../../src/core/node-relate";

export function person(id: string, date = "1908", place = "", name = "Morgan /Ellis/"): string {
  return [`0 @${id}@ INDI`, `1 NAME ${name}`, "1 SEX M", "1 BIRT", date && "2 DATE " + date, place && "2 PLAC " + place]
    .filter(Boolean).join("\n");
}

export function household(surname: string): string {
  return [person("H"), "0 @W@ INDI", `1 NAME Alice /${surname}/`, "1 SEX F", "1 BIRT", "2 DATE 1910",
    "0 @F@ FAM", "1 HUSB @H@", "1 WIFE @W@"].join("\n");
}

export function trees(a: string, b: string) {
  const engine = createEngine(createNodeDb());
  for (const tree of ["A", "B"] as const) {
    engine.loadTree(tree, tree + ".ged", ["0 HEAD", "1 CHAR UTF-8", tree === "A" ? a : b, "0 TRLR"].join("\n"));
  }
  engine.seedCandidates();
  return engine;
}
