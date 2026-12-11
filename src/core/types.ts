// Shared contracts for KinMerge. Every module builds against these types.
// Change a type here only together with every module that uses it.

// ---------------------------------------------------------------- GEDCOM --

/** One individual as read from a GEDCOM file (the supported subset). */
export interface GIndi {
  /** Xref without the @ signs, e.g. "I12". */
  xref: string;
  given: string;
  surname: string;
  sex: "M" | "F" | "U";
  birthYear: number | null;
  birthPlace: string | null;
  deathYear: number | null;
  deathPlace: string | null;
  /** Family xrefs where this person is a child (FAMC), without @. */
  famc: string[];
  /** Family xrefs where this person is a spouse (FAMS), without @. */
  fams: string[];
  /** NAME pieces kept for export: NPFX ("Rev."), NSFX ("Jr."), NICK. */
  namePrefix?: string | null;
  nameSuffix?: string | null;
  nickname?: string | null;
  /** TYPE of the primary NAME ("birth", "married" ...), when the file gives one. */
  nameType?: string | null;
  /** Further NAME records (married name, aka ...), in file order. */
  altNames?: { given: string; surname: string; type: string | null }[];
  /** The DATE values as written in the file (qualifiers, ranges, calendars), for export. */
  birthDate?: string | null;
  deathDate?: string | null;
  /** FAMC pedigree per family xref, e.g. { F3: "adopted" }. Missing means birth. */
  famcPedi?: Record<string, string>;
}

/** One family as read from a GEDCOM file. */
export interface GFam {
  xref: string;
  husb: string | null;
  wife: string | null;
  children: string[];
  marriageYear: number | null;
  /** The MARR DATE value as written in the file, for export. */
  marriageDate?: string | null;
  marriagePlace?: string | null;
}

export interface GedcomDoc {
  indis: GIndi[];
  fams: GFam[];
  /** Tags seen but not supported, with counts, e.g. { NOTE: 4, SOUR: 12 }. */
  unsupported: Record<string, number>;
  /** Problems that did not stop parsing (bad line, dangling xref ...). */
  warnings: string[];
}

// ------------------------------------------------------------ database --

export type Row = Record<string, unknown>;
export type Params = Record<string, unknown>;

/**
 * Thin synchronous wrapper over a Relate connection. Implementations live in
 * src/core/db.ts (wrapping RelateDb from @relate/relate-wasm, in the browser
 * worker or in Node tests). `run` throws RelateQueryError when the envelope
 * carries an error.
 */
export interface Db {
  run(cypher: string, params?: Params): Row[];
  begin(): void;
  commit(): void;
  rollback(): void;
  /** Drop everything (MATCH (n) DETACH DELETE n or a fresh connection). */
  clear(): void;
}

export class RelateQueryError extends Error {
  constructor(
    message: string,
    public readonly cypher: string,
  ) {
    super(message);
    this.name = "RelateQueryError";
  }
}

// -------------------------------------------------------------- engine --

export type TreeId = "A" | "B";

/** A person as the UI sees it. */
export interface PersonView {
  id: string; // "A:I12"
  tree: TreeId;
  xref: string;
  given: string;
  surname: string;
  sex: "M" | "F" | "U";
  birthYear: number | null;
  birthDate?: string;
  deathDate?: string;
  birthPlace: string | null;
  deathYear: number | null;
  deathPlace: string | null;
  /** Cluster id; equal for records confirmed to be the same person. */
  cid: string;
  /** NSFX such as "Jr." or "Sr.", when the file has one. */
  nameSuffix?: string | null;
  /** Other names this record is known by (married name, aka). */
  altNames?: string[];
}

export interface LoadReport {
  tree: TreeId;
  fileName: string;
  people: number;
  families: number;
  unsupported: Record<string, number>;
  warnings: string[];
}

export type CandidateSource = "name" | "graph";
export type CandidateStatus = "open" | "accepted" | "rejected";

export interface ScoreBreakdown {
  /** Attribute score in [0,1]. */
  attr: number;
  /** Context adjustment in [-0.4, 0.5]. */
  ctx: number;
  /** clamp01(0.75 * attr + ctx) unless score.ts documents otherwise. */
  total: number;
  /** Human-readable reasons, e.g. "father already merged: John Miller". */
  reasons: string[];
}

export interface Candidate {
  /** `${a.id}|${b.id}` */
  id: string;
  a: PersonView; // always tree A
  b: PersonView; // always tree B
  score: ScoreBreakdown;
  /** How this pair was first discovered, even if its evidence changes. */
  source: CandidateSource;
  status: CandidateStatus;
  /** Currently supporting confirmed pair, if any. */
  anchor: string | null;
  /** Short label of the anchor, e.g. "child of confirmed John Miller (1820)". */
  anchorLabel: string | null;
  /** An accepted graph match has lost independent support after undo. */
  needsReview?: boolean;
}

export type Role = "father" | "mother" | "parent" | "spouse" | "child";

/** One side's immediate family, for the neighbourhood drawing. */
export interface Neighbourhood {
  person: PersonView;
  relatives: { role: Role; person: PersonView; matchedInOtherTree: boolean }[];
}

/** A Cypher query the engine ran to justify a suggestion, with its rows. */
export interface Evidence {
  title: string;
  cypher: string;
  params: Params;
  rows: Row[];
}

export interface CandidateDetail extends Candidate {
  tiedAlternatives?: string[];
  alternativeLabels?: Record<string, string>;
  left: Neighbourhood;
  right: Neighbourhood;
  evidence: Evidence[];
}

export type FlagKind =
  | "two-fathers"
  | "two-mothers"
  | "child-before-parent-12"
  | "born-after-father-death"
  | "born-after-mother-death"
  | "impossible-lifespan"
  | "conflicting-facts";

export interface Flag {
  kind: FlagKind;
  /** Cluster ids involved. */
  cids: string[];
  message: string;
}

export interface AcceptResult {
  ok: boolean;
  /** Set when ok is false, e.g. "B:I7 is already an ancestor of A:I3". */
  error?: string;
  cid?: string;
  /** Candidates created by propagation from this accept. */
  newCandidates: Candidate[];
  /** Count of existing open candidates whose score changed. */
  rescored: number;
  /** Flags raised by this accept (subset of flags()). */
  flags: Flag[];
  /**
   * Set when the user merged a pair whose records contradict each other
   * (different given names, Jr / Sr, years too far apart ...). The merge is
   * still done, because it is the user's choice; these say what was overridden.
   */
  warnings?: string[];
}

export interface Stats {
  limitedSearchPeople: number;
  people: { A: number; B: number };
  candidates: { open: number; accepted: number; rejected: number; viaGraph: number };
  clusters: number;
  flags: number;
}

/** Ground truth: pairs of xrefs (no @) that are the same person. */
export interface TruthPair {
  a: string;
  b: string;
}

export interface EvalResult {
  /** Over accepted pairs. */
  precision: number | null;
  /** Accepted true pairs / all true pairs (blocking misses count as misses). */
  recall: number | null;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
}

export interface ExportResult {
  text: string;
  warnings: string[];
}

/**
 * The engine API. Runs inside the worker (browser) or directly in Node
 * (tests, scripts). All methods are synchronous; the worker wraps them in
 * RPC. Implemented in src/core/engine.ts.
 */
export interface KinMergeEngine {
  reset(): void;
  loadTree(tree: TreeId, fileName: string, text: string): LoadReport;
  /** Name seeding; returns how many open candidates it created. */
  seedCandidates(): number;
  candidates(filter?: { status?: CandidateStatus; limit?: number }): Candidate[];
  candidate(id: string): CandidateDetail;
  accept(id: string): AcceptResult;
  reject(id: string): void;
  /**
   * Undo an accepted candidate: split the cluster back, remove its SAME_AS
   * edges, set the candidate to 'rejected' (or 'open' with reopen=true),
   * reopen candidates the accept auto-rejected, and drop graph candidates it
   * created that are still open.
   */
  undo(id: string, reopen?: boolean): { ok: boolean; error?: string };
  flags(): Flag[];
  stats(): Stats;
  exportGedcom(): ExportResult;
  evaluate(truth: TruthPair[]): EvalResult;
  /**
   * Automatic merging used by scripts/evaluate.ts.
   * 'attribute': accept every open name candidate with total >= threshold.
   * 'graph': repeatedly accept the best open candidate >= threshold, which
   * propagates, until none is left.
   */
  autoMerge(mode: "attribute" | "graph", threshold: number, policy?: "legacy" | "conservative"): { accepted: number };
  /** Read-only Cypher for "Show Cypher" re-runs. Rejects writes. */
  query(cypher: string, params?: Params): Row[];
}
