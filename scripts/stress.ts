// Run each version in a fresh Node process so peak RSS is comparable.
import { createEngine } from "../src/core/engine";
import { createNodeDb } from "../src/core/node-relate";

const count = 2500;
function fixture(tree: string) {
  const records = Array.from({ length: count }, (_, i) =>
    `0 @${tree}${i}@ INDI\n1 NAME Morgan /Ellis/\n1 SEX M\n1 BIRT\n2 DATE 1908\n2 PLAC York, Yorkshire, England`);
  return ["0 HEAD", "1 CHAR UTF-8", ...records, "0 TRLR"].join("\n");
}

const engine = createEngine(createNodeDb());
const start = performance.now();
for (const tree of ["A", "B"] as const) engine.loadTree(tree, tree + ".ged", fixture(tree));
const loaded = performance.now();
const candidates = engine.seedCandidates();
const seeded = performance.now();
console.log({
  peoplePerTree: count,
  candidates,
  loadMs: Math.round(loaded - start),
  seedMs: Math.round(seeded - loaded),
  peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
  limitedSearchPeople: engine.stats().limitedSearchPeople,
});
