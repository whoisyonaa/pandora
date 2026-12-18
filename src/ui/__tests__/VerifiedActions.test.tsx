// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boot, commitDoc, createVault, lock, useStore } from "../../app/store";
import { appendCodes } from "../../core/features";
import { blankEntry, createFolder, deleteFolder, folderPath, trashEntry } from "../../core/vault";
import { setPlatform } from "../../platform";
import { memoryPlatform } from "../../test/memoryPlatform";
import { ask, closeDialog, DialogHost } from "../dialogs";
import { App } from "../App";
import { Health } from "../Health";
import { TransferButton } from "../Transfer";
import { clearTrash, trash } from "../vault/actions";
import { EntryView } from "../vault/EntryView";
import { FolderPickerHost, pickFolder } from "../vault/FolderPicker";

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const current = () => useStore.getState().session!.doc;
async function setup() {
  const fixture = memoryPlatform();
  setPlatform(fixture.p);
  await boot();
  await createVault("Synthetic workflow • 3067");
  useStore.setState({ offerQuickUnlock: false });
  return fixture;
}

afterEach(async () => {
  cleanup();
  closeDialog(true);
  if (useStore.getState().session) await lock();
  vi.restoreAllMocks();
});

describe("authentication lifecycle", () => {
  it("clears both welcome fields at a system lock, even before the first file exists", async () => {
    const { p, state } = memoryPlatform();
    let system: (() => void) | undefined;
    p.onSystemLock = fn => { system = fn; return () => { system = undefined; }; };
    setPlatform(p);
    await boot();
    render(<App />);
    const fields = () => [screen.getByLabelText("Мастер-пароль"), screen.getByLabelText("Ещё раз")] as HTMLInputElement[];
    for (const field of fields()) fireEvent.change(field, { target: { value: "Temporary value 59" } });
    await act(async () => { system?.(); });
    expect(fields().map(field => field.value)).toEqual(["", ""]);
    expect(state.writes).toHaveLength(0);
  });

  it.each([15_000, -10_000])("forgets pre-login fields on a suspended return (%i), not a short picker", async elapsed => {
    const { p } = memoryPlatform();
    let active: ((visible: boolean) => void) | undefined;
    p.onAppState = fn => { active = fn; return () => { active = undefined; }; };
    setPlatform(p);
    await boot();
    render(<App />);
    const field = () => screen.getByLabelText("Мастер-пароль") as HTMLInputElement;
    fireEvent.change(field(), { target: { value: "Partial phrase" } });
    const now = vi.spyOn(Date, "now");
    const t = Date.now();
    now.mockReturnValue(t);
    await act(async () => { active?.(false); now.mockReturnValue(t + 4000); active?.(true); });
    expect(field().value).toBe("Partial phrase");
    await act(async () => { active?.(false); now.mockReturnValue(t + 4000 + elapsed); active?.(true); });
    expect(field().value).toBe("");
  });

  it("does not use an old submit callback resumed after a system lock", async () => {
    const { p, state } = memoryPlatform();
    let system: (() => void) | undefined;
    p.onSystemLock = fn => { system = fn; return () => { system = undefined; }; };
    setPlatform(p);
    await boot();
    render(<App />);
    for (const label of ["Мастер-пароль", "Ещё раз"])
      fireEvent.change(screen.getByLabelText(label), { target: { value: "Synthetic workflow • 3067" } });
    let resume!: FrameRequestCallback;
    vi.spyOn(window, "requestAnimationFrame").mockImplementationOnce(f => { resume = f; return 19; });
    click("Создать");
    await act(async () => { system?.(); });
    const invoked = vi.fn();
    class TraceLaunch {
      constructor() { invoked(); throw new Error("fixture"); }
    }
    vi.stubGlobal("Worker", TraceLaunch);
    try {
      await act(async () => { resume(0); await new Promise(resolve => setTimeout(resolve, 70)); });
      expect(invoked).not.toHaveBeenCalled();
      expect(state.writes).toHaveLength(0);
    } finally { vi.unstubAllGlobals(); }
  });

  it("drops the confirmed archive if focus is lost before its final storage check", async () => {
    const { p, state } = await setup();
    const archive = state.vault!;
    await lock();
    state.vault = null;
    p.vaultFile.backups = async () => [{ name: "check.pdv", at: new Date().toISOString() }];
    p.vaultFile.readBackup = async () => archive;
    await boot();
    render(<App />);
    click(/Проверить копию .pdv/);
    fireEvent.click(await screen.findByRole("button", { name: /check.pdv/ }));
    const password = { target: { value: "Synthetic workflow • 3067" } };
    fireEvent.change(await screen.findByLabelText("Мастер-пароль копии"), password);
    click("Проверить копию");
    fireEvent.click(await screen.findByRole("button", { name: "Восстановить хранилище" }, { timeout: 5000 }));
    fireEvent.change(await screen.findByLabelText("Мастер-пароль копии"), password);
    let ready!: () => void;
    const reached = new Promise<void>(resolve => { ready = resolve; });
    const oldRead = p.vaultFile.read;
    p.vaultFile.read = async () => {
      p.vaultFile.read = oldRead;
      fireEvent.blur(window);
      ready();
      return oldRead();
    };
    const first = state.writes.length;
    click("Восстановить");
    await act(async () => { await reached; await new Promise(resolve => setTimeout(resolve, 100)); });
    expect(state.writes).toHaveLength(first);
    expect(useStore.getState()).toMatchObject({ phase:"recover", session:null });
    expect(screen.queryByLabelText("Мастер-пароль копии")).toBeNull();
  });
});

describe("Verified user actions", () => {
  it("clears submitted proof, conceals it again and refocuses after a rejected confirmation", async () => {
    render(<DialogHost />);
    let finish!: (problem: Error) => void;
    const work = new Promise<void>((_, reject) => { finish = reject; });
    const run = vi.fn(() => work);
    act(() => { void ask({ title: "Подтвердите", confirm: "Проверить", input: { label: "Ключ", secret: true }, run }); });
    const field = () => screen.getByLabelText("Ключ");
    fireEvent.change(field(), { target: { value: "only-synthetic" } });
    click("Показать: Ключ");
    expect(field()).toHaveAttribute("type", "text");
    click("Проверить");
    expect(run).toHaveBeenCalledWith("only-synthetic");
    expect(field()).toHaveValue("");
    expect(field()).toBeDisabled();
    await act(async () => { finish(new Error("Не подтверждено")); await work.catch(() => {}); });
    expect(screen.getByText("Не подтверждено")).toBeInTheDocument();
    expect(field()).toHaveAttribute("type", "password");
    expect(field()).toHaveValue("");
    expect(field()).toHaveFocus();
  });

  it("does not consume a newer confirmation or commit twice after a delayed action", async () => {
    render(<DialogHost />);
    let finish!: () => void;
    const work = new Promise<void>((resolve) => { finish = resolve; });
    const run = vi.fn(() => work);
    act(() => { void ask({title: "Action 1", confirm: "OK", run}); });
    click("OK");
    fireEvent.submit(document.querySelector(".dialog-form")!);
    expect(run).toHaveBeenCalledTimes(1);
    act(() => { closeDialog(); });
    expect(screen.getByRole("dialog", {name: "Action 1"})).toBeInTheDocument();
    act(() => {
      closeDialog(true);
      void ask({title: "Action 2", confirm: "OK"});
    });
    await act(async () => { finish(); await work; });
    expect(screen.getByRole("dialog", {name: "Action 2"})).toBeInTheDocument();
  });

  it("does not report an unsaved trash operation as a success or purge a newly changed selection", async () => {
    const { p } = await setup();
    const item = { ...blankEntry("pc"), title: "First" };
    await commitDoc((doc) => ({...doc, entries: [item]}));
    vi.spyOn(p.vaultFile, "write").mockRejectedValueOnce(new Error("Нет места"));
    await trash(item);
    expect(current().entries[0]?.deletedAt).toBeNull();
    expect(useStore.getState().toasts.at(-1)?.tone).toBe("error");
    await trash(item);
    expect(current().entries[0]?.deletedAt).toBeTruthy();
    render(<DialogHost />);
    act(() => { void clearTrash(); });
    const extra = { ...blankEntry("pc"), title: "Second" };
    await act(async () => {
      await commitDoc((doc) => trashEntry({ ...doc, entries: [...doc.entries, extra] }, extra.id, "pc"));
    });
    click("Очистить");
    expect(await screen.findByText(/Состав корзины изменился/)).toBeInTheDocument();
    expect(current().entries).toHaveLength(2);
    expect(current().tombstones).toHaveLength(0);
  });

  it("does not show a successful copy indicator when the device clipboard failed", async () => {
    const { p } = await setup();
    const entry = { ...blankEntry("pc"), title: "Synthetic", username: "clip" };
    await commitDoc((doc) => ({ ...doc, entries: [entry] }));
    p.copySecret = vi.fn().mockRejectedValueOnce(new Error("busy")).mockResolvedValueOnce(undefined);
    render(<EntryView entry={current().entries[0]!} />);
    click("Скопировать логин");
    await waitFor(() => expect(useStore.getState().toasts.some((t) => t.tone === "error")).toBe(true));
    expect(document.querySelector(".copy-btn .lucide-check")).toBeNull();
    click("Скопировать логин");
    await waitFor(() => expect(document.querySelector(".copy-btn .lucide-check")).toBeInTheDocument());
  });

  it("shows old passwords only one at a time, conceals them after window focus is lost", async () => {
    await setup();
    const entry = { ...blankEntry("pc"), title: "Test account", password: "current-credential",
      passwordHistory: ["past-one","past-two"].map((password) => ({ password, changedAt: new Date().toISOString() })) };
    render(<EntryView entry={entry}/>);
    click(/Прежние пароли/);
    expect(document.body.textContent).not.toContain("past-one");
    click("Показать прежний пароль 1");
    expect(document.body.textContent).toContain("past-one");
    click("Показать прежний пароль 2");
    expect(document.body.textContent).not.toContain("past-one");
    expect(document.body.textContent).toContain("past-two");
    fireEvent(window, new Event("blur"));
    expect(document.body.textContent).not.toContain("past-two");
  });

  it.each([false, true])("reveals one credential at a time and never transfers that reveal to another device's revision (mobile %s)", async mobile => {
    await setup();
    const entry = { ...blankEntry("desktop"), title: "Synthetic", password: "current-example",
      passwordHistory: [{ password: "older-example", changedAt: new Date().toISOString() }],
      backupCodes: appendCodes([], "code-example") };
    const { rerender } = render(<EntryView entry={entry} mobile={mobile}/>);
    click(/Резервные коды 2FA/);
    click("Показать код 1");
    expect(document.body.textContent).toContain("code-example");
    click("Показать пароль");
    expect(document.body.textContent).toContain("current-example");
    expect(document.body.textContent).not.toContain("code-example");
    click("Показать код 1");
    expect(document.body.textContent).not.toContain("current-example");
    expect(document.body.textContent).toContain("code-example");
    click(/Прежние пароли/);
    click("Показать прежний пароль 1");
    expect(document.body.textContent).toContain("older-example");
    expect(document.body.textContent).not.toContain("code-example");
    click("Показать пароль");
    expect(document.body.textContent).not.toContain("older-example");
    rerender(<EntryView entry={{ ...entry, deviceId: "other", password: "other-example" }} mobile={mobile} />);
    expect(document.body.textContent).not.toContain("other-example");
    expect(screen.getByRole("button", { name: "Показать пароль" })).toBeInTheDocument();
  });

  it("never carries a visible field into a replaced record even when every version stamp is identical", async () => {
    await setup();
    const entry = { ...blankEntry("pc"), title:"Before", password:"dummy-original",
      passwordHistory:[{password:"old-dummy",changedAt:"2026-03-11"}],
      backupCodes:appendCodes([], "qa-voucher") };
    const { rerender } = render(<EntryView entry={entry}/>);
    click("Показать пароль");
    rerender(<EntryView entry={{...entry, password:"second-dummy"}}/>);
    expect(document.body.textContent).not.toContain("second-dummy");
    click(/Прежние пароли/);
    click("Показать прежний пароль 1");
    rerender(<EntryView entry={{...entry, passwordHistory:[{password:"second-old",changedAt:"2026-03-11"}]}}/>);
    expect(document.body.textContent).not.toContain("second-old");
    click(/Резервные коды 2FA/);
    click("Показать код 1");
    rerender(<EntryView entry={{...entry, backupCodes:[{ ...entry.backupCodes[0]!, value:"another-dummy" }]}}/>);
    expect(document.body.textContent).not.toContain("another-dummy");
  });

  it("paginates large repeated credential groups and resumes the right group", async () => {
    await setup();
    await commitDoc((doc) => ({...doc, entries: Array.from({length: 85}, (_, i) => ({ ...blankEntry("pc"), password: "common", title: "Item " + i }))}));
    const open = vi.fn();
    render(<Health onOpen={open}/>);
    expect(document.querySelectorAll(".health-item")).toHaveLength(0);
    click(/Повторяются/);
    expect(document.querySelectorAll(".health-item")).toHaveLength(40);
    click("Дальше по списку");
    click("Дальше по списку");
    expect(document.querySelectorAll(".health-item")).toHaveLength(5);
    click("Item 84");
    expect(open).toHaveBeenCalledWith(current().entries[84]);
  });

  it("lets a phone user search and select a nested folder, including beyond the first page", async () => {
    await setup();
    const folder = { name: "Team", id: "parent", deviceId: "pc", createdAt: "2026-01-01", updatedAt: "2026-01-01", parentId: null, rev:1 };
    const folders = [folder, ...Array.from({length: 50}, (_, i) => ({ ...folder, name:"Folder "+i, id:"child-"+i, parentId:"parent" }))];
    await commitDoc((doc) => ({...doc, folders}));
    render(<FolderPickerHost />);
    let selected!: Promise<string | null | undefined>;
    act(() => { selected = pickFolder(null, "filter"); });
    fireEvent.change(screen.getByLabelText("Найти папку"), { target: { value: "folder 48" } });
    click("Team / Folder 48");
    expect(await selected).toBe("child-48");
  });

  async function openSimilarArchive({ locked = false } = {}) {
    const { p, state } = await setup();
    const makeEntry = (i: number) => ({
      ...blankEntry("pc"), title: i < 2 ? "Кабинет" : "Сервис " + i,
      username: "demo-" + i, password: "  demo-password-" + i + "  ", notes: "private-annotation-" + i,
      url: "www.host-" + i + ".test/account?fixture=opaque-path-" + i,
      createdAt: new Date(Date.UTC(2024, 3, i + 1)).toISOString(),
      backupCodes: appendCodes([], "sample-code-" + i),
    });
    const rows = Array.from({length: 41}, (_, i) => makeEntry(i));
    await commitDoc((d) => ({ ...d, entries: rows }));
    const snapshot = state.vault!;
    if (locked) await lock();
    p.vaultFile.backups = async () => [{ name: "accounts.pdv", at: new Date().toISOString() }];
    p.vaultFile.readBackup = async () => snapshot;
    render(<TransferButton auth={locked} />);
    click(locked ? /Проверить копию .pdv/ : "Загрузить записи");
    fireEvent.click(await screen.findByRole("button", { name: /accounts.pdv/ }));
    fireEvent.change(await screen.findByLabelText("Мастер-пароль копии"), { target: { value: "Synthetic workflow • 3067" } });
    click("Проверить копию");
    await screen.findByText("Копия расшифрована и проверена", {}, { timeout: 5_000 });
    return { rows, state, snapshot };
  }

  it("offers only needed archive folders, resets the option when the selection changes and leaves current entries intact", async () => {
    const { state, p } = await setup();
    const parent = createFolder(current(), "Old root", null, "pc");
    const child = createFolder(parent.doc, "Archive", parent.folder.id, "pc");
    const entry = { ...blankEntry("pc", child.folder.id), title: "Original QA", password: "  demo  " };
    await commitDoc(() => ({ ...child.doc, entries: [entry] }));
    const snapshot = state.vault!;
    await commitDoc(d => deleteFolder(d, parent.folder.id, "pc"));
    p.vaultFile.backups = async () => [{ name: "folders.pdv", at: new Date().toISOString() }];
    p.vaultFile.readBackup = async () => snapshot;
    render(<TransferButton />);
    click("Загрузить записи");
    fireEvent.click(await screen.findByRole("button", { name: /folders.pdv/ }));
    fireEvent.change(await screen.findByLabelText("Мастер-пароль копии"), { target: { value: "Synthetic workflow • 3067" } });
    click("Проверить копию");
    const row = await screen.findByRole("checkbox", {name: /Original QA/}, {timeout: 5_000});
    const option = () => screen.getByRole("checkbox", {name: "Вернуть расположение в папках"});
    expect(screen.queryByText("Вернуть расположение в папках")).toBeNull();
    fireEvent.click(row);
    expect(option()).not.toBeChecked();
    expect(screen.getByText(/Новых папок: 2/)).toBeTruthy();
    fireEvent.click(option());
    expect(option()).toBeChecked();
    fireEvent.click(row);
    fireEvent.click(row);
    expect(option()).not.toBeChecked();
    fireEvent.click(option());
    click("Создать копии · 1");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const result = current();
    expect(result.entries).toHaveLength(2);
    expect(result.entries[1]).toMatchObject({id: entry.id, folderId: null});
    expect(result.entries[0]!.password).toBe(entry.password);
    expect(folderPath(result.folders, result.entries[0]!.folderId)).toBe("Old root / Archive");
    expect(result.folders.every(f => f.id !== parent.folder.id && f.id !== child.folder.id)).toBe(true);
    expect(result.tombstones).toHaveLength(2);
  });

  it("disambiguates identical archive titles on demand without selecting them or rendering other values", async () => {
    const { rows } = await openSimilarArchive();
    const display = () => document.querySelector(".sheet-body")!.innerHTML;
    expect(display()).not.toMatch(/demo-|www\.host-|opaque-path|sample-code-|private-annotation/);
    expect(screen.getAllByRole("button", {name: /Уточнить аккаунт/})).toHaveLength(2);
    click(/Уточнить аккаунт: Кабинет · 1 из 2/);
    expect(display()).toContain("demo-0");
    expect(display()).toContain("www.host-0.test");
    expect(display()).not.toMatch(/demo-1|demo-password|opaque-path|sample-code-|private-annotation/);
    expect(screen.getByRole("button", {name: "Создать копии · 0"})).toBeDisabled();
    click(/Уточнить аккаунт: Кабинет · 2 из 2/);
    expect(display()).toContain("demo-1");
    expect(display()).not.toMatch(/demo-0|demo-password|opaque-path|sample-code-|private-annotation/);
    fireEvent.blur(window);
    expect(display()).not.toMatch(/demo-|www\.host-/);
    fireEvent.click(screen.getByRole("checkbox", {name: /Кабинет.*2 из 2/}));
    click("Создать копии · 1");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const copy = current().entries[0]!;
    expect(copy).toMatchObject({ title: "Кабинет", username: rows[1]!.username, password: rows[1]!.password,
      notes: rows[1]!.notes, url: rows[1]!.url });
    expect(copy.id).not.toBe(rows[1]!.id);
  });

  it("remasks archive identities across timer, visibility, filter, page and comparison changes", async () => {
    await openSimilarArchive();
    const reveal = () => click(/Уточнить аккаунт: Кабинет · 1 из 2/);
    const hidden = () => expect(document.body.textContent).not.toContain("demo-0");
    vi.useFakeTimers();
    try {
      reveal();
      expect(document.body.textContent).toContain("demo-0");
      act(() => vi.advanceTimersByTime(20_001));
      hidden();
    } finally { vi.useRealTimers(); }
    reveal();
    fireEvent(document, new Event("visibilitychange"));
    hidden();
    reveal();
    const search = screen.getByRole("searchbox", { name: "Поиск в копии" });
    fireEvent.change(search, { target: { value: "Каб" } });
    hidden();
    fireEvent.change(search, { target: { value: "" } });
    reveal();
    click("Дальше по списку");
    click("Назад по списку");
    hidden();
    reveal();
    await act(async () => { await commitDoc(d => ({ ...d, entries: [...d.entries, {...blankEntry("other"), title: "Другой аккаунт"}] })); });
    hidden();
    expect(screen.queryByRole("button", {name: /Уточнить аккаунт/})).toBeNull();
    click("Обновить сравнение");
    hidden();
  });

  it("keeps the pre-login archive preview read-only with no identity controls", async () => {
    const { state, snapshot } = await openSimilarArchive({locked: true});
    expect(document.body.textContent).not.toMatch(/demo-|www\.host-|opaque-path|sample-code-|private-annotation/);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", {name: /Уточнить аккаунт/})).toBeNull();
    expect(state.vault).toBe(snapshot);
    expect(useStore.getState().phase).toBe("locked");
  });

  it("requires a fresh comparison before restoring reviewed entries after another save", async () => {
    const { p, state } = await setup();
    await commitDoc((doc) => ({ ...doc, entries: [{ ...blankEntry("phone"), title: "Board", password: "never-visible-here" }] }));
    const archive = state.vault!;
    p.vaultFile.backups = async () => [{ name: "fixture.pdv", at: new Date().toISOString() }];
    p.vaultFile.readBackup = async () => archive;
    render(<TransferButton />);
    click("Загрузить записи");
    fireEvent.click(await screen.findByRole("button", { name: /fixture.pdv/ }));
    fireEvent.change(await screen.findByLabelText("Мастер-пароль копии"), { target: { value: "Synthetic workflow • 3067" } });
    click("Проверить копию");
    fireEvent.click(await screen.findByRole("checkbox", { name: /Board/ }));
    expect(screen.getByRole("button", { name: "Создать копии · 1" })).toBeEnabled();
    await act(async () => { await commitDoc((doc) => ({ ...doc, entries: [{ ...doc.entries[0]!, title: "New Board" }] })); });
    expect(screen.getByRole("button", { name: "Создать копии · 1" })).toBeDisabled();
    click("Обновить сравнение");
    expect(screen.getByRole("button", { name: "Создать копии · 0" })).toBeDisabled();
    expect(screen.getByText("Отличаются: название")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("never-visible-here");
    fireEvent.click(screen.getByRole("checkbox", { name: /Board/ }));
    click("Создать копии · 1");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(current().entries.map((e) => e.title)).toEqual(["Board", "New Board"]);
  });

  it("conceals a pending pre-login preview on focus loss and discards a delayed decrypt result", async () => {
    const { p, state } = await setup();
    await commitDoc((doc) => ({ ...doc, entries: [{ ...blankEntry("pc"), title: "Private preview" }] }));
    const archive = state.vault!;
    await lock();
    p.vaultFile.backups = async () => [{ name: "sample.pdv", at: new Date().toISOString() }];
    p.vaultFile.readBackup = async () => archive;
    render(<TransferButton auth />);
    click(/Проверить копию .pdv/);
    fireEvent.click(await screen.findByRole("button", { name: /sample.pdv/ }));
    fireEvent.change(await screen.findByLabelText("Мастер-пароль копии"), { target: { value: "Synthetic workflow • 3067" } });
    let resume!: FrameRequestCallback;
    vi.spyOn(window, "requestAnimationFrame").mockImplementationOnce((f) => { resume = f; return 12; });
    click("Проверить копию");
    fireEvent.blur(window);
    await act(async () => { resume(0); await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(screen.queryByLabelText("Мастер-пароль копии")).toBeNull();
    expect(document.body.textContent).not.toContain("Private preview");
    expect(useStore.getState().phase).toBe("locked");
  });

  it("narrows CSV choices across every page without auto-selecting a duplicate or a disputed row", async () => {
    await setup();
    render(<TransferButton />);
    click("Загрузить записи");
    const rows = Array.from({ length:42 }, (_, n) => "Batch " + n + ",worker" + n + ",synthetic");
    const text = ["name,username,password", ...rows, rows[3], "Batch 3,worker3,variant", "Spare,other,test"].join("\n");
    const bytes = new TextEncoder().encode(text);
    fireEvent.change(document.querySelector('input[type="file"]')!, { target:{files:[{
      name:"fixture.csv", size:bytes.length, arrayBuffer:async () => bytes.buffer,
    }] } });
    const original = await screen.findByText("Добавить записи · 43");
    expect(original.closest(".sheet-foot")).not.toBeNull();
    const filter = screen.getByLabelText("Показать строки");
    const allNew = screen.getByRole("button", {name:/^Только новые$/});
    const clearAll = screen.getByRole("button", {name:/^Снять выбор$/});
    expect(allNew.compareDocumentPosition(filter) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(clearAll.compareDocumentPosition(filter) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const allRows = screen.getByRole("group", {name:"Все строки файла"});
    expect(allRows).toContainElement(allNew);
    expect(allRows).toContainElement(clearAll);
    expect(allRows).not.toContainElement(filter);
    const find = (value:string) => fireEvent.change(screen.getByLabelText("Название или номер строки"), {target:{value}});
    find("Batch");
    expect(screen.getByText("За пределами фильтра выбрано: 1.")).toBeInTheDocument();
    const filteredNew = screen.getByRole("button", {name:/^Только новые из результатов · 42$/});
    expect(filter.compareDocumentPosition(filteredNew) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(filteredNew);
    expect(screen.getByRole("button", {name:"Добавить записи · 42"})).toBeEnabled();
    click("Дальше по списку");
    expect(screen.getByLabelText("Строка 44")).not.toBeChecked();
    expect(screen.getByLabelText("Строка 45")).not.toBeChecked();
    fireEvent.click(screen.getByLabelText("Строка 45"));
    find("Spare");
    expect(screen.getByText("За пределами фильтра выбрано: 43.")).toBeInTheDocument();
    click("Снять выбор вне фильтра");
    expect(screen.getByRole("button", {name:"Добавить записи · 0"})).toBeDisabled();
    click("Только новые из результатов · 1");
    click("Добавить записи · 1");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(current().entries.map(x => x.title)).toEqual(["Spare"]);
  });

  it("makes hidden selections explicit when searching in an archive and keeps the final action visible", async () => {
    const { p, state } = await setup();
    await commitDoc(d => ({ ...d, entries:Array.from({ length:10 }, (_, n) => ({ ...blankEntry("qa"), title:"Case " + n })) }));
    const archive = state.vault!;
    p.vaultFile.backups = async () => [{name:"choices.pdv", at:new Date().toISOString()}];
    p.vaultFile.readBackup = async () => archive;
    render(<TransferButton />);
    click("Загрузить записи");
    fireEvent.click(await screen.findByRole("button", {name:/choices.pdv/}));
    fireEvent.change(await screen.findByLabelText("Мастер-пароль копии"), {target:{value:"Synthetic workflow • 3067"}});
    click("Проверить копию");
    fireEvent.click(await screen.findByText("Выбрать страницу · 10"));
    fireEvent.change(screen.getByLabelText("Поиск в копии"), {target:{value:"Case 4"}});
    expect(screen.getByText("За пределами фильтра выбрано: 9.")).toBeInTheDocument();
    expect(screen.getByText("Создать копии · 10").closest(".sheet-foot")).not.toBeNull();
    click("Снять выбор вне фильтра");
    click("Создать копии · 1");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(current().entries.filter(e => e.title === "Case 4")).toHaveLength(2);
    expect(current().entries).toHaveLength(11);
  });

  it("cancels a large CSV read from the import sheet and displays only the next file", async () => {
    await setup();
    render(<TransferButton />);
    click("Загрузить записи");
    function choose(csv: string) {
      const data = new TextEncoder().encode(csv);
      fireEvent.change(document.querySelector('input[type="file"]')!, { target:{ files:[{
        name:"fixture.csv", size:data.length, arrayBuffer:async () => data.buffer,
      }] } });
    }
    const old = Array.from({length:2400}, (_, i) => "Earlier " + i + ",username" + i + ",hidden-sample");
    choose(["name,username,password", ...old].join("\r\n"));
    const status = await screen.findByRole("status", {name:"Сравнение CSV"});
    expect(status.textContent).not.toMatch(/Earlier|hidden-sample|username/);
    expect(screen.queryByLabelText("Строка 2")).toBeNull();
    click("Другой файл");
    choose("name,username,password\nChosen,synthetic,new-one");
    await screen.findByText("Добавить записи · 1");
    expect(screen.getByText("Chosen")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Earlier|hidden-sample/);
    click("Добавить записи · 1");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(current().entries.map(x => x.title)).toEqual(["Chosen"]);
  });

  it("replaces a changing column preview atomically and never imports a stale result", async () => {
    await setup();
    render(<TransferButton />);
    click("Загрузить записи");
    const data = new TextEncoder().encode("name;username;password;notes\nSite;tester;exact;" + "x".repeat(65_537));
    fireEvent.change(document.querySelector('input[type="file"]')!, { target:{ files:[{
      name:"fixture.csv", size:data.length, arrayBuffer:async () => data.buffer,
    }] } });
    await screen.findByText("Добавить записи · 1");
    fireEvent.change(screen.getByLabelText("Разделитель CSV"), {target:{value:"comma"}});
    expect(screen.queryByText("Добавить записи · 1")).toBeNull();
    expect(screen.getByRole("status", {name:"Сравнение CSV"})).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Разделитель CSV"), {target:{value:"semicolon"}});
    await screen.findByText("Добавить записи · 1");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("Строка 2")).toBeChecked();
    expect(current().entries).toHaveLength(0);
  });

  it("recovers a CSV preview after switching delimiters and resets stale selections without showing the secret", async () => {
    await setup();
    render(<TransferButton />);
    click("Загрузить записи");
    const csv = "name;username;password\nAlpha;qa;  first,second  \nBeta;qb;  private two  ";
    const data = new TextEncoder().encode(csv);
    fireEvent.change(document.querySelector('input[type="file"]')!, { target:{ files:[{ name:"fixture.csv", size:data.length,
      arrayBuffer:async () => data.buffer }] } });
    await screen.findByText("Добавить записи · 2");
    fireEvent.click(screen.getByLabelText("Строка 2"));
    expect(screen.getByRole("button", { name:"Добавить записи · 1" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Разделитель CSV"), { target:{ value:"comma" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Проверьте заголовок");
    expect(screen.queryByLabelText("Строка 2")).toBeNull();
    fireEvent.change(screen.getByLabelText("Разделитель CSV"), { target:{ value:"semicolon" } });
    expect(screen.getByLabelText("Строка 2")).toBeChecked();
    expect(document.body.textContent).not.toContain("first,second");
    click("Добавить записи · 2");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(current().entries.find(e => e.title === "Alpha")?.password).toBe("  first,second  ");
  });

  it("distinguishes CSV rows without exposing fallback logins, notes or URL details in the preview", async () => {
    await setup();
    render(<TransferButton />);
    click("Загрузить записи");
    const csv = "name,url,username,password,note\r\n,,first@qa.test,qa-secret,test-note\r\n,,second@qa.test,qa-2,other-note\r\n" +
      "Mail,https://team.example.test/login?qa=private,third@qa.test,qa-3,";
    const bytes = new TextEncoder().encode(csv);
    fireEvent.change(document.querySelector('input[type="file"]')!, {target: {files: [{name: "fixture.csv", size: bytes.length, arrayBuffer: async () => bytes.buffer}]}});
    await screen.findByText("Добавить записи · 3");
    const content = () => document.body.textContent ?? "";
    expect(content()).not.toContain("@qa.test");
    expect(screen.getAllByText("Без названия")).toHaveLength(2);
    click("Уточнить аккаунт: строка 2");
    expect(content()).toContain("first@qa.test");
    expect(content()).not.toMatch(/test-note|qa-secret|second@qa/);
    click("Уточнить аккаунт: строка 3");
    expect(content()).toContain("second@qa.test");
    expect(content()).not.toContain("first@qa.test");
    fireEvent.blur(window);
    expect(content()).not.toContain("@qa.test");
    click("Уточнить аккаунт: строка 4");
    expect(content()).toContain("team.example.test");
    expect(content()).not.toMatch(/private|qa-3/);
    fireEvent.change(screen.getByLabelText("Название или номер строки"), {target: {value:"Mail"}});
    expect(content()).not.toContain("@qa.test");
    expect(screen.getByRole("button", { name: "Добавить записи · 3" })).toBeEnabled();
    click("Уточнить аккаунт: строка 4");
    await act(async () => { await commitDoc(d => ({ ...d, entries: [blankEntry("pc")] })); });
    expect(content()).not.toContain("@qa.test");
    expect(screen.queryByRole("button", { name: /Уточнить аккаунт/ })).toBeNull();
  });

  it("filters CSV review rows, retains choices across views and rejects a stale comparison", async () => {
    await setup();
    render(<TransferButton />);
    click("Загрузить записи");
    const csv = "name,url,username,password\r\nExample,example.org,user,synthetic-first\r\nExample,example.org,user,synthetic-second\r\nBroken,data";
    const bytes = new TextEncoder().encode(csv);
    fireEvent.change(document.querySelector('input[type="file"]')!, {target: {files: [{name: "fixture.csv", size: bytes.length, arrayBuffer: async () => bytes.buffer}]}});
    await screen.findByText("Добавить записи · 1");
    const filter = screen.getByLabelText("Показать строки");
    fireEvent.change(filter, { target: { value: "review" } });
    expect(document.querySelectorAll(".reader-row")).toHaveLength(1);
    expect(document.body.textContent).not.toContain("synthetic-");
    fireEvent.click(screen.getByLabelText("Строка 3"));
    fireEvent.change(filter, { target: { value: "invalid" } });
    expect(screen.getByLabelText("Строка 4")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Добавить записи · 2" })).toBeEnabled();
    await act(async () => { await commitDoc((doc) => ({...doc, entries: [{...blankEntry("pc"),title:"Unrelated"}]})); });
    expect(screen.getByRole("button", { name: "Добавить записи · 2" })).toBeDisabled();
    click("Обновить сравнение");
    click("Добавить записи · 1");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(current().entries.map((e) => e.title)).toEqual(["Example", "Unrelated"]);
  });
});
