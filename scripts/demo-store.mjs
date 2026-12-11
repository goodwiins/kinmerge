// Optional native helper for reviewers. No browser or user files are involved.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Database } from "@relate/relate";
import { createEngine } from "../src/core/engine.ts";
import { DEMO } from "../src/ui/demo.ts";

const hashes = {
  A: "cd0367b6b11f535932289296f771fade39dd3b51e1e315f860b52261838dc0ab",
  B: "7375b2569bc3fa7b10504de50ae4e511c82d80b29a7fe1a68a36aa867cae4f29",
};

function withStore(path, readOnly, fn) {
  const db = Database.open(path, { readOnly });
  try {
    const conn = db.connect();
    try {
      fn(conn);
    } finally {
      conn.close();
    }
  } finally {
    db.close();
  }
}

function build(conn) {
  const engine = createEngine({
    run: (q, params) => conn.query(q, params ?? {}).rows,
    begin: () => conn.begin(),
    commit: () => conn.commit(),
    rollback: () => conn.rollback(),
    clear: () => conn.query("MATCH (n) DETACH DELETE n"),
  });
  for (const tree of ["A", "B"]) {
    const file = `tree-${tree.toLowerCase()}.ged`;
    const data = readFileSync(new URL(`../public/demo/${file}`, import.meta.url));
    assert.equal(createHash("sha256").update(data).digest("hex"), hashes[tree], "Expected the fictional demo fixture");
    engine.loadTree(tree, file, data.toString("utf8"));
  }
  assert.equal(engine.seedCandidates(), 242);
  assert.ok(engine.accept(DEMO.richard).ok);
  assert.equal(engine.candidate(DEMO.mary).source, "graph");
}

function inspect(conn) {
  const people = conn.query("MATCH (p:Person) RETURN count(p) AS people").single();
  assert.equal(people.people, 488);
  const mary = conn.query(`
    MATCH (a:Person {id:'A:I61'})-[m:MAYBE_SAME]->(b:Person {id:'B:I1176'})
    RETURN a.surname AS first, b.surname AS second, m.source AS source, m.status AS status
  `).single();
  assert.deepEqual(mary, { first: "Holt", second: "Baker", source: "graph", status: "open" });
  console.log(people, mary);
}

let path = "data/demo.rl";
if (process.argv[2] === "--build") {
  mkdirSync("scratch", { recursive: true });
  path = join(mkdtempSync("scratch/kinmerge-"), "demo.rl");
  withStore(path, false, build);
}
console.log("Opening read-only:", path);
withStore(path, true, inspect);
