// Pure helpers for App.tsx: keyboard gating, queue building, load checks.
// They have no React or DOM imports so tests/rpc.test.ts can run them in Node.
import type { Candidate, LoadReport, TreeId } from "../core/types";

/** How many open candidates the queue fetches and renders per page. */
export const QUEUE_PAGE = 300;

/** A decision key is ignored until the card has been on screen this long (ms). */
export const MIN_CARD_MS = 300;

export type KeyAction = "same" | "notSame" | "undo" | "next" | "prev";

/** The parts of a KeyboardEvent that decide whether a shortcut runs. */
export interface KeyInput {
  key: string;
  repeat: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  /** Tag name of the focused element, e.g. "INPUT". */
  targetTag?: string | null;
  targetEditable?: boolean;
}

export interface KeyState {
  loaded: boolean;
  /** A decision, undo or reload is running. */
  busy: boolean;
  /** Id of the selected candidate. */
  selectedId: string | null;
  /** Id of the candidate whose detail is shown, or null while it loads. */
  shownId: string | null;
  /** When the shown card appeared (ms, same clock as `now`). */
  shownAt: number;
  now: number;
}

const KEYS: Record<string, KeyAction> = { s: "same", n: "notSame", u: "undo", j: "next", k: "prev" };

/**
 * Decide which shortcut a keydown triggers, or null to ignore it.
 * Held keys (auto-repeat), modifier chords and typing in form fields never
 * trigger anything. S and N also wait until a decision in flight has finished
 * and the selected card has been on screen for MIN_CARD_MS, so a key press
 * can only decide the card the user has actually seen.
 */
export function keyAction(e: KeyInput, s: KeyState): KeyAction | null {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !s.loaded) return null;
  if (e.targetEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(e.targetTag ?? "")) return null;
  const action = KEYS[e.key.toLowerCase()];
  if (!action) return null;
  if (s.busy && action !== "next" && action !== "prev") return null;
  if (action === "same" || action === "notSame") {
    if (!s.selectedId || s.shownId !== s.selectedId) return null;
    if (s.now - s.shownAt < MIN_CARD_MS) return null;
  }
  return action;
}

/**
 * Build the visible queue: the fetched top page plus extra candidates that
 * must stay reachable (the selected one, those a merge just unlocked), minus
 * ids decided since the fetch. Only open candidates are kept; the result is
 * sorted by score, best first, with the id as a tie-break.
 */
export function buildQueue(top: Candidate[], extras: Candidate[] = [], removed: Iterable<string> = []): Candidate[] {
  const gone = new Set(removed);
  const byId = new Map<string, Candidate>();
  for (const c of [...top, ...extras]) {
    if (c.status !== "open" || gone.has(c.id) || byId.has(c.id)) continue;
    byId.set(c.id, c);
  }
  return [...byId.values()].sort((x, y) => y.score.total - x.score.total || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
}

/** Per tree, a message when the file held no people. Empty when both are fine. */
export function loadProblems(reports: LoadReport[]): Partial<Record<TreeId, string>> {
  const out: Partial<Record<TreeId, string>> = {};
  for (const r of reports) {
    if (r.people === 0) out[r.tree] = `No people found in ${r.fileName}. Is it a GEDCOM file?`;
  }
  return out;
}

/** Warnings about the character set or encoding, which can garble names. */
export function charsetWarnings(r: LoadReport): string[] {
  return r.warnings.filter((w) => /charset|char set|encoding|\bCHAR\b|ANSEL|UTF|latin|byte/i.test(w));
}

/** The subset of the client that loadPair needs; easy to fake in tests. */
export interface LoadClient {
  reset(): Promise<void>;
  loadTree(tree: TreeId, fileName: string, text: string): Promise<LoadReport>;
}

const ALREADY_LOADED = /already loaded/i;

/**
 * Reset the engine and load both trees. If the engine still refuses with
 * "already loaded; reset first" (for example after an earlier failed load),
 * reset once more and retry that tree.
 */
export async function loadPair(
  client: LoadClient,
  a: { name: string; text: string },
  b: { name: string; text: string },
): Promise<[LoadReport, LoadReport]> {
  await client.reset();
  const one = async (tree: TreeId, src: { name: string; text: string }) => {
    try {
      return await client.loadTree(tree, src.name, src.text);
    } catch (err) {
      if (!ALREADY_LOADED.test(err instanceof Error ? err.message : String(err))) throw err;
      await client.reset();
      if (tree === "B") await client.loadTree("A", a.name, a.text);
      return client.loadTree(tree, src.name, src.text);
    }
  };
  const ra = await one("A", a);
  const rb = await one("B", b);
  return [ra, rb];
}
