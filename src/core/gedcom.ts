// GEDCOM 5.5.1 reader and writer for the subset KinMerge supports:
// HEAD, TRLR, INDI, FAM, NAME (with GIVN, SURN, SPFX, NPFX, NSFX, NICK, TYPE),
// SEX, BIRT, DEAT, MARR, DATE, PLAC, FAMC (with PEDI), FAMS, HUSB, WIFE, CHIL.
// CONC and CONT lines are joined into the value of the line they continue
// (CONC with no separator, CONT with a newline) before anything else happens.
//
// What is counted in `unsupported` (so the user sees what the export drops):
// - every other level-0 record, under its tag ("SOUR", "NOTE", "REPO" ...);
// - every other level-1 tag inside INDI or FAM, under its tag ("OCCU", "NOTE");
// - every ignored line deeper down inside a supported level-1 tag, under its
//   path from that level-1 tag ("BIRT.SOUR", "BIRT.SOUR.PAGE", "NAME.NOTE");
// - a second BIRT, DEAT or MARR, under "BIRT (extra)" and so on.
// Lines inside an unsupported record or unsupported level-1 tag are covered
// by that one count. Sub-tags of HEAD are not counted.
//
// Names. The primary name is the first non-empty NAME with TYPE birth or
// maiden, else the first non-empty NAME. Every other non-empty NAME goes to
// altNames with its TYPE. Rules for one NAME value:
// - "Given /Surname/ Suffix". Several slashed parts ("Rosa /Hartado/ /Lirio/")
//   are joined into one surname ("Hartado Lirio").
// - "/Surname/ Given" (nothing before the slashes, words after that do not
//   look like Jr/Sr/III) reads the words after the surname as the given name.
// - No slashes: every word is a given name and the surname is empty
//   ("Mary Ann" is a double given name, not Mary with surname Ann). When the
//   record has GIVN or SURN, those decide instead. parseGedcom warns about
//   NAME values with several words and no slashes, because the file may
//   have meant the last word as a surname.
// - A leading title (Rev., Dr., Lt., Capt., Sir, Mrs ...) goes to namePrefix
//   when the record has no NPFX. A nickname in double quotes goes to nickname.
// - GIVN and SURN (with SPFX joined in front, "van" + "Berkel") win, unless
//   the NAME value's own split holds the same words plus more.
//
// Dates. The raw DATE text is kept in birthDate / deathDate / marriageDate
// when it says more than the bare year, and written back on export.

import type { GedcomDoc, GFam, GIndi } from "./types";

interface Node {
  level: number;
  xref: string | null;
  tag: string;
  value: string;
  lineNo: number;
  children: Node[];
}

const LINE_RE = /^(\d+)\s+(?:@([^@]+)@\s+)?(\S+)(?:\s(.*))?$/;

function clean(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function words(s: string): string[] {
  return clean(s).split(" ").filter(Boolean);
}

// ------------------------------------------------------------------ dates --

const FRENCH_MONTHS = ["VEND", "BRUM", "FRIM", "NIVO", "PLUV", "VENT", "GERM", "FLOR", "PRAI", "MESS", "THER", "FRUC", "COMP"];
const HEBREW_MONTHS = ["TSH", "CSH", "KSL", "TVT", "SHV", "ADR", "ADS", "NSN", "IYR", "SVN", "TMZ", "AAV", "ELL"];

/** Year and, when the year could not be used, a short reason. */
export interface DateYear {
  year: number | null;
  problem: string | null;
}

/**
 * Read the year from a GEDCOM DATE value.
 * - Gregorian and Julian: the first 3- or 4-digit number. Ranges and periods
 *   (BET x AND y, FROM x TO y) give the first year; BEF/AFT/ABT give the year.
 * - French Republican (@#DFRENCH R@ or GEDCOM 7 FRENCH_R): year + 1791 for
 *   VEND, BRUM and FRIM, else + 1792 (approximate, enough for matching).
 * - Hebrew (@#DHEBREW@ or HEBREW): year - 3761 for TSH, CSH, KSL and TVT
 *   (autumn), else - 3760.
 * - Any other calendar, B.C. dates and date phrases in parentheses give null
 *   with a problem text.
 */
export function parseDateYear(value: string): DateYear {
  let v = clean(value).toUpperCase();
  if (!v) return { year: null, problem: null };
  // Drop a trailing or embedded phrase in parentheses: "INT 1850 (about then)".
  const noPhrase = clean(v.replace(/\([^)]*\)?/g, " "));
  if (!noPhrase) return { year: null, problem: "a date phrase, not a date" };
  // A second endpoint may name a different calendar. Parse only the
  // lower endpoint here. yearRange parses the upper endpoint separately.
  v = noPhrase.split(/\s(?:AND|TO)\s/)[0];
  if (/(^|[\s\d])B\.?\s?C\.?(E\.?)?(?=\s|$)/.test(v)) return { year: null, problem: "a B.C. date" };

  let calendar = "GREGORIAN";
  const esc = /@#D([^@]*)@/.exec(v);
  if (esc) {
    calendar = clean(esc[1]).replace(" ", "_");
    v = clean(v.replace(esc[0], " "));
  } else {
    const kw = /(?:^|\s)(GREGORIAN|JULIAN|FRENCH_R|HEBREW|_[A-Z0-9_]+)(?=\s|$)/.exec(v);
    if (kw) {
      calendar = kw[1];
      v = clean(v.replace(kw[1], " "));
    }
  }
  // Remove qualifiers that do not change the year.
  v = clean(v.replace(/(^|\s)(ABT|CAL|EST|BEF|AFT|BET|FROM|TO|INT)(?=\s|$)/g, " "));

  if (calendar === "GREGORIAN" || calendar === "JULIAN") {
    const m = /(?:^|\D)(\d{3,4})(?!\d)/.exec(v);
    return { year: m ? Number(m[1]) : null, problem: null };
  }
  if (calendar === "FRENCH_R" || calendar === "HEBREW") {
    const months = calendar === "HEBREW" ? HEBREW_MONTHS : FRENCH_MONTHS;
    const toks = v.split(" ");
    const mi = toks.findIndex((t) => months.includes(t));
    // The year is the number after the month, or the only number when there is no month.
    const nums = (mi >= 0 ? toks.slice(mi + 1) : toks).filter((t) => /^\d+$/.test(t));
    const raw = mi >= 0 ? nums[0] : nums[nums.length - 1];
    if (raw === undefined) return { year: null, problem: null };
    const y = Number(raw);
    if (calendar === "FRENCH_R") {
      const early = mi >= 0 && mi < toks.length && ["VEND", "BRUM", "FRIM"].includes(toks[mi]);
      return { year: y + (early || mi < 0 ? 1791 : 1792), problem: null };
    }
    const autumn = mi >= 0 && ["TSH", "CSH", "KSL", "TVT"].includes(toks[mi]);
    return { year: y - (autumn ? 3761 : 3760), problem: null };
  }
  return { year: null, problem: `a date in an unsupported calendar (${calendar})` };
}

/** The year used for matching, or null. See parseDateYear. */
export function parseYear(value: string): number | null {
  return parseDateYear(value).year;
}

// ------------------------------------------------------------------ names --

/** Title words that may start a NAME value. Compared without the dot, in upper case. */
const TITLES = new Set([
  "REV", "REVD", "DR", "LT", "CAPT", "SIR", "MRS", "MR", "MS", "COL", "MAJ", "GEN",
  "SGT", "PROF", "CMDR", "CMNDR", "HON", "FR",
]);
const SUFFIX_RE = /^(JR|SR|I{1,3}|IV|V|VI{0,3}|ESQ|JUNIOR|SENIOR|[1-9](ST|ND|RD|TH))\.?$/i;

function isTitle(w: string): boolean {
  return TITLES.has(w.replace(/\.$/, "").toUpperCase());
}

export interface ParsedName {
  given: string;
  surname: string;
  prefix: string | null;
  suffix: string | null;
  nickname: string | null;
}

/** Sub-tags of a NAME record that change how its value is read. */
export interface NameParts {
  givn?: string;
  surn?: string;
  spfx?: string;
  npfx?: string;
  nsfx?: string;
  nick?: string;
}

/** Remove "quoted" nicknames from a text, returning the rest and the first nickname. */
function takeNickname(s: string): { rest: string; nick: string | null } {
  let nick: string | null = null;
  const rest = s.replace(/["“”]([^"“”]+)["“”]/g, (_, n: string) => {
    if (nick === null) nick = clean(n);
    return " ";
  });
  return { rest: clean(rest), nick };
}

/**
 * Read a NAME value "Given /Surname/ Suffix" with its optional sub-tags.
 * See the rules at the top of this file.
 */
export function parseName(value: string, parts: NameParts = {}): ParsedName {
  const v = clean(value);
  let before = v;
  let surname = "";
  let after = "";
  const slashed = v.includes("/");
  if (slashed) {
    const first = v.indexOf("/");
    const last = v.lastIndexOf("/");
    before = v.slice(0, first);
    if (last === first) {
      surname = v.slice(first + 1); // "Hans /Mueller" with no closing slash
    } else {
      surname = v.slice(first + 1, last).replace(/\//g, " ");
      after = v.slice(last + 1);
    }
  }
  surname = clean(surname);
  let suffix: string | null = null;
  const afterWords = words(after);
  if (afterWords.length) {
    const markedSuffix = parts.nsfx !== undefined && clean(parts.nsfx).toUpperCase() === afterWords.join(" ").toUpperCase();
    if (!clean(before) && !markedSuffix && !afterWords.every((w) => SUFFIX_RE.test(w))) {
      before = after; // "/Okonkwo/ Chidi": the given name follows the surname
    } else {
      suffix = afterWords.join(" ");
    }
  }

  const nickRes = takeNickname(before);
  let nickname = nickRes.nick;
  let givenWords = words(nickRes.rest);

  // Unslashed value: every word stays a given name (see the rules at the top),
  // except a trailing generation suffix ("John Hart Jr.") when no NSFX says otherwise.
  if (!slashed && suffix === null && givenWords.length > 1 && SUFFIX_RE.test(givenWords[givenWords.length - 1])) {
    suffix = givenWords[givenWords.length - 1];
    givenWords = givenWords.slice(0, -1);
  }

  // Prefix: NPFX when given, removed from the front of the value; else
  // leading title words, unless GIVN itself starts with them.
  let prefix: string | null = null;
  if (parts.npfx !== undefined && clean(parts.npfx)) {
    prefix = clean(parts.npfx);
    const pw = words(prefix);
    if (pw.every((w, i) => givenWords[i]?.toUpperCase() === w.toUpperCase())) givenWords = givenWords.slice(pw.length);
  } else {
    let n = 0;
    while (n < givenWords.length - 1 && isTitle(givenWords[n])) n++;
    const givnFirst = parts.givn !== undefined ? words(parts.givn)[0] : undefined;
    if (n > 0 && !(givnFirst && isTitle(givnFirst))) {
      prefix = givenWords.slice(0, n).join(" ");
      givenWords = givenWords.slice(n);
    }
  }

  let given = givenWords.join(" ");
  if (parts.givn !== undefined && clean(parts.givn)) {
    const g = takeNickname(parts.givn.replace(/\//g, " "));
    if (nickname === null) nickname = g.nick;
    // On a slashed value the value's own split may hold more words than GIVN.
    // On an unslashed value the value is the whole name, so GIVN decides.
    given = slashed ? preferLonger(given, g.rest) : clean(g.rest);
  }
  if (parts.surn !== undefined && clean(parts.surn)) {
    let s = clean(parts.surn.replace(/\//g, " "));
    const spfx = parts.spfx !== undefined ? clean(parts.spfx) : "";
    if (spfx && !s.toUpperCase().startsWith(spfx.toUpperCase() + " ")) s = `${spfx} ${s}`;
    surname = preferLonger(surname, s);
  } else if (!slashed && parts.givn !== undefined) {
    // GIVN without SURN on an unslashed value: GIVN is the whole name.
    surname = "";
  }
  if (!slashed && parts.surn !== undefined && parts.givn === undefined) {
    // SURN without GIVN on an unslashed value: drop the surname words from the end.
    const sw = words(surname);
    const gw = words(given);
    const tail = gw.slice(-sw.length).join(" ").toUpperCase();
    if (sw.length && tail === sw.join(" ").toUpperCase()) given = gw.slice(0, -sw.length).join(" ");
  }
  if (parts.nsfx !== undefined && clean(parts.nsfx)) suffix = clean(parts.nsfx);
  if (parts.nick !== undefined && clean(parts.nick)) nickname = clean(parts.nick);
  return { given: clean(given), surname: clean(surname), prefix, suffix, nickname };
}

/**
 * The sub-tag value, unless the NAME value's own split holds every word of
 * it and more (then the sub-tag would lose words).
 */
function preferLonger(fromValue: string, fromTag: string): string {
  const v = words(fromValue).map((w) => w.toUpperCase());
  const t = words(fromTag).map((w) => w.toUpperCase());
  if (v.length > t.length && t.every((w) => v.includes(w))) return clean(fromValue);
  return clean(fromTag);
}

// ---------------------------------------------------------------- reading --

/** Characters allowed in an xref after parsing. Others become "_". */
const XREF_BAD = /[^A-Za-z0-9_-]/g;
const XREF_HAS_BAD = /[^A-Za-z0-9_-]/;

function readTree(text: string, warnings: string[]): Node[] {
  const roots: Node[] = [];
  const stack: Node[] = [];
  const raw = text.replace(/^﻿/, "").split(/\r\n|\r|\n/);
  raw.forEach((rawLine, i) => {
    // Keep trailing spaces: they matter inside CONC values.
    const s = rawLine.replace(/^\s+/, "");
    if (!s.trim()) return;
    const m = LINE_RE.exec(s);
    if (!m) {
      warnings.push(`Line ${i + 1}: cannot read "${s.trim().slice(0, 60)}"`);
      return;
    }
    let level = Number(m[1]);
    const tag = m[3].toUpperCase();
    const rawValue = m[4] ?? "";
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    const parent = stack[stack.length - 1];
    if (tag === "CONC" || tag === "CONT") {
      if (!parent || level === 0) {
        warnings.push(`Line ${i + 1}: ${tag} has no line to continue`);
        return;
      }
      // CONC keeps its value exactly (a split may fall next to a space); CONT starts a new line.
      parent.value += (tag === "CONT" ? "\n" : "") + rawValue;
      return;
    }
    if (level > 0 && !parent) {
      warnings.push(`Line ${i + 1}: "${s.trim().slice(0, 60)}" does not belong to any record`);
      return;
    }
    if (parent && level > parent.level + 1) {
      warnings.push(`Line ${i + 1}: level ${level} follows level ${parent.level}; read as level ${parent.level + 1}`);
      level = parent.level + 1;
    }
    const node: Node = { level, xref: m[2] ?? null, tag, value: rawValue.trim(), lineNo: i + 1, children: [] };
    if (parent) parent.children.push(node);
    else roots.push(node);
    stack.push(node);
  });
  // A CONC may have left trailing spaces at the very end of a value.
  const tidy = (n: Node) => {
    n.value = n.value.replace(/[ \t]+$/gm, "");
    n.children.forEach(tidy);
  };
  roots.forEach(tidy);
  return roots;
}

const UTF8_NAMES = new Set(["UTF-8", "UTF8", "UNICODE", "UTF-16", "UTF16"]);

function checkCharset(head: Node | undefined, text: string, warnings: string[]) {
  const charNode = head?.children.find((c) => c.tag === "CHAR");
  const declared = charNode ? clean(charNode.value).toUpperCase() : "";
  const nonAscii = /[^\x00-\x7F]/.test(text);
  if (declared && !UTF8_NAMES.has(declared) && (declared !== "ASCII" || nonAscii)) {
    warnings.push(`File says CHAR ${declared}; KinMerge reads UTF-8 only, accented letters may be wrong — re-export as UTF-8`);
  }
  const bad = (text.match(/�/g) ?? []).length;
  if (bad > 0) {
    warnings.push(`The file has ${bad} character${bad === 1 ? "" : "s"} that could not be read as UTF-8 (shown as �); accented letters may be wrong — re-export as UTF-8`);
  }
  if (text.includes("\u0000")) {
    warnings.push("The file looks like UTF-16; KinMerge reads UTF-8 only — re-export as UTF-8");
  }
}

export function parseGedcom(text: string): GedcomDoc {
  const warnings: string[] = [];
  const unsupported: Record<string, number> = {};
  const count = (key: string, n = 1) => (unsupported[key] = (unsupported[key] ?? 0) + n);
  /** Count a node and all its descendants under their paths. */
  const countAll = (node: Node, path: string) => {
    count(path);
    for (const c of node.children) countAll(c, `${path}.${c.tag}`);
  };

  const roots = readTree(text, warnings);
  checkCharset(roots.find((r) => r.tag === "HEAD"), text, warnings);

  // Xrefs: replace any character outside [A-Za-z0-9_-] with "_", the same way
  // for record ids and every reference. A clash with an existing id gets a
  // number added.
  const xmap = new Map<string, string>();
  const taken = new Set<string>();
  let renamed: string | null = null;
  for (const r of roots) if (r.xref && !XREF_HAS_BAD.test(r.xref)) taken.add(r.xref);
  const xid = (raw: string): string => {
    const known = xmap.get(raw);
    if (known !== undefined) return known;
    let out = raw;
    if (XREF_HAS_BAD.test(raw)) {
      const base = raw.replace(XREF_BAD, "_");
      out = base;
      for (let k = 2; taken.has(out); k++) out = `${base}_${k}`;
      taken.add(out);
      if (renamed === null) renamed = `@${raw}@ -> @${out}@`;
    }
    xmap.set(raw, out);
    return out;
  };
  const ptr = (v: string) => xid(v.trim().replace(/^@/, "").replace(/@$/, ""));
  for (const r of roots) if (r.xref && (r.tag === "INDI" || r.tag === "FAM")) xid(r.xref);

  const indis: GIndi[] = [];
  const fams: GFam[] = [];
  /** NAME values of several words without slashes and without GIVN/SURN, for one summary warning. */
  const unslashed: string[] = [];
  const indiIds = new Set<string>();
  const famIds = new Set<string>();

  /** Read DATE and PLAC of a first BIRT/DEAT/MARR; count everything else. */
  const readEvent = (ev: Node, owner: string) => {
    let year: number | null = null;
    let raw: string | null = null;
    let place: string | null = null;
    let dateSeen = false;
    let placeSeen = false;
    for (const c of ev.children) {
      if (c.tag === "DATE" && !dateSeen) {
        dateSeen = true;
        const d = parseDateYear(c.value);
        year = d.year;
        const v = clean(c.value);
        if (v && v !== String(year)) raw = v;
        if (d.problem) warnings.push(`@${owner}@ ${ev.tag} DATE "${v}" is ${d.problem}; its year is not used`);
        for (const g of c.children) countAll(g, `${ev.tag}.DATE.${g.tag}`);
      } else if (c.tag === "PLAC" && !placeSeen) {
        placeSeen = true;
        if (c.value) place = c.value;
        for (const g of c.children) countAll(g, `${ev.tag}.PLAC.${g.tag}`);
      } else {
        countAll(c, `${ev.tag}.${c.tag}`);
      }
    }
    return { year, raw, place };
  };

  for (const rec of roots) {
    if (rec.tag === "HEAD" || rec.tag === "TRLR") continue;

    if (rec.tag === "INDI" && rec.xref) {
      const xref = xid(rec.xref);
      if (indiIds.has(xref)) {
        warnings.push(`Duplicate individual @${xref}@ ignored`);
        continue;
      }
      indiIds.add(xref);
      const indi: GIndi = {
        xref, given: "", surname: "", sex: "U",
        birthYear: null, birthPlace: null, deathYear: null, deathPlace: null,
        famc: [], fams: [],
      };
      indis.push(indi);
      const names: { n: ParsedName; type: string | null; node: Node }[] = [];
      const seen = new Set<string>();
      for (const c of rec.children) {
        switch (c.tag) {
          case "NAME": {
            const parts: NameParts = {};
            let type: string | null = null;
            const handled: Node[] = [];
            for (const g of c.children) {
              const key = ({ GIVN: "givn", SURN: "surn", SPFX: "spfx", NPFX: "npfx", NSFX: "nsfx", NICK: "nick" } as const)[g.tag as "GIVN"];
              if (key && parts[key] === undefined) {
                parts[key] = g.value;
                handled.push(g);
              } else if (g.tag === "TYPE" && type === null) {
                type = clean(g.value) || null;
                handled.push(g);
              }
            }
            for (const g of c.children) {
              if (!handled.includes(g)) countAll(g, `NAME.${g.tag}`);
              else for (const gg of g.children) countAll(gg, `NAME.${g.tag}.${gg.tag}`);
            }
            const n = parseName(c.value, parts);
            if (n.given || n.surname) names.push({ n, type, node: c });
            if (!c.value.includes("/") && words(c.value).length >= 2 && parts.givn === undefined && parts.surn === undefined) {
              unslashed.push(`@${xref}@ "${clean(c.value).slice(0, 40)}"`);
            }
            break;
          }
          case "SEX": {
            const s = c.value.toUpperCase().charAt(0);
            indi.sex = s === "M" || s === "F" ? s : "U";
            for (const g of c.children) countAll(g, `SEX.${g.tag}`);
            break;
          }
          case "BIRT":
          case "DEAT": {
            if (seen.has(c.tag)) {
              countAll(c, `${c.tag} (extra)`);
              break;
            }
            seen.add(c.tag);
            const e = readEvent(c, xref);
            if (c.tag === "BIRT") {
              indi.birthYear = e.year;
              indi.birthPlace = e.place;
              if (e.raw !== null) indi.birthDate = e.raw;
            } else {
              indi.deathYear = e.year;
              indi.deathPlace = e.place;
              if (e.raw !== null) indi.deathDate = e.raw;
            }
            break;
          }
          case "FAMC": {
            const f = ptr(c.value);
            indi.famc.push(f);
            for (const g of c.children) {
              if (g.tag === "PEDI") {
                const pedi = clean(g.value).toLowerCase();
                if (pedi && pedi !== "birth") (indi.famcPedi ??= {})[f] = pedi;
                for (const gg of g.children) countAll(gg, `FAMC.PEDI.${gg.tag}`);
              } else {
                countAll(g, `FAMC.${g.tag}`);
              }
            }
            break;
          }
          case "FAMS":
            indi.fams.push(ptr(c.value));
            for (const g of c.children) countAll(g, `FAMS.${g.tag}`);
            break;
          default:
            count(c.tag);
        }
      }
      if (names.length) {
        let pi = names.findIndex((x) => x.type !== null && /^(birth|maiden)$/i.test(x.type));
        if (pi < 0) pi = 0;
        const p = names[pi].n;
        const alts = names.filter((_, i) => i !== pi);
        // The primary NAME's own TYPE is kept, except "birth" when another NAME
        // is typed birth or maiden: writeGedcom adds that "birth" by itself,
        // so leaving it out here makes a written file read back the same.
        const ptype = names[pi].type;
        const implied = ptype !== null && /^birth$/i.test(ptype) && alts.some((a) => a.type !== null && /^(birth|maiden)$/i.test(a.type));
        if (ptype !== null && !implied) indi.nameType = ptype;
        indi.given = p.given;
        indi.surname = p.surname;
        if (p.prefix) indi.namePrefix = p.prefix;
        if (p.suffix) indi.nameSuffix = p.suffix;
        if (p.nickname) indi.nickname = p.nickname;
        if (alts.length) {
          // A NAME that repeats the primary name or an earlier one is kept once
          // (its TYPE is used when the earlier copy had none).
          const key = (x: ParsedName) => `${x.given.toLowerCase()}|${x.surname.toLowerCase()}`;
          const kept = new Map<string, { given: string; surname: string; type: string | null }>();
          for (const a of alts) {
            const k = key(a.n);
            if (k === key(p)) continue;
            const old = kept.get(k);
            if (old) old.type ??= a.type;
            else kept.set(k, { given: a.n.given, surname: a.n.surname, type: a.type });
          }
          if (kept.size > 0) indi.altNames = [...kept.values()];
          // altNames keep only given, surname and type: count what they lose.
          for (const a of alts) {
            if (a.n.prefix) count("NAME.NPFX");
            if (a.n.suffix) count("NAME.NSFX");
            if (a.n.nickname) count("NAME.NICK");
          }
        }
      }
      continue;
    }

    if (rec.tag === "FAM" && rec.xref) {
      const xref = xid(rec.xref);
      if (famIds.has(xref)) {
        warnings.push(`Duplicate family @${xref}@ ignored`);
        continue;
      }
      famIds.add(xref);
      const fam: GFam = { xref, husb: null, wife: null, children: [], marriageYear: null };
      fams.push(fam);
      let marrSeen = false;
      for (const c of rec.children) {
        switch (c.tag) {
          case "HUSB":
          case "WIFE":
          case "CHIL": {
            const x = ptr(c.value);
            if (c.tag === "HUSB") fam.husb = x;
            else if (c.tag === "WIFE") fam.wife = x;
            else if (fam.children.includes(x)) warnings.push(`@${xref}@ lists CHIL @${x}@ twice; kept once`);
            else fam.children.push(x);
            for (const g of c.children) countAll(g, `${c.tag}.${g.tag}`);
            break;
          }
          case "MARR": {
            if (marrSeen) {
              countAll(c, "MARR (extra)");
              break;
            }
            marrSeen = true;
            const e = readEvent(c, xref);
            fam.marriageYear = e.year;
            if (e.raw !== null) fam.marriageDate = e.raw;
            if (e.place !== null) fam.marriagePlace = e.place;
            break;
          }
          default:
            count(c.tag);
        }
      }
      continue;
    }

    count(rec.tag);
  }

  if (unslashed.length > 0) {
    const n = unslashed.length;
    warnings.push(
      `${n} NAME without /surname/ slashes: every word was read as a given name and the surname left empty ` +
        `(for example ${unslashed.slice(0, 3).join(", ")}${n > 3 ? ", ..." : ""}). Add slashes around the surname if one is meant`,
    );
  }

  if (renamed !== null) {
    warnings.push(`Some xrefs had characters other than letters, digits, _ and -; they were replaced with _ (for example ${renamed})`);
  }

  // Drop references to records that do not exist, with a warning each.
  for (const p of indis) {
    for (const key of ["famc", "fams"] as const) {
      p[key] = p[key].filter((f) => {
        if (famIds.has(f)) return true;
        warnings.push(`@${p.xref}@ ${key.toUpperCase()} points to missing family @${f}@`);
        if (key === "famc" && p.famcPedi) delete p.famcPedi[f];
        return false;
      });
    }
    if (p.famcPedi && Object.keys(p.famcPedi).length === 0) delete p.famcPedi;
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

  // Reconcile the INDI side with the FAM side: the engine builds family
  // edges from FAM records only, so a link written only on the INDI side
  // would be lost.
  const famBy = new Map(fams.map((f) => [f.xref, f]));
  for (const p of indis) {
    for (const fx of p.famc) {
      const f = famBy.get(fx)!;
      if (!f.children.includes(p.xref)) {
        f.children.push(p.xref);
        warnings.push(`@${p.xref}@ has FAMC @${fx}@ but @${fx}@ had no CHIL @${p.xref}@; added it`);
      }
    }
    for (const fx of p.fams) {
      const f = famBy.get(fx)!;
      if (f.husb === p.xref || f.wife === p.xref) continue;
      let slot: "husb" | "wife" | null = null;
      if (p.sex === "M") slot = f.husb === null ? "husb" : null;
      else if (p.sex === "F") slot = f.wife === null ? "wife" : null;
      else if ((f.husb === null) !== (f.wife === null)) slot = f.husb === null ? "husb" : "wife";
      if (slot) {
        f[slot] = p.xref;
        warnings.push(`@${p.xref}@ has FAMS @${fx}@ but @${fx}@ did not name them; added as ${slot.toUpperCase()}`);
      } else {
        warnings.push(`@${p.xref}@ has FAMS @${fx}@ but @${fx}@ does not name them and has no free matching spouse slot; link not used`);
      }
    }
  }

  return { indis, fams, unsupported, warnings };
}

// ---------------------------------------------------------------- writing --

/**
 * The DATE text to write: the raw value when it still gives the same year
 * (so a merged record never writes a date that contradicts its year),
 * else the bare year.
 */
function dateText(year: number | null, raw: string | null | undefined): string | null {
  if (raw && parseYear(raw) === year) return raw;
  return year === null ? null : String(year);
}

/** Longest value part written on one line, so "n CONC " plus the value stays within 255 characters. */
export const MAX_VALUE = 248;

/**
 * Split one text into pieces of at most `max` characters for CONC lines.
 * A cut never falls next to a space (some readers trim CONC values) and
 * never inside a surrogate pair, when that is possible.
 */
function concPieces(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = max;
    const ok = (i: number) =>
      rest[i - 1] !== " " && rest[i] !== " " && !(/[\uD800-\uDBFF]/.test(rest[i - 1]) && /[\uDC00-\uDFFF]/.test(rest[i]));
    while (cut > max / 2 && !ok(cut)) cut--;
    if (!ok(cut)) {
      cut = max;
      if (/[\uD800-\uDBFF]/.test(rest[cut - 1])) cut--;
    }
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  out.push(rest);
  return out;
}

/**
 * Write one tag line. A value with line breaks becomes the first line plus
 * "CONT" lines one level deeper; a line longer than MAX_VALUE is split with
 * "CONC" lines. No raw line break ever reaches the output.
 */
function pushLine(lines: string[], level: number, tag: string, value: string | null = null) {
  if (value === null || value === "") {
    lines.push(`${level} ${tag}`);
    return;
  }
  const textLines = value.split(/\r\n|\r|\n/);
  textLines.forEach((line, i) => {
    const pieces = concPieces(line, MAX_VALUE);
    pieces.forEach((piece, j) => {
      const head = j > 0 ? `${level + 1} CONC` : i > 0 ? `${level + 1} CONT` : `${level} ${tag}`;
      lines.push(piece === "" ? head : `${head} ${piece}`);
    });
  });
}

function event(lines: string[], tag: string, year: number | null, raw: string | null | undefined, place: string | null | undefined) {
  const date = dateText(year, raw);
  if (date === null && !place) return;
  lines.push(`1 ${tag}`);
  if (date !== null) pushLine(lines, 2, "DATE", date);
  if (place) pushLine(lines, 2, "PLAC", place);
}

function nameLines(
  lines: string[],
  n: { given: string; surname: string; prefix?: string | null; suffix?: string | null; nickname?: string | null; type?: string | null },
) {
  const value = clean(`${n.prefix ?? ""} ${n.given} /${n.surname}/ ${n.suffix ?? ""}`);
  pushLine(lines, 1, "NAME", value);
  if (n.type) pushLine(lines, 2, "TYPE", n.type);
  if (n.prefix) pushLine(lines, 2, "NPFX", n.prefix);
  if (n.given) pushLine(lines, 2, "GIVN", n.given);
  if (n.nickname) pushLine(lines, 2, "NICK", n.nickname);
  if (n.surname) pushLine(lines, 2, "SURN", n.surname);
  if (n.suffix) pushLine(lines, 2, "NSFX", n.suffix);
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
    const alts = p.altNames ?? [];
    // The primary NAME keeps its own TYPE. The reader picks a NAME typed birth
    // or maiden as the primary name, so when an alternative name has such a
    // type and the primary has none, the primary is marked "birth" to stay first.
    const primaryType = p.nameType ?? (alts.some((a) => a.type && /^(birth|maiden)$/i.test(a.type)) ? "birth" : null);
    nameLines(lines, { given: p.given, surname: p.surname, prefix: p.namePrefix, suffix: p.nameSuffix, nickname: p.nickname, type: primaryType });
    for (const a of alts) nameLines(lines, a);
    lines.push(`1 SEX ${p.sex}`);
    event(lines, "BIRT", p.birthYear, p.birthDate, p.birthPlace);
    event(lines, "DEAT", p.deathYear, p.deathDate, p.deathPlace);
    for (const f of p.famc) {
      lines.push(`1 FAMC @${f}@`);
      const pedi = p.famcPedi?.[f];
      if (pedi && pedi.toLowerCase() !== "birth") pushLine(lines, 2, "PEDI", pedi);
    }
    for (const f of p.fams) lines.push(`1 FAMS @${f}@`);
  }
  for (const f of doc.fams) {
    lines.push(`0 @${f.xref}@ FAM`);
    if (f.husb) lines.push(`1 HUSB @${f.husb}@`);
    if (f.wife) lines.push(`1 WIFE @${f.wife}@`);
    for (const c of f.children) lines.push(`1 CHIL @${c}@`);
    event(lines, "MARR", f.marriageYear, f.marriageDate, f.marriagePlace);
  }
  lines.push("0 TRLR");
  return lines.join("\n") + "\n";
}
