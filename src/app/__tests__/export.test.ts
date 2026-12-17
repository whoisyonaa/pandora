import { afterEach, describe, expect, it, vi } from "vitest";
import { parseEnvelope, unlockEnvelope } from "../../core/crypto";
import { setPlatform } from "../../platform";
import { writeToChosenFile } from "../../platform/export";
import { memoryPlatform } from "../../test/memoryPlatform";
import { boot, createVault, exportEncrypted, exportPlainCsv, lock, useStore } from "../store";

const master = "Synthetic offline save • 4704";
const name = "pandora-2026-12-05.csv";
afterEach(async () => {
  if (useStore.getState().session) await lock();
});

describe("Two-phase device export", () => {
  it("does not prepare a plaintext file when the user cancels the OS picker", async () => {
    const prepare = vi.fn(async () => "synthetic");
    const finishExport = vi.fn();
    const chosen = { chooseExport: async () => ({}), finishExport };
    expect(await writeToChosenFile(chosen, name, prepare)).toBe("cancelled");
    expect(prepare).not.toHaveBeenCalled();
    expect(finishExport).not.toHaveBeenCalled();
  });

  it("does not send content after a lock inside the picker", async () => {
    const { p } = memoryPlatform();
    const finishExport = vi.fn(async () => {});
    const target = { chooseExport: async () => { await lock(); return { ticket: "local" }; }, finishExport };
    p.saveExport = (name, _, prepare) => writeToChosenFile(target, name, prepare);
    setPlatform(p);
    await boot();
    await createVault(master);
    await expect(exportPlainCsv(master)).rejects.toThrow("заблокировано");
    expect(finishExport).toHaveBeenCalledExactlyOnceWith("local", null);
  });

  it("exports a verified encrypted document without device settings and requires a fresh password for CSV", async () => {
    const { p } = memoryPlatform();
    let output = "";
    const chooseExport = vi.fn(async () => ({ ticket: "local" }));
    p.saveExport = (name, _, prepare) => writeToChosenFile({ chooseExport, finishExport: async (_, text) => { output = text || ""; } }, name, prepare);
    setPlatform(p);
    await boot();
    await createVault(master);
    await expect(exportPlainCsv("incorrect synthetic password")).rejects.toThrow();
    expect(chooseExport).not.toHaveBeenCalled();
    await exportEncrypted();
    const opened = await unlockEnvelope(parseEnvelope(output), master);
    expect(opened.payload).toEqual({ doc: useStore.getState().session!.doc });
    opened.key.destroy();
    await exportPlainCsv(master);
    expect(output).toBe("name,url,username,password,note,folder,type,favorite\r\n");
  });
});
