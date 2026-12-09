// Typed RPC client for the engine worker. Every engine method becomes an
// async method here. If the WASM instance traps or the worker dies, the
// worker is replaced and pending calls fail with CRASH_MESSAGE.
import type { KinMergeEngine } from "./core/types";
import { ENGINE_METHODS, type EngineMethod, type RpcResponse } from "./worker-dispatch";

export const CRASH_MESSAGE = "The graph engine crashed and was restarted; reload your trees.";

export type KinMergeClient = {
  [K in EngineMethod]: (
    ...args: Parameters<KinMergeEngine[K]>
  ) => Promise<ReturnType<KinMergeEngine[K]>>;
};

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

export function createClient(): KinMergeClient {
  const pending = new Map<number, Pending>();
  let nextId = 1;
  let worker = start();

  function start(): Worker {
    const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    w.onmessage = (event: MessageEvent<RpcResponse>) => {
      const res = event.data;
      const p = pending.get(res.id);
      if (!p) return;
      pending.delete(res.id);
      if (res.ok) p.resolve(res.result);
      else if (res.trap) {
        p.reject(new Error(CRASH_MESSAGE));
        restart();
      } else p.reject(new Error(res.error));
    };
    w.onerror = (event) => {
      event.preventDefault();
      restart();
    };
    return w;
  }

  function restart(): void {
    worker.terminate();
    for (const p of pending.values()) p.reject(new Error(CRASH_MESSAGE));
    pending.clear();
    worker = start();
  }

  function call(method: EngineMethod, args: unknown[]): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, method, args });
    });
  }

  const client: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  for (const m of ENGINE_METHODS) client[m] = (...args) => call(m, args);
  return client as unknown as KinMergeClient;
}
