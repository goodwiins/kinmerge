// Name helpers: American Soundex, Jaro-Winkler and normalisation with a
// small table of nicknames and abbreviations common in old records.
//
// Normalisation works for every script. Latin letters lose their accents
// (NFD), letters without a decomposition (Ł, Ø, ß, Æ, Œ, Ð, Þ ...) are spelled
// out, and Cyrillic and Greek are transliterated to Latin with a small table.
// Scripts we cannot transliterate (CJK, Hebrew, Arabic ...) are kept as they
// are, so two equal names still compare equal and two different names differ.

/** Letters that NFD does not split into a base letter plus an accent. */
const SPECIAL_LETTERS: Record<string, string> = {
  ł: "l", ø: "o", ß: "ss", æ: "ae", œ: "oe", ð: "d", þ: "th", đ: "d", ħ: "h",
  ı: "i", ŀ: "l", ŋ: "ng", ĸ: "k", ſ: "s",
};

/** Cyrillic to Latin (a simple, stable scheme; й and ё arrive as и and е after NFD). */
const CYRILLIC: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ж: "zh", з: "z", и: "i", к: "k",
  л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f",
  х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ъ: "", ы: "y", ь: "", э: "e",
  ю: "iu", я: "ia", і: "i", є: "ie", ґ: "g", ў: "u", ђ: "dj", ј: "j", љ: "lj",
  њ: "nj", ћ: "c", џ: "dz", ѕ: "dz",
};

/** Greek to Latin (accents are already removed by NFD). */
const GREEK: Record<string, string> = {
  α: "a", β: "v", γ: "g", δ: "d", ε: "e", ζ: "z", η: "i", θ: "th", ι: "i", κ: "k",
  λ: "l", μ: "m", ν: "n", ξ: "x", ο: "o", π: "p", ρ: "r", σ: "s", ς: "s", τ: "t",
  υ: "y", φ: "f", χ: "ch", ψ: "ps", ω: "o",
};

/** Lowercase, remove accents, spell out special letters, transliterate Cyrillic and Greek. */
export function foldName(s: string): string {
  const base = s.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase();
  let out = "";
  for (const ch of base) out += SPECIAL_LETTERS[ch] ?? CYRILLIC[ch] ?? GREEK[ch] ?? ch;
  return out;
}

/** Folded, letters (of any script) and single spaces only. */
function clean(s: string): string {
  return foldName(s)
    .replace(/[^\p{L}\s]+/gu, " ")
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

/**
 * American Soundex, e.g. "Robert" -> "R163". Cyrillic and Greek are
 * transliterated first ("Марфа" -> "M610"). A name with no Latin letter even
 * after that (CJK, Hebrew, Arabic ...) gets the stable key "X" + the
 * normalised name, so equal names share a key and different names do not.
 * Returns "" only when there are no letters at all.
 */
export function soundex(s: string): string {
  const all = clean(s).replace(/ /g, "");
  if (!all) return "";
  const letters = all.replace(/[^a-z]/g, "");
  if (!letters) return `X${all}`;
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

/**
 * Words that tree programs, websites and transcribers write instead of a real
 * given name ("Living", "Private", "N.N.", "Mrs.", "Not Known", "Unbekannt",
 * "Baby Girl" ...), compared after case folding with punctuation removed.
 * A given name made only of these words carries no evidence: it is treated
 * as missing, never as a match. A name made only of punctuation ("?", "-",
 * "...", "___") or of the letter X is a placeholder too.
 */
export const PLACEHOLDER_GIVEN = new Set([
  // English
  "living", "private", "unknown", "unk", "unkn", "not", "known", "nk", "infant", "baby", "unnamed", "stillborn",
  "stillbirth", "anonymous", "boy", "girl", "son", "daughter", "dau", "dtr", "of", "child", "twin", "male", "female",
  "mr", "mrs", "miss", "ms", "mstr", "fnu", "lnu", "nmn", "nfn", "nn", "nnn", "x", "xx", "xxx",
  // Other languages: unknown (German, French, Spanish, Dutch, Italian, Portuguese)
  "unbekannt", "inconnu", "inconnue", "desconocido", "desconocida", "onbekend", "sconosciuto", "sconosciuta",
  "desconhecido", "desconhecida",
]);

/** Title words that may stand before a given name ("Mrs Jane"); they are not a given name. */
const TITLE_WORDS = new Set(["mr", "mrs", "miss", "ms", "mstr"]);

/** Suffix words and their canonical form. "Jr" and "II", "Sr" and "I" count as the same. */
const SUFFIXES: Record<string, string> = {
  jr: "jr", junior: "jr", younger: "jr", ii: "jr", "2nd": "jr",
  sr: "sr", senior: "sr", elder: "sr",
  iii: "iii", "3rd": "iii", iv: "iv", "4th": "iv",
};

/** Raw words of a given name, split on spaces and dots but keeping digits ("3rd"). */
const rawWords = (s: string) => s.split(/[\s.,]+/).filter(Boolean);

/**
 * The generational suffix of a name in canonical form ("jr", "sr", "iii", "iv"),
 * or null. Reads the separate NSFX value when given, otherwise looks for a
 * trailing suffix word in the given name ("Josiah Jr.", "John the Elder").
 * A trailing capital "I" with no dot counts as "sr" only after another word.
 */
export function nameSuffix(given: string, nsfx?: string | null): string | null {
  return suffixOf(nsfx ?? "", true) ?? suffixOf(given, false);
}

/** The suffix in the last word of src. In a given name the suffix must follow another word. */
function suffixOf(src: string, standalone: boolean): string | null {
  const words = rawWords(src);
  if (words.length === 0 || (!standalone && words.length < 2)) return null;
  const last = words[words.length - 1];
  // A lone capital I: "Josiah I" is a suffix, "John I." is a middle initial.
  if (last === "I") return standalone || !src.trim().endsWith(".") ? "sr" : null;
  return SUFFIXES[foldName(last).replace(/[^\p{L}\p{N}]/gu, "")] ?? null;
}

/** True when the given name is empty or only placeholder words ("Living", "N.N.", "?"). */
export function isPlaceholderGiven(s: string): boolean {
  const words = clean(s).split(" ").filter(Boolean);
  if (words.length === 0) return true;
  // "N.N.", "N. N.", "N.N.N." and "NN" all fold to letters n only.
  if (/^n{2,3}$/.test(words.join(""))) return true;
  return words.every((w) => PLACEHOLDER_GIVEN.has(w));
}

/**
 * Every given-name word, normalised: folded, nicknames mapped, generational
 * suffixes removed ("Josiah Jr." -> ["josiah"]). Initials stay as one letter
 * ("E. Mary" -> ["e", "mary"]). Placeholders give [].
 */
export function givenTokens(s: string): string[] {
  if (isPlaceholderGiven(s)) return [];
  const words = clean(s).split(" ").filter(Boolean);
  // Drop leading titles ("Mrs Jane" -> "jane"); the rest is not only placeholders.
  while (words.length > 1 && TITLE_WORDS.has(words[0])) words.shift();
  // Drop trailing suffix words, but never the first word.
  while (words.length > 1 && SUFFIXES[words[words.length - 1]]) words.pop();
  if (words.length > 1 && nameSuffix(s) === "sr" && words[words.length - 1] === "i") words.pop();
  // "the elder" / "the younger": drop a dangling "the" too.
  if (words.length > 1 && words[words.length - 1] === "the") words.pop();
  return words.map((w) => NICKNAMES[w] ?? w);
}

/** First given name, normalised and nickname-mapped; "" for placeholders such as "Living". */
export function normalizeGiven(s: string): string {
  return givenTokens(s)[0] ?? "";
}

/** Surname lowercase with punctuation and spaces removed ("Mac Donald" -> "macdonald"). */
export function normalizeSurname(s: string): string {
  return clean(s).replace(/ /g, "");
}

/** Surname particles dropped for the variant-aware compare ("van der Berg" -> "berg"). */
const PARTICLES = new Set([
  "van", "von", "der", "den", "de", "la", "le", "du", "des", "da", "di", "dos", "das", "del",
  "ter", "ten", "op", "al", "el", "ben", "bin", "ibn", "bat", "y",
]);

/** Surname without particles, spaces removed; the full surname when only particles are left. */
export function surnameCore(s: string): string {
  const words = clean(s).split(" ").filter(Boolean);
  const kept = words.filter((w) => !PARTICLES.has(w));
  return (kept.length > 0 ? kept : words).join("");
}

/**
 * Folds common spelling variants so they compare equal: Ph -> F anywhere,
 * a leading K -> C, a leading Y or J -> I. "Katharina" and "Catharina",
 * "Kohen" and "Cohen", "Philipp" and "Filipp" become the same.
 */
export function variantFold(s: string): string {
  return s.replace(/ph/g, "f").replace(/^k/, "c").replace(/^[yj]/, "i");
}

/** Blocking key for a surname: Soundex of the particle-free, variant-folded surname. */
export function surnameKey(s: string): string {
  return soundex(variantFold(surnameCore(s)));
}

/**
 * Particles that some files write joined to the surname ("Vandenberg",
 * "Vonderheide"). Only van and von start a joined particle: "de", "la" and
 * the like begin too many plain surnames (Dennis, Lambert, Delaney).
 */
const JOINED_START = ["van", "von"];
/** Particles that may follow a joined van or von ("vanDERberg", "vonDEMbusche"). */
const JOINED_NEXT = ["der", "den", "dem", "de", "ter", "ten"];

/**
 * The surname with joined particles taken off the front ("vandenberg" ->
 * "berg"), keeping at least four letters, so that "Vandenberg" and
 * "van der Berg" share a key. Returns the input when nothing fits.
 */
export function stripJoinedParticles(folded: string): string {
  const take = (s: string, list: string[]) => {
    const p = list.find((x) => s.startsWith(x) && s.length - x.length >= 4);
    return p ? s.slice(p.length) : null;
  };
  const afterStart = take(folded, JOINED_START);
  if (afterStart === null) return folded;
  return take(afterStart, JOINED_NEXT) ?? afterStart;
}

/**
 * Every blocking key of a surname: surnameKey, plus weaker keys for a
 * surname whose particles are written joined or apart: the whole surname
 * with spaces removed ("van der Berg" -> "vanderberg", like "Vanderberg"),
 * and the joined surname without its leading particles ("Vandenberg" ->
 * "berg", like "van der Berg"). Seeding pairs on any shared key; scoring then
 * decides, so a weak key only adds candidates to look at.
 */
export function surnameKeys(s: string): string[] {
  const whole = normalizeSurname(s);
  const keys = new Set([surnameKey(s)]);
  if (whole) {
    keys.add(soundex(variantFold(whole)));
    keys.add(soundex(variantFold(stripJoinedParticles(whole))));
  }
  return [...keys].filter(Boolean);
}

/** Blocking key for a given name: Soundex of the variant-folded first given name ("" for placeholders). */
export function givenKey(s: string): string {
  const g = normalizeGiven(s);
  return g ? soundex(variantFold(g)) : "";
}
