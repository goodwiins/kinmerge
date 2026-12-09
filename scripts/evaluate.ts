// Results table for KinMerge: name-only merging versus graph-assisted merging.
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

export interface SeedResult {
  seed: number;
  mode: Mode;
  precision: number;
  recall: number;
  f1: number;
  truePairs: number;
  accepted: number;
  /** True pairs accepted from a 'graph' candidate: found only through propagation. */
  viaGraph: number;
  ms: number;
}

const f1 = (p: number, r: number) => (p + r === 0 ? 0 : (2 * p * r) / (p + r));

export function runSeed(seed: number, mode: Mode, threshold = SCORE.suggest): SeedResult {
  const t0 = performance.now();
  const demo = makeDemo(seed);
  const engine = createEngine(createNodeDb());
  engine.loadTree("A", "tree-a.ged", demo.a);
  engine.loadTree("B", "tree-b.ged", demo.b);
  engine.seedCandidates();
  const { accepted } = engine.autoMerge(mode, threshold);
  const ev = engine.evaluate(demo.truth);
  const truth = new Set(demo.truth.map((t) => `${t.a}|${t.b}`));
  const viaGraph = engine
    .candidates({ status: "accepted" })
    .filter((c) => c.source === "graph" && truth.has(`${c.a.xref}|${c.b.xref}`)).length;
  return {
    seed,
    mode,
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

const fmt = (xs: number[], digits = 3) => {
  const { mean, sd } = meanSd(xs);
  return `${mean.toFixed(digits)} ± ${sd.toFixed(digits)}`;
};

export function evaluateSeeds(seeds: number[], log = false): SeedResult[] {
  const out: SeedResult[] = [];
  for (const seed of seeds) {
    for (const mode of ["attribute", "graph"] as const) {
      const r = runSeed(seed, mode);
      out.push(r);
      if (log) {
        console.error(
          `seed ${seed} ${mode.padEnd(9)} P ${r.precision.toFixed(3)} R ${r.recall.toFixed(3)} F1 ${r.f1.toFixed(3)}` +
            ` accepted ${r.accepted}/${r.truePairs} via graph ${r.viaGraph} (${r.ms} ms)`,
        );
      }
    }
  }
  return out;
}

export function summaryTable(results: SeedResult[]): string {
  const rows = ["| Mode | Precision | Recall | F1 | True pairs found only via graph |", "|---|---|---|---|---|"];
  for (const mode of ["attribute", "graph"] as const) {
    const rs = results.filter((r) => r.mode === mode);
    const graphOnly = mode === "graph" ? fmt(rs.map((r) => r.viaGraph), 1) : "-";
    const name = mode === "attribute" ? "Name only (attribute)" : "Graph-assisted (KinMerge)";
    rows.push(
      `| ${name} | ${fmt(rs.map((r) => r.precision))} | ${fmt(rs.map((r) => r.recall))} | ${fmt(rs.map((r) => r.f1))} | ${graphOnly} |`,
    );
  }
  return rows.join("\n");
}

function perSeedTable(results: SeedResult[]): string {
  const rows = [
    "| Seed | True pairs | Name-only P / R | Graph P / R | Graph-only true pairs |",
    "|---|---|---|---|---|",
  ];
  const seeds = [...new Set(results.map((r) => r.seed))];
  for (const s of seeds) {
    const a = results.find((r) => r.seed === s && r.mode === "attribute")!;
    const g = results.find((r) => r.seed === s && r.mode === "graph")!;
    rows.push(
      `| ${s} | ${a.truePairs} | ${a.precision.toFixed(3)} / ${a.recall.toFixed(3)} | ` +
        `${g.precision.toFixed(3)} / ${g.recall.toFixed(3)} | ${g.viaGraph} |`,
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

KinMerge merges two family trees. This table compares two ways of merging the same
pairs of synthetic trees:

- **Name only (attribute)**: name seeding (equal variant-aware Soundex of surname and first given name,
  birth years within 2 or unknown), then accept every candidate whose total score is at
  least ${SCORE.suggest}. No graph propagation.
- **Graph-assisted (KinMerge)**: the same name seeding, then repeatedly accept the best
  open candidate scoring at least ${SCORE.suggest}. Every accept walks the graph in Cypher:
  parents, spouses and children of the confirmed pair become new candidates, and open
  candidates around them are rescored.

Held-out seeds ${HELD_OUT_SEEDS[0]}-${HELD_OUT_SEEDS[HELD_OUT_SEEDS.length - 1]} (${HELD_OUT_SEEDS.length} worlds). The score constants were tuned on
training seeds ${TRAIN_SEEDS[0]}-${TRAIN_SEEDS[TRAIN_SEEDS.length - 1]} only. Values are mean ± standard deviation over seeds.
Recall counts every person present in both trees; true pairs lost by name blocking count as misses.

${summaryTable(results)}

"True pairs found only via graph" counts accepted true pairs whose candidate was created by
propagation (source \`graph\`): name seeding never proposed them.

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
\`\`\`
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const here = dirname(fileURLToPath(import.meta.url));
  const train = process.argv.includes("--train");
  const results = evaluateSeeds(train ? TRAIN_SEEDS : HELD_OUT_SEEDS, true);
  const table = summaryTable(results);
  console.log(`\n${train ? "Training" : "Held-out"} seeds, threshold ${SCORE.suggest}\n\n${table}`);
  if (!train) {
    const out = resolve(here, "../docs/RESULTS.md");
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, resultsMarkdown(results, here));
    console.log(`\nWritten ${out}`);
  }
}
