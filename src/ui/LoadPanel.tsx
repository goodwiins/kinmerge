import { useState } from "react";
import type { LoadReport, TreeId } from "../core/types";
import { plural } from "./format";
import { charsetWarnings } from "./logic";

interface Props {
  busy: boolean;
  reports: LoadReport[];
  /** Per tree, why the file cannot be used (for example it holds no people). */
  problems: Partial<Record<TreeId, string>>;
  seeded: number | null;
  limited: number;
  onDemo: () => void;
  onFiles: (a: File, b: File) => void;
}

export function LoadPanel({ busy, reports, problems, seeded, limited, onDemo, onFiles }: Props) {
  const [fileA, setFileA] = useState<File | null>(null);
  const [fileB, setFileB] = useState<File | null>(null);

  const hasProblem = Object.keys(problems).length > 0;
  const loaded = !busy && reports.length === 2 && !hasProblem;
  const warningCount = reports.reduce((n, r) => n + r.warnings.length, 0);
  const controls = (
    <div className="load-row">
      <button type="button" className="primary" onClick={onDemo} disabled={busy}>
        Load demo trees
      </button>
      <span className="muted">or your own GEDCOM files:</span>
      <label className="file">
        Tree A
        <input type="file" accept=".ged,.GED,.gedcom,.GEDCOM" onChange={(e) => setFileA(e.target.files?.[0] ?? null)} disabled={busy} />
      </label>
      <label className="file">
        Tree B
        <input type="file" accept=".ged,.GED,.gedcom,.GEDCOM" onChange={(e) => setFileB(e.target.files?.[0] ?? null)} disabled={busy} />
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
        {limited > 0 && (
          <p className="load-warn warn-text" role="status">
            Searches were limited for {plural(limited, "person", "people")} in large name or family groups.
            Add birth dates or a town and region to the source files, or confirm relatives to find more pairs.
          </p>
        )}
        {warningCount > 0 && (
          <p className="load-warn" role="status">
            <span className="badge warn">{plural(warningCount, "load warning")}</span>{" "}
            {reports
              .filter((r) => charsetWarnings(r).length > 0)
              .map((r) => `${r.fileName}: ${plural(charsetWarnings(r).length, "character set warning")}; some names may be garbled.`)
              .join(" ")}{" "}
            Open the load reports below to read them.
          </p>
        )}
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
      <h2 id="load-title">Load two trees</h2>
      {controls}
      {busy && (
        <p className="status" role="status">
          <span className="spinner" aria-hidden="true" /> Loading trees into Relate…
        </p>
      )}
      {!busy && hasProblem && reports.length > 0 && (
        <div className="reports">
          {reports.map((r) => (
            <ReportView key={r.tree} report={r} problem={problems[r.tree]} />
          ))}
        </div>
      )}
    </section>
  );
}

function ReportView({ report, problem }: { report: LoadReport; problem?: string }) {
  const tags = Object.entries(report.unsupported).sort((x, y) => y[1] - x[1]);
  const charset = charsetWarnings(report);
  return (
    <div className={problem ? "report bad" : "report"}>
      <h3>
        Tree {report.tree}: <span className="mono">{report.fileName}</span>
      </h3>
      <p>
        {plural(report.people, "person", "people")}, {plural(report.families, "family", "families")}
      </p>
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      {charset.length > 0 && (
        <p className="warn-text">
          {plural(charset.length, "character set warning")}: names with accents or non-Latin letters may be garbled.
        </p>
      )}
      {tags.length > 0 && (
        <p className="muted">
          Unsupported tags (kept out of the merge): {tags.map(([t, n]) => `${t} ×${n}`).join(", ")}
        </p>
      )}
      {report.warnings.length > 0 && (
        <details>
          <summary>
            <strong className="warn-text">{plural(report.warnings.length, "warning")}</strong>
          </summary>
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
