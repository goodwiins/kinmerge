// Results table for KinMerge: merging name seeds versus graph-assisted merging.
//
// Usage:
//   npx tsx scripts/evaluate.ts           held-out seeds 201-210, writes docs/RESULTS.md
//   npx tsx scripts/evaluate.ts --train   training seeds 101-105, prints only
//
// The SCORE constants in src/core/score.ts were tuned with --train only.
// The held-out seeds are never used for tuning.
//
// For each seed and mode: a fresh engine, load trees A and B, name seeding,
// autoMerge(mode, SCORE.suggest), then precision and recall against truth.json.
// True pairs lost by name blocking count as misses.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createEngine } from "../src/core/engine";
import { createNodeDb } from "../src/core/node-relate";
import { SCORE } from "../src/core/score";
import { makeDemo } from "./make-demo";

export const TRAIN_SEEDS = [101, 102, 103, 104, 105];
export const HELD_OUT_SEEDS = [201, 202, 203, 204, 205, 206, 207, 208, 209, 210];
export type Mode = "attribute" | "graph";

type Policy = "legacy" | "conservative";

export interface SeedResult {
  seed: number;
  mode: Mode;
  coverage: number | null;
  unresolved: number;
  falsePositives: number;
  precision: number | null;
  recall: number | null;
  f1: number | null;
  truePairs: number;
  accepted: number;
  /** True pairs accepted from a 'graph' candidate: found only through propagation. */
  viaGraph: number;
  ms: number;
}

const f1 = (p: number | null, r: number | null) =>
  p === null || r === null ? null : p + r === 0 ? 0 : (2 * p * r) / (p + r);
const metric = (x: number | null) => x === null ? "N/A" : x.toFixed(3);

export function runSeed(seed: number, mode: Mode, threshold: number = SCORE.suggest, policy: Policy = "legacy"): SeedResult {
  const t0 = performance.now();
  const demo = makeDemo(seed);
  const engine = createEngine(createNodeDb());
  engine.loadTree("A", "tree-a.ged", demo.a);
  engine.loadTree("B", "tree-b.ged", demo.b);
  engine.seedCandidates();
  const initial = new Set(engine.candidates().map(c => `${c.a.xref}|${c.b.xref}`));
  const covered = demo.truth.filter(t => initial.has(`${t.a}|${t.b}`)).length;
  const { accepted } = engine.autoMerge(mode, threshold, policy);
  const ev = engine.evaluate(demo.truth);
  const truth = new Set(demo.truth.map((t) => `${t.a}|${t.b}`));
  const viaGraph = engine
    .candidates({ status: "accepted" })
    .filter((c) => c.source === "graph" && truth.has(`${c.a.xref}|${c.b.xref}`)).length;
  return {
    seed,
    mode,
    coverage: demo.truth.length ? covered / demo.truth.length : null,
    unresolved: engine.stats().candidates.open,
    falsePositives: ev.falsePositives,
    precision: ev.precision,
    recall: ev.recall,
    f1: f1(ev.precision, ev.recall),
    truePairs: demo.truth.length,
    accepted,
    viaGraph,
    ms: Math.round(performance.now() - t0),
  };
}

function meanSd(xs: number[]): { mean: number; sd: number } {
  const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, xs.length - 1));
  return { mean, sd };
}

const fmt = (values: (number | null)[], digits = 3) => {
  const xs = values.filter(x => x !== null);
  if (!xs.length) return "N/A (0)";
  const count = xs.length === values.length ? "" : ` (n=${xs.length})`;
  const { mean, sd } = meanSd(xs);
  return `${mean.toFixed(digits)} ± ${sd.toFixed(digits)}${count}`;
};

export function evaluateSeeds(seeds: number[], log = false, policy: Policy = "legacy", threshold: number = SCORE.suggest): SeedResult[] {
  const out: SeedResult[] = [];
  for (const seed of seeds) {
    for (const mode of ["attribute", "graph"] as const) {
      const r = runSeed(seed, mode, threshold, policy);
      out.push(r);
      if (log) {
        console.error(
          `seed ${seed} ${mode.padEnd(9)} P ${metric(r.precision)} R ${metric(r.recall)} F1 ${metric(r.f1)}` +
            ` accepted ${r.accepted}/${r.truePairs} via graph ${r.viaGraph} (${r.ms} ms)`,
        );
      }
    }
  }
  return out;
}

export function summaryTable(results: SeedResult[]): string {
  const rows = ["| Mode | Precision | Recall | F1 | Graph-only true pairs | Initial coverage | False merges | Still open |", "|---|---|---|---|---|---|---|---|"];
  for (const mode of ["attribute", "graph"] as const) {
    const rs = results.filter((r) => r.mode === mode);
    const graphOnly = mode === "graph" ? fmt(rs.map((r) => r.viaGraph), 1) : "-";
    const name = mode === "attribute" ? "Name seeds without propagation" : "Graph-assisted (KinMerge)";
    rows.push(
      `| ${name} | ${fmt(rs.map((r) => r.precision))} | ${fmt(rs.map((r) => r.recall))} | ${fmt(rs.map((r) => r.f1))} | ${graphOnly} | ` +
      `${fmt(rs.map(r => r.coverage))} | ${fmt(rs.map(r => r.falsePositives), 1)} | ${fmt(rs.map(r => r.unresolved), 1)} |`,
    );
  }
  return rows.join("\n");
}

function perSeedTable(results: SeedResult[]): string {
  const rows = [
    "| Seed | True pairs | Seed P / R | Graph P / R | Graph-only true pairs |",
    "|---|---|---|---|---|",
  ];
  const seeds = [...new Set(results.map((r) => r.seed))];
  for (const s of seeds) {
    const a = results.find((r) => r.seed === s && r.mode === "attribute")!;
    const g = results.find((r) => r.seed === s && r.mode === "graph")!;
    rows.push(
      `| ${s} | ${a.truePairs} | ${metric(a.precision)} / ${metric(a.recall)} | ` +
        `${metric(g.precision)} / ${metric(g.recall)} | ${g.viaGraph} |`,
    );
  }
  return rows.join("\n");
}

/** The noise model, copied from the comment block at the top of scripts/make-demo.ts. */
function noiseModel(here: string): string {
  const src = readFileSync(resolve(here, "make-demo.ts"), "utf8").split("\n");
  const start = src.findIndex((l) => l.startsWith("// The world:"));
  const end = src.findIndex((l, i) => i > start && !l.startsWith("//"));
  return src
    .slice(start, end)
    .map((l) => l.replace(/^\/\/ ?/, ""))
    .join("\n")
    .trim();
}

function resultsMarkdown(results: SeedResult[], here: string): string {
  return `# Results (synthetic data)

## Legacy benchmark at ${SCORE.suggest}

The browser lets reviewers decide each pair. This experiment automates decisions.

- **Name seeds without propagation** scores candidates from phonetic name keys.
  The score can include similarities between relatives. No new pairs are discovered.
- **Graph-assisted** also follows confirmed parents, spouses and children in Cypher.
  It adds candidates and updates scores after each confirmation.

Both modes use the same initial search. Known birth intervals must fall within two years
of each other. See the [policy comparison](POLICIES.md) for controls, abstentions and
the separate experiment that removes all relative evidence from attribute scoring.

Held-out seeds ${HELD_OUT_SEEDS[0]}-${HELD_OUT_SEEDS[HELD_OUT_SEEDS.length - 1]} (${HELD_OUT_SEEDS.length} worlds). The score constants were tuned on
training seeds ${TRAIN_SEEDS[0]}-${TRAIN_SEEDS[TRAIN_SEEDS.length - 1]} only. Values are mean ± standard deviation over seeds.
Recall includes true pairs missed by the initial search.

${summaryTable(results)}

Initial coverage is the fraction of true pairs seeded before propagation. False merges and
still-open suggestions are counts per world. Undefined ratios display as N/A and are excluded
from means, with the contributing count shown when it differs from the number of worlds.

"Graph-only true pairs" counts accepted true pairs whose candidate was created by
propagation (source \`graph\`): name seeding never proposed them.

The baseline results at 8e2ebf1 had mean precision and recall of 0.991 and 0.785
without propagation and 0.998 and 1.000 with propagation.

## Common-name stress test

One Node 24 run per version on the same Linux host, with 2,500 fictional Morgan Ellis
records per tree, all born in 1908 in York, Yorkshire, England. Peak RSS covers the Node
process through seeding. Timings include normal run-to-run variation.

| Version | Load | Seed | Peak RSS | Candidate pairs | People with limited search |
|---|---|---|---|---|---|
| Before (8e2ebf1) | 825 ms | 2,636 ms | 256 MiB | 12,500 | Unreported |
| With search diagnostics | 766 ms | 2,298 ms | 265 MiB | 12,500 | 5,000 |

Each person has at most five partners for this key. A shortlist can omit the correct
person. A shared town can help when dates are missing, and a confirmed relative can
suggest a pair missed by the name search.

## Limits

- The data is synthetic and its noise model (below) is known to the people who tuned the
  scores. Real trees have errors this generator does not make: wrong given names, wrong
  parents, duplicated people inside one tree, dates off by many years.
- Both trees are connected branches of one world, so every shared person can be reached
  from a confirmed relative. Real trees with isolated fragments will show less graph gain.
- Automatic merging accepts every suggestion at or above the threshold. In the app a person
  reviews each one; these numbers show how good the suggestions are, not a replacement for review.

## Per seed

${perSeedTable(results)}

## Data and noise model

All people are fictional. The data comes from \`scripts/make-demo.ts\`:

\`\`\`text
${noiseModel(here)}
\`\`\`

## Reproduce

\`\`\`sh
npm ci
npm run evaluate        # held-out seeds, rewrites docs/RESULTS.md (same as npx tsx scripts/evaluate.ts)
npm run evaluate:train  # training seeds used for tuning, prints only
node --import tsx scripts/stress.ts
\`\`\`
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const here = dirname(fileURLToPath(import.meta.url));
  const train = process.argv.includes("--train");
  const policy = process.argv.includes("--conservative") ? "conservative" : "legacy";
  const threshold = process.argv.includes("--strong") ? SCORE.strong : SCORE.suggest;
  const results = evaluateSeeds(train ? TRAIN_SEEDS : HELD_OUT_SEEDS, true, policy, threshold);
  const table = summaryTable(results);
  console.log(`\n${train ? "Training" : "Held-out"} seeds, ${policy}, threshold ${threshold}\n\n${table}`);
  if (!train && policy === "legacy" && threshold === SCORE.suggest) {
    const out = resolve(here, "../docs/RESULTS.md");
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, resultsMarkdown(results, here));
    console.log(`\nWritten ${out}`);
  }
}
