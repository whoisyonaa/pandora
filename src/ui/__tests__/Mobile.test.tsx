import { sealEnvelope } from "../../core/crypto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendCodes, markCodeUsed } from "../../core/features";
import { blankEntry, createFolder, deleteFolder, purgeEntries } from "../../core/vault";
import { boot, commitDoc, createVault, flushSaves, lock, startEdit, syncNow, unlockWithPassword, updateLocal, useStore } from "../../app/store";
import { setPlatform } from "../../platform";
import { memoryPlatform } from "../../test/memoryPlatform";
import { App } from "../App";
import { closeDialog } from "../dialogs";

const master = "Test-vault Only • 5535";
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const state = useStore.getState;
let mobile = true;
const widthListeners = new Set<() => void>();
function resize(width: number) {
  act(() => {
    mobile = width < 760;
    for (const listener of [...widthListeners]) listener();
  });
}

function touch(node: Element, type: "down" | "move" | "up" | "cancel", x: number, y: number) {
  const e = new MouseEvent("pointer" + type, { bubbles: true, clientX: x, clientY: y });
  Object.defineProperties(e, { pointerId: { value: 7 }, pointerType: { value: "touch" } });
  fireEvent(node, e);
}

async function setup(kind: "android" | "electron" = "android", pin = false) {
  mobile = kind === "android";
  const fixture = memoryPlatform();
  const { p } = fixture;
  p.kind = kind;
  document.documentElement.dataset.platform = kind;
  const fetchIcon = vi.fn().mockResolvedValue("data:image/png;base64,AQID");
  p.fetchIcon = fetchIcon;
  let back = () => false;
  p.onBack = (fn) => { back = fn; return () => { back = () => false; }; };
  setPlatform(p);
  await boot();
  await createVault(master);
  if (!pin) useStore.setState({ offerQuickUnlock: false });
  render(<App />);
  return { ...fixture, fetchIcon, back: async () => {
    let consumed = false;
    await act(async () => { consumed = back(); });
    return consumed;
  } };
}

beforeEach(() => {
  mobile = true;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: (mobile && query.includes("max-width")) || query.includes("reduced-motion"),
    media: query,
    addEventListener: (_: string, fn: () => void) => { if (query.includes("max-width")) widthListeners.add(fn); },
    removeEventListener: (_: string, fn: () => void) => { widthListeners.delete(fn); },
  }));
});

afterEach(async () => {
  cleanup();
  closeDialog(true);
  if (state().session) await lock();
  widthListeners.clear();
  delete document.documentElement.dataset.platform;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function requestClose(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  act(() => { window.dispatchEvent(event); });
  return event.defaultPrevented;
}


describe("Android window changes", () => {
  it("keeps the same open settings form during a portrait / tablet / split-screen transition", async () => {
    const { back } = await setup();
    click("Настройки");
    click("Сменить");
    const field = screen.getByLabelText("Новый пароль");
    type("Новый пароль", "A draft, not a secret");
    for (const width of [962, 760, 612, 340, 832]) {
      resize(width);
      expect(document.querySelector(".mob")).toBeInTheDocument();
      expect(screen.getByLabelText("Новый пароль")).toBe(field);
      expect(field).toHaveValue("A draft, not a secret");
    }
    expect(await back()).toBe(true);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(state().tab).toBe("settings");
    expect(await back()).toBe(true);
    expect(state().tab).toBe("vault");
    expect(await back()).toBe(false);
  });

  it("preserves a dirty tag across a wider screen and confirms native back once", async () => {
    const { back } = await setup();
    click("Новая запись");
    const field = screen.getByLabelText("Метки через запятую");
    type("Метки через запятую", "магазин, ");
    resize(812);
    expect(screen.getByLabelText("Метки через запятую")).toBe(field);
    expect(field).toHaveValue("магазин, ");
    expect(await back()).toBe(true);
    expect(screen.getByRole("dialog", { name: "Не сохранять изменения?" })).toBeInTheDocument();
    expect(await back()).toBe(true);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(state().editing?.tags).toEqual(["магазин"]);
    expect(field).toHaveValue("магазин, ");
  });

  it("closes pre-login archive review first and only then allows Android to minimise", async () => {
    const { back } = await setup();
    click("Заблокировать");
    await waitFor(() => expect(state().phase).toBe("locked"));
    click("Проверить копию .pdv");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(await back()).toBe(true);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(await back()).toBe(false);
    expect(state().phase).toBe("locked");
  });

  it("does not turn a wide Electron window into Android", async () => {
    await setup("electron");
    resize(840);
    expect(document.querySelector(".mob")).not.toBeInTheDocument();
    expect(document.querySelector(".desk")).toBeInTheDocument();
  });
});

describe("Authenticated settings", () => {
  function prepare() {
    click("Настройки");
    click("Сменить");
    const dialog = within(screen.getByRole("dialog", {name:"Сменить мастер-пароль"}));
    type("Текущий пароль", master);
    type("Новый пароль", "New favourite colour • 6715");
    type("Новый пароль ещё раз", "New favourite colour • 6715");
    let resume!: FrameRequestCallback;
    vi.spyOn(window, "requestAnimationFrame").mockImplementationOnce(f => { resume = f; return 17; });
    fireEvent.click(dialog.getByRole("button", { name:"Сменить" }));
    return { dialog, resume: () => resume(0) };
  }

  it.each(["android", "electron"] as const)("keeps the confirmed password form stable until native completion (%s)", async kind => {
    await setup(kind);
    const { dialog } = prepare();
    expect(dialog.getByLabelText("Текущий пароль")).toBeDisabled();
    expect(dialog.getByLabelText("Новый пароль")).toBeDisabled();
    expect(dialog.getByLabelText("Новый пароль ещё раз")).toBeDisabled();
    expect(dialog.getByRole("button", { name:"Отмена" })).toBeDisabled();
    expect(dialog.getByRole("button", { name:"Закрыть" })).toBeDisabled();
    fireEvent.keyDown(document, { key:"Escape" });
    expect(screen.getByRole("dialog", {name:"Сменить мастер-пароль"})).toBeInTheDocument();
  });

  it.each(["android", "electron"] as const)("does not rotate a fresh session from a suspended confirmation (%s)", async kind => {
    const { state: disk } = await setup(kind);
    const { resume } = prepare();
    await act(async () => { await lock(); await unlockWithPassword(master); });
    const wrap = state().session!.wrap, count = disk.writes.length;
    const started = vi.fn();
    class Probe {
      onmessage?: (event:{data:string}) => void;
      constructor() { started(); queueMicrotask(() => this.onmessage?.({data:"ready"})); }
      postMessage() { throw new Error("fixture only"); }
      terminate() {}
    }
    vi.stubGlobal("Worker", Probe);
    await act(async () => { resume(); await new Promise(resolve => setTimeout(resolve, 90)); });
    expect(started).not.toHaveBeenCalled();
    expect(state().session!.wrap).toBe(wrap);
    expect(disk.writes).toHaveLength(count);
  });
});

describe("Saved changes awaiting a server", () => {
  it.each(["android", "electron"] as const)("shows local edits, retry time and one automatic confirmation after reconnect (%s)", async kind => {
    const { p } = await setup(kind);
    let offline = true;
    const calls:string[] = [];
    p.http = async req => {
      calls.push(req.method);
      if (offline) throw new Error("Offline fixture");
      return { status:req.method === "GET" ? 404 : 201, headers:{ etag:'"one"' }, body:"" };
    };
    await act(async () => {
      updateLocal(s => ({ ...s, webdav:{ provider:"webdav", url:"https://sync.example.test", username:"qa",
        password:"synthetic", remotePath:"qa.pdv", lastSyncAt:null, lastEtag:null, legacyMerged:true, legacyRemotePath:null } }));
      await flushSaves();
      await commitDoc(doc => createFolder(doc, "Pending", null, "qa").doc);
    });
    if (kind === "android") expect(button("Синхронизировать")).toHaveAccessibleDescription("Есть локальные изменения");
    else expect(document.querySelector(".sync-pill")).toHaveTextContent("Есть изменения");
    click("Настройки");
    await screen.findByText("Изменения ещё не отправлены.");
    await act(async () => { await syncNow({silent:true}); });
    expect(await screen.findByText("Нужно внимание")).toBeInTheDocument();
    expect(document.querySelector(".sync-check.is-pending")).toHaveTextContent(/Повтор в/);
    expect(document.querySelector(".sync-check.is-pending")).toHaveTextContent(/при восстановлении связи/);
    offline = false;
    act(() => { window.dispatchEvent(new Event("online")); });
    await waitFor(() => expect(state().sync.status).toBe("ok"));
    expect(calls).toEqual(["GET","GET","PUT"]);
    expect(document.querySelector(".sync-check.is-pending")).toBeNull();
    expect(state().session?.local.webdav?.pendingChanges).toBeUndefined();
  });
});

describe("Desktop window close", () => {
  it("keeps a tag-only edit on X or Alt+F4, exits only after confirming that specific draft", async () => {
    const { p } = await setup("electron");
    const exit = vi.spyOn(p, "exitApp");
    expect(requestClose()).toBe(false);
    click("Добавить запись");
    type("Метки через запятую", "не закрывать");
    expect(requestClose()).toBe(true);
    expect(requestClose()).toBe(true);
    expect(await screen.findByRole("dialog", { name: "Не сохранять изменения?" })).toBeInTheDocument();
    click("Продолжить");
    await act(async () => { await Promise.resolve(); });
    expect(state().editing?.tags).toEqual(["не закрывать"]);
    expect(exit).not.toHaveBeenCalled();
    expect(requestClose()).toBe(true);
    click("Не сохранять");
    await waitFor(() => expect(exit).toHaveBeenCalledOnce());
    expect(requestClose()).toBe(false);
    expect(requestClose()).toBe(true);
    click("Продолжить");
  });

  it("awaits the exact write and readback before closing when an ordinary save is underway", async () => {
    const { p } = await setup("electron");
    const exit = vi.spyOn(p, "exitApp");
    let resume!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const write = p.vaultFile.write;
    const pending = vi.spyOn(p.vaultFile, "write").mockImplementationOnce(async (...args) => {
      await gate;
      await write(...args);
    });
    try {
      act(() => updateLocal(local => ({ ...local, security: { ...local.security, clipboardClearSeconds: 15 } })));
      await waitFor(() => expect(pending).toHaveBeenCalledOnce());
      expect(requestClose()).toBe(true);
      expect(requestClose()).toBe(true);
      expect(exit).not.toHaveBeenCalled();
    } finally {
      resume();
      await act(async () => { await flushSaves(); });
    }
    expect(exit).toHaveBeenCalledOnce();
    expect(requestClose()).toBe(false);
  });

  it("does not silently exit on disk failure and invalidates old close requests on edits", async () => {
    const { p } = await setup("electron");
    const exit = vi.spyOn(p, "exitApp");
    vi.spyOn(p.vaultFile, "write").mockRejectedValueOnce(new Error("not saved"));
    await act(async () => {
      updateLocal(local => ({ ...local, security: { ...local.security, clipboardClearSeconds: 90 } }));
      await expect(flushSaves()).rejects.toThrow("not saved");
    });
    expect(requestClose()).toBe(true);
    click("Остаться");
    await act(async () => { await Promise.resolve(); });
    expect(exit).not.toHaveBeenCalled();
    expect(requestClose()).toBe(true);
    await act(async () => {
      updateLocal(local => ({ ...local, security: { ...local.security, clipboardClearSeconds: 30 } }));
      await flushSaves();
    });
    click("Выйти без сохранения");
    await act(async () => { await Promise.resolve(); });
    expect(exit).not.toHaveBeenCalled();
    expect(requestClose()).toBe(false);
  });

  it("never treats a native Android WebView lifecycle event as a desktop exit", async () => {
    const { p } = await setup("android");
    const exit = vi.spyOn(p, "exitApp");
    click("Новая запись");
    type("Название", "проба");
    expect(requestClose()).toBe(false);
    expect(exit).not.toHaveBeenCalled();
    expect(state().editing?.title).toBe("проба");
  });
});

describe("Active mobile UI and desktop parity", () => {
  it.each(["4826", "482605173961"])("edits and submits a %s digit sequence without eager PIN attempts", async (pin) => {
    const { p } = await setup("android", true);
    const attempts = vi.spyOn(p.unlock, "unlockPin");
    const field = "PIN, от 4 до 12 цифр";
    type(field, pin);
    click("Стереть последнюю цифру: " + field);
    expect(screen.getByLabelText(field)).toHaveValue(pin.slice(0, -1));
    type(field, pin);
    type("Повторите PIN", pin);
    click("Включить");
    await waitFor(() => expect(state().offerQuickUnlock).toBe(false));
    click("Заблокировать");
    await screen.findByRole("button", { name: "Стереть" });
    const digit = (value: string) => fireEvent.click([...document.querySelectorAll(".pin-key")].find((b) => b.textContent === value)!);
    for (const [index, d] of [...pin].entries()) {
      digit(d);
      if (pin.length === 12 && index === 3) {
        resize(842);
        expect(screen.getByLabelText("Введено цифр: 4")).toBeInTheDocument();
      }
    }
    expect(attempts).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Введено цифр: " + pin.length)).toBeInTheDocument();
    click("Стереть");
    expect(screen.getByLabelText("Введено цифр: " + (pin.length - 1))).toBeInTheDocument();
    if (pin.length === 4) expect(button("Войти")).toBeDisabled();
    digit(pin.at(-1)!);
    click("Войти");
    await waitFor(() => expect(state().phase).toBe("unlocked"));
    expect(attempts).toHaveBeenCalledExactlyOnceWith(pin);
  });

  it("uses hardware back and label-only dirty guard, keeps entered data on cancel", async () => {
    const { back } = await setup();
    click("Новая запись");
    type("Метки через запятую", "работа, счета");
    await back();
    expect(screen.getByRole("dialog", { name: "Не сохранять изменения?" })).toBeInTheDocument();
    click("Продолжить");
    expect(state().editing?.tags).toEqual(["работа", "счета"]);
    await back();
    click("Не сохранять");
    await waitFor(() => expect(state().mobileStack).toEqual([]));
    expect(state().session?.doc.entries).toHaveLength(0);
  });

  it("keeps secrets hidden, honors cancelled gestures and a real edge swipe; persists used recovery codes", async () => {
    const { fetchIcon } = await setup();
    click("Новая запись");
    type("Название", "Station");
    type("Сайт", "microsoft.com");
    type("Пароль", "  synthetic secret  ");
    click("Добавить коды");
    const modal = screen.getByRole("dialog", { name: "Добавить резервные коды" });
    const grip = modal.querySelector(".sheet-grab")!;
    touch(grip, "down", 100, 5);
    touch(grip, "move", 100, 410);
    touch(grip, "cancel", 100, 410);
    expect(modal.style.transform).toBe("");
    type("Коды", "test-code-01\ntest-code-02");
    click("Добавить в запись");
    expect(document.body.textContent).not.toContain("test-code-01");
    click("Готово");
    await waitFor(() => expect(state().mobileStack).toEqual(["entry"]));
    expect(state().session!.doc.entries[0]?.url).toBe("https://microsoft.com/");
    expect(fetchIcon).not.toHaveBeenCalled();
    click(/Резервные коды 2FA/);
    expect(document.body.textContent).not.toContain("test-code-01");
    click("Показать код 1");
    expect(screen.getByText("test-code-01")).toBeInTheDocument();
    click("Отметить код 1 использованным");
    expect(document.body.textContent).not.toContain("test-code-01");
    click("Отметить использованным");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(state().session!.doc.entries[0]?.backupCodes?.[0]?.usedAt).toBeTruthy();
    const layer = document.querySelector(".screen")!;
    touch(layer, "down", 6, 110);
    touch(layer, "move", 300, 115);
    touch(layer, "cancel", 305, 115);
    expect(state().mobileStack).toEqual(["entry"]);
    touch(layer, "down", 5, 110);
    touch(layer, "move", 4, 350);
    touch(layer, "up", 4, 355);
    expect(state().mobileStack).toEqual(["entry"]);
    touch(layer, "down", 7, 90);
    touch(layer, "move", 440, 95);
    touch(layer, "up", 440, 95);
    await waitFor(() => expect(state().mobileStack).toEqual([]));
    const row = document.querySelector(".entry-row")!;
    touch(row, "down", 120, 300);
    await screen.findByRole("dialog", { name: "Station" });
    touch(row, "up", 120, 300);
    const sheet = document.querySelector(".sheet-grab")!;
    touch(sheet, "down", 100, 60);
    touch(sheet, "move", 105, 500);
    touch(sheet, "up", 105, 505);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () => { await lock(); });
    expect(document.body.textContent).not.toContain("Station");
    await act(async () => { await unlockWithPassword(master); });
    expect(state().session!.doc.entries[0]!.backupCodes![0]?.usedAt).toBeTruthy();
  });

  it.each(["android", "electron"] as const)("confirms the current %s query, not the previous rendered rows", async (kind) => {
    await setup(kind);
    await act(async () => {
      await commitDoc((doc) => ({ ...doc, entries: ["Alpha", "Zulu"].map((title) => ({...blankEntry("pc"), title})) }));
    });
    const expected = state().session!.doc.entries[1]!.id;
    const input = screen.getByLabelText("Поиск по хранилищу");
    fireEvent.change(input, { target: { value: "zul" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(state().selectedId).toBe(expected);
    expect(state().editing).toBeNull();
    if (kind === "android") expect(state().mobileStack).toEqual(["entry"]);
  });

  it("does not open entries under modals or change selection while using a sort control", async () => {
    await setup("electron");
    await act(async () => {
      await commitDoc((doc) => ({ ...doc, entries: ["Alpha", "Zulu"].map((title) => ({ ...blankEntry("pc"), title })) }));
    });
    const initial = state().selectedId;
    fireEvent.keyDown(screen.getByLabelText("Сортировка"), { key: "ArrowDown" });
    expect(state().selectedId).toBe(initial);
    fireEvent.keyDown(window, { code: "KeyK", key: "л", ctrlKey: true });
    expect(screen.getByRole("dialog", { name: "Быстрый поиск" })).toBeInTheDocument();
    fireEvent.keyDown(window, { code: "KeyN", key: "т", ctrlKey: true });
    expect(state().editing).toBeNull();
    const palette = screen.getByLabelText("Найти запись или команду");
    fireEvent.change(palette, { target: { value: "nonexistent" } });
    fireEvent.keyDown(palette, { key: "ArrowDown" });
    fireEvent.keyDown(palette, { key: "Enter" });
    expect(state().selectedId).toBe(initial);
    fireEvent.keyDown(palette, { key: "Escape" });
    fireEvent.keyDown(window, { code: "KeyK", key: "л", ctrlKey: true });
    expect(screen.getByLabelText("Найти запись или команду")).toHaveValue("");
    fireEvent.keyDown(screen.getByLabelText("Найти запись или команду"), { key: "ArrowDown" });
    fireEvent.keyDown(screen.getByLabelText("Найти запись или команду"), { key: "Enter" });
    expect(state().selectedId).toBe(state().session!.doc.entries[1]!.id);
    expect(state().editing).toBeNull();
  });

  it.each(["android", "electron"] as const)("waits for a completed icon host on %s, not a pause during typing", async kind => {
    const { fetchIcon } = await setup(kind);
    await act(async () => {
      updateLocal(s => ({ ...s, security:{ ...s.security, autoIcons:true } }));
      await flushSaves();
      startEdit(blankEntry("fixture"), { mobile });
    });
    const url = screen.getByLabelText("Сайт");
    vi.useFakeTimers({ toFake:["setTimeout","clearTimeout"] });
    try {
      fireEvent.focus(url);
      type("Сайт", "microsoft.co");
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      expect(fetchIcon).not.toHaveBeenCalled();
      type("Сайт", "microsoft.com/account?example=1");
      fireEvent.blur(url, { relatedTarget:screen.getByLabelText("Логин") });
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      expect(fetchIcon).toHaveBeenCalledExactlyOnceWith("microsoft.com");
      expect(state().editing?.icon).toBe("data:image/png;base64,AQID");
    } finally { vi.useRealTimers(); }
  });

  it.each(["android","electron"] as const)("fetches once for an existing record without enabling automatic requests on %s", async kind => {
    const {fetchIcon} = await setup(kind);
    const item = {...blankEntry("qa"), title:"Synthetic", url:"microsoft.com/private"};
    await act(async () => { await commitDoc(doc => ({...doc,entries:[item]})); });
    act(() => startEdit(item));
    expect(fetchIcon).not.toHaveBeenCalled();
    click(/Получить значок/);
    await waitFor(() => expect(state().editing?.icon).toBe("data:image/png;base64,AQID"));
    expect(fetchIcon).toHaveBeenCalledExactlyOnceWith("microsoft.com");
    expect(state().session!.local.security.autoIcons).toBeFalsy();
  });

  it.each(["android", "electron"] as const)("never silently contacts an existing site on %s; allows retry after an unavailable icon", async kind => {
    const { fetchIcon } = await setup(kind);
    const item = { ...blankEntry("qa"), title:"Synthetic", url:"microsoft.com" };
    await act(async () => {
      updateLocal(s => ({ ...s, security:{ ...s.security, autoIcons:true } }));
      await commitDoc(doc => ({ ...doc, entries:[item] }));
    });
    vi.useFakeTimers({ toFake:["setTimeout","clearTimeout"] });
    try {
      act(() => startEdit(item));
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      expect(fetchIcon).not.toHaveBeenCalled();
      fetchIcon.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      click("Получить иконку");
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      expect(fetchIcon.mock.calls).toEqual([["microsoft.com"],["www.microsoft.com"]]);
      expect(state().editing?.icon).toBeNull();
      click("Повторить загрузку иконки");
      await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
      expect(fetchIcon).toHaveBeenCalledTimes(3);
      expect(state().editing?.icon).toBe("data:image/png;base64,AQID");
    } finally { vi.useRealTimers(); }
  });

  it.each(["android", "electron"] as const)("changing a note alone does not contact the saved host on %s", async kind => {
    const { fetchIcon } = await setup(kind);
    const item = { ...blankEntry("qa"), title:"Fiction", url:"https://microsoft.com/" };
    await act(async () => {
      updateLocal(s => ({ ...s, security:{ ...s.security, autoIcons:true } }));
      await commitDoc(doc => ({ ...doc, entries:[item] }));
      startEdit(item);
    });
    type("Заметка", "Only this note changes");
    click(mobile ? "Готово" : "Сохранить");
    await waitFor(() => expect(state().editing).toBeNull());
    expect(fetchIcon).not.toHaveBeenCalled();
  });

  it.each(["button", "submit", "shortcut"])("desktop %s: same bare URL and host-only private icon request", async (mode) => {
    const { fetchIcon } = await setup("electron");
    click("Добавить запись");
    type("Название", "Fixture");
    type("Сайт", "microsoft.com/account?demo=1");
    expect(fetchIcon).not.toHaveBeenCalled();
    click("Включить автоматические иконки");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Включить" }));
    await waitFor(() => expect(state().session!.local.security.autoIcons).toBe(true));
    if (mode === "button") click("Сохранить");
    if (mode === "shortcut") fireEvent.keyDown(window, { code: "KeyS", key: "ы", ctrlKey: true });
    if (mode === "submit") fireEvent.submit(document.querySelector(".editor")!);
    await waitFor(() => expect(state().editing).toBeNull());
    expect(fetchIcon).toHaveBeenCalledExactlyOnceWith("microsoft.com");
    expect(state().session!.doc.entries[0]).toMatchObject({ url: "https://microsoft.com/account?demo=1", icon: "data:image/png;base64,AQID" });
  });

  it.each(["android", "electron"] as const)("keeps an old non-web address intact on %s and validates a replacement at its field", async (kind) => {
    const { fetchIcon } = await setup(kind);
    const url = "  app shortcut (legacy)  ";
    const item = { ...blankEntry("old"), title: "Local fixture", url, username: "  old name  " };
    await act(async () => {
      await commitDoc((doc) => ({ ...doc, entries: [item] }));
      startEdit(item);
    });
    type("Заметка", "Updated note");
    click(mobile ? "Готово" : "Сохранить");
    await waitFor(() => expect(state().editing).toBeNull());
    const saved = state().session!.doc.entries[0]!;
    expect(saved).toMatchObject({ notes: "Updated note", url, username: item.username });
    expect(screen.queryByRole("button", { name: "Открыть сайт" })).toBeNull();
    act(() => startEdit(saved));
    type("Сайт", "bad label . test");
    click(mobile ? "Готово" : "Сохранить");
    expect(screen.getByLabelText("Сайт")).toHaveFocus();
    expect(screen.getByLabelText("Сайт")).toHaveAccessibleDescription(/Проверьте адрес/);
    expect(state().session!.doc.entries[0]!.url).toBe(url);
    type("Сайт", "example.org");
    expect(screen.queryByRole("alert")).toBeNull();
    click(mobile ? "Готово" : "Сохранить");
    await waitFor(() => expect(state().editing).toBeNull());
    expect(state().session!.doc.entries[0]!.url).toBe("https://example.org/");
    expect(fetchIcon).not.toHaveBeenCalled();
  });

  it("does not truncate a long password and points at the invalid field without echoing it", async () => {
    await setup();
    click("Новая запись");
    type("Название", "Fixture");
    const password = "private-text".repeat(910);
    type("Пароль", password);
    click("Готово");
    const field = screen.getByLabelText("Пароль");
    expect(field).toHaveFocus();
    expect(field).toHaveValue(password);
    expect(field).toHaveAccessibleDescription(/10000/);
    expect(screen.getByRole("alert")).not.toHaveTextContent("private-text");
    expect(state().session!.doc.entries).toHaveLength(0);
    type("Пароль", " short ");
    type("Метки через запятую", "x".repeat(101));
    click("Готово");
    expect(screen.getByLabelText("Метки через запятую")).toHaveFocus();
    expect(screen.getByLabelText("Метки через запятую")).toHaveAccessibleDescription(/100/);
    type("Метки через запятую", "ok");
    click("Готово");
    await waitFor(() => expect(state().editing).toBeNull());
    expect(state().session!.doc.entries[0]).toMatchObject({ password: " short ", tags: ["ok"] });
  });

  it.each(["edited", "removed"])("retains the local draft when another commit has %s the same row", async (action) => {
    await setup("electron");
    const item = { ...blankEntry("old"), title: "Before" };
    await act(async () => {
      await commitDoc((doc) => ({ ...doc, entries: [item] }));
      startEdit(item);
    });
    type("Название", "Draft");
    await act(async () => {
      await commitDoc((doc) => ({ ...doc, entries: action === "edited" ? [{ ...item, title: "Changed" }] : [] }));
    });
    click("Сохранить");
    expect(await screen.findByRole("alert")).toHaveTextContent(/изменилась|удалена/);
    expect(state().editing?.title).toBe("Draft");
    expect(state().session!.doc.entries.map((e) => e.title)).toEqual(action === "edited" ? ["Changed"] : []);
  });

  it.each(["new", "lock"])("never treats a legacy entry id %s as an editor-exempt command", async id => {
    await setup("electron");
    const item = { ...blankEntry("qa"), title: "Import QA", id };
    await act(async () => { await commitDoc(doc => ({...doc, entries:[item]})); });
    fireEvent.keyDown(window, { code:"KeyN", key:"n", ctrlKey:true });
    type("Метки через запятую", "счета");
    fireEvent.keyDown(window, { code:"KeyK", key:"k", ctrlKey:true });
    type("Найти запись или команду", "Import QA");
    fireEvent.keyDown(screen.getByLabelText("Найти запись или команду"), {key:"Enter"});
    expect(screen.getByRole("dialog", { name:"Не сохранять изменения?" })).toBeInTheDocument();
    click("Продолжить");
    expect(state().editing?.tags).toEqual(["счета"]);
    expect(state().selectedId).not.toBe(id);
  });

  it.each(["android", "electron"] as const)("allows a deliberate draft copy on %s without restoring a deleted id or spent codes", async kind => {
    await setup(kind);
    const codes = appendCodes(undefined, "test-voucher");
    const item = { ...blankEntry("old"), title:"Before", password:"previous-fake", backupCodes:codes };
    await act(async () => {
      await commitDoc(doc => ({...doc, entries:[item]}));
      startEdit(item);
    });
    type("Название","Отдельный черновик");
    type("Пароль","  new-fake  ");
    await act(async () => {
      await commitDoc(doc => purgeEntries(markCodeUsed(doc, item.id, codes[0]!.id, "remote"), [item.id]));
    });
    click(mobile ? "Готово" : "Сохранить");
    expect(await screen.findByRole("alert")).toHaveTextContent(/изменилась|удалена/);
    click("Сохранить черновик отдельно");
    const question = screen.getByRole("dialog", {name:"Создать отдельную запись?"});
    expect(question).not.toHaveTextContent(/new-fake|previous-fake|voucher/);
    fireEvent.click(within(question).getByRole("button", { name:"Отмена" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(state().session?.doc.entries).toHaveLength(0);
    expect(state().editing?.password).toBe("  new-fake  ");
    click("Сохранить черновик отдельно");
    click("Создать копию");
    await waitFor(() => expect(state().editing).toBeNull());
    const doc = state().session!.doc;
    expect(doc.entries).toHaveLength(1);
    expect(doc.tombstones).toContainEqual(expect.objectContaining({id:item.id,kind:"entry"}));
    const copy = doc.entries[0]!;
    expect(copy.id).not.toBe(item.id);
    expect(state().selectedId).toBe(copy.id);
    expect(copy).toMatchObject({title:"Отдельный черновик", password:"  new-fake  ", deletedAt:null});
    expect(copy.backupCodes?.[0]?.usedAt).toBeTruthy();
    expect(copy.passwordHistory[0]?.password).toBe("previous-fake");
    await act(async () => { await lock(); await unlockWithPassword(master); });
    expect(state().session!.doc.entries).toEqual(doc.entries);
  });

  it("preserves the other edit, local draft and code links if a revision arrives during copy confirmation", async () => {
    await setup("electron");
    const item = { ...blankEntry("old"), title:"Before", backupCodes: appendCodes(undefined, "qa-first") };
    await act(async () => { await commitDoc(doc => ({...doc, entries:[item]})); startEdit(item); });
    type("Название", "Draft");
    await act(async () => { await commitDoc(doc => ({...doc, entries:[{...item,title:"New source"}]})); });
    click("Сохранить");
    fireEvent.click(await screen.findByRole("button", {name: "Сохранить черновик отдельно"}));
    await act(async () => { await commitDoc(doc => markCodeUsed(doc, item.id, item.backupCodes[0]!.id, "phone")); });
    click("Создать копию");
    await waitFor(() => expect(state().editing).toBeNull());
    const entries = state().session!.doc.entries;
    expect(entries.map(e => e.title)).toEqual(["Draft","New source"]);
    expect(entries.every(e => e.backupCodes?.[0]?.usedAt)).toBe(true);
    expect(entries[1]?.id).toBe(item.id);
    expect(entries[0]?.id).not.toBe(item.id);
  });

  it("keeps a new account editable when its chosen folder disappears; it does not create an orphan", async () => {
    await setup();
    let id = "";
    await act(async () => {
      await commitDoc(doc => { const created = createFolder(doc, "Папка", null, "qa"); id = created.folder.id; return created.doc; });
      startEdit(blankEntry("qa", id), {mobile:true});
    });
    type("Название", "Офлайн");
    await act(async () => { await commitDoc(doc => deleteFolder(doc,id,"phone")); });
    click("Готово");
    expect(await screen.findByRole("alert")).toHaveTextContent("Папка удалена");
    expect(state().editing?.title).toBe("Офлайн");
    expect(state().session!.doc.entries).toHaveLength(0);
    click("Папка недоступна");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", {name:"Без папки"}));
    await waitFor(() => expect(state().editing?.folderId).toBeNull());
    click("Готово");
    await waitFor(() => expect(state().editing).toBeNull());
    expect(state().session!.doc.entries[0]).toMatchObject({title:"Офлайн", folderId:null});
  });

  it("retains the previous screenshot preference if native protection fails", async () => {
    const { p } = await setup("electron");
    const previous = state().session!.local.security.screenProtection;
    const service = vi.spyOn(p, "setScreenProtection").mockRejectedValueOnce(new Error("private native diagnostic"));
    click("Настройки");
    fireEvent.click(screen.getByRole("switch", { name: /Скрывать от снимков экрана/ }));
    await screen.findByText(/Не удалось изменить защиту экрана/);
    expect(service).toHaveBeenCalledWith(!previous);
    expect(state().session!.local.security.screenProtection).toBe(previous);
    expect(document.body.textContent).not.toContain("private native diagnostic");
  });

  it("limits the conflict sheet to one record, hides details on blur and keeps previous choices", async () => {
    await setup();
    const items = Array.from({ length: 2 }, (_, i) => {
      const local = { ...blankEntry("local"), title: "Fixture " + i, password: "secret " + i, username: "name " + i };
      const remote = { ...local, password: "other " + i, username: "different " + i };
      return { id: local.id, local, remote, fields: ["password", "username"] as ("password" | "username")[] };
    });
    act(() => useStore.setState({ conflicts: { etag: "qa", items, doc: state().session!.doc, requiresPassword: false } }));
    expect(document.querySelectorAll(".conflict-block")).toHaveLength(1);
    expect(button("Применить выбор")).toBeDisabled();
    const reveal = () => fireEvent.click(screen.getAllByRole("button", { name: "Показать значения" })[0]!);
    reveal();
    expect(screen.getByText("secret 0")).toBeInTheDocument();
    reveal();
    expect(document.body.textContent).not.toContain("secret 0");
    expect(screen.getByText("name 0")).toBeInTheDocument();
    fireEvent.blur(window);
    expect(document.body.textContent).not.toContain("name 0");
    fireEvent.click(screen.getAllByRole("radio")[0]!);
    fireEvent.click(screen.getAllByRole("radio")[3]!);
    click("Следующая запись");
    expect(screen.getByText("Fixture 1")).toBeInTheDocument();
    expect(button("Применить выбор")).toBeDisabled();
    fireEvent.click(screen.getByRole("switch", { name: /Сохранить обе версии/ }));
    expect(button("Применить выбор")).toBeEnabled();
    click("Предыдущая запись");
    expect(screen.getAllByRole("radio")[0]).toBeChecked();
    expect(screen.getAllByRole("radio")[3]).toBeChecked();
    expect(document.body.textContent).not.toContain("secret 0");
  });

  it.each(["in-flight", "different"] as const)("rejects a stale password confirmation during a sync challenge (%s)", async mode => {
    const { p } = await setup();
    const network = vi.fn(async () => ({ status: 503, body: "", headers: {} }));
    p.http = network;
    await act(async () => {
      updateLocal(local => ({ ...local, webdav: { url: "https://storage.example", username: "qa",
        password: "fixture-app-password", remotePath: "test.pdv", legacyRemotePath: null, legacyMerged: true,
        lastSyncAt: null, lastEtag: null } }));
      await flushSaves();
      useStore.setState({ sync: { status: "error", needsPassword: "foreign", message: "Требуется пароль" } });
    });
    click("Настройки");
    click("Ввести пароль");
    type("Мастер-пароль копии", "fixture-proof");
    act(() => {
      useStore.setState({ sync: mode === "in-flight"
        ? { status: "running", needsPassword: null, message: null }
        : { status: "error", needsPassword: "changed", message: "Новое подтверждение" } });
    });
    click("Подтвердить");
    await screen.findByText(mode === "in-flight" ? /Дождитесь завершения синхронизации/ : /Запрос изменился/);
    expect(network).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Мастер-пароль копии")).toHaveValue("");
  });

  it("explains an unconfirmed write before disconnection without displaying proofs or credentials", async () => {
    const { p } = await setup();
    const network = vi.fn();
    p.http = network;
    const proof = {source:"a".repeat(64), snapshot:"b".repeat(64)};
    await act(async () => {
      updateLocal(l => ({ ...l, webdav: { url:"https://storage.example", username:"qa",
        password:"private-device-token", remotePath:"test.pdv", legacyRemotePath:null, legacyMerged:true,
        lastSyncAt:null, lastEtag:null, pendingPublish:proof } }));
      await flushSaves();
    });
    click("Настройки");
    expect(screen.getByText(/Неизвестно, прошла ли последняя отправка/)).toBeInTheDocument();
    const provider = screen.getByText("WebDAV").closest(".settings-line")! as HTMLElement;
    fireEvent.click(within(provider).getByRole("button", {name:"Отключить"}));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/проверить результат прошлой отправки/);
    for (const hidden of [proof.source, proof.snapshot, "private-device-token"])
      expect(document.body.innerHTML).not.toContain(hidden);
    fireEvent.click(within(dialog).getByRole("button", {name:"Отмена"}));
    expect(state().session?.local.webdav?.pendingPublish).toEqual(proof);
    expect(network).not.toHaveBeenCalled();
  });

  it.each(["android","electron"] as const)("confirms replacing a server with local-only edits before any connection on %s", async kind => {
    const { p } = await setup(kind);
    const network = vi.fn(async (req: Parameters<typeof p.http>[0]) => ({
      status:req.method === "PUT" ? 201 : 404, headers:{etag:'"created"'}, body:"",
    }));
    p.http = network;
    await act(async () => {
      updateLocal(l => ({ ...l, webdav:{ provider:"webdav", url:"https://previous.example", username:"first",
        password:"fiction-before", remotePath:"one.pdv", legacyRemotePath:null, legacyMerged:true,
        lastSyncAt:null, lastEtag:null, pendingChanges:true } }));
      await flushSaves();
    });
    click("Настройки");
    click("Отключить");
    const disconnect = await screen.findByRole("dialog");
    expect(disconnect).toHaveTextContent("останутся на этом устройстве");
    fireEvent.click(within(disconnect).getByRole("button", {name:"Отмена"}));
    click("Изменить");
    type("Адрес WebDAV", "https://other.example");
    type("Пароль приложения", "fiction-after");
    click("Подключить и синхронизировать");
    const dialog = await screen.findByRole("dialog", { name:"Сменить подключение?" });
    expect(dialog).toHaveTextContent("локальные изменения");
    for (const text of ["previous.example","fiction-before","fiction-after","one.pdv"])
      expect(dialog.innerHTML).not.toContain(text);
    fireEvent.click(within(dialog).getByRole("button", {name:"Отмена"}));
    expect(network).not.toHaveBeenCalled();
    expect(state().session?.local.webdav?.url).toBe("https://previous.example");
    expect(screen.getByLabelText("Адрес WebDAV")).toHaveValue("https://other.example");
    await waitFor(() => expect(button("Подключить и синхронизировать")).toBeEnabled());
    click("Подключить и синхронизировать");
    const confirm = await screen.findByRole("dialog", { name:"Сменить подключение?" });
    fireEvent.click(within(confirm).getByRole("button", { name:"Сменить и синхронизировать" }));
    await waitFor(() => expect(state().sync.status).toBe("ok"));
    expect(network.mock.calls.map(([q]) => q.method)).toEqual(["GET","PUT"]);
    expect(network.mock.calls.every(([q]) => new URL(q.url).hostname === "other.example")).toBe(true);
    expect(state().session?.local.webdav?.pendingChanges).toBeUndefined();
  });

  it("guards a staged receipt if identity changes while deciding whether to replace the connection", async () => {
    const { p } = await setup();
    const network = vi.fn();
    p.http = network;
    const proof = { source:"a".repeat(64), snapshot:"b".repeat(64) };
    await act(async () => {
      updateLocal(l => ({ ...l, webdav:{ url:"https://store.example", username:"first",
        password:"fixture-one", remotePath:"one.pdv", legacyRemotePath:null, legacyMerged:true,
        lastSyncAt:null, lastEtag:null, pendingPublish:proof } }));
      await flushSaves();
    });
    click("Настройки"); click("Изменить");
    type("Логин", "second");
    expect(screen.getByLabelText("Пароль приложения")).toHaveValue("");
    type("Пароль приложения", "fixture-two");
    click("Подключить и синхронизировать");
    const confirm = await screen.findByRole("dialog", { name:"Сменить подключение?" });
    expect(confirm).toHaveTextContent(/прошлой отправки/);
    expect(confirm.innerHTML).not.toContain(proof.snapshot);
    await act(async () => {
      updateLocal(l => ({ ...l, webdav:{ ...l.webdav!, username:"third" } }));
      await flushSaves();
    });
    fireEvent.click(within(confirm).getByRole("button", { name:"Сменить и синхронизировать" }));
    await screen.findByText(/Состояние подключения изменилось/);
    expect(network).not.toHaveBeenCalled();
    expect(state().session?.local.webdav?.username).toBe("third");
    expect(state().session?.local.webdav?.pendingPublish).toEqual(proof);
  });

  it("lets the user check the server without writing settings, a snapshot or a token to the screen", async () => {
    const { p } = await setup();
    const methods: string[] = [];
    p.http = async (req) => {
      methods.push(req.method);
      return req.url.endsWith("/healthz")
        ? { status: 200, body: '{"status":"ok","protocol":1}', headers: { "x-pandora-protocol": "1" } }
        : { status: 404, body: "", headers: { "x-pandora-protocol": "1" } };
    };
    click("Настройки");
    fireEvent.click(screen.getByRole("button", { name: /другой сервер|other server/i }));
    fireEvent.click(screen.getByRole("radio", { name: "Локальный сервер" }));
    type("Адрес сервера", "host.test:9443");
    type("Код доступа устройства", "synthetic-device-token");
    click("Проверить связь");
    await screen.findByText(/Связь есть. Копии пока нет/);
    expect(methods).toEqual(["GET", "GET"]);
    expect(state().session!.local.webdav).toBeNull();
    expect(document.body.textContent).not.toContain("synthetic-device-token");
    type("Адрес сервера", "second.test:9443");
    expect(screen.getByLabelText("Код доступа устройства")).toHaveValue("");
    expect(document.body.textContent).not.toContain("Сервер доступен");
  });

  it.each(["android","electron"] as const)("pins a collection locally across relaunch without rewriting it or losing the active filter on %s", async kind => {
    const { state:disk } = await setup(kind);
    const rows = Array.from({ length:9 }, (_,i) => ({
      id:"local-pin-" + i, name:"Фильтр " + i, scope:"all" as const, folderId:null, tag:"", untagged:false, query:"",
      rev:1, deviceId:"pc", updatedAt:new Date(Date.UTC(2026,1,1,0,0,i)).toISOString(), deletedAt:null,
    }));
    await act(async () => {
      await commitDoc(doc => ({ ...doc, entries:[{ ...blankEntry("qa"), title:"Book" }], collections:rows }));
    });
    const original = state().session!.doc;
    const pinToggle = () => screen.getByRole("switch",{ name:/Закрепить на этом устройстве/ });
    click("Все подборки · 9");
    click("Фильтр 0");
    click(mobile ? "Подборки" : "Управлять подборками");
    fireEvent.click(pinToggle());
    click("Сохранить подборку");
    await waitFor(() => expect(document.querySelector(".sheet")).toBeNull());
    expect(state().session!.doc).toBe(original);
    expect(state().session!.local.collectionPins).toEqual(["local-pin-0"]);
    expect(disk.vault).not.toContain("local-pin-0");
    await act(async () => { await lock(); await unlockWithPassword(master); });
    const region = document.querySelector(mobile ? ".chips" : ".nav") as HTMLElement;
    const pinned = within(region).getByRole("button",{name:"Фильтр 0"});
    expect(pinned).toHaveAttribute("data-pinned","true");
    expect(pinned).toHaveAccessibleDescription("Закреплено на этом устройстве");
    if (mobile) expect(pinned.previousElementSibling).toHaveTextContent("Избранное");
    click("Все подборки · 9"); click("Фильтр 1");
    expect(button("Фильтр 1")).toHaveAttribute("aria-pressed","true");
    expect(pinned).toBeInTheDocument();
    click("Фильтр 0"); click(mobile ? "Подборки" : "Управлять подборками");
    expect(pinToggle()).toBeChecked();
    fireEvent.click(pinToggle());
    click("Сохранить подборку");
    await waitFor(() => expect(document.querySelector(".sheet")).toBeNull());
    expect(state().session!.local.collectionPins).toBeUndefined();
    expect(state().session!.doc.collections).toEqual(rows);
  });

  it("keeps a failed pin and new filter in the form until one verified save succeeds", async () => {
    const { p } = await setup();
    click("Подборки");
    type("Название подборки", "Для поездки");
    fireEvent.click(screen.getByRole("switch", { name:/Закрепить на этом устройстве/ }));
    vi.spyOn(p.vaultFile, "write").mockRejectedValueOnce(new Error("Не удалось сохранить подборку"));
    click("Сохранить подборку");
    await screen.findByText("Не удалось сохранить подборку");
    expect(state().session!.local.collectionPins).toBeUndefined();
    expect(state().session!.doc.collections?.length ?? 0).toBe(0);
    expect(screen.getByRole("switch", { name:/Закрепить на этом устройстве/ })).toBeChecked();
    click("Сохранить подборку");
    await waitFor(() => expect(document.querySelector(".sheet")).toBeNull());
    expect(button("Для поездки")).toHaveAttribute("data-pinned", "true");
    expect(state().session!.local.collectionPins).toEqual([state().session!.doc.collections![0]!.id]);
  });

  it.each(["android","electron"] as const)("paginates and searches 1,000 filters on %s with bounded shortcuts and an active selection", async kind => {
    await setup(kind);
    const rows = Array.from({length:1000}, (_,i) => ({
      id:"filter-" + i, name: i === 7 ? "Зелёный" : "Условие " + i,
      scope:"login" as const, folderId:null, tag:"", untagged:false, query:"Книга",
      rev:1, deviceId:"pc", updatedAt:new Date(Date.UTC(2026,1,1,0,0,i)).toISOString(), deletedAt:null,
    }));
    await act(async () => {
      await commitDoc(doc => ({...doc, entries:[{...blankEntry("qa"),title:"Книга"}], collections:rows}));
    });
    const root = document.querySelector(mobile ? ".chips" : ".nav") as HTMLElement;
    expect(root.querySelectorAll("button").length).toBeLessThan(25);
    expect(within(root).getByRole("button",{name:"Условие 999"})).toBeInTheDocument();
    click("Все подборки · 1000");
    const popup = screen.getByRole("dialog", {name:"Все подборки"});
    expect(within(popup).getAllByRole("button", {name:/^Условие /})).toHaveLength(40);
    click("Дальше по списку");
    expect(within(popup).getByText("2 / 25")).toBeInTheDocument();
    type("Найти подборку", " ЗеленыЙ ");
    click("Зелёный");
    expect(state().filter).toEqual({kind:"smart", id:"filter-7"});
    expect(within(root).getByRole("button",{name:"Зелёный"})).toHaveAttribute("aria-pressed","true");
    click(mobile ? "Подборки" : "Управлять подборками");
    expect(screen.getByLabelText("Название подборки")).toHaveValue("Зелёный");
    expect(document.querySelectorAll("option").length).toBeLessThan(20);
    click("Сменить подборку");
    type("Найти подборку", "Условие 234");
    fireEvent.click(within(screen.getByRole("dialog", {name:"Выбрать подборку"})).getByRole("button", {name:"Условие 234"}));
    expect(screen.getByLabelText("Название подборки")).toHaveValue("Условие 234");
    click("Закрыть");
  });

  it.each(["android","electron"] as const)("gives a clear way out of a removed filter without automatically showing unrelated entries on %s", async kind => {
    await setup(kind);
    const row = { ...blankEntry("qa"), title:"Unrelated QA" };
    await act(async () => {
      await commitDoc(doc => ({...doc, entries:[row]}));
      useStore.setState({filter:{kind:"smart",id:"gone"}});
    });
    expect(screen.getByText("Подборка удалена")).toBeInTheDocument();
    expect(screen.queryByText(row.title)).not.toBeInTheDocument();
    click("Показать все записи");
    expect(screen.getByText(row.title)).toBeInTheDocument();
    await act(async () => { useStore.setState({filter:{kind:"folder", folderId:"gone"}}); });
    expect(screen.getByText("Папка удалена")).toBeInTheDocument();
    expect(screen.queryByText(row.title)).not.toBeInTheDocument();
    click("Показать все записи");
    expect(screen.getByText(row.title)).toBeInTheDocument();
  });

  it.each(["android","electron"] as const)("opens the right one of two identically named folders on %s", async kind => {
    await setup(kind);
    const first = {...createFolder(state().session!.doc,"Проект",null,"qa").folder,id:"a"};
    const second = {...first,id:"b"};
    const entries = [{...blankEntry("qa","a"),title:"North"},{...blankEntry("qa","b"),title:"South"}];
    await act(async () => { await commitDoc(doc => ({...doc,folders:[second,first],entries})); });
    click(/^Проект · 2\/2/);
    expect(state().filter).toEqual({kind:"folder",folderId:"b"});
    expect(screen.getByText("South")).toBeInTheDocument();
    expect(screen.queryByText("North")).not.toBeInTheDocument();
    expect(state().session!.doc.folders.map(f => f.name)).toEqual(["Проект","Проект"]);
  });

  it("distinguishes repeated collection names and folder IDs shared with built-in mobile filters", async () => {
    await setup();
    const entry = { ...blankEntry("qa","all"), title:"Один" };
    const folder = { ...createFolder(state().session!.doc,"Вложенные",null,"qa").folder,id:"all" };
    const first = { id:"a", name:"Проект", tag:"", untagged:false, scope:"all" as const, folderId:null,
      query:"Один", rev:1, deviceId:"qa", updatedAt:"2026-04-15", deletedAt:null };
    await act(async () => { await commitDoc(doc => ({...doc, folders:[folder], entries:[entry], collections:[first,{...first,id:"b", query:"Второй"}]})); });
    click("Вложенные");
    expect(button("Все")).toHaveAttribute("aria-pressed","false");
    expect(button("Вложенные")).toHaveAttribute("aria-pressed","true");
    click("Проект · 2/2");
    expect(state().filter).toEqual({kind:"smart",id:"b"});
    expect(screen.getByText("Нет совпадений")).toBeInTheDocument();
    click("Изменить условия");
    expect(screen.getByLabelText("Поисковый запрос")).toHaveValue("Второй");
    click("Закрыть");
    click("Проект · 1/2");
    expect(screen.getByText("Один")).toBeInTheDocument();
  });

  it("desktop sidebar cannot discard an unsaved tag-only edit without confirmation", async () => {
    await setup("electron");
    click("Добавить запись");
    type("Метки через запятую", "счета");
    click("Генератор");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    click("Продолжить");
    expect(state().tab).toBe("vault");
    expect(state().editing?.tags).toEqual(["счета"]);
    click("Генератор");
    click("Не сохранять");
    await waitFor(() => expect(state().tab).toBe("generator"));
    expect(state().editing).toBeNull();
  });
});

it.each(["android","electron"] as const)("recovers the old Koofr connection from settings, receives before sending on %s", async kind => {
  const {p} = await setup(kind);
  const {key,wrap,doc} = state().session!;
  const cloud = createFolder(doc,"Cloud",null,"other").doc;
  const body = JSON.stringify(await sealEnvelope({kind:"sync",key,wrap,payload:{doc:cloud},deviceId:"other"}));
  const calls:string[] = [];
  p.http = async req => {
    calls.push(req.method);
    return {status:200,headers:{etag:'"one"'},body};
  };
  await act(async () => {
    updateLocal(s => ({...s,webdav:{provider:"webdav",url:"https://app.koofr.net/dav/Koofr",
      username:"qa",password:"synthetic",remotePath:"qa.pdv",lastSyncAt:null,lastEtag:null,
      legacyMerged:false,legacyRemotePath:"old.pandora"}}));
    await flushSaves();
    await commitDoc(d => createFolder(d,"Phone",null,"qa").doc);
    await syncNow();
  });
  click("Настройки");
  fireEvent.click(await screen.findByText("Как подключить Koofr"));
  expect(screen.getByText(/App passwords/)).toBeVisible();
  click("Использовать облачную копию");
  await waitFor(() => expect(state().sync.status).toBe("ok"));
  expect(state().session!.doc.folders.map(f=>f.name).sort()).toEqual(["Cloud","Phone"]);
  expect(calls).toEqual(["GET","GET"]);
  expect(state().session!.local.webdav?.legacyRemotePath).toBeNull();
  click("Получить из облака");
  await waitFor(() => expect(state().sync.status).toBe("ok"));
  expect(calls).toEqual(["GET","GET","GET"]);
  click("Отправить в облако");
  await waitFor(() => expect(state().sync.status).toBe("ok"));
  expect(calls).toEqual(["GET","GET","GET","GET","PUT"]);
});
