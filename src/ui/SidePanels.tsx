import { useState } from "react";
import type { Candidate, EvalResult, ExportResult, Flag } from "../core/types";
import type { KinMergeClient } from "../client";
import { errorText, pct, personLabel } from "./format";
import { QUEUE_PAGE } from "./logic";

export function FlagsPanel({ flags }: { flags: Flag[] }) {
  return (
    <section className="panel" aria-labelledby="flags-title">
      <h2 id="flags-title">Flags ({flags.length})</h2>
      {flags.length === 0 ? (
        <p className="muted">No flags. KinMerge checks parents and dates after every merge.</p>
      ) : (
        <ul className="flags">
          {flags.map((f, i) => (
            <li key={i}>
              <span className="badge warn">{f.kind}</span> {f.message}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Every accepted merge, each with an Undo button. Shows one page at a time. */
export function AcceptedPanel({
  accepted,
  busy,
  onUndo,
}: {
  accepted: Candidate[];
  busy: boolean;
  onUndo: (c: Candidate) => void;
}) {
  const [limit, setLimit] = useState(QUEUE_PAGE);
  const shown = [...accepted].sort((a, b) => Number(!!b.needsReview) - Number(!!a.needsReview)).slice(0, limit);
  return (
    <section className="panel" aria-labelledby="accepted-title">
      <h2 id="accepted-title">Accepted ({accepted.length})</h2>
      {accepted.length === 0 ? (
        <p className="muted">No merges yet. Merges you accept are listed here and can be undone.</p>
      ) : (
        <ul className="accepted">
          {shown.map((c) => (
            <li key={c.id}>
              <span className="acc-names">
                {personLabel(c.a)} = {personLabel(c.b)}
                {c.source === "graph" && <span className="badge graph">graph</span>}
                {c.needsReview && (
                  <span>
                    <span className="badge warn">Review after undo</span> No independently confirmed relative still supports this merge.
                  </span>
                )}
              </span>
              <button type="button" className="small" onClick={() => onUndo(c)} disabled={busy}>
                Undo
              </button>
            </li>
          ))}
          {accepted.length > shown.length && (
            <li>
              <button type="button" className="small" onClick={() => setLimit((n) => n + QUEUE_PAGE)}>
                Show {Math.min(QUEUE_PAGE, accepted.length - shown.length)} more
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

export interface GraphGain {
  /** True pairs in the demo truth file. */
  truthTotal: number;
  /** Accepted true pairs. */
  merged: number;
  /** Accepted true pairs whose candidate came from graph propagation, not name matching. */
  viaGraph: number;
}

export function ResultsPanel({ result, gain }: { result: EvalResult | null; gain: GraphGain | null }) {
  return (
    <section className="panel" aria-labelledby="results-title">
      <h2 id="results-title">Results against the demo truth</h2>
      {gain && (
        <p className="headline">
          You merged <strong>{gain.merged}</strong> of {gain.truthTotal} true pairs.{" "}
          <strong className="graph-text">{gain.viaGraph}</strong> of them were found only through relatives: name
          matching never suggested them.
        </p>
      )}
      {!result ? (
        <p className="muted">Computing…</p>
      ) : (
        <>
          <dl className="results">
            <div><dt>Precision</dt><dd>{result.precision === null ? "N/A" : pct(result.precision)}</dd></div>
            <div><dt>Recall</dt><dd>{result.recall === null ? "N/A" : pct(result.recall)}</dd></div>
            <div><dt>True positives</dt><dd>{result.truePositives}</dd></div>
            <div><dt>False positives</dt><dd>{result.falsePositives}</dd></div>
            <div><dt>False negatives</dt><dd>{result.falseNegatives}</dd></div>
          </dl>
          <p className="muted">Synthetic data only. Recall counts every true pair, including ones not yet reviewed.</p>
        </>
      )}
      <p className="muted">
        The legacy benchmark in <span className="mono">docs/RESULTS.md</span> used 10 held-out synthetic worlds
        and a threshold of 0.5. Recall was 0.785 without propagation. With graph propagation recall was 1.00 at precision 0.998,
        and about 35 true pairs per world were found only through relatives.
      </p>
    </section>
  );
}

function download(text: string, fileName: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const FILE_NAME = "kinmerge-merged.ged";

export function ExportPanel({ client, locked }: { client: KinMergeClient; locked: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<ExportResult | null>(null);
  const [done, setDone] = useState(false);

  async function prepare() {
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      const res = await client.exportGedcom();
      if (res.warnings.length === 0) {
        download(res.text, FILE_NAME);
        setDone(true);
      } else setPending(res);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="export-title">
      <h2 id="export-title">Export</h2>
      <p className="muted">One GEDCOM file with confirmed duplicates merged.</p>
      {!pending && (
        <button type="button" onClick={prepare} disabled={busy || locked}>
          {busy ? "Preparing…" : "Export merged GEDCOM"}
        </button>
      )}
      {pending && (
        <div role="alert">
          <p>Before you download, note these warnings:</p>
          <ul className="warnings">
            {pending.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
          <div className="actions">
            <button
              type="button"
              className="primary"
              disabled={locked}
              onClick={() => {
                download(pending.text, FILE_NAME);
                setPending(null);
                setDone(true);
              }}
            >
              Download {FILE_NAME}
            </button>
            <button type="button" onClick={() => setPending(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {done && <p className="ok" role="status">Saved {FILE_NAME}.</p>}
      {error && <p className="error" role="alert">Export failed: {error}</p>}
    </section>
  );
}
