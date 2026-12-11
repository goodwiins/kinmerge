import { largeBlock } from "../src/core/common-names";
import { expect, it } from "vitest";
import { person, trees } from "./fixtures/linkage";

const many = (n: number, date = "1908") => Array.from({length:n}, (_,i) => person("R"+i, date)).join("\n");

it("reports the 400-record boundary, counting each restricted record once", () => {
  for (const n of [398,399,400]) {
    const e = trees(person("A","")+"\n1 NAME Morgan /Ellis/", many(n));
    expect(e.stats().candidates.open).toBe(n === 400 ? 0 : n);
    expect(e.stats().limitedSearchPeople).toBe(n === 400 ? 1 : 0);
    expect(e.seedCandidates()).toBe(0);
    expect(e.stats().limitedSearchPeople).toBe(n === 400 ? 1 : 0);
    e.reset();
    expect(e.stats().limitedSearchPeople).toBe(0);
  }
});

it.each(["", "BEF 1912", "AFT 1900"])("recovers a matching locality in either direction with %s", raw => {
  const sparse = person("A",raw,"York, England");
  const other = many(399)+"\n"+person("B","1908","York, England");
  for (const [a,b] of [[sparse,other],[other,sparse]]) {
    const e = trees(a,b);
    expect(e.stats().candidates.open).toBe(1);
    expect(e.stats().limitedSearchPeople).toBeGreaterThanOrEqual(1);
  }
});

it("finds compatible bounded dates on either side of a large group", () => {
  const range = person("A","BET 1900 AND 1910");
  const other = many(399,"1840")+"\n"+person("B","1908");
  for (const [a,b] of [[range,other],[other,range]]) expect(trees(a,b).stats().candidates.open).toBe(1);
});

it("bounds comparisons for 5,000 namesakes and never overfills either side", () => {
  const e = trees(many(2500),many(2500));
  expect(e.stats().limitedSearchPeople).toBe(5000);
  const counts = new Map<string, number>();
  for (const c of e.candidates()) {
    for (const p of [c.a,c.b]) counts.set(p.id,(counts.get(p.id) ?? 0)+1);
  }
  expect(counts.size).toBe(5000);
  expect(Math.max(...counts.values())).toBeLessThanOrEqual(5);
}, 60000);

it("keeps impossible lifetimes out of the five-partner allowance", () => {
  const others = Array.from({length:399}, (_,i) => person("R"+i,"1906")+"\n1 DEAT\n2 DATE 1906");
  const e = trees(person("A","1908"), [...others, person("B","1906")].join("\n"));
  expect(e.candidates().map(c => c.id)).toEqual(["A:A|B:B"]);
});

it("prunes disjoint open dates in the same town without a cross product", () => {
  let visits = 0;
  const side = (prefix: string, bounds: [number, number]) => Array.from({ length: 2500 }, (_, i) => ({
    id: prefix+i, cid: prefix+i, place: "york,england", sex: "M", death: null, given: "morgan",
    get bounds() { visits++; return bounds; },
  }));
  const left = side("A", [-Infinity, 1900]);
  const right = side("B", [1910, Infinity]);
  const limited = new Set<string>();
  largeBlock(left, right, 2, 5, limited, () => { throw new Error("Disjoint ranges"); });
  expect(limited.size).toBe(5000);
  expect(visits).toBeLessThan(5000 * 100);
});
