// Independent stress cases and a paired comparison. Does not overwrite RESULTS.md.
import { household, person, trees } from "../tests/fixtures/linkage";
import { SCORE } from "../src/core/score";
import { evaluateSeeds, HELD_OUT_SEEDS, summaryTable, TRAIN_SEEDS } from "./evaluate";

const policies = ["legacy", "conservative"] as const;
const twins = [person("X", "1908", "York, England"), person("Y", "1908", "York, England")];
const positive = (surname: string) => household(surname).replace("DATE 1908", "DATE 1908\n2 PLAC York, England");

console.log(`# Automated policy comparison

Counts refer to synthetic records. Browser users decide each pair themselves.
The controls use graph mode at 0.5. The forced error is excluded from the extra false merges.

| Scenario | Policy | Correct merges | Extra false merges | Open |
|---|---|---|---|---|`);
for (const [label, a, b, known, inject] of [
  ["Unrelated couples", household("Jones"), household("Taylor"), [], false],
  ["Wrong husband confirmed", household("Jones"), household("Taylor"), [], true],
  ["Two identical alternatives", twins[0], twins.join("\n"), ["X"], false],
  ["Related couple with recorded town", positive("Jones"), positive("Taylor"), ["H","W"], false],
  ["Isolated surname change", person("D","1888","","Hazel /Peters/"), person("D","1888","","Hazel /Green/"), ["D"], false],
] as const) {
  for (const policy of policies) {
    const engine = trees(a, b);
    if (inject && !engine.accept("A:H|B:H").ok) throw new Error("Could not inject test error");
    engine.autoMerge("graph", SCORE.suggest, policy);
    const ev = engine.evaluate(known.map(id => ({ a: id, b: id })));
    console.log(`| ${label} | ${policy} | ${known.length ? ev.truePositives+"/"+known.length : "N/A"} | ${ev.falsePositives - Number(inject)} | ${engine.stats().candidates.open} |`);
  }
}

if (!process.argv.includes("--controls")) {
  const train = process.argv.includes("--train");
  const seeds = train ? TRAIN_SEEDS : HELD_OUT_SEEDS;
  const threshold = process.argv.includes("--strong") ? SCORE.strong : SCORE.suggest;
  console.log(`\n## ${train ? "Training" : "Held-out"} seeds ${seeds[0]}–${seeds.at(-1)} at ${threshold}`);
  const [baseline, conservative] = policies.map(policy => {
    const results = evaluateSeeds(seeds, true, policy, threshold);
    console.log(`\n### ${policy}\n\n${summaryTable(results)}`);
    return results;
  });
  console.log("\nNet change across the same worlds. Positive numbers mean fewer merges under the conservative policy.\n");
  console.log("| Mode | True merges lost | False merges avoided |\n|---|---|---|");
  for (const mode of ["attribute","graph"]) {
    const delta = (metric: "accepted" | "falsePositives") =>
      baseline.reduce((n, row, i) => row.mode === mode ? n + row[metric] - conservative[i][metric] : n, 0);
    const avoided = delta("falsePositives");
    console.log(`| ${mode} | ${delta("accepted") - avoided} | ${avoided} |`);
  }
}
