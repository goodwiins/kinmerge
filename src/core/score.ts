// Attribute score, context score and total for one A×B pair (PLAN.md "Matching" 2–4).
// Pure functions: the data comes from Cypher queries in match.ts.
import { parseYear } from "./gedcom";
import { foldName, givenTokens, jaroWinkler, nameSuffix, normalizeSurname, surnameCore, variantFold } from "./names";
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
  /** Given-name similarity when an initial fits the other name ("E." / "Elizabeth"): weak, never a contradiction. */
  initialSim: 0.7,
  /** Given-name similarity when one record has a middle name the other lacks ("Mary Ann" / "Mary"). */
  missingMiddle: 0.9,
  /** Given-name similarity when the call name is the other's middle name ("William" / "John William"). */
  callName: 0.85,
  /** Surname similarity when only particles or C/K, Ph/F spelling differ ("van der Berg" / "Berg"). */
  surnameVariant: 0.95,
  /** One record's death year may be this many years before the other's birth year before it contradicts. */
  lifespanSlack: 1,
  /** Birth years this far apart (but within yearGate) cap the total below strong. */
  capYears: 3,
  /** A capped total stays this far below strong. */
  capMargin: 0.01,
  /** An ABT, CAL or EST date allows this many years either side. */
  aboutYears: 2,
  /** A merged record living longer than this many years is impossible (checks.ts flags it too). */
  maxLifespan: 110,
  /**
   * Factor on the attribute score when the records give different sexes. A
   * SEX typo is common, so it lowers the score (and keeps it below strong)
   * instead of ruling the pair out.
   */
  sexMismatch: 0.8,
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
  /** NSFX ("Jr.", "Sr.") when known. A suffix written inside `given` is found too. */
  suffix?: string | null;
  /** Birth and death DATE text as written (ABT, BEF, ranges ...), when it says more than the year. */
  bd?: string | null;
  dd?: string | null;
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

export type YearBounds = [number, number];

export function yearGap(a: YearBounds | null, b: YearBounds | null): number | null {
  return a && b ? Math.max(0, a[0] - b[1], b[0] - a[1]) : null;
}

export function bounded(range: YearBounds | null): range is YearBounds {
  return !!range && Number.isFinite(range[0]) && Number.isFinite(range[1]);
}

function yearSim(a: YearBounds | null, b: YearBounds | null): number | null {
  // An open-ended date can contradict, but cannot establish agreement.
  if (!bounded(a) || !bounded(b)) return null;
  const similarity = SCORE.yearSim[yearGap(a, b)!] ?? 0;
  // Overlapping estimates get at most the credit of a one-year difference.
  return a[0] === a[1] && b[0] === b[1] ? similarity : Math.min(similarity, SCORE.yearSim[1]);
}

function textSim(a: string, b: string): number | null {
  if (!a || !b) return null;
  return a === b ? 1 : jaroWinkler(a, b);
}

const placeKey = (p: string | null) => (p ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** A place part for comparing: accents removed, "St" written as "saint". */
const placeWordKey = (p: string) =>
  placeKey(foldName(p))
    .split(" ")
    .map((w) => (w === "st" ? "saint" : w === "ste" ? "sainte" : w))
    .join(" ");

/** Similarity of two single given-name words; initials score SCORE.initialSim when they fit. */
function tokenSim(x: string, y: string): number {
  if (x === y) return 1;
  if (x.length === 1 || y.length === 1) return variantFold(x)[0] === variantFold(y)[0] ? SCORE.initialSim : 0;
  return Math.max(jaroWinkler(x, y), jaroWinkler(variantFold(x), variantFold(y)));
}

/** Two words are compatible when they are alike, or when one is an initial of the other. */
const fits = (x: string, y: string) => {
  const v = tokenSim(x, y);
  return v >= SCORE.givenGate || v === SCORE.initialSim;
};

/** Result of comparing two full given names. sim is null when either is missing or a placeholder. */
export interface GivenMatch {
  sim: number | null;
  /** Plain-English contradiction, or null when the names are compatible. */
  conflict: string | null;
}

/**
 * Compares every given-name word, not only the first:
 * - first names alike: compare the second names when both have one; different
 *   second names ("Mary Ann" / "Mary Jane") contradict; one missing is
 *   compatible but lower (SCORE.missingMiddle);
 * - first names differ, but one record's name appears among the other's later
 *   names ("William" / "John William"): compatible (SCORE.callName);
 * - otherwise a contradiction.
 * An initial that fits the other name is a weak match, never a contradiction.
 */
export function compareGiven(a: string, b: string): GivenMatch {
  const ta = givenTokens(a);
  const tb = givenTokens(b);
  if (ta.length === 0 || tb.length === 0) return { sim: null, conflict: null };
  const first = tokenSim(ta[0], tb[0]);
  if (fits(ta[0], tb[0])) {
    if (ta.length > 1 && tb.length > 1) {
      if (!fits(ta[1], tb[1])) {
        return { sim: round(jaroWinkler(ta.join(" "), tb.join(" "))), conflict: `middle names differ: ${a} / ${b}` };
      }
      return { sim: round((first + tokenSim(ta[1], tb[1])) / 2), conflict: null };
    }
    return { sim: ta.length === tb.length ? round(first) : round(first * SCORE.missingMiddle), conflict: null };
  }
  const later = (xs: string[], ys: string[]) =>
    xs.slice(1).some((x) => x.length > 1 && ys.some((y) => y.length > 1 && tokenSim(x, y) >= SCORE.givenGate));
  if (later(ta, tb) || later(tb, ta)) return { sim: SCORE.callName, conflict: null };
  return { sim: round(first), conflict: `given names differ: ${a} / ${b}` };
}

export function givenSim(a: ScorePerson, b: ScorePerson): number | null {
  return compareGiven(a.given, b.given).sim;
}

/** Surname similarity that also forgives particles (van, de, al-) and C/K, Ph/F spellings. */
export function surnameSim(a: string, b: string): number | null {
  const na = normalizeSurname(a);
  const nb = normalizeSurname(b);
  if (!na || !nb) return null;
  if (na === nb) return 1;
  const ca = variantFold(surnameCore(a));
  const cb = variantFold(surnameCore(b));
  if (ca === cb) return SCORE.surnameVariant;
  return round(Math.max(jaroWinkler(na, nb), jaroWinkler(ca, cb)));
}

/** Comma-separated parts of a place, normalised ("Brody, Galicia" -> ["brody", "galicia"]). */
const placeParts = (p: string | null) =>
  (p ?? "").split(",").map(placeWordKey).filter(Boolean);

/** Two place parts are the same name, possibly spelled differently ("Brodie" / "Brody"). */
const samePlaceName = (x: string, y: string) => x === y || jaroWinkler(x, y) >= SCORE.givenGate;

/**
 * True when both places are known and clearly name different towns.
 * Places are compared by their comma parts after normalisation (case,
 * accents, "St" = "Saint"):
 * - one place holds every part of the other: the same place, written more or
 *   less precisely ("Dunmore" / "Saint Ulric Parish, Dunmore");
 * - no part is shared: the most specific parts (the first ones) decide, and
 *   spelling variants agree ("Brodie" / "Brody");
 * - some parts are shared: the parts only one place has decide. A differing
 *   part written before a shared one is more specific than it, so the towns
 *   differ ("St Mary, Truro, Cornwall" / "St Mary, Penzance, Cornwall" share
 *   the parish name and the county). Differing parts that come only after
 *   every shared part are region names, which old and new records often
 *   write differently ("Truro, Cornwall, England" / "Truro, Cornwall, UK");
 *   they are ignored when at least two parts are shared. With only one shared
 *   part the place may be written region first ("Galicia, Brody" /
 *   "Galicia, Belz"), so the remaining parts are compared as a set.
 */
export function placesDiffer(a: string | null, b: string | null): boolean {
  const pa = placeParts(a);
  const pb = placeParts(b);
  if (pa.length === 0 || pb.length === 0) return false;
  const inA = new Set(pa);
  const inB = new Set(pb);
  if (pa.every((x) => inB.has(x)) || pb.every((x) => inA.has(x))) return false;
  const shared = pa.filter((x) => inB.has(x));
  if (shared.length === 0) return !samePlaceName(pa[0], pb[0]);
  const onlyA = pa.filter((x) => !inB.has(x));
  const onlyB = pb.filter((x) => !inA.has(x));
  // Every part only one place has is a spelling variant of a part of the other.
  if (onlyA.every((x) => onlyB.some((y) => samePlaceName(x, y))) && onlyB.every((y) => onlyA.some((x) => samePlaceName(x, y)))) {
    return false;
  }
  const lastShared = (parts: string[], other: Set<string>) => Math.max(...parts.map((x, i) => (other.has(x) ? i : -1)));
  const specific =
    onlyA.some((x) => pa.indexOf(x) < lastShared(pa, inB)) || onlyB.some((y) => pb.indexOf(y) < lastShared(pb, inA));
  return specific || shared.length < 2;
}

/** The birth and death facts of a record, as the engine (PersonView) or scoring (ScorePerson) holds them. */
export interface FactSource {
  birthYear?: number | null;
  birthPlace?: string | null;
  deathYear?: number | null;
  deathPlace?: string | null;
  by?: number | null;
  bp?: string | null;
  dy?: number | null;
  dp?: string | null;
}

/**
 * Birth and death facts on which two records disagree, in plain words, e.g.
 * "birth year differs: 1820 / 1822". Years differ when both are known and not
 * equal. Places differ only when they name different towns (placesDiffer): a
 * place that is just more precise ("Dunmore" / "Saint Ulric Parish, Dunmore")
 * is not a conflict. Empty when the records agree or a fact is missing.
 */
export function factConflicts(a: FactSource, b: FactSource): string[] {
  const out: string[] = [];
  const pick = <T>(x: T | null | undefined, y: T | null | undefined) => x ?? y ?? null;
  const facts: [string, "year" | "place", unknown, unknown][] = [
    ["birth year", "year", pick(a.birthYear, a.by), pick(b.birthYear, b.by)],
    ["birth place", "place", pick(a.birthPlace, a.bp), pick(b.birthPlace, b.bp)],
    ["death year", "year", pick(a.deathYear, a.dy), pick(b.deathYear, b.dy)],
    ["death place", "place", pick(a.deathPlace, a.dp), pick(b.deathPlace, b.dp)],
  ];
  for (const [label, kind, x, y] of facts) {
    if (x === null || y === null) continue;
    const differ = kind === "year" ? x !== y : placesDiffer(x as string, y as string);
    if (differ) out.push(`${label} differs: ${x} / ${y}`);
  }
  return out;
}

const sexConflict = (a: string, b: string) => a !== b && a !== "U" && b !== "U";

/**
 * The years a DATE allows, as [earliest, latest], or null without a year.
 * A plain or exact date gives [year, year]; ABT, CAL and EST allow
 * SCORE.aboutYears either side; BEF y allows any year up to y - 1 and AFT y
 * any year from y + 1; BET x AND y and FROM x TO y allow x to y.
 */
export function yearRange(year: number | null, raw?: string | null): [number, number] | null {
  if (year === null) return null;
  const v = (raw ?? "").toUpperCase().replace(/\([^)]*\)?/g, " ").trim();
  if (!v) return [year, year];
  const body = v.replace(/@#D[^@]*@/g, " ").trim();
  const range = /^(?:@#D[^@]*@\s*)?(?:BET\s+.+?\s+AND|FROM\s+.+?\s+TO)\s+(.+)$/.exec(v);
  if (range) {
    const hi = parseYear(range[1]);
    return hi !== null && hi >= year ? [year, hi] : null;
  }
  if (/^BET\b/.test(body)) return null;
  if (/^FROM\b/.test(body)) return [year, Infinity];
  if (/^TO\b/.test(body)) return [-Infinity, year];
  if (/^BEF\b/.test(body)) return [-Infinity, year - 1];
  if (/^AFT\b/.test(body)) return [year + 1, Infinity];
  if (/^(ABT|ABOUT|CAL|EST)\b/.test(body)) return [year - SCORE.aboutYears, year + SCORE.aboutYears];
  return [year, year];
}

/** Attribute score in [0,1]. Missing fields are neutral: their weight is dropped. A sex conflict lowers it (SCORE.sexMismatch). */
export function attributeScore(a: ScorePerson, b: ScorePerson): { attr: number; reasons: string[] } {
  const w = SCORE.weights;
  const parts: [number, number | null, string][] = [
    [w.given, givenSim(a, b), `given name ${a.given} / ${b.given}`],
    [w.surname, surnameSim(a.surname, b.surname), `surname ${a.surname} / ${b.surname}`],
    [w.birthYear, yearSim(yearRange(a.by, a.bd), yearRange(b.by, b.bd)), `born ${a.bd ?? a.by} / ${b.bd ?? b.by}`],
    [w.deathYear, yearSim(yearRange(a.dy, a.dd), yearRange(b.dy, b.dd)), `died ${a.dd ?? a.dy} / ${b.dd ?? b.dy}`],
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
  let attr = weight > 0 ? sum / Math.max(weight, SCORE.minEvidence) : 0;
  if (sexConflict(a.sex, b.sex)) {
    attr *= SCORE.sexMismatch;
    reasons.unshift(`sex differs: ${a.sex} / ${b.sex} (score lowered)`);
  }
  return { attr: round(attr), reasons };
}

/**
 * Direct contradictions between the two records themselves, as reasons (empty when none):
 * given names (every word, see compareGiven), generational suffix (Jr / Sr),
 * birth or death years more than yearGate apart, one record dying before the
 * other was born, and a merged lifespan over SCORE.maxLifespan years.
 * The last two read qualified dates conservatively (yearRange): "BEF 1852"
 * is a death in 1851 at the latest, "ABT 1850" a birth in 1848 to 1852, and
 * only a contradiction for every year the dates allow counts.
 */
export function contradictions(a: ScorePerson, b: ScorePerson): string[] {
  const out: string[] = [];
  const g = compareGiven(a.given, b.given);
  if (g.conflict) out.push(g.conflict);
  const sa = nameSuffix(a.given, a.suffix);
  const sb = nameSuffix(b.given, b.suffix);
  if (sa && sb && sa !== sb) out.push(`name suffixes differ: ${a.suffix || a.given} / ${b.suffix || b.given}`);
  const aBorn = yearRange(a.by, a.bd);
  const aDied = yearRange(a.dy, a.dd);
  const bBorn = yearRange(b.by, b.bd);
  const bDied = yearRange(b.dy, b.dd);
  if ((yearGap(aBorn, bBorn) ?? 0) > SCORE.yearGate) out.push(`birth years differ: ${a.bd ?? a.by} / ${b.bd ?? b.by}`);
  if ((yearGap(aDied, bDied) ?? 0) > SCORE.yearGate) out.push(`death years differ: ${a.dd ?? a.dy} / ${b.dd ?? b.dy}`);
  const diedBefore = (d: [number, number] | null, bornLater: [number, number] | null) =>
    d !== null && bornLater !== null && d[1] + SCORE.lifespanSlack < bornLater[0];
  if (diedBefore(aDied, bBorn)) out.push(`died ${a.dd ?? a.dy}, before the other was born (${b.bd ?? b.by})`);
  if (diedBefore(bDied, aBorn)) out.push(`died ${b.dd ?? b.dy}, before the other was born (${a.bd ?? a.by})`);
  // The shortest life the merged record could have: the earliest possible death
  // minus the latest possible birth. A record that is already impossible on its
  // own is that record's problem, not a reason against this pair.
  const births = [aBorn, bBorn].filter((x): x is [number, number] => x !== null);
  const deaths = [aDied, bDied].filter((x): x is [number, number] => x !== null);
  if (births.length > 0 && deaths.length > 0) {
    const shortest = Math.min(...deaths.map((d) => d[0])) - Math.max(...births.map((x) => x[1]));
    const alone = (born: [number, number] | null, died: [number, number] | null) =>
      born !== null && died !== null && died[0] - born[1] > SCORE.maxLifespan;
    if (shortest > SCORE.maxLifespan && !alone(aBorn, aDied) && !alone(bBorn, bDied)) {
      out.push(`together the records give a lifespan of at least ${shortest} years`);
    }
  }
  return out;
}

/**
 * True when the given name of one record is the surname of the other and the
 * other way round ("Wang /Xiuying/" / "Xiuying /Wang/"): a name written in
 * family-name-first order in one tree.
 */
export function namesSwapped(a: ScorePerson, b: ScorePerson): boolean {
  const k = normalizeSurname;
  if (!k(a.given) || !k(a.surname) || !k(b.given) || !k(b.surname)) return false;
  return k(a.given) !== k(b.given) && k(a.given) === k(b.surname) && k(a.surname) === k(b.given);
}

/**
 * Reasons that keep a pair below strong without contradicting it: a sex
 * conflict (often a typo), birth years capYears or more apart (often a
 * same-named sibling), or birth places that clearly name different towns
 * (common names in one community).
 */
export function strongCaps(a: ScorePerson, b: ScorePerson): string[] {
  const out: string[] = [];
  if (sexConflict(a.sex, b.sex)) out.push("sex differs: not strong");
  const gap = yearGap(yearRange(a.by, a.bd), yearRange(b.by, b.bd));
  if (gap !== null && gap >= SCORE.capYears) {
    out.push(`born ${gap} years apart: not strong`);
  }
  if (placesDiffer(a.bp, b.bp)) out.push(`born in different places: ${a.bp} / ${b.bp}`);
  return out;
}

const roleClass = (r: Role) => (r === "father" || r === "mother" || r === "parent" ? "parent" : r);

/** Similarity used for fuzzy relative pairs, or null when they do not look alike. */
function fuzzySim(a: ScorePerson, b: ScorePerson): number | null {
  if (a.sex !== b.sex) return null;
  const left = yearRange(a.by, a.bd);
  const right = yearRange(b.by, b.bd);
  if (!bounded(left) || !bounded(right) || yearGap(left, right)! > SCORE.fuzzyYears) return null;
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

/** b with given name and surname swapped when namesSwapped(a, b), else b itself. */
const swappedFor = (a: ScorePerson, b: ScorePerson): ScorePerson =>
  namesSwapped(a, b) ? { ...b, given: b.surname, surname: b.given } : b;

/** contradictions(a, b), reading a family-name-first name the right way round (as scorePair does). */
export function pairContradictions(a: ScorePerson, b: ScorePerson): string[] {
  return contradictions(a, swappedFor(a, b));
}

/**
 * The full score of one pair:
 *   attr  = weighted mean of field similarities, divided by max(weights present, minEvidence),
 *           times sexMismatch when the records give different sexes
 *   ctx   = contextScore(...), or min(ctx, 0) + contradiction when the records contradict
 *           each other (any given-name word, name suffix, birth year, death year, a
 *           death before the other's birth, or a lifespan over maxLifespan; see contradictions)
 *   total = clamp01(attrWeight * attr + ctx), then at most strong - capMargin when
 *           strongCaps finds a reason (sex conflict, birth years capYears+ apart, different
 *           birth towns) or the given name and surname are swapped (namesSwapped)
 * Ties at total 1 are broken by attr when candidates are listed (match.ts).
 */
export function scorePair(
  a: ScorePerson,
  b: ScorePerson,
  aRels: ScoreRelative[],
  bRels: ScoreRelative[],
): ScoreBreakdown {
  // A name written family-name first in one tree is compared the other way
  // round. It can be a match, but never a strong one on its own.
  const swapped = namesSwapped(a, b);
  const bn = swappedFor(a, b);
  const at = attributeScore(a, bn);
  const cx = contextScore(aRels, bRels);
  const against = contradictions(a, bn);
  const ctx = against.length === 0 ? cx.ctx : round(Math.max(SCORE.ctxFloor, Math.min(cx.ctx, 0) + SCORE.contradiction));
  const caps = strongCaps(a, bn);
  if (swapped) caps.unshift(`given name and surname swapped: ${a.given} ${a.surname} / ${b.given} ${b.surname}: not strong`);
  let total = totalScore(at.attr, ctx);
  if (caps.length > 0) total = Math.min(total, round(SCORE.strong - SCORE.capMargin));
  return { attr: at.attr, ctx, total, reasons: [...against, ...caps, ...cx.reasons, ...at.reasons] };
}

/** Conservative exact locality key. A country or a placeholder alone is too broad. */
export function specificPlace(place: string | null): string | null {
  const parts = placeParts(place);
  if (parts.length < 2 || !placeWordKey(place?.split(",")[0] ?? "") ||
      /^(unknown|unk|private|living|unspecified|not known|n a|none|missing)$/i.test(parts[0])) return null;
  return parts.join(",");
}
