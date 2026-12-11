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

it("keeps relatives out of conservative attribute ranking", () => {
  const a = household("Jones").replace("DATE 1908", "DATE 1908\n2 PLAC York, England");
  const b = household("Taylor").replace("DATE 1908", "DATE 1908\n2 PLAC York, England");
  const e = trees(a, b+"\n"+person("H2","1908","York, England"));
  expect(e.autoMerge("attribute",0.5,"conservative").accepted).toBe(0);
});

it("does not mistake a missing town for a matching locality", () => {
  const raw = person("A","1908","?, Yorkshire, England");
  expect(trees(raw,raw).autoMerge("graph",0.5,"conservative").accepted).toBe(0);
});

it("provides the full competing IDs for ties on both endpoints", () => {
  const e = trees([one,twins[0]].join("\n"),twins.join("\n"));
  expect(e.candidate("A:X|B:Y").tiedAlternatives?.sort()).toEqual(["A:X|B:Z","A:Y|B:Y"]);
});

it.each(["graph", "attribute"] as const)("defers %s decisions when a shortlist can hide a tied rival", mode => {
  const others = Array.from({ length: 398 }, (_, i) => person("R"+i, "1908", "Hove, England"));
  const alternatives = [one, ...others, twins[0]];
  for (const order of [alternatives, [...alternatives].reverse()]) {
    const e = trees(person("A", "1908", "York, England"), order.join("\n"));
    expect(e.autoMerge(mode, 0.5, "conservative").accepted).toBe(0);
    expect(e.stats().candidates.open).toBe(5);
    expect(e.accept(e.candidates()[0].id).ok).toBe(true);
  }
});

it("leaves hidden rivals in large sibling groups for the reviewer regardless of child order", () => {
  function family(side: "A" | "B", reverse: boolean) {
    const children = Array.from({ length: 51 }, (_, i) => {
      const id = "C" + i;
      if (side === "A" && i > 0) return person(id, "1910", "", "Carol /Jones/").replace("SEX M", "SEX F");
      const town = side === "A" || i === 0 || i === 50 ? "York" : "Hove";
      return person(id, "1908", town + ", England", side === "A" ? "Morgan /Jones/" : "Morgan /Taylor/");
    });
    const links = children.map((_, i) => "1 CHIL @C" + i + "@");
    return [person("F", "1880", "Bristol, England", "Charles /Black/"), ...children,
      "0 @F1@ FAM", "1 HUSB @F@", ...(reverse ? links.reverse() : links)].join("\n");
  }
  for (const reverse of [false, true]) {
    const e = trees(family("A", false), family("B", reverse));
    expect(e.autoMerge("graph", 0.5, "conservative").accepted).toBe(1);
    expect(e.candidate("A:F|B:F").status).toBe("accepted");
    expect(e.stats().limitedSearchPeople).toBe(102);
    expect(e.stats().candidates.open).toBe(5);
    e.seedCandidates();
    expect(e.autoMerge("graph", 0.5, "conservative").accepted).toBe(0);
    expect(e.accept(e.candidates({ status: "open" })[0].id).ok).toBe(true);
  }
});
