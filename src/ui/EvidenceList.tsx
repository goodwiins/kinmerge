import type { Evidence } from "../core/types";
import { cellText } from "./format";

const MAX_ROWS = 25;

export function EvidenceList({ evidence }: { evidence: Evidence[] }) {
  return (
    <details className="evidence">
      <summary>Show Cypher ({evidence.length} {evidence.length === 1 ? "query" : "queries"})</summary>
      {evidence.length === 0 && <p className="muted">The engine recorded no queries for this suggestion.</p>}
      {evidence.map((ev, i) => (
        <div key={i} className="evidence-item">
          <h4>{ev.title}</h4>
          <pre className="cypher">{ev.cypher.trim()}</pre>
          {Object.keys(ev.params).length > 0 && (
            <>
              <p className="label">Parameters</p>
              <pre className="params">{JSON.stringify(ev.params, null, 2)}</pre>
            </>
          )}
          <RowsTable rows={ev.rows} />
        </div>
      ))}
    </details>
  );
}

function RowsTable({ rows }: { rows: Evidence["rows"] }) {
  if (rows.length === 0) return <p className="muted">No rows.</p>;
  const shown = rows.slice(0, MAX_ROWS);
  const columns = [...new Set(shown.flatMap((r) => Object.keys(r)))];
  return (
    <div className="table-wrap">
      <table className="rows">
        <caption className="label">
          {rows.length} {rows.length === 1 ? "row" : "rows"}
          {rows.length > MAX_ROWS ? `, first ${MAX_ROWS} shown` : ""}
        </caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} scope="col">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((r, i) => (
            <tr key={i}>
              {columns.map((c) => (
                <td key={c}>{cellText(r[c])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
