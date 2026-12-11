import { expect, it } from "vitest";
import { household, person, trees } from "./fixtures/linkage";

const known = (id: string) => person(id, "1879", "Perth, Scotland", "Henry /Banks/");
const twins = [person("Y", "1908", "York, England"), person("Z", "1908", "York, England")];
const one = person("X", "1908", "York, England");

it.each(["graph", "attribute"] as const)("defers sparse records and resolves a supported control in %s", mode => {
  for (const [a, b] of [
    [household("Jones"), household("Taylor")], [person("A"),person("B")],
    [person("A", "1908", "Unknown, England"),person("B", "1908", "Unknown, England")],
    [person("A")+"\n1 DEAT\n2 DATE ABT 1980", person("B")+"\n1 DEAT\n2 DATE 1980"],
  ]) {
    const e = trees(a, b);
    expect(e.autoMerge(mode, 0.5, "conservative").accepted).toBe(0);
    expect(e.stats().candidates.open).toBe(1);
  }
  const e = trees(known("A"), known("B"));
  expect(e.autoMerge(mode, 0.5, "conservative").accepted).toBe(1);
});

it("does not let an injected unsupported namesake establish the identity of a spouse", () => {
  const e = trees(household("Jones"), household("Taylor"));
  expect(e.accept("A:H|B:H").ok).toBe(true);
  expect(e.autoMerge("graph", 0.5, "conservative").accepted).toBe(0);
});

it("defers both sides of a tie across swaps and ordering, without starving other matches", () => {
  for (const alternatives of [twins, [...twins].reverse(), twins.map((v,i) => v.replace(/@.@/, "@R"+i+"@"))]) {
    for (const reverse of [false,true]) {
      const a = [one,known("M")].join("\n");
      const b = [...alternatives,known("N")].join("\n");
      const e = reverse ? trees(b,a) : trees(a,b);
      expect(e.autoMerge("graph", 0.5, "conservative").accepted).toBe(1);
      expect(e.candidates({status:"accepted"})[0].a.given).toBe("Henry");
      expect(e.stats().candidates.open).toBe(2);
    }
  }
});

it("looks past the first queue page for tied alternatives", () => {
  const e = trees(one, Array.from({ length: 301 }, (_,i) => person("R"+i, "1908", "York, England")).join("\n"));
  expect(e.candidate("A:X|B:R0").tiedAlternatives).toHaveLength(300);
  expect(e.autoMerge("graph", 0.5, "conservative").accepted).toBe(0);
});
