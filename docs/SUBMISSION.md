# KinMerge

## Pitch

Two relatives record the same woman as Mary Holt and Mary Baker. Confirm her husband once and KinMerge finds her through their family connections, entirely in your browser.

## What it does

KinMerge compares two GEDCOM family trees. Review a possible match, inspect the relatives and decide whether to merge. Each confirmation can uncover more people, even when surnames differ. Family relationships can also count against a match. In the demo, two cousins named George Baker were both born in 1894. Confirming one father lowers the score for the wrong pairing from 0.34 to 0.24.

Choose **Unsure** to revisit an ambiguous match. Undoing a merge highlights any accepted matches that lost their supporting evidence. Review conflicts before downloading a merged GEDCOM. The database lives in a browser worker. Family files stay on the device and the session ends when the tab closes.

## Try it

- [Working demo with synthetic trees](https://goodwiins.github.io/kinmerge/#demo)
- [Public source and setup](https://github.com/goodwiins/kinmerge)

Press **S** on Richard Baker. Compare Mary Holt with Mary Baker and open **Show Cypher** to see the supporting records. Confirm Mary and then George to find Margaret. Review the export warning before downloading. No account, server setup or API key is needed. To run locally, use Node.js 22 or later, run `npm ci` and `npm run dev`, and open the printed address.

## How we built it

Relate by Neo4j runs via @relate/relate-wasm in a Web Worker. Parameterized Cypher loads people and families, follows parents, spouses and children across confirmed matches, checks ancestry paths and retrieves evidence. Transactions keep decisions and graph changes together. TypeScript handles name similarity, scoring and GEDCOM conversion.

We used React, Vite, TypeScript, tsx and Vitest. The demo uses synthetic data generated for KinMerge. Claude Code assisted with planning, implementation, testing and review. OpenAI Codex assisted with review, fixes, interface changes, tests and submission materials. Chromium and Playwright were used for browser checks and screenshots. The app makes no runtime AI calls.

## Results and limits

Across ten held-out synthetic worlds, the legacy benchmark with graph propagation achieved mean recall of 1.000 and precision of 0.998. The baseline without propagation reached 0.785 recall and 0.991 precision. The graph alone proposed an average of 35.1 additional true pairs per world. These results describe the generator. Real records can have errors the generator does not model. KinMerge supports a subset of GEDCOM, so keep the originals and review the import report.

[Benchmark and reproduction steps](https://github.com/goodwiins/kinmerge/blob/main/docs/RESULTS.md)
