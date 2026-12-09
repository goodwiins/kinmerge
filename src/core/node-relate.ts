// Node-only Relate connection for tests and scripts. Browser code must never import this.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { initSync, RelateDb } from "@relate/relate-wasm";
import { wrapRelate } from "./db";
import type { Db } from "./types";

let initialised = false;

export function createNodeDb(): Db {
  if (!initialised) {
    const require = createRequire(import.meta.url);
    const wasmPath = require.resolve("@relate/relate-wasm/relate_bg.wasm");
    initSync({ module: readFileSync(wasmPath) });
    initialised = true;
  }
  return wrapRelate(new RelateDb());
}
