import { describe, expect, it } from "vitest";
import type { Candidate, KinMergeEngine, LoadReport, PersonView, Stats, TreeId } from "../src/core/types";
import { dispatch, ENGINE_METHODS, isEngineMethod } from "../src/worker-dispatch";
import {
  buildQueue, charsetWarnings, keyAction, loadPair, loadProblems, MIN_CARD_MS,
  partitionQueue, restoreDeferred, type KeyInput, type KeyState,
} from "../src/ui/logic";

const stats: Stats = {
  limitedSearchPeople: 0,
  people: { A: 3, B: 4 },
  candidates: { open: 2, accepted: 1, rejected: 0, viaGraph: 1 },
  clusters: 6,
  flags: 0,
};

function fail(): never {
  throw new Error("not used in this test");
}

/** A fake engine that records calls. Unused methods throw. */
function fakeEngine(calls: { method: string; args: unknown[] }[]): KinMergeEngine {
  return {
    reset: () => void calls.push({ method: "reset", args: [] }),
    loadTree: (tree, fileName, text) => {
      calls.push({ method: "loadTree", args: [tree, fileName, text] });
      return { tree, fileName, people: 2, families: 1, unsupported: {}, warnings: [] };
    },
    seedCandidates: () => 5,
    candidates: fail,
    candidate: (id) => {
      throw new Error(`No candidate ${id}`);
    },
    accept: fail,
    reject: fail,
    undo: (id, reopen) => {
      calls.push({ method: "undo", args: [id, reopen] });
      return { ok: true };
    },
    flags: () => [],
    stats: () => stats,
    exportGedcom: fail,
    evaluate: fail,
    autoMerge: fail,
    query: fail,
  };
}

describe("worker dispatch", () => {
  it("lists every engine method", () => {
    const engine = fakeEngine([]);
    expect([...ENGINE_METHODS].sort()).toEqual(Object.keys(engine).sort());
  });

  it("passes arguments through and returns the result", () => {
    const calls: { method: string; args: unknown[] }[] = [];
    const res = dispatch(fakeEngine(calls), { id: 7, method: "loadTree", args: ["A", "a.ged", "0 HEAD"] });
    expect(res).toEqual({
      id: 7,
      ok: true,
      result: { tree: "A", fileName: "a.ged", people: 2, families: 1, unsupported: {}, warnings: [] },
    });
    expect(calls).toEqual([{ method: "loadTree", args: ["A", "a.ged", "0 HEAD"] }]);
  });

  it("keeps `this` bound to the engine", () => {
    const engine = { ...fakeEngine([]), count: 3, seedCandidates(this: { count: number }) { return this.count; } };
    expect(dispatch(engine, { id: 1, method: "seedCandidates", args: [] })).toEqual({ id: 1, ok: true, result: 3 });
  });

  it("returns undefined results for void methods", () => {
    expect(dispatch(fakeEngine([]), { id: 2, method: "reset", args: [] })).toEqual({ id: 2, ok: true, result: undefined });
  });

  it("turns thrown errors into error replies", () => {
    const res = dispatch(fakeEngine([]), { id: 3, method: "candidate", args: ["A:I1|B:I2"] });
    expect(res).toEqual({ id: 3, ok: false, error: "No candidate A:I1|B:I2" });
  });

  it("flags WASM traps so the page can replace the worker", () => {
    const res = dispatch(fakeEngine([]), { id: 4, method: "query", args: ["RETURN 1"] }, () => true);
    expect(res).toEqual({ id: 4, ok: false, error: "not used in this test", trap: true });
  });

  it("refuses unknown and inherited method names", () => {
    for (const method of ["dropAll", "toString", "constructor"]) {
      expect(isEngineMethod(method)).toBe(false);
      expect(dispatch(fakeEngine([]), { id: 5, method, args: [] })).toEqual({
        id: 5,
        ok: false,
        error: `Unknown method: ${method}`,
      });
    }
  });

  it("treats missing args as no arguments", () => {
    const req = { id: 6, method: "stats", args: undefined as unknown as unknown[] };
    expect(dispatch(fakeEngine([]), req)).toEqual({ id: 6, ok: true, result: stats });
  });
});

describe("worker dispatch: undo", () => {
  it("allows undo and passes the reopen flag", () => {
    const calls: { method: string; args: unknown[] }[] = [];
    expect(isEngineMethod("undo")).toBe(true);
    const res = dispatch(fakeEngine(calls), { id: 9, method: "undo", args: ["A:I1|B:I2", true] });
    expect(res).toEqual({ id: 9, ok: true, result: { ok: true } });
    expect(calls).toEqual([{ method: "undo", args: ["A:I1|B:I2", true] }]);
  });
});

describe("worker dispatch: missing methods", () => {
  it("answers with a clear error when the engine lacks an allowed method", () => {
    const engine = { ...fakeEngine([]) } as Partial<KinMergeEngine>;
    delete engine.undo;
    const res = dispatch(engine as KinMergeEngine, { id: 10, method: "undo", args: ["x"] });
    expect(res).toEqual({ id: 10, ok: false, error: "The engine does not support undo" });
  });
});

// ------------------------------------------------------------ keyboard --

const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({
  key: k,
  repeat: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  targetTag: "BODY",
  targetEditable: false,
  ...extra,
});
const ready: KeyState = { loaded: true, busy: false, selectedId: "c1", shownId: "c1", shownAt: 0, now: 10_000 };

describe("keyboard shortcuts", () => {
  it("maps S, N, U, J and K when the card is shown and nothing is running", () => {
    expect(keyAction(key("s"), ready)).toBe("same");
    expect(keyAction(key("N"), ready)).toBe("notSame");
    expect(keyAction(key("u"), ready)).toBe("undo");
    expect(keyAction(key("j"), ready)).toBe("next");
    expect(keyAction(key("k"), ready)).toBe("prev");
    expect(keyAction(key("x"), ready)).toBeNull();
  });

  it("ignores auto-repeat from a held key", () => {
    // Regression: holding S accepted one merge per repeat event, on cards never shown.
    expect(keyAction(key("s", { repeat: true }), ready)).toBeNull();
    expect(keyAction(key("n", { repeat: true }), ready)).toBeNull();
  });

  it("ignores decision keys while a decision is in flight", () => {
    const busy = { ...ready, busy: true };
    expect(keyAction(key("s"), busy)).toBeNull();
    expect(keyAction(key("n"), busy)).toBeNull();
    expect(keyAction(key("u"), busy)).toBeNull();
    expect(keyAction(key("j"), busy)).toBe("next");
  });

  it("ignores S and N until the selected card has loaded and been visible briefly", () => {
    expect(keyAction(key("s"), { ...ready, shownId: null })).toBeNull();
    expect(keyAction(key("s"), { ...ready, shownId: "c0" })).toBeNull();
    expect(keyAction(key("s"), { ...ready, shownAt: ready.now - MIN_CARD_MS + 1 })).toBeNull();
    expect(keyAction(key("s"), { ...ready, shownAt: ready.now - MIN_CARD_MS })).toBe("same");
  });

  it("ignores keys typed into form fields or with a modifier held", () => {
    for (const tag of ["INPUT", "TEXTAREA", "SELECT"]) expect(keyAction(key("s", { targetTag: tag }), ready)).toBeNull();
    expect(keyAction(key("s", { targetEditable: true }), ready)).toBeNull();
    for (const mod of ["ctrlKey", "metaKey", "altKey", "shiftKey"] as const) {
      expect(keyAction(key("s", { [mod]: true }), ready)).toBeNull();
    }
    expect(keyAction(key("s"), { ...ready, loaded: false })).toBeNull();
  });
});

// --------------------------------------------------------------- queue --

const person = (id: string): PersonView => ({
  id,
  tree: id.startsWith("A") ? "A" : "B",
  xref: id.slice(2),
  given: "Test",
  surname: "Person",
  sex: "U",
  birthYear: null,
  birthPlace: null,
  deathYear: null,
  deathPlace: null,
  cid: id,
});
const cand = (n: number, total: number, status: Candidate["status"] = "open"): Candidate => ({
  id: `A:I${n}|B:I${n}`,
  a: person(`A:I${n}`),
  b: person(`B:I${n}`),
  score: { attr: total, ctx: 0, total, reasons: [] },
  source: "name",
  status,
  anchor: null,
  anchorLabel: null,
});

describe("deferred review", () => {
  const a = cand(1, 0.9);
  const b = cand(2, 0.8);

  it("keeps ready and deferred pairs in queue order", () => {
    expect(partitionQueue([a, b], new Set([a.id]))).toEqual({ ready: [b], later: [a] });
    expect(partitionQueue([a, b], new Set())).toEqual({ ready: [a, b], later: [] });
  });

  it("handles an empty queue and an entirely deferred page", () => {
    const deferred = new Set([b.id, a.id]);
    expect(partitionQueue([], deferred)).toEqual({ ready: [], later: [] });
    expect(partitionQueue([a, b], deferred)).toEqual({ ready: [], later: [a, b] });
  });

  it("restores only missing open pairs, dropping settled or deleted ones", async () => {
    const settled = cand(3, 0.4, "accepted");
    const deleted = cand(4, 0.5);
    const ids = new Set([a.id, b.id, settled.id, deleted.id]);
    const calls: string[] = [];
    const result = await restoreDeferred([b], ids, async (id) => {
      calls.push(id);
      if (id === deleted.id) throw new Error(`unknown candidate ${id}`);
      return id === a.id ? a : settled;
    });
    expect(calls).toEqual([a.id, settled.id, deleted.id]);
    expect(result.queue).toEqual([a, b]);
    expect(result.deferred).toEqual(new Set([a.id, b.id]));
    expect(ids.size).toBe(4);
  });

  it("preserves an off-page deferral when a lookup fails temporarily", async () => {
    const ids = new Set([a.id]);
    const result = await restoreDeferred([b], ids, async () => { throw new Error("try again"); });
    expect(result.deferred).toEqual(ids);
    expect(result.queue).toEqual([b]);
    expect(result.error).toBe("try again");
    expect((await restoreDeferred(result.queue, result.deferred, async () => a)).queue).toEqual([a, b]);
  });

  it("never restores a removed pair from its deferred ID", () => {
    const deferred = new Set([a.id]);
    expect(partitionQueue(buildQueue([a, b], [], [a.id]), deferred)).toEqual({ ready: [b], later: [] });
    expect(deferred.has(a.id)).toBe(true);
  });
});

describe("queue building", () => {
  it("adds pinned extras below the page, drops decided ids, and sorts by score", () => {
    const top = [cand(1, 0.9), cand(2, 0.8), cand(3, 0.7)];
    const unlocked = cand(9, 0.2);
    const q = buildQueue(top, [unlocked, cand(2, 0.8)], ["A:I1|B:I1"]);
    expect(q.map((c) => c.id)).toEqual(["A:I2|B:I2", "A:I3|B:I3", "A:I9|B:I9"]);
  });

  it("keeps only open candidates", () => {
    const q = buildQueue([cand(1, 0.9, "accepted"), cand(2, 0.5)], [cand(3, 0.6, "rejected")]);
    expect(q.map((c) => c.id)).toEqual(["A:I2|B:I2"]);
  });
});

// ---------------------------------------------------------------- load --

const report = (tree: TreeId, fileName: string, people: number, warnings: string[] = []): LoadReport => ({
  tree,
  fileName,
  people,
  families: 0,
  unsupported: {},
  warnings,
});

describe("load checks", () => {
  it("reports a tree with no people", () => {
    expect(loadProblems([report("A", "tree-a.ged", 3), report("B", "tree-b.ged", 0)])).toEqual({
      B: "No people found in tree-b.ged. Is it a GEDCOM file?",
    });
    expect(loadProblems([report("A", "a.ged", 1), report("B", "b.ged", 1)])).toEqual({});
  });

  it("picks out character set warnings", () => {
    const r = report("A", "a.ged", 1, ["line 3: bad level", "CHAR ANSEL is not supported; text was read as UTF-8"]);
    expect(charsetWarnings(r)).toEqual(["CHAR ANSEL is not supported; text was read as UTF-8"]);
  });

  it("resets before loading, and resets again if the engine says a tree is already loaded", async () => {
    const calls: string[] = [];
    let refuseOnce = true;
    const client = {
      reset: async () => void calls.push("reset"),
      loadTree: async (tree: TreeId, fileName: string) => {
        calls.push(`load ${tree}`);
        if (tree === "B" && refuseOnce) {
          refuseOnce = false;
          throw new Error("tree B is already loaded; reset first");
        }
        return report(tree, fileName, 2);
      },
    };
    const [ra, rb] = await loadPair(client, { name: "a.ged", text: "" }, { name: "b.ged", text: "" });
    expect([ra.tree, rb.tree]).toEqual(["A", "B"]);
    expect(calls).toEqual(["reset", "load A", "load B", "reset", "load A", "load B"]);
  });

  it("passes other load errors through", async () => {
    const client = {
      reset: async () => {},
      loadTree: async (): Promise<LoadReport> => {
        throw new Error("bad file");
      },
    };
    await expect(loadPair(client, { name: "a", text: "" }, { name: "b", text: "" })).rejects.toThrow("bad file");
  });
});
