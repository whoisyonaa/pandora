import { describe, expect, it } from "vitest";
import { exportCsv, importCsv, parseCsv } from "../csv";
import { generatePassphrase, generatePassword, randomIndex } from "../generator";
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
  it("is roughly uniform", () => {
    const counts = new Array(6).fill(0);
    for (let i = 0; i < 60_000; i += 1) counts[randomIndex(6)] += 1;
    counts.forEach((c) => expect(Math.abs(c - 10_000)).toBeLessThan(600));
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
    const csv = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\nWork/Dev,1,login,Git,,,0,https://git.io,me,=cmd|' /C calc'!A0,\n";
    const r = importCsv(emptyDoc(), csv, "d");
    expect(r.source).toBe("Bitwarden");
    expect(r.folders).toBe(2);
    expect(r.doc.entries[0]!.favorite).toBe(true);
    const out = exportCsv(r.doc, () => "");
    expect(out).toContain("'=cmd");
  });
});
