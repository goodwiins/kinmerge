import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AcceptResult, Candidate, CandidateDetail, EvalResult, Flag, LoadReport, Stats, TruthPair } from "./core/types";
import { CRASH_MESSAGE, type KinMergeClient } from "./client";
import { CandidateCard } from "./ui/CandidateCard";
import { LoadPanel } from "./ui/LoadPanel";
import { Queue } from "./ui/Queue";
import { ExportPanel, FlagsPanel, ResultsPanel, type GraphGain } from "./ui/SidePanels";
import { StatsBar } from "./ui/StatsBar";
import { DEMO } from "./ui/demo";
import { errorText, personLabel, plural } from "./ui/format";

interface Source {
  name: string;
  text: string;
}

type Notice =
  | { kind: "accepted"; label: string; result: AcceptResult }
  | { kind: "refused"; label: string; error: string }
  | { kind: "rejected"; label: string };

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not fetch ${url} (HTTP ${res.status})`);
  return res.text();
}

const MAX_UNLOCKED = 8;

/** 0: confirm Richard; 1: confirm Mary; 2: confirm George; 3: done. */
function guideStep(accepted: Set<string>): 0 | 1 | 2 | 3 {
  if (accepted.has(DEMO.george)) return 3;
  if (accepted.has(DEMO.mary)) return 2;
  if (accepted.has(DEMO.richard)) return 1;
  return 0;
}

const pairLabel = (c: Candidate) => `${personLabel(c.a)} = ${personLabel(c.b)}`;

export default function App({ client }: { client: KinMergeClient }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reports, setReports] = useState<LoadReport[]>([]);
  const [seeded, setSeeded] = useState<number | null>(null);
  const [truth, setTruth] = useState<TruthPair[] | null>(null);
  const [queue, setQueue] = useState<Candidate[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [flags, setFlags] = useState<Flag[]>([]);
  const [evalResult, setEvalResult] = useState<EvalResult | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<CandidateDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [deciding, setDeciding] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [gain, setGain] = useState<GraphGain | null>(null);
  const [acceptedIds, setAcceptedIds] = useState<Set<string>>(new Set());
  const [guideOpen, setGuideOpen] = useState(true);
  const [scrollTick, setScrollTick] = useState(0);
  const mainRef = useRef<HTMLDivElement>(null);

  const loaded = reports.length === 2;

  function clearTrees() {
    setReports([]);
    setSeeded(null);
    setTruth(null);
    setQueue([]);
    setStats(null);
    setFlags([]);
    setEvalResult(null);
    setSelectedId(null);
    setNotice(null);
    setFresh(new Set());
    setGain(null);
    setAcceptedIds(new Set());
    setGuideOpen(true);
  }

  function fail(err: unknown) {
    const msg = errorText(err);
    if (msg === CRASH_MESSAGE) clearTrees();
    setError(msg);
  }

  /** Reload queue, stats, flags and results; returns the sorted queue. */
  async function refresh(t: TruthPair[] | null = truth): Promise<Candidate[]> {
    const [open, s, f, ev, done] = await Promise.all([
      client.candidates({ status: "open" }),
      client.stats(),
      client.flags(),
      t ? client.evaluate(t) : Promise.resolve(null),
      t ? client.candidates({ status: "accepted" }) : Promise.resolve([]),
    ]);
    const sorted = [...open].sort((x, y) => y.score.total - x.score.total);
    setQueue(sorted);
    setStats(s);
    setFlags(f);
    setEvalResult(ev);
    if (t) {
      const truthSet = new Set(t.map((p) => `${p.a}|${p.b}`));
      const trueDone = done.filter((c) => truthSet.has(`${c.a.xref}|${c.b.xref}`));
      setGain({ truthTotal: truthSet.size, merged: trueDone.length, viaGraph: trueDone.filter((c) => c.source === "graph").length });
    } else setGain(null);
    setVersion((v) => v + 1);
    return sorted;
  }

  async function load(getSources: () => Promise<{ a: Source; b: Source; truth: TruthPair[] | null }>) {
    setLoading(true);
    setError(null);
    clearTrees();
    try {
      const src = await getSources();
      await client.reset();
      const ra = await client.loadTree("A", src.a.name, src.a.text);
      const rb = await client.loadTree("B", src.b.name, src.b.text);
      const n = await client.seedCandidates();
      setReports([ra, rb]);
      setSeeded(n);
      setTruth(src.truth);
      const q = await refresh(src.truth);
      // Demo: open on Richard Baker, the pair whose confirmation shows the cascade.
      const start = src.truth ? q.find((c) => c.id === DEMO.richard) : undefined;
      setSelectedId((start ?? q[0])?.id ?? null);
      setScrollTick((n) => n + 1);
    } catch (err) {
      fail(err);
    } finally {
      setLoading(false);
    }
  }

  const loadDemo = () =>
    load(async () => {
      const [a, b, t] = await Promise.all([
        fetchText("./demo/tree-a.ged"),
        fetchText("./demo/tree-b.ged"),
        fetchText("./demo/truth.json"),
      ]);
      return { a: { name: "tree-a.ged", text: a }, b: { name: "tree-b.ged", text: b }, truth: JSON.parse(t) as TruthPair[] };
    });

  const loadFiles = (a: File, b: File) =>
    load(async () => ({
      a: { name: a.name, text: await a.text() },
      b: { name: b.name, text: await b.text() },
      truth: null,
    }));

  // Open with #demo in the URL: load the demo straight away.
  const autoLoaded = useRef(false);
  useEffect(() => {
    if (autoLoaded.current || window.location.hash !== "#demo") return;
    autoLoaded.current = true; // StrictMode runs effects twice in development
    loadDemo();
  }, []);

  // After a load or a decision, bring the card column into view when its top is off-screen.
  useEffect(() => {
    const el = mainRef.current;
    if (!el || scrollTick === 0) return;
    const top = el.getBoundingClientRect().top;
    if (top < 0 || top > window.innerHeight * 0.5) el.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [scrollTick]);

  // Fetch the selected candidate's detail; refetch after every refresh.
  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setDetailError(null);
      return;
    }
    let live = true;
    setDetailLoading(true);
    setDetailError(null);
    client
      .candidate(selectedId)
      .then((d) => live && setDetail(d))
      .catch((err) => {
        if (!live) return;
        setDetail(null);
        setDetailError(errorText(err));
        if (errorText(err) === CRASH_MESSAGE) fail(err);
      })
      .finally(() => live && setDetailLoading(false));
    return () => {
      live = false;
    };
  }, [selectedId, version, client]);

  async function decide(same: boolean) {
    const current = queue.find((c) => c.id === selectedId);
    if (!current || deciding) return;
    const index = queue.indexOf(current);
    const label = pairLabel(current);
    setDeciding(true);
    setError(null);
    try {
      if (same) {
        const result = await client.accept(current.id);
        if (!result.ok) {
          setNotice({ kind: "refused", label, error: result.error ?? "The engine refused this merge." });
          return;
        }
        setNotice({ kind: "accepted", label, result });
        setFresh((prev) => new Set([...prev, ...result.newCandidates.map((c) => c.id)]));
        setAcceptedIds((prev) => new Set([...prev, current.id]));
        const q = await refresh();
        // Follow the cascade: open the best candidate this merge unlocked. In the guided
        // demo, after Mary go on to her son George.
        const inQueue = (id: string) => q.find((c) => c.id === id);
        const unlocked = [...result.newCandidates]
          .sort((x, y) => y.score.total - x.score.total)
          .map((c) => inQueue(c.id))
          .find((c) => !!c);
        const guided = truth && current.id === DEMO.mary ? inQueue(DEMO.george) : undefined;
        setSelectedId((guided ?? unlocked ?? q[Math.min(index, q.length - 1)])?.id ?? null);
      } else {
        await client.reject(current.id);
        setNotice({ kind: "rejected", label });
        const q = await refresh();
        setSelectedId(q[Math.min(index, q.length - 1)]?.id ?? null);
      }
      setScrollTick((n) => n + 1);
    } catch (err) {
      fail(err);
    } finally {
      setDeciding(false);
    }
  }

  function move(step: number) {
    if (queue.length === 0) return;
    const i = queue.findIndex((c) => c.id === selectedId);
    const next = Math.max(0, Math.min(queue.length - 1, (i < 0 ? 0 : i) + step));
    setSelectedId(queue[next].id);
  }

  // Keyboard shortcuts. The ref always holds the latest handler.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !loaded) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
    const key = e.key.toLowerCase();
    if (key === "s") void decide(true);
    else if (key === "n") void decide(false);
    else if (key === "j") move(1);
    else if (key === "k") move(-1);
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  return (
    <div className="app">
      <header className="site-head">
        <h1>KinMerge</h1>
        <p className="tagline">One confirmed ancestor unlocks the tree.</p>
        <p className="muted">Runs entirely in your browser on Relate. Nothing is uploaded.</p>
      </header>

      <main>
        <LoadPanel busy={loading} reports={reports} seeded={seeded} onDemo={loadDemo} onFiles={loadFiles} />

        {error && (
          <div className="error-banner" role="alert">
            <p>{error}</p>
            <button type="button" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        )}

        {!loaded && !loading && (
          <section className="panel empty">
            <h2>Try it in 30 seconds</h2>
            <ol className="try">
              <li>
                Click <strong>Load demo trees</strong>: two synthetic trees of one fictional family, built by two
                relatives with different spellings, married names and missing dates.
              </li>
              <li>
                <strong>Richard Baker (1857-1913)</strong> is selected. Press <kbd>S</kbd> to confirm he is the same
                person in both trees.
              </li>
              <li>
                Watch his wife appear: <strong>Mary Holt</strong> in one tree is <strong>Mary Baker</strong> in the
                other. No name matcher pairs them; the graph does.
              </li>
            </ol>
          </section>
        )}

        {loaded && stats && <StatsBar stats={stats} graphTrue={gain?.viaGraph ?? null} />}

        {loaded && (
          <div className="review">
            <Queue queue={queue} selectedId={selectedId} fresh={fresh} onSelect={setSelectedId} />
            <div className="review-main" ref={mainRef}>
              {truth && guideOpen && (
                <GuideBanner
                  step={guideStep(acceptedIds)}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                  onClose={() => setGuideOpen(false)}
                />
              )}
              {notice && (
                <NoticeView
                  notice={notice}
                  suggestRichard={!!truth && !acceptedIds.has(DEMO.richard) && queue.some((c) => c.id === DEMO.richard)}
                  onSelect={setSelectedId}
                  onClose={() => setNotice(null)}
                />
              )}
              <CandidateCard
                detail={detail}
                loading={detailLoading}
                error={detailError}
                deciding={deciding}
                queueEmpty={queue.length === 0}
                onSame={() => void decide(true)}
                onNotSame={() => void decide(false)}
              />
            </div>
          </div>
        )}

        {loaded && (
          <div className="side">
            <FlagsPanel flags={flags} />
            {truth && <ResultsPanel result={evalResult} gain={gain} />}
            <ExportPanel client={client} />
          </div>
        )}
      </main>

      <footer className="site-foot muted">
        KinMerge uses the Relate graph database compiled to WebAssembly. Demo data is synthetic; no real people.
      </footer>
    </div>
  );
}

const GUIDE: Record<0 | 1 | 2 | 3, { text: ReactNode; target: string | null; button: string | null }> = {
  0: {
    text: (
      <>
        <strong>Guided demo, step 1 of 3.</strong> Richard Baker (1857-1913) has the same name, dates and place in
        both trees. Press <kbd>S</kbd> (Same) to confirm him and watch what the graph finds.
      </>
    ),
    target: DEMO.richard,
    button: "Select Richard Baker",
  },
  1: {
    text: (
      <>
        <strong>Step 2 of 3.</strong> Confirming Richard unlocked his wife: <strong>Mary Holt</strong> in tree A is{" "}
        <strong>Mary Baker</strong> in tree B. Her surnames share nothing, so name matching never paired them; the
        Cypher walk from Richard did. Press <kbd>S</kbd> to confirm her.
      </>
    ),
    target: DEMO.mary,
    button: "Select Mary Holt",
  },
  2: {
    text: (
      <>
        <strong>Step 3 of 3.</strong> Now their son <strong>George Baker (1894-1939)</strong>. Press <kbd>S</kbd>:
        his wife appears the same way, and the look-alike cousin George Baker (1894-1965) drops out of the queue.
      </>
    ),
    target: DEMO.george,
    button: "Select George Baker (1894-1939)",
  },
  3: {
    text: (
      <>
        <strong>Done.</strong> Each confirmed person unlocked relatives that name matching missed. Keep going with{" "}
        <kbd>J</kbd>/<kbd>K</kbd> and <kbd>S</kbd>/<kbd>N</kbd>, open <em>Show Cypher</em> on any card, or check the
        Results and Export panels below.
      </>
    ),
    target: null,
    button: null,
  },
};

function GuideBanner({
  step,
  selectedId,
  onSelect,
  onClose,
}: {
  step: 0 | 1 | 2 | 3;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const g = GUIDE[step];
  return (
    <div className="notice guide" role="note">
      <div>
        <p>{g.text}</p>
        {g.target && g.button && g.target !== selectedId && (
          <button type="button" className="primary small" onClick={() => onSelect(g.target!)}>
            {g.button}
          </button>
        )}
      </div>
      <button type="button" className="close" onClick={onClose} aria-label="Close guided demo">
        ×
      </button>
    </div>
  );
}

function NoticeView({
  notice,
  suggestRichard,
  onSelect,
  onClose,
}: {
  notice: Notice;
  suggestRichard: boolean;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <div className={`notice ${notice.kind}`} role="status" aria-live="polite">
      <div>
        {notice.kind === "accepted" && (
          <>
            {notice.result.newCandidates.length > 0 ? (
              <p>
                Merged <strong>{notice.label}</strong>. Unlocked{" "}
                <strong>{plural(notice.result.newCandidates.length, "new candidate")}</strong> through relatives
                {notice.result.rescored > 0 ? `, rescored ${plural(notice.result.rescored, "pair")}` : ""}. The best one
                is open below.
              </p>
            ) : (
              <p>
                Merged <strong>{notice.label}</strong>. No new pairs this time: this person&apos;s relatives were already
                in the queue or are not recorded in both trees
                {notice.result.rescored > 0
                  ? `. Rescored ${plural(notice.result.rescored, "pair")} using the confirmed relative`
                  : ""}
                . Graph unlocks happen when a confirmed person has an unmatched spouse, parent or child.
                {suggestRichard && (
                  <>
                    {" "}
                    Try{" "}
                    <button type="button" className="link" onClick={() => onSelect(DEMO.richard)}>
                      Richard Baker (1857-1913)
                    </button>
                    .
                  </>
                )}
              </p>
            )}
            {notice.result.newCandidates.length > 0 && (
              <ul className="unlocked">
                {[...notice.result.newCandidates]
                  .sort((x, y) => y.score.total - x.score.total)
                  .slice(0, MAX_UNLOCKED)
                  .map((c) => (
                    <li key={c.id}>
                      <button type="button" className="link" onClick={() => onSelect(c.id)}>
                        {pairLabel(c)}
                      </button>{" "}
                      <span className="muted">{Math.round(c.score.total * 100)}%</span>
                    </li>
                  ))}
                {notice.result.newCandidates.length > MAX_UNLOCKED && (
                  <li className="muted">
                    and {notice.result.newCandidates.length - MAX_UNLOCKED} more, highlighted in the queue
                  </li>
                )}
              </ul>
            )}
            {notice.result.flags.length > 0 && (
              <p>This merge raised {plural(notice.result.flags.length, "flag")} for review, listed in the Flags panel.</p>
            )}
          </>
        )}
        {notice.kind === "refused" && (
          <p>
            Merge refused for <strong>{notice.label}</strong>: {notice.error}
          </p>
        )}
        {notice.kind === "rejected" && (
          <p>
            Marked <strong>{notice.label}</strong> as not the same person.
          </p>
        )}
      </div>
      <button type="button" className="close" onClick={onClose} aria-label="Close notice">
        ×
      </button>
    </div>
  );
}
