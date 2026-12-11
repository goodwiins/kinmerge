# When should a match stay open?

The browser leaves every decision to the reviewer. **Unsure** moves a suggestion to
**Review later** for the current session. A tied score shows the other records with
that score. An empty queue can still mean that limited searches missed people.

## What changed in the experiment

The legacy benchmark keeps the original threshold and ordering. In one fictional
case it merged two unrelated husbands and then their wives. Once we forced the
wrong husband match, it still added the wrong wife.

The conservative experiment requires a unique best candidate for **both** people,
across all pages. It also requires a matching specific birthplace, an exact death
year in common or support from a trusted relative in graph mode. A decision already
present at the start of a run needs its own place or death evidence before it can
support another person. The experiment leaves both sparse and capped searches to
reviewers. In particular, a five-person shortlist can hide an equally good sixth
candidate. Reordering children or file records must never break that tie.

The legacy baseline scores name seeds with fuzzy similarities between relatives.
The conservative attribute run removes that context as well as propagation.
The attribute component contributes at most 0.75, so this run makes no decisions
at 0.85 and precision is undefined. Compare the two graph rows to isolate the
effect of abstention in graph mode.

## Held-out results at 0.5

Across ten synthetic worlds (201–210), the conservative graph policy avoided three
incorrect merges and missed two true pairs. The mean open count rose from two to
three per world. False merges in the legacy run occurred in worlds 205–207, one
each. The two additional misses were in world 208. These connected synthetic
trees do not establish reliability on real families. Keep the policy experimental.

### Legacy

| Mode | Precision | Recall | F1 | Graph-only true pairs | Initial coverage | False merges | Still open |
|---|---|---|---|---|---|---|---|
| Name seeds without propagation | 0.991 ± 0.008 | 0.785 ± 0.029 | 0.875 ± 0.017 | - | 0.785 ± 0.030 | 1.2 ± 1.0 | 3.7 ± 2.7 |
| Graph-assisted (KinMerge) | 0.998 ± 0.003 | 1.000 ± 0.000 | 0.999 ± 0.001 | 35.1 ± 6.9 | 0.785 ± 0.030 | 0.3 ± 0.5 | 2.0 ± 1.4 |

### Conservative

| Mode | Precision | Recall | F1 | Graph-only true pairs | Initial coverage | False merges | Still open |
|---|---|---|---|---|---|---|---|
| Name seeds without propagation | 0.999 ± 0.003 | 0.660 ± 0.029 | 0.795 ± 0.021 | - | 0.785 ± 0.030 | 0.1 ± 0.3 | 29.3 ± 6.5 |
| Graph-assisted (KinMerge) | 1.000 ± 0.000 | 0.999 ± 0.004 | 0.999 ± 0.002 | 35.1 ± 6.9 | 0.785 ± 0.030 | 0.0 ± 0.0 | 3.0 ± 2.6 |

The tables show means and sample standard deviations across worlds. Initial
coverage measures the share of true pairs discovered by name seeding. Open
counts are suggestions left for review. They exclude missed pairs that never
entered the queue. See the [generator and original benchmark](RESULTS.md).

## Separate controls

Counts refer to synthetic records. Browser users decide each pair themselves.
The controls use graph mode at 0.5. The forced error is excluded from the extra false merges.

| Scenario | Policy | Correct merges | Extra false merges | Open |
|---|---|---|---|---|
| Unrelated couples | legacy | N/A | 2 | 0 |
| Unrelated couples | conservative | N/A | 0 | 1 |
| Wrong husband confirmed | legacy | N/A | 1 | 0 |
| Wrong husband confirmed | conservative | N/A | 0 | 1 |
| Two identical alternatives | legacy | 1/1 | 0 | 0 |
| Two identical alternatives | conservative | 0/1 | 0 | 2 |
| Related couple with recorded town | legacy | 2/2 | 0 | 0 |
| Related couple with recorded town | conservative | 2/2 | 0 | 0 |
| Isolated surname change | legacy | 0/1 | 0 | 0 |
| Isolated surname change | conservative | 0/1 | 0 | 0 |

The indistinguishable alternatives have an arbitrary truth label. A correct
choice by the legacy policy in this ordering is a guess. An isolated surname
change has no matching name key or confirmed relative, so neither policy finds it.

## Training seeds 101–105 at 0.5

### legacy

| Mode | Precision | Recall | F1 | Graph-only true pairs | Initial coverage | False merges | Still open |
|---|---|---|---|---|---|---|---|
| Name seeds without propagation | 0.980 ± 0.014 | 0.792 ± 0.056 | 0.875 ± 0.031 | - | 0.796 ± 0.057 | 2.6 ± 2.1 | 3.2 ± 1.1 |
| Graph-assisted (KinMerge) | 0.995 ± 0.008 | 1.000 ± 0.000 | 0.998 ± 0.004 | 31.8 ± 8.7 | 0.796 ± 0.057 | 0.8 ± 1.3 | 1.8 ± 2.5 |

### conservative

| Mode | Precision | Recall | F1 | Graph-only true pairs | Initial coverage | False merges | Still open |
|---|---|---|---|---|---|---|---|
| Name seeds without propagation | 0.988 ± 0.005 | 0.653 ± 0.067 | 0.785 ± 0.048 | - | 0.796 ± 0.057 | 1.2 ± 0.4 | 31.0 ± 7.7 |
| Graph-assisted (KinMerge) | 0.998 ± 0.006 | 0.998 ± 0.006 | 0.998 ± 0.003 | 31.8 ± 8.7 | 0.796 ± 0.057 | 0.4 ± 0.9 | 3.0 ± 2.7 |

Net change across the same worlds. Positive numbers mean fewer merges under the conservative policy.

| Mode | True merges lost | False merges avoided |
|---|---|---|
| attribute | 109 | 7 |
| graph | 2 | 2 |

## Training seeds 101–105 at 0.85

### legacy

| Mode | Precision | Recall | F1 | Graph-only true pairs | Initial coverage | False merges | Still open |
|---|---|---|---|---|---|---|---|
| Name seeds without propagation | 1.000 ± 0.000 | 0.468 ± 0.041 | 0.637 ± 0.039 | - | 0.796 ± 0.057 | 0.0 ± 0.0 | 71.8 ± 21.8 |
| Graph-assisted (KinMerge) | 1.000 ± 0.000 | 0.991 ± 0.008 | 0.995 ± 0.004 | 31.0 ± 8.6 | 0.796 ± 0.057 | 0.0 ± 0.0 | 4.0 ± 4.7 |

### conservative

| Mode | Precision | Recall | F1 | Graph-only true pairs | Initial coverage | False merges | Still open |
|---|---|---|---|---|---|---|---|
| Name seeds without propagation | N/A (0) | 0.000 ± 0.000 | N/A (0) | - | 0.796 ± 0.057 | 0.0 ± 0.0 | 186.2 ± 28.9 |
| Graph-assisted (KinMerge) | 1.000 ± 0.000 | 0.988 ± 0.006 | 0.994 ± 0.003 | 31.0 ± 8.6 | 0.796 ± 0.057 | 0.0 ± 0.0 | 4.8 ± 4.2 |

Net change across the same worlds. Positive numbers mean fewer merges under the conservative policy.

| Mode | True merges lost | False merges avoided |
|---|---|---|
| attribute | 366 | 0 |
| graph | 2 | 0 |

## Reproduce

Run these after `npm ci`. Training uses seeds 101–105 only. The last command
compares both policies on the held-out set without changing the published file.

```sh
node --import tsx scripts/compare.ts --controls
node --import tsx scripts/compare.ts --train
node --import tsx scripts/compare.ts --train --strong
node --import tsx scripts/compare.ts
```
