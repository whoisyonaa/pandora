import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boot, createVault, lock, saveSyncConfig, testSyncConnection, updateLocal, useStore } from "../../app/store";
import { makeKoofrConfig } from "../../app/koofr";
import { setPlatform } from "../../platform";
import { memoryPlatform } from "../../test/memoryPlatform";
import { parseLocal } from "../../core/schema";
import { defaultLocal } from "../../core/vault";
import { Settings } from "../Settings";
import { UpdateCheck } from "../UpdateCheck";

afterEach(async () => {
  cleanup();
  if (useStore.getState().session) await lock();
});

describe("Pandora connection entry points", () => {
  it("drops obsolete pairing credentials while keeping the existing provider and security settings", () => {
    const webdav = makeKoofrConfig({ folder:"Pandora", email:"restore@example.invalid", appPassword:"test only" });
    const current = { ...defaultLocal(), webdav };
    const previous = { ...current, nearby:{ service:"Pandora-AAAAAAAAAAAAAAAA", pin:"a".repeat(64), token:"A".repeat(43) } };
    expect(parseLocal(previous)).toEqual(current);
  });

  it("keeps Settings and the Koofr repair flow usable for a restored obsolete destination", async () => {
    const { p } = memoryPlatform();
    p.kind = "electron";
    setPlatform(p);
    await boot();
    await createVault("Synthetic obsolete setup test · 9851");
    const parsed = makeKoofrConfig({ folder:"Old Pandora", email:"repair@example.invalid", appPassword:"test only" });
    updateLocal(local => ({ ...local, webdav:{ ...parsed, remotePath:"Former/vault.pdv" } }));
    render(<Settings />);
    fireEvent.click(screen.getByRole("button", { name:"Изменить" }));
    expect(await screen.findByLabelText(/^(Папка в Koofr|Koofr folder)$/)).toHaveValue("Pandora");
    expect(screen.getByLabelText(/^(Почта входа в Koofr|Koofr sign-in email)$/)).toHaveValue("repair@example.invalid");
    expect(screen.getByLabelText(/^(Пароль приложения|App password)$/)).toHaveValue("");
  });

  it("allows read-only review but does not persist an unverified Koofr target", async () => {
    const { p } = memoryPlatform();
    const http = vi.fn(async () => ({ status:404, headers:{}, body:"" }));
    p.http = http;
    setPlatform(p);
    await boot();
    await createVault("Synthetic provider proof test · 6325");
    const candidate = makeKoofrConfig({ folder:"Pandora", email:"qa@example.invalid", appPassword:"test only" });
    await expect(testSyncConnection(candidate)).resolves.toMatch(/Отправку ещё не проверяли/);
    expect(http).toHaveBeenCalled();
    http.mockClear();
    await expect(saveSyncConfig(candidate, null)).rejects.toMatchObject({ code:"unsafe-write" });
    expect(http).not.toHaveBeenCalled();
    expect(useStore.getState().session?.local.webdav).toBeNull();
  });

  it("shows the connected Koofr account and author", async () => {
    const { p } = memoryPlatform();
    p.kind = "electron";
    const http = vi.fn(async () => ({ status:503, headers:{}, body:"" }));
    p.http = http;
    setPlatform(p);
    await boot();
    await createVault("Synthetic simultaneous Settings check");
    const webdav = makeKoofrConfig({ folder:"Pandora", email:"dual@example.invalid", appPassword:"fixture only" });
    updateLocal(local => ({ ...local, webdav }));
    render(<Settings />);
    expect(screen.getByText("Koofr")).toBeInTheDocument();
    expect(screen.getByText("Yona · @whoisyona")).toBeInTheDocument();
    const cloud = screen.getByRole("button", { name:"Синхронизировать" });
    expect(cloud).toBeEnabled();
    expect(useStore.getState().session?.local.webdav).toEqual(webdav);
    expect(http).not.toHaveBeenCalled();
  });


  it("offers the official repository separately and never requests a release without a click", async () => {
    const { p } = memoryPlatform();
    p.kind = "electron";
    p.version = "1.1.0";
    const http = vi.fn(async () => ({ status:200, headers:{},
      body:JSON.stringify({ tag_name:"v1.1.1", draft:false, prerelease:false, html_url:"https://github.com/whoisyonaa/pandora/releases/tag/v1.1.1",
        assets:[{ name:"Pandora-Setup-1.1.0.exe", state:"uploaded", browser_download_url:"https://github.com/whoisyonaa/pandora/releases/download/v1.1.1/Pandora-Setup-1.1.0.exe" },
          { name:"Pandora-Android-1.1.1.apk", state:"uploaded", browser_download_url:"https://github.com/whoisyonaa/pandora/releases/download/v1.1.1/Pandora-Android-1.1.1.apk" }] }),
    }));
    const open = vi.fn();
    render(<UpdateCheck platform={{ ...p, http, openExternal:open }} locale="en" />);
    expect(http).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name:"Pandora on GitHub" }));
    expect(open).toHaveBeenCalledWith("https://github.com/whoisyonaa/pandora");
    expect(http).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name:"Check for updates" }));
    expect(await screen.findByText(/up to date for this platform/)).toBeTruthy();
    expect(http).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
  });
});
