import type { CandidateDetail, PersonView } from "../core/types";
import { EvidenceList } from "./EvidenceList";
import { NeighbourhoodSvg } from "./NeighbourhoodSvg";
import { fullName, pct, signed } from "./format";

interface Props {
  detail: CandidateDetail | null;
  loading: boolean;
  error: string | null;
  deciding: boolean;
  queueEmpty: boolean;
  limited: boolean;
  reviewingLater: boolean;
  onToggleDeferred: () => void;
  onSame: () => void;
  onNotSame: () => void;
}

type Field = [label: string, get: (p: PersonView) => string | number | null];

const FIELDS: Field[] = [
  ["Given name", (p) => p.given || null],
  ["Surname", (p) => p.surname || null],
  ["Suffix", (p) => p.nameSuffix || null],
  ["Other names", (p) => (p.altNames && p.altNames.length > 0 ? p.altNames.join("; ") : null)],
  ["Sex", (p) => (p.sex === "U" ? null : p.sex)],
  ["Born", (p) => p.birthDate ?? p.birthYear],
  ["Birth place", (p) => p.birthPlace],
  ["Died", (p) => p.deathDate ?? p.deathYear],
  ["Death place", (p) => p.deathPlace],
];

const OPTIONAL = new Set(["Suffix", "Other names"]);

function norm(v: string | number | null): string {
  return v === null ? "" : String(v).trim().toLowerCase();
}

export function CandidateCard({
  detail, loading, error, deciding, queueEmpty, limited, reviewingLater, onToggleDeferred, onSame, onNotSame,
}: Props) {
  if (error) {
    return (
      <section className="panel card" aria-live="polite">
        <p className="error" role="alert">Could not load this candidate: {error}</p>
      </section>
    );
  }
  if (!detail) {
    return (
      <section className="panel card" aria-live="polite">
        <p className="muted">{loading
            ? "Loading candidate…"
            : queueEmpty
              ? limited ? "Some records had limited searches. Check the load report before exporting."
                : "Nothing left to review. Export the merged tree below."
              : "Open Review later in the queue to revisit deferred pairs."}</p>
      </section>
    );
  }

  const { a, b, score } = detail;
  return (
    <section className={`panel card${loading ? " stale" : ""}`} aria-labelledby="card-title" aria-busy={loading}>
      <header className="card-head">
        <h2 id="card-title">
          Is <span className="tree-a">{fullName(a)}</span> the same person as <span className="tree-b">{fullName(b)}</span>?
        </h2>
        {detail.source === "graph" && (
          <p className="badge graph big">Found via graph{detail.anchorLabel ? `: ${detail.anchorLabel}` : ""}</p>
        )}
      </header>

      {!!detail.tiedAlternatives?.length && (
        <details className="warn-text">
          <summary>Same score for {detail.tiedAlternatives.length} other {detail.tiedAlternatives.length === 1 ? "record" : "records"}. Compare before deciding.</summary>
          <ul className="warnings">
            {detail.tiedAlternatives.map(id => <li key={id}>{detail.alternativeLabels?.[id] ?? id}</li>)}
          </ul>
        </details>
      )}
      <table className="compare">
        <thead>
          <tr>
            <th scope="col">Field</th>
            <th scope="col">Tree A <span className="mono muted">{a.xref}</span></th>
            <th scope="col">Tree B <span className="mono muted">{b.xref}</span></th>
          </tr>
        </thead>
        <tbody>
          {FIELDS.map(([label, get]) => {
            const va = get(a);
            const vb = get(b);
            // Rows for optional name parts appear only when a side has them.
            if (va === null && vb === null && OPTIONAL.has(label)) return null;
            const cls = va === null || vb === null ? (va === vb ? "" : "missing") : norm(va) === norm(vb) ? "same" : "diff";
            return (
              <tr key={label} className={cls}>
                <th scope="row">{label}</th>
                <td>{va ?? "—"}</td>
                <td>{vb ?? "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="legend muted">
        <span className="swatch diff" /> differs <span className="swatch missing" /> missing on one side
      </p>

      <div className="score">
        <div
          className="scorebar"
          role="meter"
          aria-valuemin={0}
          aria-valuemax={1}
          aria-valuenow={score.total}
          aria-label="Match score"
        >
          <div className={score.total >= 0.85 ? "fill strong" : "fill"} style={{ width: pct(score.total) }} />
          <span className="tick" style={{ left: "50%" }} title="Suggest threshold" />
          <span className="tick" style={{ left: "85%" }} title="Strong threshold" />
        </div>
        <p className="score-nums">
          <span>attributes {score.attr.toFixed(2)}</span>
          <span>context {signed(score.ctx)}</span>
          <strong>Match score {score.total.toFixed(2)}</strong>
        </p>
      </div>

      {score.reasons.length > 0 && (
        <ul className="reasons">
          {score.reasons.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      )}

      <div className="hoods">
        <figure>
          <figcaption>Tree A</figcaption>
          <NeighbourhoodSvg hood={detail.left} side="Tree A" />
        </figure>
        <figure>
          <figcaption>Tree B</figcaption>
          <NeighbourhoodSvg hood={detail.right} side="Tree B" />
        </figure>
      </div>
      <p className="legend muted">
        <span className="swatch matched" /> relative already matched in the other tree
      </p>

      <div className="actions">
        <button type="button" className="same" onClick={onSame} disabled={deciding || detail.status !== "open"}>
          Same <kbd>S</kbd>
        </button>
        <button type="button" className="notsame" onClick={onNotSame} disabled={deciding || detail.status !== "open"}>
          Not same <kbd>N</kbd>
        </button>
        <button type="button" onClick={onToggleDeferred} disabled={deciding || detail.status !== "open"}>
          {reviewingLater ? "Return to queue" : "Unsure"}
        </button>
        {deciding && (
          <span className="muted" role="status">
            <span className="spinner" aria-hidden="true" /> Working…
          </span>
        )}
      </div>

      <EvidenceList evidence={detail.evidence} />
    </section>
  );
}
