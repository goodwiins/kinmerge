// Attribute score, context score and total for one A×B pair (PLAN.md "Matching" 2–4).
// Pure functions: the data comes from Cypher queries in match.ts.
import { jaroWinkler, normalizeGiven, normalizeSurname } from "./names";
import type { Role, ScoreBreakdown } from "./types";

/** Every tuning constant in one place. scripts/evaluate.ts tunes these on training seeds only. */
export const SCORE = {
  /** Attribute weights; renormalised over the fields both records have. */
  weights: { given: 0.3, surname: 0.25, birthYear: 0.25, deathYear: 0.1, birthPlace: 0.1 },
  /** Year similarity by absolute difference 0, 1, 2, 3; larger differences score 0. */
  yearSim: [1, 0.8, 0.5, 0.2],
  /** Share of the attribute score in the total. */
  attrWeight: 0.75,
  /** A relative pair already confirmed in one cluster. */
  confirmed: 0.25,
  confirmedCap: 0.5,
  /** A relative pair that only looks alike (same sex, similar given name, years within fuzzyYears). */
  fuzzy: 0.08,
  fuzzyCap: 0.24,
  fuzzyName: 0.85,
  fuzzyYears: 3,
  /** Both have a father (or mother) and those are confirmed to be different people. */
  conflict: -0.3,
  ctxFloor: -0.4,
  ctxCap: 0.5,
  /** Show in the queue from this total. */
  suggest: 0.5,
  /** Label as strong from this total. */
  strong: 0.85,
  /** Graph candidates below this total are not stored (keeps unrelated sibling pairs out). */
  minKeep: 0.3,
  /**
   * Floor for the weight the attribute score is divided by. Two records that share
   * only a name (no comparable year or place) cannot reach a full attribute score.
   */
  minEvidence: 0.8,
  /** Given names below this similarity (after nickname normalisation) contradict each other. */
  givenGate: 0.8,
  /** Birth or death years further apart than this contradict each other. */
  yearGate: 3,
  /**
   * A direct contradiction (given name, birth year or death year) drops all positive
   * context and adds this. Relatives can support a match; they cannot outvote the
   * record itself. This keeps siblings of a confirmed pair apart.
   */
  contradiction: -0.3,
} as const;

/** The fields of a person record that scoring reads. */
export interface ScorePerson {
  id: string;
  tree: string;
  given: string;
  surname: string;
  sex: string;
  by: number | null;
  bp: string | null;
  dy: number | null;
  dp: string | null;
  cid: string;
}

/** A relative of the scored person, with the trees present in its cluster. */
export interface ScoreRelative extends ScorePerson {
  role: Role;
  cidTrees: string[];
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
export const clamp01 = (x: number) => clamp(x, 0, 1);
const round = (x: number) => Math.round(x * 1000) / 1000;
const fullName = (p: ScorePerson) => `${p.given} ${p.surname}`.trim() || p.id;

function yearSim(a: number | null, b: number | null): number | null {
  if (a === null || b === null) return null; // null years never count as a match
  return SCORE.yearSim[Math.abs(a - b)] ?? 0;
}

function textSim(a: string, b: string): number | null {
  if (!a || !b) return null;
  return a === b ? 1 : jaroWinkler(a, b);
}

const placeKey = (p: string | null) => (p ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function givenSim(a: ScorePerson, b: ScorePerson): number | null {
  return textSim(normalizeGiven(a.given), normalizeGiven(b.given));
}

const sexConflict = (a: string, b: string) => a !== b && a !== "U" && b !== "U";

/** Attribute score in [0,1]. Missing fields are neutral: their weight is dropped. */
export function attributeScore(a: ScorePerson, b: ScorePerson): { attr: number; reasons: string[] } {
  if (sexConflict(a.sex, b.sex)) return { attr: 0, reasons: ["sex differs"] };
  const w = SCORE.weights;
  const parts: [number, number | null, string][] = [
    [w.given, givenSim(a, b), `given name ${a.given} / ${b.given}`],
    [w.surname, textSim(normalizeSurname(a.surname), normalizeSurname(b.surname)), `surname ${a.surname} / ${b.surname}`],
    [w.birthYear, yearSim(a.by, b.by), `born ${a.by} / ${b.by}`],
    [w.deathYear, yearSim(a.dy, b.dy), `died ${a.dy} / ${b.dy}`],
    [w.birthPlace, textSim(placeKey(a.bp), placeKey(b.bp)), `birth place ${a.bp} / ${b.bp}`],
  ];
  let sum = 0;
  let weight = 0;
  const reasons: string[] = [];
  for (const [wt, sim, label] of parts) {
    if (sim === null) continue;
    sum += wt * sim;
    weight += wt;
    reasons.push(`${label} (${sim.toFixed(2)})`);
  }
  return { attr: weight > 0 ? round(sum / Math.max(weight, SCORE.minEvidence)) : 0, reasons };
}

/** Direct contradictions between the two records themselves, as reasons (empty when none). */
export function contradictions(a: ScorePerson, b: ScorePerson): string[] {
  const out: string[] = [];
  const g = givenSim(a, b);
  if (g !== null && g < SCORE.givenGate) out.push(`given names differ: ${a.given} / ${b.given}`);
  const far = (x: number | null, y: number | null) => x !== null && y !== null && Math.abs(x - y) > SCORE.yearGate;
  if (far(a.by, b.by)) out.push(`birth years differ: ${a.by} / ${b.by}`);
  if (far(a.dy, b.dy)) out.push(`death years differ: ${a.dy} / ${b.dy}`);
  return out;
}

const roleClass = (r: Role) => (r === "father" || r === "mother" || r === "parent" ? "parent" : r);

/** Similarity used for fuzzy relative pairs, or null when they do not look alike. */
function fuzzySim(a: ScorePerson, b: ScorePerson): number | null {
  if (a.sex !== b.sex) return null;
  if (a.by === null || b.by === null || Math.abs(a.by - b.by) > SCORE.fuzzyYears) return null;
  const g = givenSim(a, b);
  return g !== null && g >= SCORE.fuzzyName ? g : null;
}

/**
 * Context score in [ctxFloor, ctxCap]. One-to-one per role: every relative is
 * used once, pairs chosen greedily by best similarity (confirmed pairs first).
 */
export function contextScore(as: ScoreRelative[], bs: ScoreRelative[]): { ctx: number; reasons: string[] } {
  const pairs: { i: number; j: number; value: number; confirmed: boolean }[] = [];
  as.forEach((ra, i) =>
    bs.forEach((rb, j) => {
      if (roleClass(ra.role) !== roleClass(rb.role) || sexConflict(ra.sex, rb.sex)) return;
      if (ra.cid === rb.cid) pairs.push({ i, j, value: 2, confirmed: true });
      else {
        const s = fuzzySim(ra, rb);
        if (s !== null) pairs.push({ i, j, value: s, confirmed: false });
      }
    }),
  );
  pairs.sort((x, y) => y.value - x.value);
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  const confA = new Set<number>();
  const confB = new Set<number>();
  let confirmed = 0;
  let fuzzy = 0;
  const reasons: string[] = [];
  for (const p of pairs) {
    if (usedA.has(p.i) || usedB.has(p.j)) continue;
    usedA.add(p.i);
    usedB.add(p.j);
    const ra = as[p.i];
    if (p.confirmed) {
      confA.add(p.i);
      confB.add(p.j);
      confirmed += SCORE.confirmed;
      reasons.push(`${ra.role} already merged: ${fullName(ra)}`);
    } else {
      fuzzy += SCORE.fuzzy;
      reasons.push(`${ra.role} looks alike: ${fullName(ra)} / ${fullName(bs[p.j])}`);
    }
  }
  // A confirmed conflict: both have a father (mother) not confirmed as one person,
  // and at least one of them is already confirmed with someone else in the other tree.
  let conflicts = 0;
  for (const role of ["father", "mother"] as const) {
    const freeA = as.filter((r, i) => r.role === role && !confA.has(i));
    const freeB = bs.filter((r, j) => r.role === role && !confB.has(j));
    if (freeA.length === 0 || freeB.length === 0) continue;
    const settled = freeA.some((r) => r.cidTrees.includes("B")) || freeB.some((r) => r.cidTrees.includes("A"));
    if (settled) {
      conflicts++;
      reasons.push(`${role}s confirmed as different people`);
    }
  }
  const ctx =
    Math.min(confirmed, SCORE.confirmedCap) + Math.min(fuzzy, SCORE.fuzzyCap) + conflicts * SCORE.conflict;
  return { ctx: round(clamp(ctx, SCORE.ctxFloor, SCORE.ctxCap)), reasons };
}

export function totalScore(attr: number, ctx: number): number {
  return round(clamp01(SCORE.attrWeight * attr + ctx));
}

/**
 * The full score of one pair:
 *   attr  = weighted mean of field similarities, divided by max(weights present, minEvidence)
 *   ctx   = contextScore(...), or min(ctx, 0) + contradiction when the records contradict
 *           each other (given name, birth year or death year)
 *   total = clamp01(attrWeight * attr + ctx)
 * Ties at total 1 are broken by attr when candidates are listed (match.ts).
 */
export function scorePair(
  a: ScorePerson,
  b: ScorePerson,
  aRels: ScoreRelative[],
  bRels: ScoreRelative[],
): ScoreBreakdown {
  const at = attributeScore(a, b);
  const cx = contextScore(aRels, bRels);
  const against = contradictions(a, b);
  const ctx = against.length === 0 ? cx.ctx : round(Math.max(SCORE.ctxFloor, Math.min(cx.ctx, 0) + SCORE.contradiction));
  return { attr: at.attr, ctx, total: totalScore(at.attr, ctx), reasons: [...against, ...cx.reasons, ...at.reasons] };
}
