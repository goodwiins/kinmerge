// Name helpers: American Soundex, Jaro-Winkler and normalisation with a
// small table of nicknames and abbreviations common in old records.

/** Lowercase, remove accents, keep letters and spaces only. */
function clean(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const SOUNDEX_CODES: Record<string, string> = {
  b: "1", f: "1", p: "1", v: "1",
  c: "2", g: "2", j: "2", k: "2", q: "2", s: "2", x: "2", z: "2",
  d: "3", t: "3",
  l: "4",
  m: "5", n: "5",
  r: "6",
};

/** American Soundex, e.g. "Robert" -> "R163". Returns "" for no letters. */
export function soundex(s: string): string {
  const letters = clean(s).replace(/ /g, "");
  if (!letters) return "";
  let out = letters[0].toUpperCase();
  let last = SOUNDEX_CODES[letters[0]] ?? "";
  for (let i = 1; i < letters.length && out.length < 4; i++) {
    const ch = letters[i];
    const code = SOUNDEX_CODES[ch];
    if (code) {
      if (code !== last) out += code;
      last = code;
    } else if (ch !== "h" && ch !== "w") {
      last = ""; // vowels separate equal codes; h and w do not
    }
  }
  return out.padEnd(4, "0");
}

/** Jaro-Winkler similarity in [0,1], case-insensitive. */
export function jaroWinkler(a: string, b: string): number {
  const s1 = a.toLowerCase();
  const s2 = b.toLowerCase();
  if (s1 === s2) return 1;
  if (!s1 || !s2) return 0;
  const range = Math.max(0, Math.floor(Math.max(s1.length, s2.length) / 2) - 1);
  const m1 = new Array<boolean>(s1.length).fill(false);
  const m2 = new Array<boolean>(s2.length).fill(false);
  let matches = 0;
  for (let i = 0; i < s1.length; i++) {
    const lo = Math.max(0, i - range);
    const hi = Math.min(s2.length - 1, i + range);
    for (let j = lo; j <= hi; j++) {
      if (!m2[j] && s1[i] === s2[j]) {
        m1[i] = m2[j] = true;
        matches++;
        break;
      }
    }
  }
  if (matches === 0) return 0;
  let k = 0;
  let transpositions = 0;
  for (let i = 0; i < s1.length; i++) {
    if (!m1[i]) continue;
    while (!m2[k]) k++;
    if (s1[i] !== s2[k]) transpositions++;
    k++;
  }
  const t = transpositions / 2;
  const jaro = (matches / s1.length + matches / s2.length + (matches - t) / matches) / 3;
  let prefix = 0;
  while (prefix < 4 && prefix < s1.length && prefix < s2.length && s1[prefix] === s2[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

/** Canonical given name for each nickname or abbreviation (lowercase). */
export const NICKNAMES: Record<string, string> = {
  wm: "william", will: "william", bill: "william", billy: "william", willie: "william",
  jno: "john", jack: "john", johnny: "john",
  kate: "catherine", katie: "catherine", kitty: "catherine", katherine: "catherine", kathryn: "catherine", catharine: "catherine",
  eliza: "elizabeth", betsy: "elizabeth", beth: "elizabeth", bess: "elizabeth", lizzie: "elizabeth", eliz: "elizabeth",
  peggy: "margaret", maggie: "margaret", meg: "margaret", marg: "margaret",
  polly: "mary", molly: "mary", mae: "mary",
  thos: "thomas", tom: "thomas", tommy: "thomas",
  jas: "james", jim: "james", jimmy: "james", jamie: "james",
  chas: "charles", charlie: "charles", chuck: "charles",
  robt: "robert", bob: "robert", bobby: "robert", rob: "robert",
  geo: "george",
  hy: "henry", harry: "henry", hal: "henry",
  jos: "joseph", joe: "joseph",
  edw: "edward", ned: "edward", ted: "edward", eddie: "edward",
  benj: "benjamin", ben: "benjamin",
  saml: "samuel", sam: "samuel",
  richd: "richard", dick: "richard",
  danl: "daniel", dan: "daniel",
  sally: "sarah", sadie: "sarah",
  nancy: "ann", annie: "ann", anne: "ann", nan: "ann",
  jenny: "jane", jennie: "jane",
  patsy: "martha", mattie: "martha",
  nellie: "eleanor", nell: "eleanor", ellen: "eleanor",
  fanny: "frances",
  sukey: "susan", sue: "susan", susanna: "susan", susannah: "susan",
};

/** First given name, lowercase, punctuation removed, nicknames mapped. */
export function normalizeGiven(s: string): string {
  const first = clean(s).split(" ")[0] ?? "";
  return NICKNAMES[first] ?? first;
}

/** Surname lowercase with punctuation and spaces removed ("Mac Donald" -> "macdonald"). */
export function normalizeSurname(s: string): string {
  return clean(s).replace(/ /g, "");
}
