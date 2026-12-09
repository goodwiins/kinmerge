// Synthetic demo data for KinMerge. Every person is invented; no real people.
//
// Usage: npx tsx scripts/make-demo.ts [seed=1]
// Writes public/demo/tree-a.ged, public/demo/tree-b.ged, public/demo/truth.json.
//
// The world: 5 founder couples born 1780-1800, then about 5 generations
// (births up to 1950, 250-400 people). Each couple has 1-6 children. Children
// marry into other families of the world when they can (otherwise an outside
// spouse is invented); a wife takes her husband's surname at marriage. Places
// are real town names; people are not.
//
// Two trees: each is a connected branch (breadth-first from one person) of
// 55-70% of the world; the two overlap on 35-50% of the world.
// Tree A records every woman under her maiden name. Tree B records about 50%
// of married women under their married surname.
//
// Noise model (applied to every record in each tree independently):
//   - surname spelling variant (Smith/Smyth, Miller/Millar, Reid/Reed ...): 10%
//   - given name written as nickname or abbreviation (Wm, Jno, Polly ...): 10%
//   - birth year off by one: 25% (of known years)
//   - birth year missing: 15%; death year missing: 15%; marriage year missing: 20%
//   - each place missing: 30%
//   - transcription error changing the first letter of the surname
//     (Cohen/Kohen, Carter/Karter): 3%
// Traps: pairs of first cousins named after their shared paternal grandfather,
// with the same surname and birth years at most 1 apart. Trap people get no
// name or birth-year noise so the trap stays sharp.
//
// Ground truth (truth.json): every person present in both trees, as
// { a: xrefA, b: xrefB } without @. Tree B never reuses tree A's xrefs.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { writeGedcom } from "../src/core/gedcom";
import { NICKNAMES } from "../src/core/names";
import type { GFam, GIndi, TruthPair } from "../src/core/types";

/** Deterministic PRNG returning floats in [0,1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MALE = ["William", "John", "Thomas", "James", "Charles", "Robert", "George", "Henry", "Joseph", "Edward", "Benjamin", "Samuel", "Richard", "Daniel", "Arthur", "Walter", "Albert", "Frederick"];
const FEMALE = ["Mary", "Elizabeth", "Margaret", "Catherine", "Sarah", "Ann", "Jane", "Martha", "Eleanor", "Frances", "Susan", "Emma", "Alice", "Harriet", "Louisa", "Clara", "Edith", "Florence"];
const SURNAMES = ["Smith", "Miller", "Reid", "Carter", "Cohen", "Gray", "Thompson", "Clark", "Brown", "Kelly", "Taylor", "Baker", "Fletcher", "Mason", "Turner", "Parker", "Cooper", "Ward", "Morgan", "Price", "Foster", "Hughes", "Walsh", "Phillips", "Stewart", "Barker", "Dawson", "Holt"];
const VARIANTS: Record<string, string[]> = {
  Smith: ["Smyth", "Smythe"], Miller: ["Millar", "Millard"], Reid: ["Reed", "Read"], Carter: ["Cartar"],
  Cohen: ["Cohn", "Kohn"], Gray: ["Grey"], Thompson: ["Thomson", "Tompson"], Clark: ["Clarke"],
  Brown: ["Browne"], Kelly: ["Kelley"], Taylor: ["Tayler"], Baker: ["Backer"], Fletcher: ["Fletchar"],
  Mason: ["Masson"], Turner: ["Turnor"], Parker: ["Parkar"], Cooper: ["Couper"], Ward: ["Warde"],
  Morgan: ["Morgen"], Price: ["Pryce"], Foster: ["Forster"], Hughes: ["Hughs", "Hewes"], Walsh: ["Welsh"],
  Phillips: ["Philips"], Stewart: ["Stuart"], Barker: ["Barkar"], Dawson: ["Dauson"], Holt: ["Holte"],
};
const FIRST_LETTER: Record<string, string> = { C: "K", K: "C", S: "Z", G: "J", P: "B", B: "P", T: "D", D: "T", M: "N", W: "V", R: "W", H: "A", F: "V" };
const PLACES = [
  "Leeds, Yorkshire, England", "York, Yorkshire, England", "Halifax, Yorkshire, England", "Norwich, Norfolk, England",
  "Bristol, Gloucestershire, England", "Bath, Somerset, England", "Chester, Cheshire, England", "Lancaster, Lancashire, England",
  "Perth, Perthshire, Scotland", "Dundee, Angus, Scotland", "Galway, Ireland", "Cork, Ireland",
  "Boston, Massachusetts, USA", "Salem, Massachusetts, USA", "Albany, New York, USA", "Hartford, Connecticut, USA",
];

// Canonical given name -> nicknames that map to it.
const NICKS_OF: Record<string, string[]> = {};
for (const [nick, canon] of Object.entries(NICKNAMES)) (NICKS_OF[canon] ??= []).push(nick[0].toUpperCase() + nick.slice(1));

interface WP {
  id: number; given: string; surname: string; sex: "M" | "F";
  by: number; bp: string; dy: number | null; dp: string;
  famc: number | null; fams: number[]; trap: boolean;
}
interface WF { id: number; husb: number; wife: number; children: number[]; my: number }

const MAX_PEOPLE = 390;
const MIN_PEOPLE = 250;
const LAST_BIRTH = 1950;

export function makeDemo(seed: number): { a: string; b: string; truth: TruthPair[]; worldSize: number } {
  const rnd = mulberry32(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = <T,>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
  const chance = (p: number) => rnd() < p;
  const shuffle = <T,>(xs: T[]): T[] => {
    const out = [...xs];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };

  const people: WP[] = [];
  const fams: WF[] = [];
  const parent = new Map<number, number>(); // union-find over people, for connectivity

  const find = (x: number): number => {
    while (parent.get(x) !== x) x = parent.get(x)!;
    return x;
  };
  const union = (x: number, y: number) => parent.set(find(x), find(y));

  function person(p: Omit<WP, "id" | "fams" | "trap">): WP {
    const w: WP = { ...p, id: people.length, fams: [], trap: false };
    people.push(w);
    parent.set(w.id, w.id);
    return w;
  }
  /** Remove an outside spouse whose marriage could not happen (always the last person). */
  function dropLast(p: WP) {
    if (people[people.length - 1] !== p) throw new Error("dropLast: not the last person");
    people.pop();
    parent.delete(p.id);
  }
  function deathYear(by: number): number | null {
    const dy = chance(0.1) ? by + int(0, 5) : by + int(40, 88);
    return dy > 2025 ? null : dy;
  }
  function outsider(sex: "M" | "F", by: number): WP {
    return person({ given: pick(sex === "M" ? MALE : FEMALE), surname: pick(SURNAMES), sex, by, bp: pick(PLACES), dy: deathYear(by), dp: pick(PLACES), famc: null });
  }
  function marry(h: WP, w: WP): WF | null {
    const my = Math.max(h.by + int(21, 30), w.by + int(18, 25));
    if ((h.dy !== null && my >= h.dy) || (w.dy !== null && my >= w.dy) || my > LAST_BIRTH - 1) return null;
    const f: WF = { id: fams.length, husb: h.id, wife: w.id, children: [], my };
    fams.push(f);
    h.fams.push(f.id);
    w.fams.push(f.id);
    union(h.id, w.id);
    return f;
  }
  function haveChildren(f: WF, place: string): WP[] {
    const h = people[f.husb];
    const w = people[f.wife];
    const kids: WP[] = [];
    let year = f.my + int(1, 2);
    const n = int(1, 6);
    for (let i = 0; i < n && people.length < MAX_PEOPLE; i++) {
      if (year > LAST_BIRTH || year > w.by + 44 || (w.dy !== null && year > w.dy) || (h.dy !== null && year > h.dy + 1)) break;
      const sex = chance(0.5) ? "M" : "F";
      let given = pick(sex === "M" ? MALE : FEMALE);
      // Naming after a grandparent was common.
      const gpFam = sex === "M" ? h.famc : w.famc;
      if (gpFam !== null && chance(0.3)) given = people[sex === "M" ? fams[gpFam].husb : fams[gpFam].wife].given;
      // Parents do not give two living children the same name (a name may be
      // reused after a child died). Shift along the list; no random numbers used.
      const names = sex === "M" ? MALE : FEMALE;
      const taken = (g: string) => kids.some((k) => k.given === g && (k.dy === null || k.dy >= year));
      for (let k = names.indexOf(given); taken(given); k++) given = names[(k + 1) % names.length];
      const bp = chance(0.8) ? place : pick(PLACES);
      const c = person({ given, surname: h.surname, sex, by: year, bp, dy: deathYear(year), dp: chance(0.7) ? bp : pick(PLACES), famc: f.id });
      f.children.push(c.id);
      union(c.id, h.id);
      kids.push(c);
      year += int(1, 3);
    }
    return kids;
  }

  // Build the world; a rare small world (below MIN_PEOPLE) is rebuilt from the next random numbers.
  do {
    people.length = 0;
    fams.length = 0;
    parent.clear();
    // Founders.
    const surnames = shuffle(SURNAMES);
    let generation: WP[] = [];
    for (let i = 0; i < 5; i++) {
      const hb = int(1780, 1800);
      const place = pick(PLACES);
      const h = person({ given: pick(MALE), surname: surnames[i], sex: "M", by: hb, bp: place, dy: hb + int(50, 85), dp: place, famc: null });
      const w = person({ given: pick(FEMALE), surname: surnames[5 + i], sex: "F", by: hb + int(-2, 6), bp: pick(PLACES), dy: hb + int(45, 85), dp: place, famc: null });
      const f = marry(h, w);
      if (f) generation.push(...haveChildren(f, place));
    }

    // Later generations: marry, then have children.
    while (generation.length > 0 && people.length < MAX_PEOPLE) {
      const adults = generation.filter((p) => (p.dy === null || p.dy - p.by >= 20) && chance(0.88));
      const men = shuffle(adults.filter((p) => p.sex === "M"));
      const women = shuffle(adults.filter((p) => p.sex === "F"));
      const next: WP[] = [];
      const sharesGrandparent = (x: WP, y: WP) => {
        if (x.famc === null || y.famc === null) return false;
        if (x.famc === y.famc) return true;
        const gp = (p: WP) => {
          const f = fams[p.famc!];
          return [people[f.husb].famc, people[f.wife].famc].filter((v) => v !== null);
        };
        return gp(x).some((g) => gp(y).includes(g));
      };
      for (const m of men) {
        if (people.length >= MAX_PEOPLE) break;
        const ok = women.filter((w) => w.by >= m.by - 8 && w.by <= m.by + 3 && !sharesGrandparent(m, w));
        // Prefer a wife from a part of the world not yet linked to his.
        const w = ok.find((x) => find(x.id) !== find(m.id)) ?? (chance(0.5) ? ok[0] : undefined) ?? outsider("F", m.by + int(-6, 2));
        const wi = women.indexOf(w);
        if (wi >= 0) women.splice(wi, 1);
        const f = marry(m, w);
        if (f) next.push(...haveChildren(f, chance(0.7) ? m.bp : w.bp));
        else if (w.famc === null) dropLast(w);
      }
      for (const w of women) {
        if (people.length >= MAX_PEOPLE) break;
        const h = outsider("M", w.by + int(-2, 6));
        const f = marry(h, w);
        if (f) next.push(...haveChildren(f, w.bp));
        else dropLast(h);
      }
      generation = next;
    }
  } while (people.length < MIN_PEOPLE);

  // Traps: sons of two brothers, both named after the paternal grandfather,
  // born at most a year apart.
  let traps = 0;
  for (const f of fams) {
    if (traps >= 8) break;
    const brothers = f.children.map((i) => people[i]).filter((p) => p.sex === "M" && p.fams.length > 0);
    for (let i = 0; i + 1 < brothers.length && traps < 8; i += 2) {
      const sonOf = (b: WP) => fams[b.fams[0]].children.map((c) => people[c]).find((c) => c.sex === "M" && !c.trap);
      const s1 = sonOf(brothers[i]);
      const s2 = sonOf(brothers[i + 1]);
      if (!s1 || !s2) continue;
      const f2 = fams[s2.famc!];
      const newBy = s1.by + int(-1, 1);
      const mother = people[f2.wife];
      const father = people[f2.husb];
      const name = people[f.husb].given;
      // A living brother may already carry the grandfather's name.
      const nameFree = (s: WP) => !fams[s.famc!].children.some((c) => c !== s.id && people[c].given === name);
      const fits = newBy > f2.my && newBy <= mother.by + 45 && (father.dy === null || newBy <= father.dy) && Math.abs(newBy - s2.by) <= 4 && newBy <= LAST_BIRTH && nameFree(s1) && nameFree(s2);
      if (!fits) continue;
      if (s2.dy !== null) s2.dy = Math.min(2025, s2.dy + (newBy - s2.by));
      s2.by = newBy;
      s1.given = s2.given = name;
      s1.trap = s2.trap = true;
      traps++;
    }
  }

  // Pick two breadth-first branches with the wanted sizes and overlap.
  const n = people.length;
  const neighbours = people.map((p) => {
    const out: number[] = [];
    if (p.famc !== null) out.push(fams[p.famc].husb, fams[p.famc].wife);
    for (const fi of p.fams) {
      const f = fams[fi];
      out.push(f.husb === p.id ? f.wife : f.husb, ...f.children);
    }
    return out;
  });
  const bfs = (start: number): number[] => {
    const seen = new Set([start]);
    const order = [start];
    for (let i = 0; i < order.length; i++) {
      for (const nb of neighbours[order[i]]) if (!seen.has(nb)) (seen.add(nb), order.push(nb));
    }
    return order;
  };
  const sizeA = Math.round(n * (0.58 + rnd() * 0.1));
  const sizeB = Math.round(n * (0.58 + rnd() * 0.1));
  let best: { a: Set<number>; b: Set<number>; err: number } | null = null;
  for (let tries = 0; tries < 400; tries++) {
    const ia = bfs(int(0, n - 1));
    const ib = bfs(int(0, n - 1));
    if (ia.length < sizeA || ib.length < sizeB) continue;
    const a = new Set(ia.slice(0, sizeA));
    const b = new Set(ib.slice(0, sizeB));
    let both = 0;
    for (const x of a) if (b.has(x)) both++;
    const err = Math.abs(both / n - 0.42);
    if (!best || err < best.err) best = { a, b, err };
    if (err < 0.03) break;
  }
  if (!best) throw new Error("world is not connected enough to build two trees");

  // Render one tree with its own noise and xref numbering.
  function render(members: Set<number>, tree: "A" | "B", order: number[], base: number) {
    const ix = new Map<number, string>();
    order.filter((id) => members.has(id)).forEach((id, k) => ix.set(id, `I${base + k + 1}`));
    const fx = new Map<number, string>();
    const keptFams = fams.filter((f) => [f.husb, f.wife, ...f.children].filter((m) => members.has(m)).length >= 2);
    const famOrder = tree === "A" ? keptFams : shuffle(keptFams);
    famOrder.forEach((f, k) => fx.set(f.id, `F${base + k + 1}`));

    const indis: GIndi[] = [];
    for (const [id, xref] of [...ix.entries()]) {
      const p = people[id];
      let surname = p.surname;
      if (tree === "B" && p.sex === "F" && p.fams.length > 0 && chance(0.5)) surname = people[fams[p.fams[0]].husb].surname;
      let given = p.given;
      let by: number | null = p.by;
      if (!p.trap) {
        if (chance(0.1) && VARIANTS[surname]) surname = pick(VARIANTS[surname]);
        if (chance(0.03)) surname = (FIRST_LETTER[surname[0]] ?? surname[0]) + surname.slice(1);
        const nicks = NICKS_OF[given.toLowerCase()];
        if (chance(0.1) && nicks) given = pick(nicks);
        if (chance(0.15)) by = null;
        else if (chance(0.25)) by = p.by + (chance(0.5) ? 1 : -1);
      }
      indis.push({
        xref, given, surname, sex: p.sex,
        birthYear: by,
        birthPlace: chance(0.3) ? null : p.bp,
        deathYear: p.dy !== null && !chance(0.15) ? p.dy : null,
        deathPlace: p.dy !== null && !chance(0.3) ? p.dp : null,
        famc: p.famc !== null && fx.has(p.famc) ? [fx.get(p.famc)!] : [],
        fams: p.fams.filter((f) => fx.has(f)).map((f) => fx.get(f)!),
      });
    }
    indis.sort((x, y) => Number(x.xref.slice(1)) - Number(y.xref.slice(1)));
    const gfams: GFam[] = famOrder.map((f) => ({
      xref: fx.get(f.id)!,
      husb: ix.get(f.husb) ?? null,
      wife: ix.get(f.wife) ?? null,
      children: f.children.filter((c) => ix.has(c)).map((c) => ix.get(c)!),
      marriageYear: chance(0.2) ? null : f.my,
    }));
    gfams.sort((x, y) => Number(x.xref.slice(1)) - Number(y.xref.slice(1)));
    const text = writeGedcom({ indis, fams: gfams }, { source: `KinMerge synthetic demo, seed ${seed}, tree ${tree}. Fictional people only.` });
    return { text, ix };
  }

  const ids = people.map((p) => p.id);
  const A = render(best.a, "A", ids, 0);
  const B = render(best.b, "B", shuffle(ids), 1000);
  const truth: TruthPair[] = [];
  for (const [id, xa] of A.ix) {
    const xb = B.ix.get(id);
    if (xb) truth.push({ a: xa, b: xb });
  }
  truth.sort((x, y) => Number(x.a.slice(1)) - Number(y.a.slice(1)));
  return { a: A.text, b: B.text, truth, worldSize: n };
}

// CLI: npx tsx scripts/make-demo.ts [seed=1]
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const seed = Number(process.argv[2] ?? 1);
  const out = resolve(dirname(fileURLToPath(import.meta.url)), "../public/demo");
  mkdirSync(out, { recursive: true });
  const demo = makeDemo(seed);
  writeFileSync(resolve(out, "tree-a.ged"), demo.a);
  writeFileSync(resolve(out, "tree-b.ged"), demo.b);
  writeFileSync(resolve(out, "truth.json"), JSON.stringify(demo.truth, null, 1) + "\n");
  console.log(`seed ${seed}: world ${demo.worldSize} people, truth ${demo.truth.length} pairs, written to ${out}`);
}
