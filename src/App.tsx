import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AcceptResult, Candidate, CandidateDetail, EvalResult, Flag, LoadReport, Stats, TreeId, TruthPair } from "./core/types";
import { CRASH_MESSAGE, type KinMergeClient } from "./client";
import { CandidateCard } from "./ui/CandidateCard";
import { LoadPanel } from "./ui/LoadPanel";
import { Queue } from "./ui/Queue";
import { AcceptedPanel, ExportPanel, FlagsPanel, ResultsPanel, type GraphGain } from "./ui/SidePanels";
import { StatsBar } from "./ui/StatsBar";
import { DEMO } from "./ui/demo";
import { errorText, personLabel, plural } from "./ui/format";
import { buildQueue, keyAction, loadPair, loadProblems, partitionQueue, QUEUE_PAGE, restoreDeferred } from "./ui/logic";

interface Source {
  name: string;
  text: string;
}

type Notice =
  | { kind: "accepted"; id: string; label: string; result: AcceptResult }
  | { kind: "refused"; label: string; error: string }
  | { kind: "rejected"; id: string; label: string }
  | { kind: "undone"; label: string }
  | { kind: "undoFailed"; label: string; error: string };

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not fetch ${url} (HTTP ${res.status})`);
  return res.text();
}

const MAX_UNLOCKED = 8;

/** 0: confirm Richard; 1: confirm Mary; 2: confirm George; 3: done. */
function guideStep(accepted: Set<string>): 0 | 1 | 2 | 3 {
  if (!accepted.has(DEMO.richard)) return 0;
  if (!accepted.has(DEMO.mary)) return 1;
  return accepted.has(DEMO.george) ? 3 : 2;
}

const pairLabel = (c: Candidate) => `${personLabel(c.a)} = ${personLabel(c.b)}`;

interface RefreshOptions {
  /** Demo truth; defaults to the current one. */
  t?: TruthPair[] | null;
  /** Open candidates to keep in the queue even when they are below the top page. */
  extras?: Candidate[];
  /** Ids decided since the last fetch; dropped from the queue. */
  removed?: string[];
  /** How many open candidates to fetch; defaults to the current page size. */
  limit?: number;
}

export default function App({ client }: { client: KinMergeClient }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reports, setReports] = useState<LoadReport[]>([]);
  const [problems, setProblems] = useState<Partial<Record<TreeId, string>>>({});
  const [seeded, setSeeded] = useState<number | null>(null);
  const [truth, setTruth] = useState<TruthPair[] | null>(null);
  const [queue, setQueue] = useState<Candidate[]>([]);
  const [deferred, setDeferred] = useState(new Set<string>());
  const [queueLimit, setQueueLimit] = useState(QUEUE_PAGE);
  const [pinned, setPinned] = useState<Candidate[]>([]);
  const [accepted, setAccepted] = useState<Candidate[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [flags, setFlags] = useState<Flag[]>([]);
  const [evalResult, setEvalResult] = useState<EvalResult | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<CandidateDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [shownAt, setShownAt] = useState(0);
  const [version, setVersion] = useState(0);
  // Invalidate prepared downloads as soon as a decision commits, even if refresh fails.
  const [exportVersion, setExportVersion] = useState(0);
  const [deciding, setDeciding] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [gain, setGain] = useState<GraphGain | null>(null);
  const [acceptedIds, setAcceptedIds] = useState<Set<string>>(new Set());
  const [guideOpen, setGuideOpen] = useState(true);
  const [scrollTick, setScrollTick] = useState(0);
  const reviewRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  // Set synchronously when a decision starts, so a second key press that arrives
  // before React re-renders is still ignored.
  const busyRef = useRef(false);

  const loaded = stats !== null && reports.length === 2 && Object.keys(problems).length === 0;

  // Selection determines the list, including when a demo or notice link
  // jumps directly to a deferred pair.
  const { ready, later } = partitionQueue(queue, deferred);
  const reviewingLater = selectedId !== null && deferred.has(selectedId);
  const visible = reviewingLater ? later : ready;
  const current = visible.find((c) => c.id === selectedId);
  const limited = stats?.limitedSearchPeople ?? 0;
  const open = stats?.candidates.open ?? queue.length;
  const selectedDetail = detail?.id === selectedId ? detail : null;
  const cardReady = !detailLoading && selectedDetail?.status === "open";

  function clearTrees() {
    setReports([]);
    setProblems({});
    setSeeded(null);
    setTruth(null);
    setQueue([]);
    setDeferred(new Set());
    setQueueLimit(QUEUE_PAGE);
    setPinned([]);
    setAccepted([]);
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

  /**
   * Reload what a decision can change: the top page of open candidates (not the
   * whole list), the counts, the accepted list and the flags (rejections can change them too).
   * Returns the ready pairs, best first.
   */
  async function refresh(opts: RefreshOptions = {}): Promise<Candidate[]> {
    const t = opts.t === undefined ? truth : opts.t;
    const [top, s, f, ev, done] = await Promise.all([
      client.candidates({ status: "open", limit: opts.limit ?? queueLimit }),
      client.stats(),
      client.flags(),
      t ? client.evaluate(t) : Promise.resolve(null),
      client.candidates({ status: "accepted" }),
    ]);
    const q = buildQueue(top, opts.extras ?? [], opts.removed ?? []);
    // Only a complete page proves that an absent pair has been removed.
    // Otherwise check off-page IDs when opening Review later.
    const keep = new Set(opts.t === undefined ? deferred : []); // A load replaces both trees.
    for (const id of opts.removed ?? []) keep.delete(id);
    const { ready, later } = partitionQueue(q, keep);
    setDeferred(q.length === s.candidates.open ? new Set(later.map((c) => c.id)) : keep);
    setQueue(q);
    setStats(s);
    setFlags(f);
    setEvalResult(ev);
    setAccepted(done);
    setAcceptedIds(new Set(done.map((c) => c.id)));
    if (t) {
      const truthSet = new Set(t.map((p) => `${p.a}|${p.b}`));
      const trueDone = done.filter((c) => truthSet.has(`${c.a.xref}|${c.b.xref}`));
      setGain({ truthTotal: truthSet.size, merged: trueDone.length, viaGraph: trueDone.filter((c) => c.source === "graph").length });
    } else setGain(null);
    setVersion((v) => v + 1);
    return ready;
  }

  async function load(getSources: () => Promise<{ a: Source; b: Source; truth: TruthPair[] | null }>) {
    if (busyRef.current) return;
    busyRef.current = true;
    if (
      stats && (stats.candidates.accepted || stats.candidates.rejected) &&
      !window.confirm("Replace both trees and clear your decisions? Export first if you want to keep the merged tree.")
    ) {
      busyRef.current = false;
      return;
    }
    setLoading(true);
    setError(null);
    clearTrees();
    try {
      const src = await getSources();
      const [ra, rb] = await loadPair(client, src.a, src.b);
      // A file with no people is almost always the wrong file: stop before seeding.
      const bad = loadProblems([ra, rb]);
      if (Object.keys(bad).length > 0) {
        setReports([ra, rb]);
        setProblems(bad);
        setError(Object.values(bad).join(" "));
        return;
      }
      const n = await client.seedCandidates();
      // Set the reports only now, so a failed seed does not open an empty review.
      setReports([ra, rb]);
      setSeeded(n);
      setTruth(src.truth);
      const q = await refresh({ t: src.truth, limit: QUEUE_PAGE });
      // Demo: open on Richard Baker, the pair whose confirmation shows the cascade.
      const start = src.truth ? q.find((c) => c.id === DEMO.richard) : undefined;
      setSelectedId((start ?? q[0])?.id ?? null);
      setScrollTick((n) => n + 1);
    } catch (err) {
      fail(err);
    } finally {
      busyRef.current = false;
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

  // On a narrow screen the queue sits above the card. Keep its controls
  // within reach when the last ready pair leaves the page.
  useEffect(() => {
    const el = selectedId ? mainRef.current : reviewRef.current;
    if (!el || scrollTick === 0) return;
    const top = el.getBoundingClientRect().top;
    if (top < 0 || top > window.innerHeight * 0.5) {
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ block: "start", behavior: reduced ? "instant" : "smooth" });
    }
  }, [scrollTick]);

  // Fetch the selected candidate's detail; refetch after every refresh.
  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setDetailLoading(false);
      setDetailError(null);
      return;
    }
    let live = true;
    setDetailLoading(true);
    setDetailError(null);
    client
      .candidate(selectedId)
      .then((d) => {
        if (!live) return;
        setDetail(d);
        setShownAt(performance.now());
      })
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

  function toggleDeferred() {
    if (!current || busyRef.current || !cardReady) return;
    const next = new Set(deferred);
    if (reviewingLater) {
      // Keep this card selected as it moves back into the ready list.
      next.delete(current.id);
    } else {
      next.add(current.id);
      const i = ready.indexOf(current);
      setSelectedId(ready[i + 1]?.id ?? ready[i - 1]?.id ?? null);
    }
    setDeferred(next);
    setScrollTick((n) => n + 1);
  }

  async function openLater(preferred?: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setDeciding(true);
    setError(null);
    try {
      const result = await restoreDeferred(queue, deferred, (id) => client.candidate(id));
      setQueue(result.queue);
      setDeferred(result.deferred);
      const { later, ready } = partitionQueue(result.queue, result.deferred);
      const wanted = later.find((c) => c.id === preferred);
      setSelectedId((wanted ?? later[0] ?? current ?? ready[0])?.id ?? null);
      setScrollTick((n) => n + 1);
      if (result.error) fail(result.error);
    } finally {
      busyRef.current = false;
      setDeciding(false);
    }
  }

  async function decide(same: boolean) {
    if (!current || busyRef.current || !cardReady) return;
    busyRef.current = true;
    const index = reviewingLater ? 0 : ready.indexOf(current);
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
        setExportVersion((v) => v + 1);
        setNotice({ kind: "accepted", id: current.id, label, result });
        setFresh((prev) => new Set([...prev, ...result.newCandidates.map((c) => c.id)]));
        setPinned(result.newCandidates);
        const q = await refresh({ extras: result.newCandidates, removed: [current.id] });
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
        // A pinned snapshot can otherwise resurrect a rejected pair on the next refresh.
        setPinned(pinned.filter((c) => c.id !== current.id));
        setExportVersion((v) => v + 1);
        setNotice({ kind: "rejected", id: current.id, label });
        const q = await refresh({ extras: pinned, removed: [current.id] });
        setSelectedId(q[Math.min(index, q.length - 1)]?.id ?? null);
      }
      setScrollTick((n) => n + 1);
    } catch (err) {
      fail(err);
    } finally {
      busyRef.current = false;
      setDeciding(false);
    }
  }

  /**
   * Undo an accepted merge: the engine splits the cluster, reopens the pairs the
   * merge auto-rejected, drops graph candidates it created, and puts this pair
   * back in the queue as open so it can be decided again.
   */
  async function undoAccept(id: string, label: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setDeciding(true);
    setError(null);
    try {
      const r = await client.undo(id, true);
      if (!r.ok) {
        setNotice({ kind: "undoFailed", label, error: r.error ?? "The engine could not undo this merge." });
        return;
      }
      setExportVersion((v) => v + 1);
      setNotice({ kind: "undone", label });
      // The reopened pair may score below the top page; fetch it so it stays selectable.
      const back = await client.candidate(id).then(
        (c): Candidate[] => [c],
        (): Candidate[] => [],
      );
      setPinned(back);
      const q = await refresh({ extras: back });
      setSelectedId(q.find((c) => c.id === id)?.id ?? q[0]?.id ?? null);
      setScrollTick((n) => n + 1);
    } catch (err) {
      fail(err);
    } finally {
      busyRef.current = false;
      setDeciding(false);
    }
  }

  async function showMore() {
    if (busyRef.current) return;
    busyRef.current = true;
    setDeciding(true);
    const limit = queueLimit + QUEUE_PAGE;
    try {
      // Paging changes neither the graph nor a pending export.
      const top = await client.candidates({ status: "open", limit });
      const q = buildQueue(top, queue);
      setQueueLimit(limit);
      setQueue(q);
      const { ready, later } = partitionQueue(q, deferred);
      if (q.length === open) setDeferred(new Set(later.map((c) => c.id)));
      if (!current) setSelectedId(ready[0]?.id ?? null);
    } catch (err) {
      fail(err);
    } finally {
      busyRef.current = false;
      setDeciding(false);
    }
  }

  function move(step: number) {
    if (visible.length === 0 || busyRef.current) return;
    const i = visible.findIndex((c) => c.id === selectedId);
    const next = Math.max(0, Math.min(visible.length - 1, i + step));
    setSelectedId(visible[next].id);
  }

  // Keyboard shortcuts. The ref always holds the latest handler.
  const onKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onKey.current = (e) => {
    const t = e.target as HTMLElement | null;
    const action = keyAction(
      {
        key: e.key,
        repeat: e.repeat,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        targetTag: t?.tagName ?? null,
        targetEditable: !!t?.isContentEditable,
      },
      {
        loaded,
        busy: busyRef.current || loading,
        selectedId,
        shownId: detailLoading ? null : (detail?.id ?? null),
        shownAt,
        now: performance.now(),
      },
    );
    if (!action) return;
    e.preventDefault();
    if (action === "same") void decide(true);
    else if (action === "notSame") void decide(false);
    else if (action === "next") move(1);
    else if (action === "prev") move(-1);
    else if (action === "undo" && notice?.kind === "accepted") void undoAccept(notice.id, notice.label);
  };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onKey.current(e);
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const step = guideStep(acceptedIds);
  const target = GUIDE[step].target;
  const canSelect = (id: string) => deferred.has(id) || queue.some((c) => c.id === id);

  function selectPair(id: string) {
    if (busyRef.current || !canSelect(id)) return;
    if (deferred.has(id) && (!reviewingLater || !later.some((c) => c.id === id))) {
      void openLater(id);
      return;
    }
    setSelectedId(id);
    setScrollTick((n) => n + 1);
  }

  return (
    <div className="app">
      <header className="site-head">
        <h1><svg width="34" height="34" viewBox="0 0 36 36" aria-hidden="true">
          <path d="M7 8v4q0 6 11 6t11-6V8M18 18v10" fill="none" stroke="currentColor" strokeWidth="3"/>
          <circle cx="7" cy="7" r="5" fill="var(--accent)"/><circle cx="29" cy="7" r="5" fill="var(--green)"/>
          <circle cx="18" cy="28" r="6" fill="currentColor"/>
        </svg>KinMerge</h1>
        <p className="tagline">Merge two family trees, one match at a time.</p>
        <p className="muted">Your files stay in this tab. Powered by Relate.</p>
      </header>

      <main>
        <LoadPanel
          key={loading ? "loading" : "ready"}
          busy={loading}
          reports={reports}
          problems={problems}
          seeded={seeded}
          limited={limited}
          onDemo={loadDemo}
          onFiles={loadFiles}
        />

        {error && (
          <div className="error-banner" role="alert">
            <p>{error}</p>
            <button type="button" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        )}

        {!loaded && !loading && reports.length === 0 && (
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
          <div className="review" ref={reviewRef}>
            <Queue
              queue={visible}
              total={open}
              limited={limited > 0}
              more={Math.max(0, open - queue.length)}
              deferredCount={deferred.size}
              reviewingLater={reviewingLater}
              onReviewLater={() => void openLater()}
              onBack={() => setSelectedId(ready[0]?.id ?? null)}
              selectedId={selectedId}
              fresh={fresh}
              busy={deciding}
              onSelect={selectPair}
              onShowMore={() => void showMore()}
            />
            <div className="review-main" ref={mainRef}>
              {truth && guideOpen && (
                <GuideBanner
                  step={step}
                  available={!target || canSelect(target)}
                  showCousin={step < 2 && canSelect(DEMO.cousin)}
                  selectedId={selectedId}
                  onSelect={selectPair}
                  onClose={() => setGuideOpen(false)}
                />
              )}
              {notice && (
                <NoticeView
                  notice={notice}
                  suggestRichard={!!truth && !acceptedIds.has(DEMO.richard) && canSelect(DEMO.richard)}
                  busy={deciding}
                  onSelect={selectPair}
                  onUndo={(id, label) => void undoAccept(id, label)}
                  onClose={() => setNotice(null)}
                />
              )}
              <CandidateCard
                detail={selectedDetail}
                loading={detailLoading || (!!selectedId && !selectedDetail && !detailError)}
                error={detailError}
                deciding={deciding || detailLoading}
                queueEmpty={open === 0}
                limited={limited > 0}
                reviewingLater={reviewingLater}
                onToggleDeferred={toggleDeferred}
                onSame={() => void decide(true)}
                onNotSame={() => void decide(false)}
              />
            </div>
          </div>
        )}

        {loaded && (
          <div className="side">
            <FlagsPanel flags={flags} />
            <AcceptedPanel
              accepted={accepted}
              busy={deciding}
              onUndo={(c) => void undoAccept(c.id, pairLabel(c))}
            />
            {truth && <ResultsPanel result={evalResult} gain={gain} />}
            <ExportPanel key={exportVersion} client={client} locked={deciding || loading} />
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
        <strong>Demo steps complete.</strong> Review the relatives suggested by the graph. Keep going with{" "}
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
  available,
  showCousin,
  selectedId,
  onSelect,
  onClose,
}: {
  step: 0 | 1 | 2 | 3;
  available: boolean;
  showCousin: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const g = GUIDE[step];
  return (
    <div className="notice guide" role="note">
      <div>
        {!available ? (
          <p>The next demo pair is no longer open. Continue reviewing or reload the demo to restart.</p>
        ) : g.target && selectedId !== g.target ? (
          <p>{selectedId === DEMO.cousin
            ? "These cousins share a name and birth year. Compare their death years and the evidence below."
            : "Demo paused. Return to the suggested pair to continue."}</p>
        ) : <p>{g.text}</p>}
        {available && g.target && g.button && g.target !== selectedId && (
          <button type="button" className="primary small" onClick={() => onSelect(g.target!)}>
            {g.button}
          </button>
        )}
        {available && showCousin && selectedId === g.target && (
          <button type="button" className="small" onClick={() => onSelect(DEMO.cousin)}>Compare the cousins</button>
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
  busy,
  onSelect,
  onUndo,
  onClose,
}: {
  notice: Notice;
  suggestRichard: boolean;
  busy: boolean;
  onSelect: (id: string) => void;
  onUndo: (id: string, label: string) => void;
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
                {notice.result.rescored > 0 ? `, rescored ${plural(notice.result.rescored, "pair")}` : ""}.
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
                      <span className="muted">Match score {c.score.total.toFixed(2)}</span>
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
            {(notice.result.warnings?.length ?? 0) > 0 && (
              <div className="accept-warnings">
                <p>
                  <strong>Merged against the evidence.</strong> The two records contradict each other; undo the merge
                  if this was not meant:
                </p>
                <ul>
                  {notice.result.warnings!.map((w) => (
                    <li key={w}>{w.replace(/^Merged although the records contradict each other: /, "")}</li>
                  ))}
                </ul>
              </div>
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
        {notice.kind === "undone" && (
          <p>
            Undid the merge of <strong>{notice.label}</strong>. The pair is back in the queue, and the pairs the merge
            had set aside are open again.
          </p>
        )}
        {notice.kind === "undoFailed" && (
          <p>
            Could not undo the merge of <strong>{notice.label}</strong>: {notice.error}
          </p>
        )}
        {notice.kind === "accepted" && (
          <p>
            <button type="button" className="small" onClick={() => onUndo(notice.id, notice.label)} disabled={busy}>
              Undo <kbd>U</kbd>
            </button>
          </p>
        )}
      </div>
      <button type="button" className="close" onClick={onClose} aria-label="Close notice">
        ×
      </button>
    </div>
  );
}
