import { useEffect, useRef } from "react";
import type { Candidate } from "../core/types";
import { pct, personLabel } from "./format";
import { QUEUE_PAGE } from "./logic";

interface Props {
  /** The open candidates fetched so far, best first (a page, not the whole list). */
  queue: Candidate[];
  /** All open candidates in the engine. */
  total: number;
  selectedId: string | null;
  fresh: Set<string>;
  /** A decision or fetch is running. */
  busy: boolean;
  onSelect: (id: string) => void;
  onShowMore: () => void;
}

export function Queue({ queue, total, selectedId, fresh, busy, onSelect, onShowMore }: Props) {
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  // The queue holds the fetched page plus a few pinned candidates (just unlocked or
  // just reopened), so it can be slightly longer than the page; total is the true count.
  const shown = Math.min(queue.length, total);
  const more = total - shown;

  return (
    <nav className="panel queue" aria-labelledby="queue-title" aria-busy={busy}>
      <h2 id="queue-title">
        Review queue ({shown < total ? `${shown} of ${total}` : total})
        {busy && <span className="spinner" role="status" aria-label="Working" />}
      </h2>
      {queue.length === 0 ? (
        <p className="muted">
          {total > 0 ? "Loading the queue…" : "No open candidates. Every suggestion has been reviewed."}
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
                  <span className={c.score.total >= 0.85 ? "q-score strong" : "q-score"}>{pct(c.score.total)}</span>
                  {c.source === "graph" && <span className="badge graph">graph</span>}
                </span>
              </button>
            </li>
          ))}
          {more > 0 && (
            <li className="queue-more">
              <button type="button" className="small" onClick={onShowMore} disabled={busy}>
                Show {Math.min(QUEUE_PAGE, more)} more ({more} not shown)
              </button>
            </li>
          )}
        </ol>
      )}
      <p className="keys muted">
        Keys: <kbd>J</kbd>/<kbd>K</kbd> move, <kbd>S</kbd> same, <kbd>N</kbd> not same, <kbd>U</kbd> undo last merge
      </p>
    </nav>
  );
}
