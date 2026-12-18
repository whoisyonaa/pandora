import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { encryptVault } from "../../core/__tests__/legacyReference";
import { boot, migrateLegacy, useStore } from "../../app/store";
import { setPlatform } from "../../platform";
import { memoryPlatform } from "../../test/memoryPlatform";
import { App } from "../App";

const legacy = async (sync: object = {}) =>
  JSON.stringify(
    await encryptVault(
      {
        version: 1,
        folders: [],
        entries: [{ id: "a", title: "GitHub", url: "github.com", username: "yona", password: "pw", folderId: null, tags: [], notes: "", createdAt: "2026-06-01T10:00:00.000Z", updatedAt: "2026-06-01T10:00:00.000Z", usedCount: 0 }],
        settings: { lockAfterMinutes: 5, sync },
      } as never,
      "пароль-от-0.x",
    ),
  );

describe("App", () => {
  it("offers the upgrade on first start and then shows the vault", async () => {
    const { p } = memoryPlatform({ legacy: await legacy() });
    setPlatform(p);
    await boot();
    const view = render(<App />);
    expect(useStore.getState().phase).toBe("welcome");
    expect(view.container.querySelector("input[type=password]")).not.toBeNull();
    expect(document.body.textContent).toMatch(/старой версии|прошлой версии|0\.x/i);

    await act(async () => {
      await migrateLegacy("пароль-от-0.x");
    });
    expect(await screen.findAllByText("GitHub")).not.toHaveLength(0);
    expect(document.body.textContent).toContain("yona");
    view.unmount();
  });
  it("offers WebDAV file names after migration without reconnecting or showing credentials", async () => {
    const { p } = memoryPlatform({ legacy: await legacy({ webdav: {
      url: "https://drive.example:9443/private/folder", filePath: "work/Private.pandora",
      username: "private-account", password: "fixture-secret",
    } }) });
    const http = vi.spyOn(p, "http");
    setPlatform(p);
    await boot();
    const view = render(<App />);
    await act(async () => { await migrateLegacy("пароль-от-0.x"); });
    const skip = screen.queryByRole("button", { name: "Не сейчас" });
    if (skip) fireEvent.click(skip);
    fireEvent.click(await screen.findByRole("button", { name: "Настройки" }));
    expect(await screen.findByText("https://drive.example:9443")).toBeTruthy();
    expect(screen.getByText("Private.pandora")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/private-account|fixture-secret|private\/folder/);
    fireEvent.click(screen.getByRole("button", { name: "Подставить имена файлов" }));
    expect((screen.getByLabelText("Имя файла старой версии") as HTMLInputElement).value).toBe("Private.pandora");
    expect((screen.getByLabelText("Имя файла в облаке") as HTMLInputElement).value).toBe("Private.v2.pdv");
    for (const label of ["Адрес WebDAV", "Логин", "Пароль приложения"])
      expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe("");
    expect(useStore.getState().session?.local.webdav).toBeNull();
    expect(http).not.toHaveBeenCalled();
    view.unmount();
  });
});
