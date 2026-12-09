import { useState } from "react";
import type { LoadReport } from "../core/types";
import { plural } from "./format";

interface Props {
  busy: boolean;
  reports: LoadReport[];
  seeded: number | null;
  onDemo: () => void;
  onFiles: (a: File, b: File) => void;
}

export function LoadPanel({ busy, reports, seeded, onDemo, onFiles }: Props) {
  const [fileA, setFileA] = useState<File | null>(null);
  const [fileB, setFileB] = useState<File | null>(null);

  const loaded = !busy && reports.length > 0;
  const controls = (
    <div className="load-row">
      <button type="button" className="primary" onClick={onDemo} disabled={busy}>
        Load demo trees
      </button>
      <span className="muted">or your own GEDCOM files:</span>
      <label className="file">
        Tree A
        <input type="file" accept=".ged,.GED" onChange={(e) => setFileA(e.target.files?.[0] ?? null)} disabled={busy} />
      </label>
      <label className="file">
        Tree B
        <input type="file" accept=".ged,.GED" onChange={(e) => setFileB(e.target.files?.[0] ?? null)} disabled={busy} />
      </label>
      <button type="button" onClick={() => fileA && fileB && onFiles(fileA, fileB)} disabled={busy || !fileA || !fileB}>
        Load files
      </button>
    </div>
  );

  // After a load, one summary line; the full reports and the load controls fold away
  // so the decision card stays near the top of the page.
  if (loaded) {
    return (
      <section className="panel compact" aria-label="Loaded trees">
        <p className="loaded-line">
          Loaded{" "}
          {reports.map((r, i) => (
            <span key={r.tree}>
              {i > 0 && " and "}
              <span className="mono">{r.fileName}</span> ({plural(r.people, "person", "people")})
            </span>
          ))}
          {seeded !== null && (
            <>
              . Name matching found <strong>{seeded}</strong> starting candidates.
            </>
          )}
        </p>
        <details>
          <summary>Load reports, warnings and other files</summary>
          <div className="reports">
            {reports.map((r) => (
              <ReportView key={r.tree} report={r} />
            ))}
          </div>
          {controls}
        </details>
      </section>
    );
  }

  return (
    <section className="panel" aria-labelledby="load-title">
      <h2 id="load-title">1. Load two trees</h2>
      {controls}
      {busy && <p className="status" role="status">Loading trees into Relate…</p>}
    </section>
  );
}

function ReportView({ report }: { report: LoadReport }) {
  const tags = Object.entries(report.unsupported).sort((x, y) => y[1] - x[1]);
  return (
    <div className="report">
      <h3>
        Tree {report.tree}: <span className="mono">{report.fileName}</span>
      </h3>
      <p>
        {plural(report.people, "person", "people")}, {plural(report.families, "family", "families")}
      </p>
      {tags.length > 0 && (
        <p className="muted">
          Unsupported tags (kept out of the merge): {tags.map(([t, n]) => `${t} ×${n}`).join(", ")}
        </p>
      )}
      {report.warnings.length > 0 && (
        <details>
          <summary>{plural(report.warnings.length, "warning")}</summary>
          <ul className="warnings">
            {report.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
