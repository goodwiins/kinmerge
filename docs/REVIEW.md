# KinMerge review

Reviewed against commit `8769d36`, including the earlier edge-case suite in `tests/edge.test.ts`.

## Architecture

The React app sends typed requests through `src/client.ts` to a worker that owns the in-memory Relate database. Node tests and evaluation use the same engine. Keep this boundary. It lets the browser stay responsive while the test suite exercises real Cypher queries. The demo truth file is used for evaluation and the guide uses fixed IDs. Users who load their own files get the same matching code.

The main maintenance risk is duplicated state. The worker owns candidate status and graph evidence, while React keeps snapshots for pagination, notices and pending downloads. Every decision can invalidate these snapshots. A future improvement would be a single worker response containing a revision, the current review page and changed flags. This would also reduce message traffic on large trees.

## Findings addressed

| Scenario | Result after the fix |
| --- | --- |
| Prepare an export with warnings, then undo a merge | The pending download clears when the review refreshes. |
| Confirm both parents and undo the first | A child suggested through the first parent keeps the second parent as evidence. Undoing both removes the unsupported open suggestion. |
| Merge a longer maiden name with a shorter married name | The married label stays with the matching surname. Duplicate names retain a type supplied by only one tree. |
| Reject a newly discovered pair and reject another | A stale pinned copy can no longer put the first pair back in the queue. |
| Reject parents under review | The flag panel refreshes along with the count. |
| Leave the suggested demo card or reject it | The guide pauses or explains how to restart. Decisions require the displayed card to match the selected ID. |

## Verification and remaining limits

- Run `npm ci`, `npm test`, `npm run build` and `npm run evaluate` with Node 22 or later. The ten held-out synthetic worlds reproduced the results in [RESULTS.md](RESULTS.md).
- In Chromium, load the demo, compare the cousins, return to Richard and confirm him. Inspect Mary's Cypher and confirm Mary and George. Prepare export, undo George, confirm him again and download. Expect 485 individuals. Reject Margaret and another pair. Margaret should stay out of the queue.
- Check the comparison table, expanded query results and decision controls at 320, 390, 768, 1024 and 1360 CSS pixels. The results table scrolls within the card.
- Browser verification covered Chromium. Safari and Firefox remain unverified. The benchmark measures synthetic records. Unsupported GEDCOM data such as sources and media is omitted, so retain the original files. Explicit rejections require a reload to reverse.
