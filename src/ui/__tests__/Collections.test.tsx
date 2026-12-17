// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { boot, commitDoc, createVault, lock, useStore } from "../../app/store";
import { saveCollection, type CollectionDraft } from "../../core/features";
import { blankEntry, createFolder, deleteFolder } from "../../core/vault";
import { setPlatform } from "../../platform";
import { memoryPlatform } from "../../test/memoryPlatform";
import { CollectionControl } from "../Collections";
import { closeDialog, DialogHost } from "../dialogs";
import { closePicker, FolderPickerHost } from "../vault/FolderPicker";

const current = () => useStore.getState().session!.doc;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const initial: CollectionDraft = { id: "qa", name: "Исходная", query: "", tag: "", untagged: false, scope: "all", folderId: null };

async function setup(mobile = false) {
  setPlatform(memoryPlatform().p);
  await boot();
  await createVault("Synthetic collection • 4391");
  await commitDoc((doc) => saveCollection({ ...doc, entries: [
    { ...blankEntry("qa"), title: "Чай", tags: ["зеленый"] },
    { ...blankEntry("qa"), title: "Какао" },
  ] }, initial, "pc"));
  useStore.setState({ offerQuickUnlock: false, filter: { kind: "smart", id: "qa" } });
  render(<><CollectionControl mobile={mobile}/><FolderPickerHost/><DialogHost/></>);
  fireEvent.click(button(mobile ? "Подборки" : "Управлять подборками"));
}

async function advance(remove = false) {
  await act(async () => { await commitDoc(doc => saveCollection(doc, { ...initial, name: "С телефона" }, "phone", remove)); });
}

afterEach(async () => {
  cleanup();
  closeDialog(true);
  closePicker();
  if (useStore.getState().session) await lock();
});

describe("Smart collection editor", () => {
  it("never overwrites an unseen change and lets the user retain a local draft as a new filter", async () => {
    await setup();
    change("Название подборки", "Моя правка");
    await advance();
    expect(screen.getByText(/Подборка изменилась/)).toBeInTheDocument();
    expect(button("Сохранить подборку")).toBeDisabled();
    expect(button("Удалить")).toBeDisabled();
    expect(screen.getByLabelText("Название подборки")).toHaveValue("Моя правка");
    fireEvent.click(button("Сохранить как новую"));
    expect(screen.getByLabelText("Название подборки")).toHaveValue("Моя правка · копия");
    fireEvent.click(button("Сохранить подборку"));
    await waitFor(() => expect(current().collections).toHaveLength(2));
    expect(current().collections?.map(c => c.name)).toEqual(["С телефона", "Моя правка · копия"]);
    expect(useStore.getState().filter).toEqual({kind: "smart", id: current().collections![1]!.id});
  });

  it("checks the exact filter again after delete confirmation, then offers the current version", async () => {
    await setup();
    fireEvent.click(button("Удалить"));
    const dialog = screen.getByRole("dialog", { name: "Удалить подборку?" });
    await advance();
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "Удалить" })); });
    expect(current().collections?.[0]).toMatchObject({ name: "С телефона", deletedAt: null });
    fireEvent.click(button("Открыть новую версию"));
    expect(screen.getByLabelText("Название подборки")).toHaveValue("С телефона");
    expect(button("Сохранить подборку")).toBeEnabled();
  });

  it("does not resurrect a removed filter, including via a submitted form on a phone", async () => {
    await setup(true);
    change("Название подборки", "Старое имя");
    await advance(true);
    expect(screen.getByText(/Подборка удалена/)).toBeInTheDocument();
    await act(async () => { fireEvent.submit(button("Сохранить подборку").closest("form")!); });
    expect(current().collections).toHaveLength(1);
    expect(current().collections?.[0]?.deletedAt).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Открыть новую версию" })).not.toBeInTheDocument();
  });

  it("previews the exact count with yo folding and updates for unrelated saves, without rendering account names", async () => {
    await setup(true);
    expect(await screen.findByText("Сейчас подходит: 2")).toBeInTheDocument();
    change("Метка", " ЗЕЛЁНЫЙ ");
    expect(await screen.findByText("Сейчас подходит: 1")).toBeInTheDocument();
    await act(async () => { await commitDoc(doc => ({ ...doc, entries: doc.entries.map(e => ({...e, tags: ["зелёный"]})) })); });
    expect(await screen.findByText("Сейчас подходит: 2")).toBeInTheDocument();
    expect(screen.queryByText(/Чай|Какао/)).not.toBeInTheDocument();
    expect(button("Сохранить подборку")).toBeEnabled();
    change("Поисковый запрос", "не найдено");
    expect(await screen.findByText("Сейчас подходит: 0")).toBeInTheDocument();
  });

  it("uses the paged folder picker and requires explicit repair of a missing folder", async () => {
    await setup();
    await act(async () => { await commitDoc(doc => {
      for (let i = 0; i < 120; i++) doc = createFolder(doc, "Каталог " + i, null, "qa").doc;
      return doc;
    }); });
    fireEvent.change(screen.getByRole("combobox", {name: /Где искать/}), {target: {value: "folder"}});
    expect(button("Сохранить подборку")).toBeDisabled();
    fireEvent.click(button("Выберите папку"));
    expect(screen.getAllByRole("button", {name: /^Каталог /}).length).toBeLessThan(120);
    change("Найти папку", "Каталог 117");
    await act(async () => { fireEvent.click(button("Каталог 117")); });
    expect(button("Сохранить подборку")).toBeEnabled();
    const id = current().folders.find(f => f.name === "Каталог 117")!.id;
    await act(async () => { await commitDoc(doc => deleteFolder(doc, id, "phone")); });
    expect(screen.getByText(/Папка удалена/)).toBeInTheDocument();
    expect(button("Сохранить подборку")).toBeDisabled();
    fireEvent.click(button("Выберите папку"));
    await act(async () => { fireEvent.click(button("Без папки")); });
    expect(button("Сохранить подборку")).toBeEnabled();
    fireEvent.click(button("Сохранить подборку"));
    await waitFor(() => expect(current().collections?.[0]).toMatchObject({scope:"unfiled", folderId:null}));
  });

  it("preserves a dirty draft on cancel and deletes only the saved filter, not draft text", async () => {
    await setup();
    change("Название подборки", "");
    change("Поисковый запрос", "unsaved-synthetic");
    fireEvent.click(button("Закрыть"));
    await act(async () => { fireEvent.click(button("Продолжить")); });
    expect(screen.getByLabelText("Поисковый запрос")).toHaveValue("unsaved-synthetic");
    fireEvent.click(button("Удалить"));
    fireEvent.click(within(screen.getByRole("dialog", {name:"Удалить подборку?"})).getByRole("button", {name:"Удалить"}));
    await waitFor(() => expect(current().collections?.[0]?.deletedAt).toBeTruthy());
    expect(JSON.stringify(current().collections)).not.toContain("unsaved-synthetic");
    expect(current().entries).toHaveLength(2);
  });
});
