// Module worker that owns the Relate database and the KinMerge engine.
// Everything runs in memory; nothing leaves the browser.
import init, { RelateDb } from "@relate/relate-wasm";
import { isWasmTrap } from "@relate/relate-wasm/trap.js";
import wasmUrl from "@relate/relate-wasm/relate_bg.wasm?url";
import { createEngine } from "./core/engine";
import { wrapRelate } from "./core/db";
import { dispatch, errorMessage, type RpcRequest, type RpcResponse } from "./worker-dispatch";

const ready = (async () => {
  await init({ module_or_path: wasmUrl });
  return createEngine(wrapRelate(new RelateDb()));
})();

self.onmessage = async (event: MessageEvent<RpcRequest>) => {
  const req = event.data;
  let res: RpcResponse;
  try {
    res = dispatch(await ready, req, isWasmTrap);
  } catch (err) {
    res = { id: req.id, ok: false, error: `The graph engine could not start: ${errorMessage(err)}` };
  }
  self.postMessage(res);
};
