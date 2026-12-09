import { describe, expect, it } from "vitest";
import type { KinMergeEngine, Stats } from "../src/core/types";
import { dispatch, ENGINE_METHODS, isEngineMethod } from "../src/worker-dispatch";

const stats: Stats = {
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
