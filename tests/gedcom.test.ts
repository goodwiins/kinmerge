import { describe, expect, it } from "vitest";
import { parseGedcom, parseYear, writeGedcom } from "../src/core/gedcom";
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
    expect(byX("I3")).toMatchObject({ given: "Thomas", surname: "Smith", birthYear: 1880 });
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
    expect(doc.warnings).toHaveLength(2);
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
