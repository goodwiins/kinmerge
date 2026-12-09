// Focused tests for the scoring rules in src/core/score.ts. All people are synthetic.
import { describe, expect, it } from "vitest";
import {
  SCORE, compareGiven, contradictions, factConflicts, placesDiffer, scorePair, strongCaps, surnameSim,
  type ScorePerson, type ScoreRelative,
} from "../src/core/score";

let n = 0;
const person = (tree: "A" | "B", p: Partial<ScorePerson> = {}): ScorePerson => ({
  id: `${tree}:P${++n}`, tree, given: "John", surname: "Vell", sex: "M",
  by: 1850, bp: null, dy: null, dp: null, cid: `${tree}:C${n}`, ...p,
});
/** A father confirmed in both trees (same cid), to give a pair strong context. */
const confirmedFather = (): [ScoreRelative[], ScoreRelative[]] => {
  const f = { given: "Ambrose", surname: "Vell", sex: "M", by: 1820, bp: null, dy: null, dp: null, cid: "A:F", role: "father" as const, cidTrees: ["A", "B"] };
  return [[{ ...f, id: "A:F", tree: "A" }], [{ ...f, id: "B:F", tree: "B" }]];
};

describe("genealogy-first-given-token-only: every given name counts", () => {
  it("Mary Ann vs Mary Jane is a contradiction", () => {
    expect(compareGiven("Mary Ann", "Mary Jane").conflict).toMatch(/middle names differ/);
    const [ra, rb] = confirmedFather();
    const s = scorePair(person("A", { given: "Mary Ann", sex: "F" }), person("B", { given: "Mary Jane", sex: "F" }), ra, rb);
    expect(s.total).toBeLessThan(SCORE.suggest);
    const same = scorePair(person("A", { given: "Mary Ann", sex: "F" }), person("B", { given: "Mary Ann", sex: "F" }), ra, rb);
    expect(same.total).toBe(1);
  });
  it("Mary Ann vs Mary is compatible but lower than an exact match", () => {
    const g = compareGiven("Mary Ann", "Mary");
    expect(g.conflict).toBeNull();
    expect(g.sim).toBeLessThan(1);
    expect(g.sim).toBeGreaterThanOrEqual(SCORE.givenGate);
  });
  it("a call name taken from the middle name is compatible", () => {
    const g = compareGiven("John William", "William");
    expect(g.conflict).toBeNull();
    expect(g.sim).toBe(SCORE.callName);
    expect(compareGiven("John", "William").conflict).not.toBeNull();
  });
});

describe("genealogy-non-latin-names-erased", () => {
  it("different Cyrillic given names contradict, equal ones match", () => {
    expect(compareGiven("Евдокия", "Марфа").conflict).not.toBeNull();
    expect(compareGiven("Евдокия", "Евдокия")).toEqual({ sim: 1, conflict: null });
    expect(surnameSim("Кругликова", "Kruglikova")).toBe(1);
  });
  it("names in scripts without transliteration still compare", () => {
    expect(compareGiven("秀英", "秀英").sim).toBe(1);
    expect(compareGiven("秀英", "美玲").conflict).not.toBeNull();
  });
});

describe("genealogy-jr-sr-suffix-ignored", () => {
  it("different suffixes contradict, inside the given name or in NSFX", () => {
    const sr = person("A", { given: "Josiah Sr.", by: 1801 });
    const jr = person("B", { given: "Josiah Jr.", by: null });
    expect(contradictions(sr, jr).join()).toMatch(/suffixes differ/);
    const nsfx = contradictions(person("A", { given: "Josiah", suffix: "Sr." }), person("B", { given: "Josiah", suffix: "Jr.", by: null }));
    expect(nsfx.join()).toMatch(/suffixes differ/);
    expect(scorePair(sr, jr, [], []).total).toBeLessThan(SCORE.suggest);
  });
  it("equal, missing or equivalent suffixes do not contradict", () => {
    expect(contradictions(person("A", { given: "Josiah Jr." }), person("B", { given: "Josiah Jr." }))).toEqual([]);
    expect(contradictions(person("A", { given: "Josiah Jr." }), person("B", { given: "Josiah" }))).toEqual([]);
    expect(contradictions(person("A", { given: "Josiah", suffix: "II" }), person("B", { given: "Josiah Jr." }))).toEqual([]);
    expect(compareGiven("Josiah Jr.", "Josiah").sim).toBe(1);
  });
});

describe("genealogy-initials-middle-names-missed", () => {
  it("a fitting initial is a weak match, never a contradiction", () => {
    expect(compareGiven("Elizabeth", "E.")).toEqual({ sim: SCORE.initialSim, conflict: null });
    expect(compareGiven("Keziah", "K.").conflict).toBeNull();
    expect(compareGiven("Catharina", "K.").conflict).toBeNull();
    expect(compareGiven("Elizabeth", "M.").conflict).not.toBeNull();
    expect(compareGiven("J. W.", "John William").conflict).toBeNull();
  });
  it("C/K, Ph/F and Y/I/J spelling variants are compatible", () => {
    expect(compareGiven("Catharina", "Katharina").conflict).toBeNull();
    expect(compareGiven("Philippa", "Filippa").conflict).toBeNull();
    expect(surnameSim("Kohen", "Cohen")).toBe(SCORE.surnameVariant);
    expect(surnameSim("van der Berg", "Berg")).toBe(SCORE.surnameVariant);
    expect(surnameSim("Smith", "Smith")).toBe(1);
  });
});

describe("critic-living-private-placeholders-matched", () => {
  it("placeholder given names are missing evidence, not a match", () => {
    for (const g of ["Living", "Private", "Unknown", "NN", "N.N.", "?", "Infant", "Baby", ""]) {
      expect(compareGiven(g, g)).toEqual({ sim: null, conflict: null });
    }
    const a = person("A", { given: "Living", surname: "Quillfeather", by: null });
    const b = person("B", { given: "Living", surname: "Quillfeather", by: null });
    const s = scorePair(a, b, [], []);
    expect(s.total).toBeLessThan(SCORE.suggest);
    expect(s.reasons.join()).not.toMatch(/given name/);
  });
});

describe("genealogy-same-name-sibling-strong", () => {
  it("one record dying before the other was born is a contradiction", () => {
    const dead = person("A", { by: 1850, dy: 1851 });
    const later = person("B", { by: 1853 });
    expect(contradictions(dead, later).join()).toMatch(/before the other was born/);
    const [ra, rb] = confirmedFather();
    expect(scorePair(dead, later, ra, rb).total).toBeLessThan(SCORE.suggest);
    // A death in the birth year of the other (or one year off) is tolerated.
    expect(contradictions(person("A", { by: 1850, dy: 1852 }), person("B", { by: 1853 }))).toEqual([]);
  });
  it("a 3-year birth gap with a confirmed parent stays below strong", () => {
    const [ra, rb] = confirmedFather();
    const a = person("A", { given: "Ruth", sex: "F", by: 1867 });
    const b = person("B", { given: "Ruth", sex: "F", by: 1870 });
    expect(strongCaps(a, b).join()).toMatch(/3 years apart/);
    const s = scorePair(a, b, ra, rb);
    expect(s.total).toBeLessThan(SCORE.strong);
    expect(s.total).toBeGreaterThanOrEqual(SCORE.suggest);
    expect(s.reasons[0]).toMatch(/not strong/);
    // Two years apart is not capped.
    expect(scorePair(a, person("B", { given: "Ruth", sex: "F", by: 1869 }), ra, rb).total).toBeGreaterThanOrEqual(SCORE.strong);
  });
});

describe("genealogy-endogamy-birthplace-no-gate", () => {
  it("clearly different birth towns cap the total below strong", () => {
    const [ra, rb] = confirmedFather();
    const a = person("A", { given: "Moshe", surname: "Kahan", bp: "Brody, Galicia" });
    const b = person("B", { given: "Moshe", surname: "Kahan", bp: "Belz, Galicia" });
    const s = scorePair(a, b, ra, rb);
    expect(s.total).toBe(Math.round((SCORE.strong - SCORE.capMargin) * 1000) / 1000);
    expect(s.reasons).toContain("born in different places: Brody, Galicia / Belz, Galicia");
  });
  it("a more precise place or a spelling variant is not different", () => {
    expect(placesDiffer("Dunmore", "Saint Ulric Parish, Dunmore, Kelvar County")).toBe(false);
    expect(placesDiffer("London, England", "England")).toBe(false);
    expect(placesDiffer("Brodie", "Brody")).toBe(false);
    expect(placesDiffer(null, "Belz")).toBe(false);
    expect(placesDiffer("Brody", "Belz")).toBe(true);
  });
});

describe("critic-merge-conflicting-facts-dropped: factConflicts", () => {
  it("lists disagreeing birth and death facts in plain words", () => {
    const a = { birthYear: 1820, birthPlace: "Dunmore", deathYear: 1880, deathPlace: "Dunmore" };
    const b = { birthYear: 1822, birthPlace: "Saint Ulric Parish, Dunmore, Kelvar County, Aldmark", deathYear: 1883, deathPlace: "Port Hessel, Aldmark" };
    expect(factConflicts(a, b)).toEqual([
      "birth year differs: 1820 / 1822",
      "death year differs: 1880 / 1883",
      "death place differs: Dunmore / Port Hessel, Aldmark",
    ]);
  });
  it("accepts ScorePerson fields and ignores missing facts", () => {
    expect(factConflicts(person("A", { by: 1850, dy: null }), person("B", { by: 1850, dy: 1900 }))).toEqual([]);
    expect(factConflicts({ by: 1850 }, { birthYear: 1851 })).toEqual(["birth year differs: 1850 / 1851"]);
  });
});

// ---------------------------------------------------------------- round 2 --

// genealogy-same-name-sibling-strong (variant a): qualified dates feed the lifespan contradiction
describe("qualified dates in the death-before-birth contradiction", () => {
  it("a death 'BEF 1852' contradicts a birth in 1853", () => {
    const dead = person("A", { given: "Mary", sex: "F", by: 1850, bd: "ABT 1850", dy: 1852, dd: "BEF 1852" });
    const later = person("B", { given: "Mary", sex: "F", by: 1853 });
    expect(contradictions(dead, later).join()).toMatch(/died BEF 1852, before the other was born \(1853\)/);
    const [ra, rb] = confirmedFather();
    expect(scorePair(dead, later, ra, rb).total).toBeLessThan(SCORE.suggest);
  });

  it("ABT allows two years either side, so it never contradicts within that", () => {
    const died = (dy: number, dd: string | null) => person("A", { by: null, dy, dd });
    const born = (by: number, bd: string | null) => person("B", { by, bd });
    // Exact years: death 1850, birth 1853 is a contradiction (slack of one year).
    expect(contradictions(died(1850, null), born(1853, null)).join()).toMatch(/before the other was born/);
    // ABT 1853 may be 1851: no contradiction.
    expect(contradictions(died(1850, null), born(1853, "ABT 1853"))).toEqual([]);
    // ABT 1850 death may be 1852: no contradiction with a birth in 1853.
    expect(contradictions(died(1850, "ABT 1850"), born(1853, null))).toEqual([]);
    // AFT 1850 death and BET 1850 AND 1855 death are open-ended or late enough.
    expect(contradictions(died(1850, "AFT 1850"), born(1853, null))).toEqual([]);
    expect(contradictions(died(1850, "BET 1850 AND 1855"), born(1853, null))).toEqual([]);
  });

  it("reads the dates the same way in both directions", () => {
    const a = person("A", { given: "Mary", sex: "F", by: 1853 });
    const b = person("B", { given: "Mary", sex: "F", by: 1850, bd: "ABT 1850", dy: 1852, dd: "BEF 1852" });
    expect(contradictions(a, b).join()).toMatch(/before the other was born/);
  });
});

// critic-impossible-lifespan-merge-unflagged: over 110 years is a contradiction before the merge
describe("a merged lifespan over 110 years", () => {
  it("is a contradiction, so the pair falls below suggest", () => {
    const a = person("A", { given: "Jory", surname: "Pellingham", by: 1700 });
    const b = person("B", { given: "Jory", surname: "Pellingham", by: null, dy: 1815 });
    expect(contradictions(a, b)).toContain("together the records give a lifespan of at least 115 years");
    expect(scorePair(a, b, [], []).total).toBeLessThan(SCORE.suggest);
    const c = person("B", { given: "Jory", surname: "Pellingham", by: null, dy: 1890 });
    expect(scorePair(a, c, [], []).total).toBeLessThan(SCORE.suggest);
  });

  it("is conservative with qualified dates and leaves a record that is impossible on its own alone", () => {
    const a = person("A", { by: 1700, bd: "ABT 1700" });
    // ABT 1700 may be 1702, so a death in 1811 may be 109 years later.
    expect(contradictions(a, person("B", { by: null, dy: 1811 }))).toEqual([]);
    expect(contradictions(a, person("B", { by: null, dy: 1815 })).join()).toMatch(/lifespan of at least 113 years/);
    // Both records say 1700-1815 themselves: their own problem, not a reason against the pair.
    const self = { by: 1700, dy: 1815 };
    expect(contradictions(person("A", self), person("B", self))).toEqual([]);
    // A plain 100-year life is fine.
    expect(contradictions(person("A", { by: 1750 }), person("B", { by: null, dy: 1850 }))).toEqual([]);
  });
});

// critic-sex-typo-blocks-spouse-merge (variant): a sex conflict lowers the score, it does not zero it
describe("sex conflict", () => {
  it("lowers attr by SCORE.sexMismatch, says so, and keeps the total below strong", () => {
    const a = person("A", { given: "Leslie", surname: "Varcoe", sex: "M", by: 1840, dy: 1901 });
    const same = scorePair(a, person("B", { given: "Leslie", surname: "Varcoe", sex: "M", by: 1840, dy: 1901 }), [], []);
    const typo = scorePair(a, person("B", { given: "Leslie", surname: "Varcoe", sex: "F", by: 1840, dy: 1901 }), [], []);
    expect(same.attr).toBe(1);
    expect(typo.attr).toBe(SCORE.sexMismatch);
    expect(typo.reasons[0]).toBe("sex differs: not strong");
    expect(typo.reasons).toContain("sex differs: M / F (score lowered)");
    expect(typo.total).toBeGreaterThanOrEqual(SCORE.suggest);
    const [ra, rb] = confirmedFather();
    expect(scorePair(a, person("B", { given: "Leslie", surname: "Varcoe", sex: "F", by: 1840, dy: 1901 }), ra, rb).total).toBeLessThan(SCORE.strong);
  });
});

// genealogy-endogamy-birthplace-no-gate (variant): shared parish names and region-first places
describe("placesDiffer compares the most specific parts", () => {
  it.each([
    ["St Mary, Truro, Cornwall", "St Mary, Penzance, Cornwall", true],
    ["Saint Mary, Truro, Cornwall", "St. Mary, Truro, Cornwall", false],
    ["Galicia, Brody", "Galicia, Belz", true],
    ["Galicia, Brody", "Brody, Galicia", false],
    ["Brody", "Galicia, Brody", false],
    ["Truro, Cornwall, England", "Truro, Cornwall, UK", false],
    ["Kolomyja, Galicia", "Kolomyya, Galicia", false],
    ["Brody, Galicia", "Belz, Galicia", true],
    ["Dunmore", "Saint Ulric Parish, Dunmore", false],
  ])("%s / %s -> %s", (a, b, want) => expect(placesDiffer(a, b)).toBe(want));

  it("caps a same-name pair born in different towns of one parish below strong", () => {
    const [ra, rb] = confirmedFather();
    const s = scorePair(
      person("A", { given: "Jory", surname: "Pascoe", bp: "St Mary, Truro, Cornwall" }),
      person("B", { given: "Jory", surname: "Pascoe", bp: "St Mary, Penzance, Cornwall" }),
      ra,
      rb,
    );
    expect(s.total).toBeLessThan(SCORE.strong);
    expect(s.reasons).toContain("born in different places: St Mary, Truro, Cornwall / St Mary, Penzance, Cornwall");
  });
});

// spell.ts: a name written family-name first in one tree
describe("given name and surname swapped", () => {
  it("is scored the right way round, as a match below strong", () => {
    const a = person("A", { given: "Wang", surname: "Xiuying", sex: "F", by: 1901 });
    const b = person("B", { given: "Xiuying", surname: "Wang", sex: "F", by: 1901 });
    const s = scorePair(a, b, [], []);
    expect(s.reasons[0]).toMatch(/given name and surname swapped/);
    expect(s.total).toBeGreaterThanOrEqual(SCORE.suggest);
    expect(s.total).toBeLessThan(SCORE.strong);
    // Different people whose names only share one word are not read as swapped.
    const c = person("B", { given: "Xiuying", surname: "Li", sex: "F", by: 1901 });
    expect(scorePair(a, c, [], []).reasons.join()).not.toMatch(/swapped/);
  });
});
