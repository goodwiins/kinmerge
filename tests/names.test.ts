import { describe, expect, it } from "vitest";
import { jaroWinkler, normalizeGiven, normalizeSurname, soundex } from "../src/core/names";

describe("soundex", () => {
  it.each([
    ["Robert", "R163"], ["Rupert", "R163"], ["Ashcraft", "A261"], ["Tymczak", "T522"],
    ["Pfister", "P236"], ["Honeyman", "H555"], ["Lee", "L000"], ["O'Brien", "O165"],
  ])("%s -> %s", (name, code) => expect(soundex(name)).toBe(code));
  it("returns empty for empty input", () => {
    expect(soundex("")).toBe("");
    expect(soundex("  -- ")).toBe("");
  });
});

describe("jaroWinkler", () => {
  it("matches the textbook values", () => {
    expect(jaroWinkler("MARTHA", "MARHTA")).toBeCloseTo(0.961, 3);
    expect(jaroWinkler("DIXON", "DICKSONX")).toBeCloseTo(0.813, 3);
  });
  it("is 1 for equal, 0 for disjoint or empty", () => {
    expect(jaroWinkler("smith", "SMITH")).toBe(1);
    expect(jaroWinkler("abc", "xyz")).toBe(0);
    expect(jaroWinkler("", "abc")).toBe(0);
    expect(jaroWinkler("", "")).toBe(1);
  });
  it("stays in [0,1]", () => {
    for (const [a, b] of [["Smith", "Smyth"], ["Catherine", "Katherine"], ["Jo", "Joseph"]]) {
      const v = jaroWinkler(a, b);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});

describe("normalizeGiven", () => {
  it.each([
    ["Wm.", "william"], ["Bill", "william"], ["Jno", "john"], ["Jack", "john"],
    ["Katie", "catherine"], ["Katherine", "catherine"], ["Catherine Ann", "catherine"],
    ["Betsy", "elizabeth"], ["Peggy", "margaret"], ["Polly", "mary"], ["Thos.", "thomas"],
    ["Jas", "james"], ["Chas", "charles"], ["Robt", "robert"], ["  JOHN  Henry ", "john"],
    ["Émile", "emile"], ["", ""],
  ])("%s -> %s", (s, want) => expect(normalizeGiven(s)).toBe(want));
});

describe("normalizeSurname", () => {
  it.each([["Mac Donald", "macdonald"], ["O'Brien", "obrien"], ["Smith-Jones", "smithjones"], ["Müller", "muller"]])(
    "%s -> %s",
    (s, want) => expect(normalizeSurname(s)).toBe(want),
  );
});
