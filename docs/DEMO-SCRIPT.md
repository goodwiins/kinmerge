# Demo script (about 2 minutes)

Data: the built-in demo, `public/demo` from `npx tsx scripts/make-demo.ts 1`. All people are
fictional. Every number and name below is checked by `tests/demo-story.test.ts`; if you change
the generator or the scores, regenerate seed 1 and update this file and that test together.

## 0:00 - The problem (15 s)

Two relatives each built a family tree. Tree A has 256 people, tree B has 232. About 170 people
are in both, but with different spellings, nicknames, missing dates, and wives recorded under
their maiden name in one tree and their married name in the other.

## 0:15 - Load (15 s)

Click **Load demo trees** (or open the app with `#demo` at the end of the URL, which loads it
straight away). One line sums up the load: A 256 people, B 232. Name matching (Cypher on Relate,
in the browser) finds **242 starting candidates**; **100 of them are strong** (score 85% or more).
Every queue row shows names and lifespans.

## 0:30 - The cousin trap (20 s)

Point at the low end of the queue: **George Baker (1894-1939)** in tree A against
**George Baker (1894-1965)** in tree B. Same name, same birth year: a name matcher would merge
them. They are first cousins, both named after their grandfather George Baker (1822).
KinMerge scores the pair at 34%: the attribute score is 86%, but the card says
"death years differ: 1939 / 1965", which sets the context score to -0.30.

## 0:50 - Accept one ancestor (30 s)

The app has already selected **Richard Baker (1857-1913)**, A:I47 and B:I1014, score 99%, and a
blue "Guided demo" banner sits above his card. Same name, years and place in both trees.
Press **S** (Same).

Notice: "Unlocked 1 new candidate through relatives, rescored 11 pairs". The app opens the new
candidate at once, highlighted green in the queue:

- **Mary Holt (1855-1895) = Mary Baker (1855-1895)**, score 100%, badge
  "Found via graph: spouse of confirmed Richard Baker (1857)". Tree A records her maiden name,
  tree B her married name. Holt and Baker share no Soundex code, so name matching could never
  pair them. The graph walk did. Open "Show Cypher" to see the propagation and anchor queries and
  their rows.

A wrong merge is not final: the notice has an **Undo** button (or press **U**), and every merge
is listed with its own Undo in the Accepted panel.

Back on the cousin trap: it fell from 34% to 24%, with a new reason
**"fathers confirmed as different people"**. Richard Baker is now confirmed in both trees, and
only one of the two Georges is his son.

## 1:20 - The cascade (20 s)

Press **S** to confirm Mary. Her relatives are already in the queue, so the notice explains that
this merge needed no new pairs, and the banner moves on: the app selects their son
**George Baker (1894-1939)**, A:I65 and B:I1075, now at 100% because both parents are confirmed.
Press **S**.

- New, and opened at once: **Margaret Taylor (1891-1952) = Margaret Baker (1890-1952)**, 95%,
  "spouse of confirmed George Baker (1894)": again a wife found only through the graph.
- Both crossed George Baker pairs are now marked "not same" automatically: a person holds at
  most one record per tree.

## 1:40 - Results and export (20 s)

Stats bar and Results panel: "True pairs only the graph found" counts merges that name matching
never suggested (Mary so far; Margaret too once you confirm her). The Results panel also quotes the held-out benchmark
from `docs/RESULTS.md`: on 10 synthetic worlds, name-only merging reaches recall 0.78;
graph-assisted merging reaches recall 1.00 at precision 0.998, and about 36 true pairs per world
are found only through propagation. Click **Export**: one merged GEDCOM. Warnings come
first: here, that Richard and George each keep a second family as a child, because their parents
are not merged yet. Everything ran in the browser; no family data left the
machine.
