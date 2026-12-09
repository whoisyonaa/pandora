import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { encryptVault } from "../../core/__tests__/legacyReference";
import { boot, migrateLegacy, useStore } from "../../app/store";
import { setPlatform } from "../../platform";
import { memoryPlatform } from "../../test/memoryPlatform";
import { App } from "../App";

const legacy = async () =>
  JSON.stringify(
    await encryptVault(
      {
        version: 1,
        folders: [],
        entries: [{ id: "a", title: "GitHub", url: "github.com", username: "yona", password: "pw", folderId: null, tags: [], notes: "", createdAt: "2026-06-01T10:00:00.000Z", updatedAt: "2026-06-01T10:00:00.000Z", usedCount: 0 }],
        settings: { lockAfterMinutes: 5, sync: {} },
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
});
