// GEDCOM 5.5.1 reader and writer for the subset KinMerge supports:
// HEAD, TRLR, INDI, FAM, NAME (with GIVN/SURN), SEX, BIRT, DEAT, MARR,
// DATE, PLAC, FAMC, FAMS, HUSB, WIFE, CHIL.
// Every other level-0 record tag and every other level-1 tag inside INDI or
// FAM is counted in `unsupported`. Sub-tags of HEAD are not counted.

import type { GedcomDoc, GFam, GIndi } from "./types";

interface Line {
  level: number;
  xref: string | null;
  tag: string;
  value: string;
}

const LINE_RE = /^(\d+)\s+(?:@([^@]+)@\s+)?(\S+)(?:\s(.*))?$/;

function stripAt(v: string): string {
  return v.trim().replace(/^@/, "").replace(/@$/, "");
}

/** First 3- or 4-digit number in a GEDCOM DATE value, else null. */
export function parseYear(value: string): number | null {
  const m = /(?:^|\D)(\d{3,4})(?!\d)/.exec(value);
  return m ? Number(m[1]) : null;
}

/** Split a NAME value "Given /Surname/ suffix" into given and surname. */
export function parseName(value: string): { given: string; surname: string } {
  const v = value.trim();
  const m = /^(.*?)\/([^/]*)\/?(.*)$/.exec(v);
  if (m) {
    const given = `${m[1]} ${m[3]}`.replace(/\s+/g, " ").trim();
    return { given, surname: m[2].replace(/\s+/g, " ").trim() };
  }
  // No slashes: treat the last word as the surname when there are two or more.
  const words = v.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return { given: words.slice(0, -1).join(" "), surname: words[words.length - 1] };
  }
  return { given: words[0] ?? "", surname: "" };
}

function splitLines(text: string, warnings: string[]): Line[] {
  const out: Line[] = [];
  const raw = text.replace(/^﻿/, "").split(/\r\n|\r|\n/);
  raw.forEach((rawLine, i) => {
    const s = rawLine.trim();
    if (!s) return;
    const m = LINE_RE.exec(s);
    if (!m) {
      warnings.push(`Line ${i + 1}: cannot read "${s.slice(0, 60)}"`);
      return;
    }
    out.push({ level: Number(m[1]), xref: m[2] ?? null, tag: m[3].toUpperCase(), value: (m[4] ?? "").trim() });
  });
  return out;
}

const INDI_TAGS = new Set(["NAME", "SEX", "BIRT", "DEAT", "FAMC", "FAMS"]);
const FAM_TAGS = new Set(["HUSB", "WIFE", "CHIL", "MARR"]);

export function parseGedcom(text: string): GedcomDoc {
  const warnings: string[] = [];
  const unsupported: Record<string, number> = {};
  const count = (tag: string) => (unsupported[tag] = (unsupported[tag] ?? 0) + 1);
  const indis: GIndi[] = [];
  const fams: GFam[] = [];
  const indiIds = new Set<string>();
  const famIds = new Set<string>();

  let indi: GIndi | null = null;
  let fam: GFam | null = null;
  let event: string | null = null; // current level-1 tag inside INDI/FAM
  let nameSeen = false;
  let nameDone = false; // only the first NAME counts
  let eventDone = new Set<string>(); // only the first BIRT/DEAT/MARR counts
  let skipEvent = false;

  for (const line of splitLines(text, warnings)) {
    if (line.tag === "CONC" || line.tag === "CONT") continue;

    if (line.level === 0) {
      indi = null;
      fam = null;
      event = null;
      nameSeen = false;
      nameDone = false;
      eventDone = new Set();
      if (line.tag === "INDI" && line.xref) {
        if (indiIds.has(line.xref)) {
          warnings.push(`Duplicate individual @${line.xref}@ ignored`);
          continue;
        }
        indiIds.add(line.xref);
        indi = {
          xref: line.xref, given: "", surname: "", sex: "U",
          birthYear: null, birthPlace: null, deathYear: null, deathPlace: null,
          famc: [], fams: [],
        };
        indis.push(indi);
      } else if (line.tag === "FAM" && line.xref) {
        if (famIds.has(line.xref)) {
          warnings.push(`Duplicate family @${line.xref}@ ignored`);
          continue;
        }
        famIds.add(line.xref);
        fam = { xref: line.xref, husb: null, wife: null, children: [], marriageYear: null };
        fams.push(fam);
      } else if (line.tag !== "HEAD" && line.tag !== "TRLR") {
        count(line.tag);
      }
      continue;
    }

    if (line.level === 1) {
      event = line.tag;
      skipEvent = false;
      if (indi) {
        if (!INDI_TAGS.has(line.tag)) {
          count(line.tag);
          event = null;
          continue;
        }
        switch (line.tag) {
          case "NAME":
            if (nameDone) {
              skipEvent = true;
            } else {
              const n = parseName(line.value);
              indi.given = n.given;
              indi.surname = n.surname;
              nameSeen = true;
              nameDone = true;
            }
            break;
          case "SEX": {
            const s = line.value.toUpperCase().charAt(0);
            indi.sex = s === "M" || s === "F" ? s : "U";
            break;
          }
          case "BIRT":
          case "DEAT":
            if (eventDone.has(line.tag)) skipEvent = true;
            eventDone.add(line.tag);
            break;
          case "FAMC":
            indi.famc.push(stripAt(line.value));
            break;
          case "FAMS":
            indi.fams.push(stripAt(line.value));
            break;
        }
      } else if (fam) {
        if (!FAM_TAGS.has(line.tag)) {
          count(line.tag);
          event = null;
          continue;
        }
        switch (line.tag) {
          case "HUSB":
            fam.husb = stripAt(line.value);
            break;
          case "WIFE":
            fam.wife = stripAt(line.value);
            break;
          case "CHIL":
            fam.children.push(stripAt(line.value));
            break;
          case "MARR":
            if (eventDone.has("MARR")) skipEvent = true;
            eventDone.add("MARR");
            break;
        }
      }
      continue;
    }

    // Level 2 and deeper: only DATE, PLAC, GIVN, SURN directly under a supported event.
    if (line.level !== 2 || !event || skipEvent) continue;
    if (indi && event === "NAME" && nameSeen) {
      if (line.tag === "GIVN" && line.value) indi.given = line.value.replace(/\s+/g, " ").trim();
      if (line.tag === "SURN" && line.value) indi.surname = line.value.replace(/\s+/g, " ").trim();
    } else if (indi && (event === "BIRT" || event === "DEAT")) {
      const birth = event === "BIRT";
      if (line.tag === "DATE") {
        if (birth) indi.birthYear = parseYear(line.value);
        else indi.deathYear = parseYear(line.value);
      } else if (line.tag === "PLAC" && line.value) {
        if (birth) indi.birthPlace = line.value;
        else indi.deathPlace = line.value;
      }
    } else if (fam && event === "MARR" && line.tag === "DATE") {
      fam.marriageYear = parseYear(line.value);
    }
  }

  // Drop references to records that do not exist, with a warning each.
  for (const p of indis) {
    for (const key of ["famc", "fams"] as const) {
      p[key] = p[key].filter((f) => {
        if (famIds.has(f)) return true;
        warnings.push(`@${p.xref}@ ${key.toUpperCase()} points to missing family @${f}@`);
        return false;
      });
    }
  }
  for (const f of fams) {
    for (const key of ["husb", "wife"] as const) {
      const x = f[key];
      if (x !== null && !indiIds.has(x)) {
        warnings.push(`@${f.xref}@ ${key.toUpperCase()} points to missing individual @${x}@`);
        f[key] = null;
      }
    }
    f.children = f.children.filter((c) => {
      if (indiIds.has(c)) return true;
      warnings.push(`@${f.xref}@ CHIL points to missing individual @${c}@`);
      return false;
    });
  }

  return { indis, fams, unsupported, warnings };
}

function event(lines: string[], tag: string, year: number | null, place: string | null) {
  if (year === null && place === null) return;
  lines.push(`1 ${tag}`);
  if (year !== null) lines.push(`2 DATE ${year}`);
  if (place !== null) lines.push(`2 PLAC ${place}`);
}

export function writeGedcom(doc: { indis: GIndi[]; fams: GFam[] }, opts?: { source?: string }): string {
  const lines: string[] = [
    "0 HEAD",
    "1 SOUR KINMERGE",
    "2 NAME KinMerge",
    "1 GEDC",
    "2 VERS 5.5.1",
    "2 FORM LINEAGE-LINKED",
    "1 CHAR UTF-8",
  ];
  if (opts?.source) lines.push(`1 NOTE ${opts.source.replace(/[\r\n]+/g, " ")}`);
  for (const p of doc.indis) {
    lines.push(`0 @${p.xref}@ INDI`);
    lines.push(`1 NAME ${p.given} /${p.surname}/`.replace(/ {2,}/g, " "));
    if (p.given) lines.push(`2 GIVN ${p.given}`);
    if (p.surname) lines.push(`2 SURN ${p.surname}`);
    lines.push(`1 SEX ${p.sex}`);
    event(lines, "BIRT", p.birthYear, p.birthPlace);
    event(lines, "DEAT", p.deathYear, p.deathPlace);
    for (const f of p.famc) lines.push(`1 FAMC @${f}@`);
    for (const f of p.fams) lines.push(`1 FAMS @${f}@`);
  }
  for (const f of doc.fams) {
    lines.push(`0 @${f.xref}@ FAM`);
    if (f.husb) lines.push(`1 HUSB @${f.husb}@`);
    if (f.wife) lines.push(`1 WIFE @${f.wife}@`);
    for (const c of f.children) lines.push(`1 CHIL @${c}@`);
    event(lines, "MARR", f.marriageYear, null);
  }
  lines.push("0 TRLR");
  return lines.join("\n") + "\n";
}
