import { describe, expect, it } from "vitest";
import { makeDemo } from "../scripts/make-demo";
import { parseGedcom } from "../src/core/gedcom";

describe("makeDemo", () => {
  const seeds = [1, 2, 3, 7];
  const demos = new Map(seeds.map((s) => [s, makeDemo(s)]));

  it("is deterministic", () => {
    const again = makeDemo(1);
    const first = demos.get(1)!;
    expect(again.a).toBe(first.a);
    expect(again.b).toBe(first.b);
    expect(again.truth).toEqual(first.truth);
    expect(makeDemo(2).a).not.toBe(first.a);
  });

  it.each(seeds)("seed %i: sizes, overlap and clean parse", (seed) => {
    const d = demos.get(seed)!;
    const a = parseGedcom(d.a);
    const b = parseGedcom(d.b);
    expect(d.worldSize).toBeGreaterThanOrEqual(250);
    expect(d.worldSize).toBeLessThanOrEqual(400);
    for (const t of [a, b]) {
      expect(t.warnings).toEqual([]);
      expect(t.unsupported).toEqual({});
      expect(t.indis.length / d.worldSize).toBeGreaterThanOrEqual(0.55);
      expect(t.indis.length / d.worldSize).toBeLessThanOrEqual(0.7);
    }
    expect(d.truth.length / d.worldSize).toBeGreaterThanOrEqual(0.35);
    expect(d.truth.length / d.worldSize).toBeLessThanOrEqual(0.5);

    // Truth refers to real records, one to one.
    const ax = new Set(a.indis.map((p) => p.xref));
    const bx = new Set(b.indis.map((p) => p.xref));
    expect(d.truth.every((t) => ax.has(t.a) && bx.has(t.b))).toBe(true);
    expect(new Set(d.truth.map((t) => t.a)).size).toBe(d.truth.length);
    expect(new Set(d.truth.map((t) => t.b)).size).toBe(d.truth.length);

    // B never reuses A's xrefs.
    for (const x of bx) expect(ax.has(x)).toBe(false);
    const af = new Set(a.fams.map((f) => f.xref));
    for (const f of b.fams) expect(af.has(f.xref)).toBe(false);
  });

  it.each(seeds)("seed %i: traps and noise are present", (seed) => {
    const d = demos.get(seed)!;
    const a = parseGedcom(d.a);
    const b = parseGedcom(d.b);
    const truth = new Set(d.truth.map((t) => `${t.a}|${t.b}`));
    // Different people across trees with same name and birth year within 1.
    let traps = 0;
    for (const x of a.indis)
      for (const y of b.indis)
        if (x.given === y.given && x.surname === y.surname && x.birthYear !== null && y.birthYear !== null &&
            Math.abs(x.birthYear - y.birthYear) <= 1 && !truth.has(`${x.xref}|${y.xref}`)) traps++;
    expect(traps).toBeGreaterThanOrEqual(3);

    // Some true pairs differ in surname (married name, variant, transcription).
    const ai = new Map(a.indis.map((p) => [p.xref, p]));
    const bi = new Map(b.indis.map((p) => [p.xref, p]));
    const surnameDiff = d.truth.filter((t) => ai.get(t.a)!.surname !== bi.get(t.b)!.surname).length;
    expect(surnameDiff).toBeGreaterThan(d.truth.length * 0.1);
    const missingYear = a.indis.filter((p) => p.birthYear === null).length / a.indis.length;
    expect(missingYear).toBeGreaterThan(0.05);
    expect(missingYear).toBeLessThan(0.3);
    // Tree A keeps maiden names: a married woman's surname differs from her husband's.
    const wives = a.fams.filter((f) => f.husb && f.wife);
    const sameAsHusband = wives.filter((f) => ai.get(f.wife!)!.surname === ai.get(f.husb!)!.surname).length;
    expect(sameAsHusband / wives.length).toBeLessThan(0.3);
  });
});
