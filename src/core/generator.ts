import { WORDS } from "./wordlist";

export type PasswordOptions = {
  length: number;
  lower: boolean;
  upper: boolean;
  digits: boolean;
  symbols: boolean;
  avoidAmbiguous: boolean;
};

export type PassphraseOptions = {
  words: number;
  separator: string;
  capitalize: boolean;
  includeNumber: boolean;
};

export type GeneratorMode = "password" | "passphrase";

export const DEFAULT_PASSWORD: PasswordOptions = { length: 20, lower: true, upper: true, digits: true, symbols: true, avoidAmbiguous: true };
export const DEFAULT_PASSPHRASE: PassphraseOptions = { words: 5, separator: "-", capitalize: true, includeNumber: true };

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

function pools(o: PasswordOptions): string[] {
  const chosen = (Object.keys(SETS) as (keyof typeof SETS)[]).filter((k) => o[k]).map((k) => (o.avoidAmbiguous ? SETS[k].replace(AMBIGUOUS, "") : SETS[k]));
  return chosen.length ? chosen : [SETS.lower, SETS.digits];
}

export function generatePassword(options: PasswordOptions): string {
  const length = Math.min(128, Math.max(8, Math.floor(options.length)));
  const sets = pools(options);
  const all = sets.join("");
  // One character from every selected class, the rest from the union, then shuffle.
  const chars = sets.map(pick);
  while (chars.length < length) chars.push(pick(all));
  return shuffle(chars).join("");
}

export function generatePassphrase(options: PassphraseOptions): string {
  const count = Math.min(12, Math.max(3, Math.floor(options.words)));
  const words = Array.from({ length: count }, () => {
    const w = WORDS[randomIndex(WORDS.length)]!;
    return options.capitalize ? w[0]!.toUpperCase() + w.slice(1) : w;
  });
  if (options.includeNumber) {
    const i = randomIndex(words.length);
    words[i] = `${words[i]}${randomIndex(10)}`;
  }
  return words.join(options.separator.slice(0, 3));
}

export function passwordEntropy(options: PasswordOptions): number {
  const length = Math.min(128, Math.max(8, Math.floor(options.length)));
  return Math.round(length * Math.log2(pools(options).join("").length));
}

export function passphraseEntropy(options: PassphraseOptions): number {
  const count = Math.min(12, Math.max(3, Math.floor(options.words)));
  return Math.round(count * Math.log2(WORDS.length) + (options.includeNumber ? Math.log2(10 * count) : 0));
}
