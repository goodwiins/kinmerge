# Results (synthetic data)

## Legacy benchmark at 0.5

The browser lets reviewers decide each pair. This experiment automates decisions.

- **Name seeds without propagation** scores candidates from phonetic name keys.
  The score can include similarities between relatives. No new pairs are discovered.
- **Graph-assisted** also follows confirmed parents, spouses and children in Cypher.
  It adds candidates and updates scores after each confirmation.

Both modes use the same initial search. Known birth intervals must fall within two years
of each other. See the [policy comparison](POLICIES.md) for controls, abstentions and
the separate experiment that removes all relative evidence from attribute scoring.

Held-out seeds 201-210 (10 worlds). The score constants were tuned on
training seeds 101-105 only. Values are mean ± standard deviation over seeds.
Recall includes true pairs missed by the initial search.

| Mode | Precision | Recall | F1 | Graph-only true pairs | Initial coverage | False merges | Still open |
|---|---|---|---|---|---|---|---|
| Name seeds without propagation | 0.991 ± 0.008 | 0.785 ± 0.029 | 0.875 ± 0.017 | - | 0.785 ± 0.030 | 1.2 ± 1.0 | 3.7 ± 2.7 |
| Graph-assisted (KinMerge) | 0.998 ± 0.003 | 1.000 ± 0.000 | 0.999 ± 0.001 | 35.1 ± 6.9 | 0.785 ± 0.030 | 0.3 ± 0.5 | 2.0 ± 1.4 |

Initial coverage is the fraction of true pairs seeded before propagation. False merges and
still-open suggestions are counts per world. Undefined ratios display as N/A and are excluded
from means, with the contributing count shown when it differs from the number of worlds.

"Graph-only true pairs" counts accepted true pairs whose candidate was created by
propagation (source `graph`): name seeding never proposed them.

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

| Seed | True pairs | Seed P / R | Graph P / R | Graph-only true pairs |
|---|---|---|---|---|
| 201 | 168 | 0.986 / 0.815 | 1.000 / 1.000 | 31 |
| 202 | 161 | 1.000 / 0.814 | 1.000 / 1.000 | 30 |
| 203 | 168 | 0.992 / 0.750 | 1.000 / 1.000 | 42 |
| 204 | 167 | 1.000 / 0.754 | 1.000 / 1.000 | 41 |
| 205 | 170 | 0.985 / 0.776 | 0.994 / 1.000 | 38 |
| 206 | 158 | 0.984 / 0.772 | 0.994 / 1.000 | 36 |
| 207 | 160 | 0.977 / 0.806 | 0.994 / 1.000 | 30 |
| 208 | 173 | 0.992 / 0.763 | 1.000 / 1.000 | 41 |
| 209 | 174 | 1.000 / 0.764 | 1.000 / 1.000 | 41 |
| 210 | 125 | 0.990 / 0.832 | 1.000 / 1.000 | 21 |

## Data and noise model

All people are fictional. The data comes from `scripts/make-demo.ts`:

```text
The world: 5 founder couples born 1780-1800, then about 5 generations
(births up to 1950, 250-400 people). Each couple has 1-6 children. Children
marry into other families of the world when they can (otherwise an outside
spouse is invented); a wife takes her husband's surname at marriage. Places
are real town names; people are not.

Two trees: each is a connected branch (breadth-first from one person) of
55-70% of the world; the two overlap on 35-50% of the world.
Tree A records every woman under her maiden name. Tree B records about 50%
of married women under their married surname.

Noise model (applied to every record in each tree independently):
  - surname spelling variant (Smith/Smyth, Miller/Millar, Reid/Reed ...): 10%
  - given name written as nickname or abbreviation (Wm, Jno, Polly ...): 10%
  - birth year off by one: 25% (of known years)
  - birth year missing: 15%; death year missing: 15%; marriage year missing: 20%
  - each place missing: 30%
  - transcription error changing the first letter of the surname
    (Cohen/Kohen, Carter/Karter): 3%
Traps: pairs of first cousins named after their shared paternal grandfather,
with the same surname and birth years at most 1 apart. Trap people get no
name or birth-year noise so the trap stays sharp.

Ground truth (truth.json): every person present in both trees, as
{ a: xrefA, b: xrefB } without @. Tree B never reuses tree A's xrefs.
```

## Reproduce

```sh
npm ci
npm run evaluate        # held-out seeds, rewrites docs/RESULTS.md (same as npx tsx scripts/evaluate.ts)
npm run evaluate:train  # training seeds used for tuning, prints only
node --import tsx scripts/stress.ts
```
