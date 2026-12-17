import { WORDS } from "./wordlist";

export type PasswordOptions = {
  length: number;
  lower: boolean;
  upper: boolean;
  digits: boolean;
  symbols: boolean;
  avoidAmbiguous: boolean;
  /** Optional exact ASCII punctuation allowed by this website. Never stores a generated password. */
  allowedSymbols?: string;
};

export type PassphraseOptions = {
  words: number;
  separator: string;
  capitalize: boolean;
  includeNumber: boolean;
};

export type GeneratorMode = "password" | "passphrase";

export const DEFAULT_PASSWORD: PasswordOptions = { length: 20, lower: true, upper: true, digits: true, symbols: true, avoidAmbiguous: true };
export const DEFAULT_PASSPHRASE: PassphraseOptions = { words: 6, separator: "-", capitalize: true, includeNumber: true };

const SETS = {
  lower: "abcdefghijklmnopqrstuvwxyz",
  upper: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  digits: "0123456789",
  symbols: "!@#$%^&*()-_=+[]{};:,.?/~",
};
const AMBIGUOUS = /[Il1O0o|`'"]/g;

/** Uniform integer in [0, max) via rejection sampling (0.x used `% max`, which is biased). */
export function randomIndex(max: number): number {
  if (!Number.isInteger(max) || max <= 0 || max > 2 ** 32) throw new RangeError("max out of range");
  const limit = Math.floor(2 ** 32 / max) * max;
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    const v = buf[0]!;
    if (v < limit) return v % max;
  }
}

function pick(chars: string): string {
  return chars[randomIndex(chars.length)]!;
}

function shuffle<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = randomIndex(i + 1);
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
}

/** Validate saved rules before they can reach a random selection or entropy estimate. */
export function validPasswordOptions(o: PasswordOptions): boolean {
  if (!o || !Number.isInteger(o.length) || o.length < 8 || o.length > 128) return false;
  if (![o.lower, o.upper, o.digits, o.symbols, o.avoidAmbiguous].every(v => typeof v === "boolean")) return false;
  if (!(o.lower || o.upper || o.digits || o.symbols)) return false;
  if (o.allowedSymbols === undefined) return true;
  const value = o.allowedSymbols;
  if (typeof value !== "string" || !value.length || value.length > 64 || !/^[!-/:-@\[-`{-~]+$/.test(value)) return false;
  if (!o.symbols) return true;
  const available = o.avoidAmbiguous ? value.replace(AMBIGUOUS, "") : value;
  // A single required punctuation mark is fine alongside another class.
  // A whole password made from that one character has no randomness at all.
  return new Set(available).size >= (o.lower || o.upper || o.digits ? 1 : 2);
}

function pools(o: PasswordOptions): string[] {
  const sets = { ...SETS, symbols: o.allowedSymbols === undefined ? SETS.symbols : Array.from(new Set(o.allowedSymbols)).join("") };
  const chosen = (Object.keys(sets) as (keyof typeof sets)[]).filter((k) => o[k]).map((k) => (o.avoidAmbiguous ? sets[k].replace(AMBIGUOUS, "") : sets[k]));
  return chosen;
}

export function generatePassword(options: PasswordOptions): string {
  if (!validPasswordOptions(options)) throw new Error("Нужен набор хотя бы из двух разных символов");
  const length = options.length;
  const sets = pools(options);
  const all = sets.join("");
  // One character from every selected class, the rest from the union, then shuffle.
  const chars = sets.map(pick);
  while (chars.length < length) chars.push(pick(all));
  return shuffle(chars).join("");
}

// The EFF source includes four hyphenated words. With a hyphen separator,
// exclude only those words so that each result has exactly n readable parts.
const noHyphen = WORDS.filter(word => !word.includes("-"));
const dictionary = (separator: string) => separator === "-" ? noHyphen : WORDS;

export function validPassphraseOptions(options: PassphraseOptions): boolean {
  return !!options && Number.isInteger(options.words) && options.words >= 3 && options.words <= 12 &&
    ["-", "_", ".", " "].includes(options.separator) &&
    typeof options.capitalize === "boolean" && typeof options.includeNumber === "boolean";
}

export function generatePassphrase(options: PassphraseOptions): string {
  if (!validPassphraseOptions(options)) throw new Error("Проверьте параметры парольной фразы");
  const count = options.words;
  const choices = dictionary(options.separator);
  const words = Array.from({ length: count }, () => {
    const w = choices[randomIndex(choices.length)]!;
    return options.capitalize ? w[0]!.toUpperCase() + w.slice(1) : w;
  });
  if (options.includeNumber) {
    const i = randomIndex(words.length);
    words[i] = `${words[i]}${randomIndex(10)}`;
  }
  return words.join(options.separator);
}

export function passwordEntropy(options: PasswordOptions): number {
  if (!validPasswordOptions(options)) return 0;
  const n = options.length;
  const sets = pools(options), k = sets.length;
  // For disjoint classes the mandatory picks have n*(n-1)*... shuffled
  // positions. A particular output with per-class counts c_i can match
  // product(c_i) of these assignments. The peak is at balanced counts.
  let assignments = 1, peakMatches = 1, choices = 1;
  for (const [i, set] of sets.entries()) {
    assignments *= n - i;
    peakMatches *= Math.floor((n + i) / k);
    choices *= set.length;
  }
  return Math.floor((n - k) * Math.log2(sets.join("").length) + Math.log2(choices * assignments / peakMatches));
}

export function passphraseEntropy(options: PassphraseOptions): number {
  if (!validPassphraseOptions(options)) return 0;
  const count = options.words;
  return Math.floor(count * Math.log2(dictionary(options.separator).length) + (options.includeNumber ? Math.log2(10 * count) : 0));
}
