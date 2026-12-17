import { describe, expect, it, vi } from "vitest";
import { exportCsv, importCsv, parseCsv } from "../csv";
import { DEFAULT_PASSWORD, generatePassphrase, generatePassword, passphraseEntropy, passwordEntropy, randomIndex, validPasswordOptions } from "../generator";
import { WORDS } from "../wordlist";
import { estimateStrength } from "../strength";
import { emptyDoc } from "../vault";

describe("generator", () => {
  it("includes every selected class and respects length", () => {
    for (let i = 0; i < 200; i += 1) {
      const pw = generatePassword({ length: 12, lower: true, upper: true, digits: true, symbols: true, avoidAmbiguous: true });
      expect(pw).toHaveLength(12);
      expect(pw).toMatch(/[a-z]/);
      expect(pw).toMatch(/[A-Z]/);
      expect(pw).toMatch(/[0-9]/);
      expect(pw).toMatch(/[^A-Za-z0-9]/);
      expect(pw).not.toMatch(/[Il1O0o]/);
    }
  });
  it("does not issue a deterministic value from one distinct symbol, including after look-alike filtering", () => {
    const single = { ...DEFAULT_PASSWORD, lower:false, upper:false, digits:false };
    for (const allowedSymbols of ["!", "!!!!!!", "|!|"]) {
      const rule = { ...single, allowedSymbols };
      expect(validPasswordOptions(rule)).toBe(false);
      expect(passwordEntropy(rule)).toBe(0);
      expect(() => generatePassword(rule)).toThrow(/набор/);
    }
    expect(validPasswordOptions({ ...single, allowedSymbols:"!?" })).toBe(true);
    expect(validPasswordOptions({ ...single, digits:true, allowedSymbols:"!" })).toBe(true);
  });

  it("accounts for the guaranteed class picks and the shuffle instead of assuming all positions are independent", () => {
    const rule = { ...DEFAULT_PASSWORD, length:8, upper:false, lower:false, avoidAmbiguous:false, allowedSymbols:"!!!" };
    // Most probable output: four digits and four '!'. There are 4*4 ways
    // for the two distinct mandatory slots to line up out of 8*7 choices.
    const peak = 16 / (8 * 7) / 10 / 11 ** 6;
    expect(passwordEntropy(rule)).toBe(Math.floor(-Math.log2(peak)));
    expect(passwordEntropy({ ...rule, symbols:false })).toBe(Math.floor(8 * Math.log2(10)));
    expect(passwordEntropy({ ...rule, length:128, digits:false, allowedSymbols:"!?" })).toBe(128);
  });

  it("uses an unambiguous word list for a hyphen separator, even at the original hyphenated word index", () => {
    const first = WORDS.findIndex(word => word.includes("-"));
    expect(first).toBeGreaterThan(0);
    const fixed = vi.spyOn(crypto, "getRandomValues").mockImplementation(array => {
      if (array instanceof Uint32Array) array[0] = first;
      return array;
    });
    const phrase = { words:5, separator:"-", capitalize:false, includeNumber:false };
    try {
      const words = generatePassphrase(phrase).split("-");
      expect(words).toHaveLength(5);
      expect(words.every(w => WORDS.includes(w))).toBe(true);
      expect(generatePassphrase({ ...phrase, separator:"_" }).split("_")[0]).toBe(WORDS[first]);
      expect(passphraseEntropy(phrase)).toBe(Math.floor(5 * Math.log2(WORDS.filter(w => !w.includes("-")).length)));
    } finally { fixed.mockRestore(); }
  });

  it("draws over the exact accepted interval and rejects the biased tail", () => {
    // Exercise every excluded value for several divisors, without a flaky
    // statistical assertion or weakening the production randomness source.
    const source: number[] = [];
    const fake = vi.spyOn(crypto, "getRandomValues").mockImplementation(array => {
      if (!(array instanceof Uint32Array) || !source.length) throw new Error("unexpected draw");
      array[0] = source.shift()!;
      return array;
    });
    try {
      for (const n of [1, 2, 6, 10, 26, 128, 255, 256, 2**32]) {
        const cutoff = Math.floor(2**32 / n) * n;
        for (let i = cutoff; i < 2**32; i++) source.push(i);
        source.push(cutoff - 1, 0);
        expect(randomIndex(n)).toBe(n - 1);
        expect(randomIndex(n)).toBe(0);
        expect(source).toHaveLength(0);
      }
      for (const n of [-1, 0, 1.1, NaN, Infinity, 2**32 + 1]) expect(() => randomIndex(n)).toThrow(RangeError);
    } finally { fake.mockRestore(); }
  });

  it("does not produce or rate an unparseable phrase from an invalid saved option", () => {
    const base = { words:6, separator:"-", capitalize:false, includeNumber:true };
    for (const patch of [{words:NaN}, {words:2}, {words:3.4}, {words:13}, {separator:""}, {separator:"a"}, {separator:".."}]) {
      expect(passphraseEntropy({ ...base, ...patch })).toBe(0);
      expect(() => generatePassphrase({ ...base, ...patch })).toThrow(/параметр/i);
    }
    for (const separator of ["-", "_", ".", " "]) {
      const phrase = generatePassphrase({ ...base, separator });
      expect(phrase.split(separator)).toHaveLength(6);
      expect(phrase.match(/\d/g)).toHaveLength(1);
    }
  });
  it("builds passphrases from the EFF list", () => {
    expect(generatePassphrase({ words: 5, separator: "-", capitalize: false, includeNumber: false }).split("-")).toHaveLength(5);
  });
});

describe("strength", () => {
  it("rates common and long passwords sensibly", () => {
    expect(estimateStrength("qwerty123").score).toBe(0);
    expect(estimateStrength("password").score).toBe(0);
    expect(estimateStrength("Tq8#vL2!pZ9@mW4$").score).toBeGreaterThanOrEqual(3);
  });
});

describe("csv", () => {
  it("parses quoted multi-line fields and imports Chrome exports", () => {
    const csv = 'name,url,username,password,note\r\n"Mail","https://mail.ru","a@b.c","p,ss""1","line1\nline2"\r\nDup,https://mail.ru,a@b.c,"p,ss""1",\r\n';
    expect(parseCsv(csv)[1]![3]).toBe('p,ss"1');
    const r = importCsv(emptyDoc(), csv, "d");
    expect(r.source).toBe("Google / Chrome");
    expect(r.added).toBe(1);
    expect(r.skipped).toBe(1);
    expect(r.doc.entries[0]!.notes).toBe("line1\nline2");
  });
  it("imports Bitwarden folders and neutralises formulas on export", () => {
    const csv = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\nWork/Dev,1,login,Git,,,0,https://git.io,me,=1+2,\n";
    const r = importCsv(emptyDoc(), csv, "d");
    expect(r.source).toBe("Bitwarden");
    expect(r.folders).toBe(2);
    expect(r.doc.entries[0]!.favorite).toBe(true);
    const out = exportCsv(r.doc, () => "");
    expect(out).toContain("'=1+2");
  });
});
