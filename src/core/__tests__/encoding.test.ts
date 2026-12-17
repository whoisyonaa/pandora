import { describe, expect, it, vi } from "vitest";
import { previewCsv } from "../csv";
import { compareArchive } from "../features";
import { readImportFile } from "../readImportFile";
import { blankEntry, emptyDoc } from "../vault";

function decode(data: number[]) {
  const bytes = new Uint8Array(data);
  return readImportFile({ size: bytes.length, arrayBuffer: async () => bytes.buffer });
}

describe("Import without silent changes or value disclosure", () => {
  it("preserves Unicode and spaces, rejects malformed bytes and oversize files before parsing", async () => {
    expect(await decode([0xef, 0xbb, 0xbf, 0x20, 0xd0, 0x81, 0x20])).toBe(" Ё ");
    expect(await decode([0xfe, 0xff, 0x04, 0x01])).toBe("Ё");
    expect(await decode([0xff, 0xfe, 0x01, 0x04])).toBe("Ё");
    await expect(decode([0xc3,0x28])).rejects.toThrow("UTF-8");
    const arrayBuffer = vi.fn();
    await expect(readImportFile({ size: 64 * 1024 * 1024 + 1, arrayBuffer })).rejects.toThrow("64 МиБ");
    expect(arrayBuffer).not.toHaveBeenCalled();
  });

  it("does not expose an unknown CSV heading or skip the first data row in explicit headerless mode", () => {
    const csv = "Example,user,  synthetic value  \r\nAnother,login,synthetic value 2";
    expect(previewCsv(emptyDoc(), csv, "pc").headers).toEqual(["", "", ""]);
    const preview = previewCsv(emptyDoc(), csv, "pc", {title:0, username:1, password:2}, false);
    expect(preview.rows).toHaveLength(2);
    expect(preview.rows[0]?.entry?.password).toBe("  synthetic value  ");
    expect(preview.rows[0]?.line).toBe(1);
  });

  it("reports field names in archive comparisons, not old or new sensitive values", () => {
    const entry = { ...blankEntry("pc"), title: "Example", password: "original-value", notes: "private note" };
    const doc = { ...emptyDoc(), entries: [entry] };
    const changed = {...doc, entries: [{...entry, password: "replacement-value", notes: "different private note"}]};
    const comparison = compareArchive(doc, changed);
    expect(comparison[0]?.changes).toEqual(["пароль", "заметка"]);
    expect(JSON.stringify(comparison)).not.toMatch(/original-value|replacement-value|private note/);
  });
});
