// Thin synchronous wrapper over a Relate connection (browser worker or Node).
import { RelateQueryError, type Db, type Params, type Row } from "./types";

/** The part of RelateDb from @relate/relate-wasm that KinMerge uses. */
export interface RelateLike {
  execute(query: string, paramsJson?: string | null): string;
  begin(): void;
  commit(): string | undefined;
  rollback(): void;
}

interface Envelope {
  rows?: Row[];
  error?: string | null;
}

export function wrapRelate(rdb: RelateLike): Db {
  const run = (cypher: string, params?: Params): Row[] => {
    const json = params && Object.keys(params).length > 0 ? JSON.stringify(params) : null;
    const env = JSON.parse(rdb.execute(cypher, json)) as Envelope;
    if (env.error) throw new RelateQueryError(env.error, cypher);
    return env.rows ?? [];
  };
  return {
    run,
    begin: () => rdb.begin(),
    commit: () => {
      rdb.commit();
    },
    rollback: () => rdb.rollback(),
    clear: () => {
      run("MATCH (n) DETACH DELETE n");
    },
  };
}

/** Run `fn` inside a transaction; roll back and rethrow on any error. */
export function inTransaction<T>(db: Db, fn: () => T): T {
  db.begin();
  try {
    const out = fn();
    db.commit();
    return out;
  } catch (err) {
    try {
      db.rollback();
    } catch {
      // The transaction may already be gone; the original error matters more.
    }
    throw err;
  }
}
