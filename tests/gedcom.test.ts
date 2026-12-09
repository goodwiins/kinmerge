import { describe, expect, it } from "vitest";
import { parseDateYear, parseGedcom, parseName, parseYear, writeGedcom } from "../src/core/gedcom";
import type { GFam, GIndi } from "../src/core/types";

const SAMPLE = [
  "﻿0 HEAD",
  "1 SOUR TEST",
  "1 GEDC",
  "2 VERS 5.5.1",
  "",
  "0 @I1@ INDI",
  "1 NAME John /Smith/",
  "1 SEX M",
  "1 BIRT",
  "2 DATE 12 MAR 1850",
  "2 PLAC Leeds, Yorkshire, England",
  "1 DEAT",
  "2 DATE ABT 1910",
  "1 FAMS @F1@",
  "1 NOTE A note",
  "2 CONT that continues",
  "1 OCCU Miller",
  "  0 @I2@ INDI",
  "1 NAME Mary Ann /Reid/",
  "2 GIVN Mary Ann",
  "2 SURN Reid",
  "1 SEX F",
  "1 BIRT",
  "2 DATE BET 1840 AND 1845",
  "1 FAMS @F1@",
  "0 @I3@ INDI",
  "1 NAME Thomas Smith",
  "1 SEX M",
  "1 BIRT",
  "2 DATE BEF 1880",
  "1 FAMC @F1@",
  "1 FAMC @F9@",
  "0 @I4@ INDI",
  "1 NAME /Cohen/",
  "2 GIVN Sarah",
  "1 SEX F",
  "1 BIRT",
  "2 DATE about the war",
  "0 @F1@ FAM",
  "1 HUSB @I1@",
  "1 WIFE @I2@",
  "1 CHIL @I3@",
  "1 CHIL @I99@",
  "1 MARR",
  "2 DATE 1872",
  "1 SOUR @S1@",
  "0 @S1@ SOUR",
  "1 TITL Parish register",
  "0 @N1@ NOTE Free note",
  "0 TRLR",
].join("\r\n");

describe("parseGedcom", () => {
  const doc = parseGedcom(SAMPLE);
  const byX = (x: string) => doc.indis.find((p) => p.xref === x)!;

  it("reads individuals with BOM, CRLF, blank lines and leading spaces", () => {
    expect(doc.indis.map((p) => p.xref)).toEqual(["I1", "I2", "I3", "I4"]);
    expect(byX("I1")).toMatchObject({
      given: "John", surname: "Smith", sex: "M", birthYear: 1850,
      birthPlace: "Leeds, Yorkshire, England", deathYear: 1910, deathPlace: null, fams: ["F1"],
    });
  });

  it("handles name forms and sub-tags", () => {
    expect(byX("I2")).toMatchObject({ given: "Mary Ann", surname: "Reid", birthYear: 1840 });
    // No slashes and no GIVN/SURN: every word is a given name, the surname stays empty.
    expect(byX("I3")).toMatchObject({ given: "Thomas Smith", surname: "", birthYear: 1880 });
    expect(byX("I4")).toMatchObject({ given: "Sarah", surname: "Cohen", birthYear: null, sex: "F" });
  });

  it("reads families", () => {
    expect(doc.fams).toEqual([{ xref: "F1", husb: "I1", wife: "I2", children: ["I3"], marriageYear: 1872 }]);
  });

  it("counts unsupported tags", () => {
    expect(doc.unsupported).toEqual({ NOTE: 2, OCCU: 1, SOUR: 2 });
  });

  it("warns about dangling xrefs and drops them", () => {
    expect(byX("I3").famc).toEqual(["F1"]);
    expect(doc.warnings.some((w) => w.includes("@F9@"))).toBe(true);
    expect(doc.warnings.some((w) => w.includes("@I99@"))).toBe(true);
    // The third warning is about the unslashed NAME "Thomas Smith".
    expect(doc.warnings.filter((w) => w.includes("NAME without /surname/ slashes"))).toHaveLength(1);
    expect(doc.warnings).toHaveLength(3);
  });

  it("warns about unreadable lines and keeps going", () => {
    const d = parseGedcom("0 HEAD\ngarbage line\n0 @I1@ INDI\n1 NAME A /B/\n0 TRLR\n");
    expect(d.indis).toHaveLength(1);
    expect(d.warnings[0]).toMatch(/Line 2/);
  });

  it("keeps only the first NAME and BIRT", () => {
    const d = parseGedcom("0 @I1@ INDI\n1 NAME A /B/\n1 NAME C /D/\n2 SURN E\n1 BIRT\n2 DATE 1800\n1 BIRT\n2 DATE 1801\n");
    expect(d.indis[0]).toMatchObject({ given: "A", surname: "B", birthYear: 1800 });
  });
});

describe("parseYear", () => {
  it.each([
    ["12 MAR 1850", 1850], ["ABT 1850", 1850], ["BEF 1850", 1850], ["AFT 1850", 1850],
    ["BET 1840 AND 1845", 1840], ["1850", 1850], ["MAR 1850", 1850], ["", null], ["unknown", null], ["12 MAR", null],
  ])("%s -> %s", (v, y) => expect(parseYear(v)).toBe(y));
});

describe("writeGedcom", () => {
  const indis: GIndi[] = [
    { xref: "I1", given: "John Henry", surname: "Smith", sex: "M", birthYear: 1850, birthPlace: "Leeds, England", deathYear: 1910, deathPlace: "York, England", famc: [], fams: ["F1"] },
    { xref: "I2", given: "Mary", surname: "Reid", sex: "F", birthYear: null, birthPlace: "Perth, Scotland", deathYear: null, deathPlace: null, famc: [], fams: ["F1"] },
    { xref: "I3", given: "Thomas", surname: "", sex: "U", birthYear: 1875, birthPlace: null, deathYear: null, deathPlace: "Bath, England", famc: ["F1"], fams: [] },
    { xref: "I4", given: "", surname: "Cohen", sex: "F", birthYear: null, birthPlace: null, deathYear: null, deathPlace: null, famc: ["F1"], fams: [] },
  ];
  const fams: GFam[] = [
    { xref: "F1", husb: "I1", wife: "I2", children: ["I3", "I4"], marriageYear: 1872 },
    { xref: "F2", husb: null, wife: null, children: [], marriageYear: null },
  ];

  it("writes a header and trailer", () => {
    const text = writeGedcom({ indis, fams }, { source: "test" });
    expect(text.startsWith("0 HEAD\n1 SOUR KINMERGE\n")).toBe(true);
    expect(text).toContain("2 VERS 5.5.1");
    expect(text).toContain("1 CHAR UTF-8");
    expect(text.trimEnd().endsWith("0 TRLR")).toBe(true);
  });

  it("round-trips every supported field", () => {
    const doc = parseGedcom(writeGedcom({ indis, fams }, { source: "test" }));
    expect(doc.indis).toEqual(indis);
    expect(doc.fams).toEqual(fams);
    expect(doc.warnings).toEqual([]);
    expect(doc.unsupported).toEqual({});
  });
});

// ------------------------------------------------- edge-case fixes (synthetic data) --

const ged = (body: string, head = "0 HEAD\n1 CHAR UTF-8\n") => parseGedcom(`${head}${body}0 TRLR\n`);

describe("gedcom-calendar-escape", () => {
  it.each([
    ["@#DFRENCH R@ 3 BRUM 0012", 1803],
    ["@#DFRENCH R@ 1 GERM 0008", 1800],
    ["FRENCH_R 3 BRUM 12", 1803],
    ["ABT @#DFRENCH R@ 0012", 1803],
    ["@#DHEBREW@ 10 NSN 5580", 1820],
    ["@#DHEBREW@ 5 TSH 5620", 1859],
    ["HEBREW 5580", 1820],
    ["@#DJULIAN@ 11 FEB 1700", 1700],
    ["@#DGREGORIAN@ 1850", 1850],
    ["@#DROMAN@ 2500", null],
    ["@#DUNKNOWN@ 1850", null],
  ])("%s -> %s", (v, y) => expect(parseYear(v)).toBe(y));

  it("converts on load, keeps the raw date, warns for an unknown calendar", () => {
    const d = ged("0 @I1@ INDI\n1 NAME Lucien /Delormeau/\n1 BIRT\n2 DATE @#DFRENCH R@ 3 BRUM 0012\n1 DEAT\n2 DATE @#DROMAN@ 2600\n");
    expect(d.indis[0]).toMatchObject({ birthYear: 1803, birthDate: "@#DFRENCH R@ 3 BRUM 0012", deathYear: null, deathDate: "@#DROMAN@ 2600" });
    expect(d.warnings).toEqual([expect.stringMatching(/@I1@ DEAT DATE .*unsupported calendar \(ROMAN\)/)]);
    expect(writeGedcom(d)).toContain("2 DATE @#DFRENCH R@ 3 BRUM 0012");
  });
});

describe("gedcom-date-qualifier-export", () => {
  it("returns null with a reason for date phrases and B.C. dates; ranges take the first year", () => {
    expect(parseDateYear("(aged 103 at death)")).toEqual({ year: null, problem: "a date phrase, not a date" });
    expect(parseDateYear("500 B.C.").year).toBeNull();
    expect(parseDateYear("45 BCE").year).toBeNull();
    expect(parseYear("INT 1850 (from the census)")).toBe(1850);
    expect(parseYear("FROM 1890 TO 1899")).toBe(1890);
    expect(parseYear("BET 1890 AND 1899")).toBe(1890);
  });

  it("keeps qualified dates for export and writes the year only when the raw date disagrees", () => {
    const d = ged("0 @I1@ INDI\n1 NAME Ann /Quill/\n1 BIRT\n2 DATE BEF 12 MAR 1850\n1 DEAT\n2 DATE (aged 103 at death)\n0 @F1@ FAM\n1 MARR\n2 DATE ABT 1872\n2 PLAC Eastwick\n");
    expect(d.indis[0]).toMatchObject({ birthYear: 1850, birthDate: "BEF 12 MAR 1850", deathYear: null, deathDate: "(aged 103 at death)" });
    expect(d.fams[0]).toMatchObject({ marriageYear: 1872, marriageDate: "ABT 1872", marriagePlace: "Eastwick" });
    expect(d.warnings).toEqual([expect.stringContaining("date phrase")]);
    const out = writeGedcom(d);
    expect(out).toContain("1 BIRT\n2 DATE BEF 12 MAR 1850\n");
    expect(out).toContain("1 DEAT\n2 DATE (aged 103 at death)\n");
    expect(out).toContain("1 MARR\n2 DATE ABT 1872\n2 PLAC Eastwick\n");
    // A merged record whose year no longer matches the raw date writes the year.
    const merged = writeGedcom({ indis: [{ ...d.indis[0], birthYear: 1851 }], fams: [] });
    expect(merged).toContain("2 DATE 1851\n");
  });
});

describe("gedcom-level2-silent-loss", () => {
  it("joins CONC (no separator) and CONT (newline) before handling", () => {
    const d = ged("0 @I1@ INDI\n1 NAME Bea /Cold/\n1 BIRT\n2 PLAC St Mary, Little Whit\n3 CONC field, Fenshire\n1 DEAT\n2 PLAC First line\n3 CONT Second line\n");
    expect(d.indis[0].birthPlace).toBe("St Mary, Little Whitfield, Fenshire");
    expect(d.indis[0].deathPlace).toBe("First line\nSecond line");
    expect(d.unsupported).toEqual({});
  });

  it("counts every ignored line under a path and keeps NPFX, NSFX and NICK", () => {
    const d = ged([
      "0 @I1@ INDI", '1 NAME Lt. Josiah "Jos" /Harrowgate/ Jr.', "2 NPFX Lt.", "2 GIVN Josiah", "2 NICK Jos",
      "2 SURN Harrowgate", "2 NSFX Jr.", "2 NOTE named for his uncle", "1 BIRT", "2 DATE 1850", "2 SOUR @S1@",
      "3 PAGE p. 12", "2 NOTE born in the mill house", "1 BIRT", "2 DATE 1851", "1 NOTE A note", "2 CONT more",
      "0 @S1@ SOUR", "1 TITL Parish book", "",
    ].join("\n"));
    expect(d.indis[0]).toMatchObject({ given: "Josiah", surname: "Harrowgate", namePrefix: "Lt.", nameSuffix: "Jr.", nickname: "Jos", birthYear: 1850 });
    expect(d.unsupported).toEqual({
      "NAME.NOTE": 1, "BIRT.SOUR": 1, "BIRT.SOUR.PAGE": 1, "BIRT.NOTE": 1,
      "BIRT (extra)": 1, "BIRT (extra).DATE": 1, NOTE: 1, SOUR: 1,
    });
  });

  it("prefers the NAME value's split when GIVN would lose words", () => {
    const d = ged("0 @I1@ INDI\n1 NAME Mary Ann /Reid/\n2 GIVN Mary\n2 SURN Reid\n");
    expect(d.indis[0]).toMatchObject({ given: "Mary Ann", surname: "Reid" });
  });
});

describe("gedcom-first-name-record-only", () => {
  it("skips an empty NAME", () => {
    const d = ged("0 @I1@ INDI\n1 NAME\n1 NAME Clara /Vossberg/\n");
    expect(d.indis[0]).toMatchObject({ given: "Clara", surname: "Vossberg" });
    expect(d.indis[0].altNames).toBeUndefined();
  });

  it("prefers a birth or maiden name and keeps the others with their TYPE", () => {
    const d = ged("0 @I1@ INDI\n1 NAME Ellen /Bramwell/\n2 TYPE married\n1 NAME Ellen /Corrigan/\n2 TYPE birth\n1 NAME Nell /Bram/\n");
    expect(d.indis[0]).toMatchObject({
      given: "Ellen", surname: "Corrigan",
      altNames: [{ given: "Ellen", surname: "Bramwell", type: "married" }, { given: "Nell", surname: "Bram", type: null }],
    });
    expect(d.unsupported).toEqual({});
  });
});

describe("gedcom-name-value-quirks", () => {
  it.each([
    ["Rev. Thomas /Ashgrove/", {}, { given: "Thomas", surname: "Ashgrove", prefix: "Rev." }],
    ["Lt. Cmndr. Joseph /Allen/ jr.", {}, { given: "Joseph", surname: "Allen", prefix: "Lt. Cmndr.", suffix: "jr." }],
    ["Dr Who /Smith/", { givn: "Dr Who" }, { given: "Dr Who", prefix: null }],
    ["Jan /Berkel/", { spfx: "van", surn: "Berkel" }, { given: "Jan", surname: "van Berkel" }],
    ["Jan /van Berkel/", { spfx: "van", surn: "Berkel" }, { surname: "van Berkel" }],
    ["Eve", {}, { given: "Eve", surname: "" }],
    ["Mary Ann", {}, { given: "Mary Ann", surname: "" }],
    ["John Paul Joneson", {}, { given: "John Paul Joneson", surname: "" }],
    ["Mary Ann", { givn: "Mary Ann" }, { given: "Mary Ann", surname: "" }],
    ["Mary Ann Reid", { surn: "Reid" }, { given: "Mary Ann", surname: "Reid" }],
    ['William "Bill" /Tarrow/', {}, { given: "William", surname: "Tarrow", nickname: "Bill" }],
    ["Rosa /Hartado/ /Lirio/", {}, { given: "Rosa", surname: "Hartado Lirio", suffix: null }],
    ["/Okonkwo/ Chidi", {}, { given: "Chidi", surname: "Okonkwo", suffix: null }],
    ["/Okonkwo/ III", {}, { given: "", surname: "Okonkwo", suffix: "III" }],
    ["Hans /Mueller", {}, { given: "Hans", surname: "Mueller" }],
  ])("%s %j", (v, parts, want) => expect(parseName(v, parts)).toMatchObject(want));

  it("round-trips a double surname without flipping it", () => {
    const d = ged("0 @I1@ INDI\n1 NAME Rosa /Hartado/ /Lirio/\n");
    expect(parseGedcom(writeGedcom(d)).indis).toEqual(d.indis);
  });
});

describe("gedcom-charset-silent-corruption", () => {
  it.each(["ANSEL", "ANSI", "IBMPC"])("warns for CHAR %s", (cs) => {
    const d = ged("0 @I1@ INDI\n1 NAME Rene /Lefevre/\n", `0 HEAD\n1 CHAR ${cs}\n`);
    expect(d.warnings).toEqual([`File says CHAR ${cs}; KinMerge reads UTF-8 only, accented letters may be wrong — re-export as UTF-8`]);
  });

  it("warns for CHAR ASCII only when the text is not plain ASCII, and for U+FFFD", () => {
    expect(ged("0 @I1@ INDI\n1 NAME Rene /L/\n", "0 HEAD\n1 CHAR ASCII\n").warnings).toEqual([]);
    expect(ged("0 @I1@ INDI\n1 NAME René /L/\n", "0 HEAD\n1 CHAR ASCII\n").warnings).toHaveLength(1);
    const d = ged("0 @I1@ INDI\n1 NAME Ren� /Lef�vre/\n");
    expect(d.warnings).toEqual([expect.stringMatching(/2 characters that could not be read as UTF-8/)]);
  });
});

describe("FAMC PEDI", () => {
  it("reads PEDI into famcPedi (birth is the default) and writes it back", () => {
    const d = ged("0 @I1@ INDI\n1 NAME Kit /Bray/\n1 FAMC @F1@\n2 PEDI birth\n1 FAMC @F2@\n2 PEDI adopted\n0 @F1@ FAM\n1 CHIL @I1@\n0 @F2@ FAM\n1 CHIL @I1@\n");
    expect(d.indis[0].famcPedi).toEqual({ F2: "adopted" });
    expect(writeGedcom(d)).toContain("1 FAMC @F1@\n1 FAMC @F2@\n2 PEDI adopted\n");
  });
});

describe("gedcom-family-links-dropped (parser side)", () => {
  it("adds a missing CHIL, HUSB or WIFE from the INDI side with a warning each", () => {
    const d = ged([
      "0 @I1@ INDI", "1 NAME Tobias /Wren/", "1 SEX M", "1 FAMS @F1@",
      "0 @I2@ INDI", "1 NAME Nell /Wren/", "1 SEX F", "1 FAMC @F1@",
      "0 @I3@ INDI", "1 NAME Ada /Wren/", "1 SEX F", "1 FAMS @F1@",
      "0 @I4@ INDI", "1 NAME Other /Man/", "1 SEX M", "1 FAMS @F1@",
      "0 @F1@ FAM", "", 
    ].join("\n"));
    expect(d.fams[0]).toMatchObject({ husb: "I1", wife: "I3", children: ["I2"] });
    expect(d.warnings).toEqual([
      "@I1@ has FAMS @F1@ but @F1@ did not name them; added as HUSB",
      "@I2@ has FAMC @F1@ but @F1@ had no CHIL @I2@; added it",
      "@I3@ has FAMS @F1@ but @F1@ did not name them; added as WIFE",
      expect.stringContaining("@I4@ has FAMS @F1@ but @F1@ does not name them and has no free matching spouse slot"),
    ]);
  });

  it("keeps a family with only children", () => {
    const d = ged("0 @I1@ INDI\n1 NAME Ida /M/\n1 FAMC @F1@\n0 @I2@ INDI\n1 NAME Otto /M/\n1 FAMC @F1@\n0 @F1@ FAM\n1 CHIL @I1@\n1 CHIL @I2@\n");
    expect(d.fams).toEqual([{ xref: "F1", husb: null, wife: null, children: ["I1", "I2"], marriageYear: null }]);
    expect(d.warnings).toEqual([]);
  });
});

describe("xref sanitising (engine-state-pipe-in-xref-hang)", () => {
  it("replaces characters outside [A-Za-z0-9_-] the same way everywhere and warns once", () => {
    const d = ged("0 @P|7@ INDI\n1 NAME A /B/\n1 FAMS @F 1@\n0 @P_7@ INDI\n1 NAME C /D/\n0 @F 1@ FAM\n1 HUSB @P|7@\n");
    expect(d.indis.map((p) => p.xref)).toEqual(["P_7_2", "P_7"]);
    expect(d.indis[0].fams).toEqual(["F_1"]);
    expect(d.fams[0]).toMatchObject({ xref: "F_1", husb: "P_7_2" });
    expect(d.warnings).toEqual([expect.stringContaining("replaced with _ (for example @P|7@ -> @P_7_2@)")]);
    for (const p of d.indis) expect(p.xref).not.toContain("|");
  });
});

describe("writeGedcom with the new fields", () => {
  const indis: GIndi[] = [
    {
      xref: "I1", given: "Josiah", surname: "Harrowgate", sex: "M", birthYear: 1803, birthPlace: "Eastwick",
      deathYear: 1850, deathPlace: null, famc: ["F2"], fams: ["F1"], namePrefix: "Rev.", nameSuffix: "Jr.", nickname: "Jos",
      altNames: [{ given: "Joe", surname: "Harrow", type: "aka" }, { given: "Josiah", surname: "Gate", type: null }],
      birthDate: "@#DFRENCH R@ 3 BRUM 0012", deathDate: "BEF 12 MAR 1850", famcPedi: { F2: "adopted" },
    },
    {
      xref: "I2", given: "Ellen", surname: "van Berkel", sex: "F", birthYear: null, birthPlace: null, deathYear: null,
      deathPlace: null, famc: [], fams: ["F1"], altNames: [{ given: "Ellen", surname: "Corrigan", type: "maiden" }],
    },
  ];
  const fams: GFam[] = [
    { xref: "F1", husb: "I1", wife: "I2", children: [], marriageYear: 1830, marriageDate: "ABT 1830", marriagePlace: "Leeds" },
    { xref: "F2", husb: null, wife: null, children: ["I1"], marriageYear: null },
  ];

  it("writes NPFX, NSFX and NICK in the NAME value and as sub-tags, plus alt names, PEDI and raw dates", () => {
    const out = writeGedcom({ indis, fams });
    expect(out).toContain("1 NAME Rev. Josiah /Harrowgate/ Jr.\n2 NPFX Rev.\n2 GIVN Josiah\n2 NICK Jos\n2 SURN Harrowgate\n2 NSFX Jr.\n");
    expect(out).toContain("1 NAME Joe /Harrow/\n2 TYPE aka\n");
    expect(out).toContain("1 FAMC @F2@\n2 PEDI adopted\n");
    expect(out).toContain("1 MARR\n2 DATE ABT 1830\n2 PLAC Leeds\n");
  });

  it("round-trips every field, including the new ones", () => {
    const doc = parseGedcom(writeGedcom({ indis, fams }));
    expect(doc.indis).toEqual(indis);
    expect(doc.fams).toEqual(fams);
    expect(doc.warnings).toEqual([]);
    expect(doc.unsupported).toEqual({});
  });
});

describe("unslashed NAME with GIVN/SURN sub-tags", () => {
  it("lets GIVN and SURN decide", () => {
    expect(parseName("Thomas Smith", { givn: "Thomas", surn: "Smith" })).toMatchObject({ given: "Thomas", surname: "Smith" });
  });
  it("moves a trailing generation suffix out of the given name", () => {
    expect(parseName("John Hart Jr.", {})).toMatchObject({ given: "John Hart", suffix: "Jr." });
  });
  it("keeps a slashed value's longer split over a shorter GIVN", () => {
    expect(parseName("Mary Ann /Rowe/", { givn: "Mary" })).toMatchObject({ given: "Mary Ann", surname: "Rowe" });
  });
});
