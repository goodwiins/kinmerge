// Pure request dispatch for the engine worker. Kept free of WASM and DOM
// imports so it can be unit tested in Node with a fake engine.
import type { KinMergeEngine } from "./core/types";

export type EngineMethod = keyof KinMergeEngine;

export interface RpcRequest {
  id: number;
  method: string;
  args: unknown[];
}

export type RpcResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string; trap?: boolean };

// A Record forces this list to name every engine method, and nothing else.
const METHODS: Record<EngineMethod, true> = {
  reset: true,
  loadTree: true,
  seedCandidates: true,
  candidates: true,
  candidate: true,
  accept: true,
  reject: true,
  undo: true,
  flags: true,
  stats: true,
  exportGedcom: true,
  evaluate: true,
  autoMerge: true,
  query: true,
};

export const ENGINE_METHODS = Object.keys(METHODS) as EngineMethod[];

export function isEngineMethod(name: string): name is EngineMethod {
  return Object.prototype.hasOwnProperty.call(METHODS, name);
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Run one request against the engine and build the reply. Never throws.
 * `isTrap` tells whether an error means the WASM instance is dead; the
 * reply then carries `trap: true` so the page replaces the worker.
 */
export function dispatch(
  engine: KinMergeEngine,
  req: RpcRequest,
  isTrap: (err: unknown) => boolean = () => false,
): RpcResponse {
  if (!isEngineMethod(req.method)) {
    return { id: req.id, ok: false, error: `Unknown method: ${req.method}` };
  }
  try {
    const fn = engine[req.method] as ((...args: unknown[]) => unknown) | undefined;
    // An engine built from older code may lack a newer method such as undo.
    if (typeof fn !== "function") return { id: req.id, ok: false, error: `The engine does not support ${req.method}` };
    const result = fn.apply(engine, Array.isArray(req.args) ? req.args : []);
    return { id: req.id, ok: true, result };
  } catch (err) {
    if (isTrap(err)) return { id: req.id, ok: false, error: errorMessage(err), trap: true };
    return { id: req.id, ok: false, error: errorMessage(err) };
  }
}
