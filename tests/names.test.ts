import { describe, expect, it } from "vitest";
import {
  foldName, givenKey, givenTokens, isPlaceholderGiven, jaroWinkler, nameSuffix, normalizeGiven, normalizeSurname,
  soundex, stripJoinedParticles, surnameCore, surnameKey, surnameKeys, variantFold,
} from "../src/core/names";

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

// genealogy-non-latin-names-erased: other scripts must not normalise to "".
describe("non-Latin and special letters", () => {
  it("transliterates Cyrillic and Greek so Soundex works", () => {
    expect(normalizeGiven("Марфа")).toBe("marfa");
    expect(normalizeSurname("Кругликова")).toBe("kruglikova");
    expect(soundex("Кругликов")).toBe("K624");
    expect(soundex("Евдокия")).not.toBe(soundex("Марфа"));
    expect(normalizeGiven("Νικόλαος")).toBe("nikolaos");
  });
  it("spells out letters that NFD does not split", () => {
    expect(normalizeSurname("Łukasik")).toBe("lukasik");
    expect(normalizeSurname("Østergaard")).toBe("ostergaard");
    expect(normalizeSurname("Straße")).toBe("strasse");
    expect(foldName("Æðelþryð Œ")).toBe("aedelthryd oe");
    expect(soundex("Łukasik")).toBe(soundex("Lukasik"));
  });
  it("keeps scripts it cannot transliterate as a stable non-empty key", () => {
    expect(soundex("王")).toBe("X王");
    expect(soundex("王")).toBe(soundex(" 王 "));
    expect(soundex("王")).not.toBe(soundex("李"));
    expect(soundex("כהן")).toBe("Xכהן");
    expect(normalizeGiven("秀英")).toBe("秀英");
  });
});

// critic-living-private-placeholders-matched
describe("placeholder given names", () => {
  it.each(["Living", "PRIVATE", "Unknown", "NN", "N.N.", "?", "Infant", "Baby", "Baby Boy", "", "_____"])(
    "%s carries no evidence",
    (s) => {
      expect(isPlaceholderGiven(s)).toBe(true);
      expect(normalizeGiven(s)).toBe("");
      expect(givenTokens(s)).toEqual([]);
      expect(givenKey(s)).toBe("");
    },
  );
  it("does not treat real names as placeholders", () => {
    expect(isPlaceholderGiven("Livia")).toBe(false);
    expect(isPlaceholderGiven("N.")).toBe(false);
  });
});

// genealogy-first-given-token-only and genealogy-jr-sr-suffix-ignored
describe("givenTokens and nameSuffix", () => {
  it("keeps every given name and drops suffixes", () => {
    expect(givenTokens("Mary Ann")).toEqual(["mary", "ann"]);
    expect(givenTokens("Wm. Henry")).toEqual(["william", "henry"]);
    expect(givenTokens("Josiah Jr.")).toEqual(["josiah"]);
    expect(givenTokens("John III")).toEqual(["john"]);
    expect(givenTokens("Josiah I")).toEqual(["josiah"]);
    expect(givenTokens("John I.")).toEqual(["john", "i"]);
    expect(givenTokens("E. Mary")).toEqual(["e", "mary"]);
  });
  it.each([
    ["Josiah Jr.", null, "jr"], ["Josiah Sr.", null, "sr"], ["Josiah", "Jr.", "jr"],
    ["Josiah", "II", "jr"], ["Josiah", "I", "sr"], ["John III", null, "iii"],
    ["John the Elder", null, "sr"], ["John I.", null, null], ["Junior", null, null], ["Josiah", null, null],
  ] as const)("%s / %s -> %s", (g, s, want) => expect(nameSuffix(g, s)).toBe(want));
});

// genealogy-initials-middle-names-missed: blocking keys
describe("variant-aware blocking keys", () => {
  it("folds C/K, Ph/F and Y/I/J and drops surname particles", () => {
    expect(surnameKey("Kohen")).toBe(surnameKey("Cohen"));
    expect(givenKey("Katharina")).toBe(givenKey("Catharina"));
    expect(surnameKey("van der Berg")).toBe(surnameKey("Berg"));
    expect(surnameKey("Al-Rashid")).toBe(surnameKey("Rashid"));
    expect(variantFold("philipp")).toBe("filipp");
    expect(surnameCore("van der Berg")).toBe("berg");
    expect(surnameCore("Van")).toBe("van");
  });
});

// critic-living-private-placeholders-matched (round 2: more forms, other languages)
describe("more placeholder given names", () => {
  it.each([
    "Mrs.", "Mr", "Miss", "Not Known", "NOT KNOWN", "Unbekannt", "Inconnu", "Desconocido", "Onbekend", "Sconosciuto",
    "Dau.", "Daughter", "Son", "Child", "Twin", "Fnu", "LNU", "N.N.N.", "N. N.", "Stillborn", "Unnamed", "Baby Boy",
    "Baby Girl", "X", "-", "...", "___", "??", "Unknown Son", "Stillborn Daughter",
  ])("%s carries no evidence", (s) => {
    expect(isPlaceholderGiven(s)).toBe(true);
    expect(givenKey(s)).toBe("");
  });

  it("drops a leading title but keeps the real name after it", () => {
    expect(givenTokens("Mrs Jane")).toEqual(["jane"]);
    expect(isPlaceholderGiven("Xavier")).toBe(false);
    expect(isPlaceholderGiven("Sonja")).toBe(false);
    expect(isPlaceholderGiven("Mary Ann")).toBe(false);
  });
});

// spell.ts: joined particles and family-name-first order
describe("surname keys for joined and separate particles", () => {
  it("gives 'van der Berg', 'Vandenberg' and 'Vanderberg' a shared key", () => {
    const k = (s: string) => new Set(surnameKeys(s));
    const shares = (x: string, y: string) => [...k(x)].some((v) => k(y).has(v));
    expect(shares("van der Berg", "Vandenberg")).toBe(true);
    expect(shares("van der Berg", "Vanderberg")).toBe(true);
    expect(shares("Berg", "Smith")).toBe(false);
  });

  it("only strips a particle that leaves at least four letters", () => {
    expect(stripJoinedParticles("vandenberg")).toBe("berg");
    expect(stripJoinedParticles("dean")).toBe("dean");
    expect(stripJoinedParticles("dennis")).toBe("dennis");
    expect(stripJoinedParticles("delaney")).toBe("delaney");
    expect(stripJoinedParticles("vance")).toBe("vance");
    expect(stripJoinedParticles("vonderheide")).toBe("heide");
  });
});
