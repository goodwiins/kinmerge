import { expect, it } from "vitest";
import { yearGap, yearRange } from "../src/core/score";
import { person, trees } from "./fixtures/linkage";

it("uses inclusive bounds, preserves periods, and treats malformed ranges as unknown", () => {
  expect(yearGap([1900,1910],[1908,1908])).toBe(0);
  expect(yearGap([1900,1910],[1910,1910])).toBe(0);
  expect(yearGap([1915,1920],[1900,1910])).toBe(5);
  expect(yearGap(null,[1908,1908])).toBeNull();
  expect(yearRange(1910, "BET 1910 AND 1900")).toBeNull();
  expect(yearRange(1900,"FROM 1900 TO 1910")).toEqual([1900,1910]);
  expect(yearRange(1900,"FROM 1900")).toEqual([1900,Infinity]);
  expect(yearRange(1900,"TO 1900")).toEqual([-Infinity,1900]);
  expect(yearRange(1900,"BET @#DJULIAN@ 1900 AND @#DGREGORIAN@ 1910")).toEqual([1900,1910]);
});

it.each(["BET 1900 AND 1910", "BEF 1912", "AFT 1900", "ABT 1905", "FROM 1900 TO 1910"])(
  "keeps %s for review without claiming exact agreement", date => {
    const e = trees(person("A",date), person("B","1908"));
    expect(e.candidates()).toHaveLength(1);
    const c = e.candidate("A:A|B:B");
    expect(c.score.total).toBeLessThan(0.75);
    expect(c.score.reasons.join()).not.toMatch(/years differ|years apart/);
    expect(e.autoMerge("graph",0.5,"conservative").accepted).toBe(0);
    expect(e.exportGedcom().text).toContain("2 DATE "+date);
  });

it("keeps the exact two-year gate and excludes disjoint ranges", () => {
  for (const [raw, n] of [["1906",1],["1905",0],["BET 1890 AND 1904",0]] as const) {
    expect(trees(person("A",raw),person("B","1908")).candidates()).toHaveLength(n);
  }
});

it("interprets the two calendars of a range independently", () => {
  const e = trees(person("A","BET 1900 AND HEBREW 5670"), person("B","1908"));
  expect(e.candidate("A:A|B:B").a.birthYear).toBe(1900);
  expect(trees(person("A","BET 1900 AND HEBREW 5670"), person("B","1810")).candidates()).toHaveLength(0);
});

it.each(["BEF 1912", "BET 1900 AND 1910"])("accepts overlapping %s without a flag or export warning", date => {
  const e = trees(person("A", date), person("B", "1908"));
  expect(e.accept("A:A|B:B")).toMatchObject({ ok: true, flags: [] });
  expect(e.exportGedcom().warnings.join()).not.toContain("conflicting facts");
});

it.each([["BEF 1908", false], ["BET 1900 AND 1906", true]] as const)(
  "describes %s as written and applies the flag and export thresholds separately", (date, flagged) => {
    const e = trees(person("A", date), person("B", "1908"));
    const result = e.accept("A:A|B:B");
    expect(result.ok).toBe(true);
    expect(result.flags).toHaveLength(flagged ? 1 : 0);
    if (flagged) expect(result.flags[0].message).toContain(date);
    expect(e.exportGedcom().warnings.join()).toContain(date + " (tree A) / 1908 (tree B), kept 1908");
  });

it("checks death date ranges and keeps the original qualified date in a warning", () => {
  const e = trees(person("A")+"\n1 DEAT\n2 DATE AFT 1970", person("B")+"\n1 DEAT\n2 DATE BEF 1970");
  expect(e.accept("A:A|B:B").flags[0].message).toContain("death year AFT 1970");
  expect(e.exportGedcom().warnings.join()).toContain("AFT 1970 (tree A) / BEF 1970 (tree B), kept AFT 1970");
});
