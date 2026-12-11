# KinMerge

**Merge two family trees in your browser. One confirmed ancestor unlocks the tree.**

KinMerge is an entry for the Relate hackathon (Relate by Neo4j). It runs the
[Relate](https://www.npmjs.com/package/@relate/relate-wasm) graph database, compiled to
WebAssembly, inside your browser tab. Cypher follows family relationships and retrieves the evidence for each suggestion.
TypeScript scores pairs and writes the merged GEDCOM. Family files stay in the browser.

- **Live demo:** https://goodwiins.github.io/kinmerge/ (open https://goodwiins.github.io/kinmerge/#demo to load the demo trees at once)
- [Two-minute walkthrough](docs/DEMO-SCRIPT.md) · [Benchmark](docs/RESULTS.md) · [Edge cases and policy comparison](docs/POLICIES.md)
- **Licence:** MIT ([LICENSE](LICENSE))
- **GitHub topic:** `relate`

Started on Dec 8 2026 for the Relate hackathon; all code in this repository is new.

![Mary Holt and Mary Baker connected through their confirmed spouse](docs/img/mary.png)

[Compare two cousins born in the same year](docs/img/cousins.png) · [Inspect Cypher and returned rows](docs/img/cypher.png)

## The problem

Two relatives each build a family tree. Most people appear in both, but written differently:
nicknames (Wm, Jno), spelling variants (Smith, Smyth), missing dates, and, most of all, women
recorded under their maiden name in one tree and their married name in the other. Name matching
finds the easy duplicates and cannot find the hard ones, because "Mary Holt" and "Mary Baker"
share nothing a name matcher can use.

KinMerge starts from a few strong name matches. Every match you confirm walks the graph: the
parents, spouses and children of the confirmed person become new candidates, even when their
names share nothing. Confirmed relatives also count against look-alikes: two cousins with the
same name and birth year are kept apart because their fathers are confirmed to be different
people.

## Try it in 30 seconds

1. Open the live demo and click **Load demo trees** (no account, no API keys, nothing to install).
2. **Richard Baker (1857-1913)** is already selected, with a "Guided demo" banner. Press
   **S** (Same person).
3. The app opens the pair this merge unlocked: **Mary Holt = Mary Baker**, badge
   "Found via graph: spouse of confirmed Richard Baker (1857)". No name matcher could pair
   them. Open **Show Cypher** on the card to see the exact queries and the rows they returned.
4. Press **S** again for Mary, then **S** for their son George Baker (1894-1939): his wife
   Margaret Taylor = Margaret Baker appears the same way, and the cousin-trap pairs (two
   George Bakers born 1894) are set to "not same" automatically.

Use **Unsure** to keep a pair open. **Review later** brings it back until you reload the
trees or close the tab. A tied score opens a list of competing records on the card.
The match score ranks evidence on a 0–1 scale. It does not estimate a probability.

Keys: **J**/**K** move through the queue, **S** same, **N** not same, **U** undo the last
merge. Holding a key down does not repeat it, and S and N only act on the card that is on
screen. The full 2-minute
walk-through is in [docs/DEMO-SCRIPT.md](docs/DEMO-SCRIPT.md), and
`tests/demo-story.test.ts` checks every name and number in it.

## Run locally

Needs Node.js 22 or newer (tested with Node 24). No API keys or accounts.

```sh
npm install          # or: npm ci
npm run dev          # open the printed localhost URL, then click "Load demo trees"
npm test             # Vitest; Relate runs in Node through initSync
npx tsx scripts/evaluate.ts   # held-out evaluation, rewrites docs/RESULTS.md (also: npm run evaluate)
```

Other commands:

```sh
npm run build && npm run preview   # production build in dist/, served locally
npm run evaluate:train             # the training seeds used to tune the scores (prints only)
npm run demo-data                  # regenerate public/demo (seed 1); then update the demo script and its test
```

The GitHub Pages workflow in `.github/workflows/pages.yml` runs the tests, builds, and deploys
`dist/` (Settings > Pages > Source: GitHub Actions). Vite is set to `base: "./"`, so the build
works from any sub-path.

## How it uses Relate

The app uses **in-memory** Relate in a browser worker so private family records
stay local and disappear when the tab closes. Cypher follows family relationships
and records match decisions. The browser never saves a database to disk.

### Where the data lives

For reviewers, [data/demo.rl](data/demo.rl) is a separate **single-file Relate store**
made from the two fictional files in [public/demo](public/demo). It captures the
guided demo just after Richard is confirmed. All 488 person records remain in
the graph. Mary Holt and Mary Baker are now an open match discovered through
the graph. Watch the [83-second recording](https://kinmerge-demo.woodsy-morel-1828.chatgpt.site/)
to see this step in the browser.

To inspect the snapshot from the repository root with Node 22 or newer, run
the following optional commands. The native Relate package is only used by
the inspection script.

```sh
npm ci
npm install --no-save --package-lock=false @relate/relate@1.6.0
node --import tsx scripts/demo-store.mjs
node --import tsx scripts/demo-store.mjs --build
```

The first script command opens the committed file read-only. The second
verifies the sample file hashes, rebuilds a fresh store under `scratch/`
using the KinMerge engine, closes it and reopens it read-only. Both commands
check the record count and the following query. Expect Holt, Baker, graph, open.

```cypher
MATCH (a:Person {id:'A:I61'})-[m:MAYBE_SAME]->(b:Person {id:'B:I1176'})
RETURN a.surname AS first, b.surname AS second, m.source AS source, m.status AS status
```

## How it works

1. **Load.** Both GEDCOM files are parsed by our own parser and written into Relate with
   `UNWIND $rows ... CREATE`, in one transaction per tree. Relate runs in a module Web Worker,
   in memory.
2. **Name seeding.** One Cypher query reads every person's name keys; pairs are formed per key.
   A key is the Soundex of the surname (particles such as van, de, al dropped; Kohen/Cohen,
   Katharina/Catharina folded together) and of the first given name, for the primary name and
   every alternate name. Weaker keys also pair a surname whose particles are written joined or
   apart ("van der Berg" / "Vandenberg" / "Vanderberg") and a name written family name first in
   one tree ("Wang /Xiuying/" / "Xiuying /Wang/"; such a pair is scored the right way round and
   never shown as strong). Birth intervals must be within two years when known. Sex conflicts block name seeds.
   Placeholder given names (Living, Private, N.N., Mrs., Not Known, Unbekannt, Inconnu, Baby
   Girl, Fnu, X, "?" ...) do not seed. Above 400 people per key, the search keeps up to five
   partners per person for that key. Records with unknown or open-ended dates need a specific
   matching birthplace for that search. The import report counts affected people once.
   Confirming a relative can still reveal a pair outside the shortlist.
3. **Scoring.** Each pair gets an attribute score and a context score (below).
4. **Review.** You confirm (S) or reject (N) the best candidates. Every merge can be undone:
   press **U** or **Undo** on the notice right after it, or use **Undo** next to it in the
   Accepted panel. If undo removes the last supporting path for an accepted graph match,
   the decision stands. **Review after undo** identifies it in Accepted and a warning appears
   before export. Restoring support clears the warning.
5. **Propagation on every accept (Cypher).** The parents, spouses and children of the
   confirmed person in both trees are paired by family role (husband, wife, child), with no name
   blocking; a sex typo does not stop a spouse pairing, it only lowers the score. New pairs
   become `graph` candidates with the confirmed pair as their anchor, and open candidates around
   them are rescored. When a family role would require more than 2,500 comparisons,
   each relative in tree A gets up to five suggestions from that role. These limited
   searches also appear in the import report.
6. **Checks.** Before an accept, KinMerge refuses a merge that would make someone their own
   ancestor, or put two records of one tree into one person. After an accept it raises review
   flags: two birth fathers or two birth mothers (parents are found by their HUSB/WIFE role,
   not by SEX; adoptive and foster links do not count), a child born before a parent was 12, a
   child born more than a year after the father died or after the mother died, a merged record
   that dies before it is born or lives more than 110 years, and merged records whose birth or
   death years are 2 or more years apart. Pairs that a merge makes impossible (a person and
   their own descendant) leave the queue at once.
7. **Export.** One merged GEDCOM: one INDI per merged person, and every source family kept
   (couples, one-parent families, sibling-only families, adoptive families with their `PEDI`).
   For merged people the most precise date and place win; every conflicting value is listed in
   the warnings with both values and the one kept. Warnings (unsupported tags, conflicts, people
   who keep a second family as a child) are shown before the download.

## How KinMerge uses Relate

- **`@relate/relate-wasm` 1.6.0 in a module Web Worker** (`src/worker.ts`):
  `import wasmUrl from "@relate/relate-wasm/relate_bg.wasm?url"`, then
  `await init({ module_or_path: wasmUrl })` and `new RelateDb()`. In memory, no server. If the
  WebAssembly module traps, the page replaces the whole worker and asks you to reload the trees.
- **The same engine in Node** for tests and scripts, through `initSync`
  (`src/core/node-relate.ts`). The evaluation numbers come from the same Cypher the app runs.
- **Cypher features used:** parameterised queries; `UNWIND $rows ... CREATE` bulk loads;
  `CREATE INDEX FOR (p:Person) ON (p.id)` (also `p.cid`, `p.sx`, `Family.id`);
  variable-length `shortestPath((x)-[:PARENT_OF|SAME_AS*1..60]->(y))` for the ancestor check;
  `UNION ALL`; `OPTIONAL MATCH`; map projection `m {.*}`; `collect(DISTINCT ...)`; list
  predicates `any(...)`; `CASE`; `startNode(r)` and `type(r)`; explicit transactions (`begin`,
  `commit`, `rollback` in `src/core/db.ts`).
- **Connected context.** Cypher retrieves relatives, confirmed matches, ancestry paths and
  candidate edges. TypeScript combines those results with string similarity and date comparisons,
  checks constraints and assembles GEDCOM records from the graph.
- **Evidence.** Open **Show Cypher** to inspect the evidence queries, parameters and up to
  25 rows per query. The separate engine method `query()` runs read-only queries in a
  transaction that always rolls back.

## Graph model

```
(:Person {id, tree, xref, given, surname, sex, by, bp, dy, dp, sx, gx, cid})
    id = "A:I12"; tree = 'A' | 'B'; sex = 'M' | 'F' | 'U'
    by/dy = birth/death year; bp/dp = birth/death place
    sx/gx = Soundex of surname/given name; cid = cluster id (starts as id)
(:Family {id, tree, xref, my})                       my = marriage year

(:Person)-[:SPOUSE_IN {role: 'HUSB'|'WIFE'}]->(:Family)   GEDCOM structure, kept for export
(:Person)-[:CHILD_IN]->(:Family)
(:Person)-[:PARENT_OF]->(:Person)                        derived at load, inside one tree
(:Person)-[:SPOUSE_OF]->(:Person)                        derived at load, inside one tree
(:Person)-[:MAYBE_SAME {score, attr, ctx, reasons, source, status, anchor, anchorLabel, needsReview, depth}]->(:Person)
    always from tree A to tree B; source 'name'|'graph'; status 'open'|'accepted'|'rejected'
(:Person)-[:SAME_AS]->(:Person)                          confirmed; stored in both directions
```

All records of one confirmed person share a `cid`. A cluster holds at most one record per tree.

```
 tree A                                   tree B
 Richard Baker (1857) ====SAME_AS==== Richard Baker (1857)      confirmed by you
      |                                        |
  SPOUSE_OF                                SPOUSE_OF
      |                                        |
 Mary Holt (1855)  - - -MAYBE_SAME- - -> Mary Baker (1855)      created by propagation
                      source 'graph'
```

## The Cypher behind it

For name seeding, `SEED_ROWS_CYPHER` in [match.ts](src/core/match.ts) reads both trees.
The worker builds shortlists by name, date and place in TypeScript.

```cypher
MATCH (p:Person)
RETURN p.id AS id, p.tree AS tree, p.nk AS nk, p.sx AS sx, p.gx AS gx, p.by AS by, p.bd AS bd, p.bp AS bp, p.dy AS dy, p.dd AS dd, p.sex AS sex, p.cid AS cid,
       p.given AS given
```

Propagation after an accept, `PROPAGATE_CYPHER` in [src/core/match.ts](src/core/match.ts).
There is no name blocking here, which is how Mary Holt is found as Mary Baker:

```cypher
MATCH (x:Person {cid: $cid})-[:CHILD_IN]->(:Family)<-[s:SPOUSE_IN]-(r:Person)
RETURN 'parent' AS role, x.tree AS side, s.role AS slot, x.id AS via, r.id AS id, r.sex AS sex, r.by AS by, r.bd AS bd, r.dy AS dy, r.dd AS dd, r.gx AS gx, r.cid AS cid, r.given AS given
UNION ALL
MATCH (x:Person {cid: $cid})-[:SPOUSE_IN]->(:Family)<-[s:SPOUSE_IN]-(r:Person)
WHERE r.id <> x.id
RETURN 'spouse' AS role, x.tree AS side, s.role AS slot, x.id AS via, r.id AS id, r.sex AS sex, r.by AS by, r.bd AS bd, r.dy AS dy, r.dd AS dd, r.gx AS gx, r.cid AS cid, r.given AS given
UNION ALL
MATCH (x:Person {cid: $cid})-[:PARENT_OF]->(r:Person)
RETURN 'child' AS role, x.tree AS side, null AS slot, x.id AS via, r.id AS id, r.sex AS sex, r.by AS by, r.bd AS bd, r.dy AS dy, r.dd AS dd, r.gx AS gx, r.cid AS cid, r.given AS given
```

Ancestor check, `ANCESTOR_CYPHER` in [src/core/checks.ts](src/core/checks.ts). It refuses a
merge that would make someone their own ancestor:

```cypher
MATCH (x:Person {cid: $from}), (y:Person {cid: $to})
MATCH p = shortestPath((x)-[:PARENT_OF|SAME_AS*1..60]->(y))
RETURN [n IN nodes(p) | n.id] AS path
LIMIT 1
```

`RELATIVES_CYPHER` (match.ts) fetches the relatives used for context scoring, and
`FLAG_CYPHER` (checks.ts) holds one query per review flag.

## Scoring

All constants are in `SCORE` in [src/core/score.ts](src/core/score.ts).

- **Attribute score** `attr` in [0, 1]: a weighted mean of field similarities. Weights: given
  name 0.30, surname 0.25, birth year 0.25, death year 0.10, birth place 0.10. A field missing
  on either side drops out; the sum is divided by `max(weights present, 0.8)`, so two records
  that share only a name cannot reach a full score. Names use Jaro-Winkler after nickname and
  spelling normalisation. Exact years score 1 / 0.8 / 0.5 / 0.2 for a difference of 0 / 1 / 2 / 3,
  and 0 beyond. For uncertain dates the nearest possible years determine distance.
  Bounded multi-year ranges earn at most 0.8. An open-ended date adds no positive weight.
  A sex conflict multiplies `attr` by 0.8 (a SEX typo is common) and caps the
  pair below strong.
- **Context score** `ctx` in [-0.4, 0.5], from the relatives of both records, paired one to one
  per role (confirmed pairs first): +0.25 per relative pair already confirmed as one person
  (up to +0.5); +0.08 per relative pair that only looks alike (same sex, similar given name,
  birth years within 3; up to +0.24); -0.30 when both have a father (or mother) and those are
  confirmed to be different people.
- **Contradiction gate:** if the given names differ (similarity below 0.8) or a birth or death
  year differs by more than 3, positive context is dropped and 0.30 is subtracted
  (`ctx = max(-0.4, min(ctx, 0) - 0.3)`). Relatives can support a match; they cannot outvote
  the record itself.
- Given names compare every word: different middle names are a contradiction, a missing middle
  name or an initial (E. for Elizabeth) is a weaker match, never a contradiction. Different
  name suffixes (Jr / Sr, II / III), a death more than one year before the other record's
  birth, and a merged lifespan of more than 110 years are contradictions too. These two read
  qualified dates conservatively: `BEF 1852` is 1851 at the latest, `ABT`/`CAL`/`EST` allow 2
  years either side, `AFT` and ranges allow every year they cover.
- Accepting a pair that has a contradiction is still allowed (it is your decision); the accept
  result then carries a warning, shown on the notice under the merge.
- **Caps below strong:** a sex conflict, birth years 3 or more apart, or two known birth places
  that clearly differ cap the total at 0.84 so the pair is never shown as strong. Places are
  compared by their comma parts after normalisation: a differing part before a shared one is a
  different town ("St Mary, Truro, Cornwall" / "St Mary, Penzance, Cornwall"); with a single
  shared part ("Galicia, Brody" / "Galicia, Belz") the rest is compared as a set; a place that
  only adds detail ("Dunmore" / "Saint Ulric Parish, Dunmore") agrees.
- **Total** = clamp(0.75 × attr + ctx, 0, 1), then the caps above. Strong from 0.85. Automatic merging in the
  evaluation accepts from 0.50. Graph candidates below 0.30 are not stored.
- The constants were tuned on training seeds 101-105 only (`npm run evaluate:train`) and are
  evaluated on held-out seeds 201-210.

## Results (synthetic data)

Held-out seeds 201-210 (10 synthetic worlds), mean ± standard deviation. Score constants tuned
on seeds 101-105 only. The legacy benchmark uses a threshold of 0.5. Both
modes score name seeds using the records and similarities between relatives. The graph
mode also follows confirmed relationships to discover new pairs.

| Mode | Precision | Recall | F1 | True pairs found only via graph |
|---|---|---|---|---|
| Name seeds without propagation | 0.991 ± 0.008 | 0.785 ± 0.029 | 0.875 ± 0.017 | - |
| Graph-assisted (KinMerge) | 0.998 ± 0.003 | 1.000 ± 0.000 | 0.999 ± 0.001 | 35.1 ± 6.9 |

The experimental conservative graph policy avoided three false merges across the ten worlds
and missed two additional true pairs. See the [controls and workload](docs/POLICIES.md).
Both automatic policies run in evaluation only. The browser leaves decisions to you.

**Limits**

- The data is synthetic, and its noise model was known to the people who tuned the scores.
  Real trees have errors the generator does not make (wrong parents, duplicates inside one
  tree, dates off by many years).
- Both trees are connected branches of one world, so every shared person can be reached from a
  confirmed relative. Real trees with isolated fragments will show less gain from the graph.
- Automatic merging measures the quality of the suggestions. In the app a person reviews each
  one; it is not a replacement for review.

The per-seed table, the noise model and the exact commands are in
[docs/RESULTS.md](docs/RESULTS.md). In the app, the Results panel (demo only) shows precision
and recall against the demo truth file and how many of your merges only the graph found.

## Supported GEDCOM

A GEDCOM 5.5.1 subset: `HEAD`, `CHAR`, `TRLR`, `INDI`, `FAM`, `NAME` (with `NPFX`, `GIVN`,
`NICK`, `SPFX`, `SURN`, `NSFX`, `TYPE`), `SEX`, `BIRT`, `DEAT`, `MARR`, `DATE`, `PLAC`, `FAMC`
(with `PEDI`), `FAMS`, `HUSB`, `WIFE`, `CHIL`, and `CONC`/`CONT` continuation lines.

- Only the first `BIRT`, `DEAT` and `MARR` of a record are used; extra ones are counted as
  `BIRT (extra)` and so on. The first non-empty `NAME` typed birth or maiden (otherwise the
  first non-empty `NAME`) is the main name; further `NAME` records are kept as alternate names
  with their `TYPE`, and a repeated `NAME` is kept once. A `NAME` value without slashes and
  without `GIVN`/`SURN` is read as given names only ("Mary Ann" is a double given name; the
  surname stays empty), with a load warning "NAME without /surname/ slashes".
- On export the merged person keeps tree A's own main name and its `TYPE` (a name that matched
  only as an alternate name, such as a married name, is not promoted); a fuller form of the
  same name from tree B ("Mary Ann Rowe" for "Mary Rowe") is used instead.
- Matching uses year bounds from a `DATE`, converted to the Gregorian calendar when the date
  names another calendar. The full date text (`BEF 1850`, `12 MAR 1822`, a French Republican
  date) is kept and written back on export. Dates in parentheses, B.C. dates and unknown
  calendars give no year and a load warning; their text is still written back on export.
- Export writes a value with line breaks as the first line plus `CONT` lines, and splits a line
  longer than 248 characters with `CONC`, so no raw line break reaches the file.
- Other level-0 records and other level-1 tags inside `INDI` and `FAM` (`NOTE`, `SOUR`, `OBJE`,
  `OCCU`, `RESI`, ...) are counted by tag; ignored lines deeper inside a supported tag are
  counted by path (`BIRT.SOUR`, `NAME.NOTE`). They are listed in the load report and again as
  warnings before export, and are not written to the merged file.
- Files are read as UTF-8. A `CHAR` other than UTF-8 (ANSEL, ANSI), unreadable bytes or a
  UTF-16 file give a load warning; GEDCOM 7 has not been tested.
- Cross-reference ids with characters outside letters, digits, `_` and `-` are rewritten
  (`@P|7@` becomes `P_7`) with one warning. Missing back-links (a `FAMC` without the matching
  `CHIL`, a `FAMS` without `HUSB`/`WIFE`) are repaired with a warning.
- Export: one `INDI` per merged person; families keep the `HUSB`/`WIFE` roles from the source
  files. When the two trees name different parents that
  are not merged, the child keeps both families (two `FAMC`), the export lists a warning, and
  the Flags panel shows "has 2 different fathers/mothers" once no open candidate links those
  parents.

## Privacy

- Files are read with the browser File API and parsed in a Web Worker. Relate runs in memory in
  that worker.
- Nothing is sent to any server. The only network requests are the static app itself and, when
  you click "Load demo trees", the bundled demo files. You can check this in your browser's
  DevTools, Network tab.
- No analytics, no cookies, no account, no API keys, no `localStorage` or OPFS. Closing the tab
  discards everything.
- The repository's `.gitignore` blocks `*.ged` and `*.gedcom` files (lower and upper case), so a real family
  file is not committed by accident. Only the synthetic demo data and test fixtures are
  re-included.
- Everyone in the demo is fictional, generated by `scripts/make-demo.ts`.

## What the graph adds

1. Every confirmed match propagates through parents, spouses and children in Cypher, which finds
   pairs whose names share nothing (married and maiden names): 35.1 true pairs per synthetic
   world are found only this way.
2. Context can also count against a match (fathers confirmed as different people, ancestor
   cycles refused), which defuses cousin traps.
3. It runs fully client-side on Relate WebAssembly.
4. Every suggestion shows the Cypher and the rows behind it.
5. It is measured against a baseline without propagation on held-out data.

## Built with

- [Relate](https://www.npmjs.com/package/@relate/relate-wasm) (`@relate/relate-wasm` 1.6.0)
- React 19, Vite 8, TypeScript, Vitest, tsx

No other runtime libraries: the GEDCOM parser and writer, Soundex, Jaro-Winkler, the nickname
table, the SVG neighbourhood drawing and the worker RPC are our own code.

**AI tools used.** Claude Code (Anthropic) assisted with planning, implementation, tests and review. OpenAI Codex assisted with review, fixes, UI changes, regression tests and submission materials. The app
itself calls no AI or LLM at runtime and needs no API keys.

## Project layout

```
src/core/     engine (no UI): gedcom.ts, names.ts, score.ts, match.ts, policy.ts,
              common-names.ts, engine.ts,
              checks.ts, export.ts, load.ts, db.ts, node-relate.ts, types.ts
src/worker.ts Relate + engine in a module Web Worker; src/client.ts is the page-side RPC
src/ui/       React components (queue, card, Show Cypher, panels)
scripts/      make-demo.ts (synthetic data), evaluate.ts (results table), compare.ts (controls and policies)
tests/        Vitest: parser, names, engine, RPC, demo data, demo story
docs/         RESULTS.md, POLICIES.md, DEMO-SCRIPT.md
public/demo/  the synthetic demo trees and their truth file
```

## Limits and edge cases


**What KinMerge handles**

- **Calendars.** `@#DJULIAN@`, `@#DFRENCH R@` and `@#DHEBREW@` dates (and the GEDCOM 7
  keywords) are converted to a Gregorian year for matching (`src/core/gedcom.ts`).
- **Long values.** `CONC` and `CONT` lines are joined into the line they continue
  before parsing.
- **Alternate names.** Every further `NAME` record (married name, aka) is kept and
  used for name seeding, so a woman recorded under her married name in one tree and her maiden
  name in the other can still be paired by name. The card shows them under "Other names", and
  the merged file keeps them (plus the other tree's name when it differs) as extra `NAME` records.
- **Jr. and Sr..** `NSFX`, or a suffix written at the end of the given name, is read;
  the card shows it next to the name so a father and son with the same name can be told apart,
  and different suffixes count as a contradiction.
- **Initials.** "E." or "J. Robert" is a weak match for "Elizabeth" or "John Robert",
  never a contradiction.
- **Non-Latin names.** Cyrillic and Greek are transliterated before Soundex. Scripts
  that cannot be transliterated (CJK, Hebrew, Arabic, ...) are kept as written.
- **Adoption.** `FAMC` with `PEDI` is read and stored on the child link, so an adopted
  and a birth family are not mistaken for each other (no "two fathers" flag), and `PEDI` is
  written back on export.
- **Undo.** Any accepted merge can be undone: the engine splits the person back, reopens the
  pairs the merge had set aside and puts the pair back in the queue. An undecided suggestion
  found through this merge stays open if another confirmed relative still supports it.
- **Wrong files.** A file with no people (empty, binary or the wrong format) stops the load with
  "No people found in <file>. Is it a GEDCOM file?". Load warnings are counted on the summary
  line, and character set warnings (a file that is not UTF-8) are called out, because they can
  garble names.
- **Keyboard safety.** A held key does not repeat, keys are ignored while a decision is running
  and while you type in a field or hold Ctrl, Cmd, Alt or Shift.

**What it does not handle**

- Only the GEDCOM subset above; notes, sources and media are dropped from the merged file.
- One person per tree per merged person: duplicates inside one tree are not merged.
- A "not same" decision cannot be undone yet; only merges can. Reload the trees to start over.
- ANSEL and other non-UTF-8 files are read as UTF-8 with a warning, not decoded: accented
  names stay garbled and may not match. Re-export them as UTF-8.
- Loading a tree again clears every decision for both trees (the load report says how many);
  decisions are not carried over to the new file.
- Scores are tuned on synthetic data; real-world tuning needs real (consented) tree pairs.
- Nothing is saved between sessions; export the merged GEDCOM before closing the tab.

**Size.** Measured in Node on synthetic trees of the same size on both sides
(one run on an Apple Silicon laptop; the browser worker adds message passing on top):

| People per tree | Load both | Name seeding | Candidates | Per decision (accept + refresh + next card) |
|---|---|---|---|---|
| 2,000 | 0.6 s | 0.9 s | 2,971 | 0.07-0.09 s |
| 5,000 | 1.3 s | 2.5 s | 10,601 | 0.18-0.22 s |
| 10,000 | 2.3 s | 5.0 s | 32,345 | 0.39-0.43 s |

The first flag scan after load or seeding adds about 0.4 s at 2,000 and 2.2 s at 10,000 people.
At 30,000 people per tree seeding takes about 27 s (224,903 candidates). Accepting the parent of a family with 5,000 children
takes about 8 s.
The review queue shows the best 300 open candidates at a time, with a **Show more** button and
the total count in its heading; after each decision only that page, the counts and the
accepted list are fetched again along with the flags, which can change after rejection or undo.

## Licence

MIT. See [LICENSE](LICENSE).
