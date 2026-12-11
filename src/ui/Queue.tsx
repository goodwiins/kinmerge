import { useEffect, useRef } from "react";
import type { Candidate } from "../core/types";
import { personLabel } from "./format";
import { QUEUE_PAGE } from "./logic";

interface Props {
  /** The active list, best first. */
  queue: Candidate[];
  /** All open candidates in the engine. */
  total: number;
  limited: boolean;
  /** Open candidates outside the fetched page and pinned rows. */
  more: number;
  deferredCount: number;
  reviewingLater: boolean;
  onReviewLater: () => void;
  onBack: () => void;
  selectedId: string | null;
  fresh: Set<string>;
  /** A decision or fetch is running. */
  busy: boolean;
  onSelect: (id: string) => void;
  onShowMore: () => void;
}

export function Queue({
  queue, total, limited, more, deferredCount, reviewingLater, onReviewLater, onBack,
  selectedId, fresh, busy, onSelect, onShowMore,
}: Props) {
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selectedId, reviewingLater]);

  return (
    <nav className="panel queue" aria-labelledby="queue-title" aria-busy={busy}>
      <h2 id="queue-title">
        {reviewingLater ? `Review later (${deferredCount})` : `Review queue (${total} open)`}
        {busy && <span className="spinner" role="status" aria-label="Working" />}
      </h2>
      {deferredCount > 0 && (
        <button type="button" className="small queue-switch" onClick={reviewingLater ? onBack : onReviewLater} disabled={busy}>
          {reviewingLater ? "Back to ready" : `Review later (${deferredCount})`}
        </button>
      )}
      {queue.length === 0 ? (
        <p className="muted">
          {total > 0 ? "All pairs on this page are deferred." :
            limited ? "No open suggestions. Some records had limited searches." :
            "No open candidates. Every suggestion has been reviewed."}
        </p>
      ) : (
        <ol ref={listRef}>
          {queue.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className={`queue-item${fresh.has(c.id) ? " fresh" : ""}`}
                aria-current={c.id === selectedId}
                onClick={() => onSelect(c.id)}
                title={`${personLabel(c.a)} / ${personLabel(c.b)} (${c.a.id} / ${c.b.id})`}
              >
                <span className="q-names">
                  <span>{personLabel(c.a)}</span>
                  <span className="muted">{personLabel(c.b)}</span>
                </span>
                <span className="q-meta">
                  <span className={c.score.total >= 0.85 ? "q-score strong" : "q-score"} title="Match score">
                    <span className="score-label">Match score </span>{c.score.total.toFixed(2)}
                  </span>
                  {c.source === "graph" && <span className="badge graph">graph</span>}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {!reviewingLater && more > 0 && (
        <div className="queue-more">
          <button type="button" className="small" onClick={onShowMore} disabled={busy}>
            Show {Math.min(QUEUE_PAGE, more)} more ({more} not shown)
          </button>
        </div>
      )}
      <p className="keys muted">
        Keys: <kbd>J</kbd>/<kbd>K</kbd> move, <kbd>S</kbd> same, <kbd>N</kbd> not same, <kbd>U</kbd> undo last merge
      </p>
    </nav>
  );
}
