import { useEffect, useRef } from "react";
import type { Candidate } from "../core/types";
import { pct, personLabel } from "./format";

interface Props {
  queue: Candidate[];
  selectedId: string | null;
  fresh: Set<string>;
  onSelect: (id: string) => void;
}

export function Queue({ queue, selectedId, fresh, onSelect }: Props) {
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  return (
    <nav className="panel queue" aria-labelledby="queue-title">
      <h2 id="queue-title">Review queue ({queue.length})</h2>
      {queue.length === 0 ? (
        <p className="muted">No open candidates. Every suggestion has been reviewed.</p>
      ) : (
        <ol ref={listRef}>
          {queue.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className={`queue-item${fresh.has(c.id) ? " fresh" : ""}`}
                aria-current={c.id === selectedId}
                onClick={() => onSelect(c.id)}
                title={`${c.a.id} / ${c.b.id}`}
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
        </ol>
      )}
      <p className="keys muted">
        Keys: <kbd>J</kbd>/<kbd>K</kbd> move, <kbd>S</kbd> same, <kbd>N</kbd> not same
      </p>
    </nav>
  );
}
