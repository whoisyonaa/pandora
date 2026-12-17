// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pairAccount, unlockAccounts, unpairAccount } from "../../core/autofill";
import { VaultKey, sealEnvelope, wrapVaultKey } from "../../core/crypto";
import { blankEntry, defaultLocal, emptyDoc } from "../../core/vault";
import { parseLocal } from "../../core/schema";
import type { AutofillBridge } from "../../platform/autofill";
import { AutofillAuth, AutofillSettings } from "../Autofill";
import { DialogHost, closeDialog } from "../dialogs";
import { boot, commitDoc, createVault, lock, unlockWithPassword, useStore } from "../../app/store";
import { memoryPlatform } from "../../test/memoryPlatform";
import { setPlatform } from "../../platform";

const target = { label: "Synthetic QA", packageName: "test.example.login", signer: "a".repeat(64) };
const other = { ...target, packageName: "test.example.calendar" };
const changedSigner = { ...target, signer: "b".repeat(64) };
const pw = "Isolated test only • 9";

async function fixture(extra = 0, twins = false) {
  const entry = { ...blankEntry("qa"), title: "Atlas", username: "tester", password: "  demo secret  ", notes: "not shared" };
  const trashed = { ...entry, id: "removed", title: "Removed", deletedAt: new Date().toISOString() };
  const hidden = { ...entry, id: "different", title: twins ? "Atlas" : "Not linked" };
  const extraEntries = Array.from({ length: extra }, (_, i) => ({
    ...entry, id: "user-" + i, title: twins ? entry.title : "Account " + i, username: twins ? entry.username : "user-" + i,
    ...(twins ? { createdAt: "2001-01-02T13:05:01.000Z", password: "separate-secret" } : {}),
  }));
  const doc = { ...emptyDoc(), entries: [entry, trashed, hidden, ...extraEntries] };
  let local = parseLocal(pairAccount(pairAccount(pairAccount(defaultLocal(), target, entry.id), target, trashed.id), other, hidden.id));
  for (const row of extraEntries) local = pairAccount(local, target, row.id);
  const key = VaultKey.generate();
  const wrap = await wrapVaultKey(key, pw, { m: 19456, t: 2, p: 1 });
  const text = JSON.stringify(await sealEnvelope({ key, wrap, kind: "local", payload: { doc, local }, deviceId: "qa" }));
  key.destroy();
  return { text, entry, local, doc };
}

afterEach(cleanup);

describe("Android Autofill · read-only renderer", () => {
  it("binds only to a user-selected package and exact signer and never syncs local bindings", async () => {
    const { text, entry, local, doc } = await fixture();
    const choices = await unlockAccounts(text, pw, target);
    expect(choices).toEqual([{ id: entry.id, createdAt: entry.createdAt, title: "Atlas", username: "tester", password: "  demo secret  " }]);
    expect(await unlockAccounts(text, pw, { ...target, packageName: "test.example.new" })).toEqual([]);
    await expect(unlockAccounts(text, pw, changedSigner)).rejects.toThrow(/Подпись/);
    expect(() => pairAccount(local, changedSigner, entry.id)).toThrow(/Подпись/);
    expect(pairAccount(local, target, entry.id)).toBe(local);
    expect(unpairAccount(local, local.autofill![0]!).autofill).toHaveLength(2);
    expect(JSON.stringify(doc)).not.toContain(target.packageName);
  });

  it("returns only the selected credentials after a fresh unlock; no automatic dispatch or secret in DOM", async () => {
    const { text, entry } = await fixture();
    const complete = vi.fn().mockResolvedValue(undefined);
    const native = { readSnapshot: async () => ({ text }), complete, cancel: vi.fn() } as unknown as AutofillBridge;
    render(<AutofillAuth native={native} target={target}/>);
    expect(screen.queryByText(entry.title)).toBeNull();
    fireEvent.change(screen.getByLabelText("Мастер-пароль"), { target: { value: pw } });
    fireEvent.click(screen.getByRole("button", { name: "Показать аккаунты" }));
    const account = await screen.findByText(entry.title, {}, {timeout:5000});
    expect(document.body.textContent).not.toContain(entry.password);
    expect(document.body.textContent).not.toContain(entry.notes);
    expect(screen.queryByText("Removed")).toBeNull();
    expect(screen.queryByText("Not linked")).toBeNull();
    expect(complete).not.toHaveBeenCalled();
    fireEvent.click(account);
    await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith({ username: entry.username, password: entry.password }));
  });


  it("numbers identical choices only within this app and never forwards display metadata", async () => {
    const { text } = await fixture(1, true);
    const complete = vi.fn().mockResolvedValue(undefined);
    const native = { readSnapshot: async () => ({ text }), complete, cancel: vi.fn() } as unknown as AutofillBridge;
    render(<AutofillAuth native={native} target={target}/>);
    fireEvent.change(screen.getByLabelText("Мастер-пароль"), { target: { value: pw } });
    fireEvent.click(screen.getByRole("button", { name: "Показать аккаунты" }));
    await screen.findAllByText("Atlas", {}, {timeout: 5_000});
    const early = screen.getByRole("button", {name: /Atlas.*tester.*1 из 2/});
    expect(early).toHaveTextContent("2001");
    expect(screen.getByRole("button", { name: /Atlas.*tester.*2 из 2/ })).toBeEnabled();
    expect(document.body.textContent).not.toMatch(/другой|из 3|из 4|demo secret|separate-secret|not shared|different/);
    fireEvent.click(early);
    await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith({username:"tester", password:"separate-secret"}));
  });

  it("pages the read-only choices and searches by account metadata only", async () => {
    const { text } = await fixture(42);
    const complete = vi.fn().mockResolvedValue(undefined);
    const native = { readSnapshot: async () => ({ text }), complete, cancel: vi.fn() } as unknown as AutofillBridge;
    render(<AutofillAuth native={native} target={target}/>);
    fireEvent.change(screen.getByLabelText("Мастер-пароль"), { target: { value: pw } });
    fireEvent.click(screen.getByRole("button", { name: "Показать аккаунты" }));
    const search = await screen.findByLabelText("Найти аккаунт", {}, { timeout: 5000 });
    expect(document.querySelectorAll(".fill-account")).toHaveLength(40);
    expect(screen.queryByText("Account 41")).toBeNull();
    fireEvent.click(screen.getByLabelText("Дальше по списку"));
    expect(screen.getByText("Account 41")).toBeInTheDocument();
    fireEvent.change(search, { target: { value: "demo secret" } });
    expect(screen.getByText("Аккаунтов не найдено")).toBeInTheDocument();
    expect(complete).not.toHaveBeenCalled();
    fireEvent.change(search, { target: { value: "USER-37" } });
    expect(document.querySelectorAll(".fill-account")).toHaveLength(1);
    fireEvent.click(screen.getByText("Account 37"));
    await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith({ username: "user-37", password: "  demo secret  " }));
  });

  it("does not revive a cancelled chooser when an earlier native read finishes", async () => {
    const { text, entry } = await fixture();
    let release!: (value: { text: string }) => void;
    const snapshot = new Promise<{ text: string }>((resolve) => { release = resolve; });
    const native = { readSnapshot: vi.fn(() => snapshot), complete: vi.fn(), cancel: vi.fn() } as unknown as AutofillBridge;
    render(<AutofillAuth native={native} target={target}/>);
    fireEvent.change(screen.getByLabelText("Мастер-пароль"), { target: { value: pw } });
    fireEvent.click(screen.getByRole("button", { name: "Показать аккаунты" }));
    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    await act(async () => { release({ text }); await snapshot; });
    expect(screen.queryByLabelText("Мастер-пароль")).toBeNull();
    expect(screen.queryByText(entry.title)).toBeNull();
    expect(native.cancel).toHaveBeenCalledOnce();
    expect(native.complete).not.toHaveBeenCalled();
  });

  it("expires an unanswered request independently of the OS activity timer", () => {
    vi.useFakeTimers();
    try {
      const native = { readSnapshot: vi.fn(), complete: vi.fn(), cancel: vi.fn() } as unknown as AutofillBridge;
      render(<AutofillAuth native={native} target={target}/>);
      act(() => { vi.advanceTimersByTime(90_000); });
      expect(screen.queryByLabelText("Мастер-пароль")).toBeNull();
      expect(native.cancel).toHaveBeenCalledOnce();
      expect(native.readSnapshot).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("cancels before reading any vault", () => {
    const native = { readSnapshot: vi.fn(), complete: vi.fn(), cancel: vi.fn() } as unknown as AutofillBridge;
    render(<AutofillAuth native={native} target={target}/>);
    fireEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(native.cancel).toHaveBeenCalledOnce();
    expect(native.readSnapshot).not.toHaveBeenCalled();
    expect(native.complete).not.toHaveBeenCalled();
  });
});

describe("Android Autofill · pairing", () => {
  const state = useStore.getState;
  async function start(selectTarget: AutofillBridge["selectTarget"]) {
    const { p } = memoryPlatform();
    p.kind = "android";
    setPlatform(p);
    await boot();
    await createVault(pw);
    const entry = { ...blankEntry("pixel"), title: "Orbit QA", username: "reader", password: "test only" };
    await commitDoc((doc) => ({ ...doc, entries: [entry] }));
    const native = { status: async () => ({ enabled: true, supported: true }), selectTarget } as unknown as AutofillBridge;
    render(<><AutofillSettings native={native}/><DialogHost/></>);
    const open = await screen.findByText("Связать приложение");
    await act(async () => { fireEvent.click(open); });
    return entry;
  }

  afterEach(async () => {
    cleanup();
    closeDialog(true);
    if (state().session) await lock();
  });

  it("shows the chosen identity before pairing and distinguishes links to one app without disclosing other logins", async () => {
    const entry = await start(async () => target);
    const second = { ...entry, id: "second", password: "fixture-second", createdAt: "2001-01-02T13:05:01.000Z" };
    const third = { ...entry, id: "third", username: "editor", password: "fixture-third" };
    await act(async () => commitDoc(d => ({ ...d, entries: [entry, second, third] })));
    fireEvent.click(screen.getByRole("button", {name: /Orbit QA.*reader.*1 из 2/}));
    expect(await screen.findByText("Разрешить автозаполнение?")).toBeInTheDocument();
    const confirm = document.querySelector(".fill-confirm")!;
    expect(confirm).toHaveTextContent("reader");
    expect(confirm).toHaveTextContent("2001");
    expect(confirm).toHaveTextContent(target.packageName);
    expect(confirm).not.toHaveTextContent(/fixture-|test only|editor/);
    fireEvent.click(screen.getByRole("button", { name: "Связать" }));
    await waitFor(() => expect(document.querySelectorAll(".fill-binding")).toHaveLength(1));
    expect(document.querySelector(".fill-binding")).not.toHaveTextContent("reader");
    const pair = async (name: RegExp, count: number) => {
      fireEvent.click(screen.getByRole("button", {name: "Связать приложение"}));
      fireEvent.click(await screen.findByRole("button", {name}));
      fireEvent.click(await screen.findByRole("button", { name: "Связать" }));
      await waitFor(() => expect(document.querySelectorAll(".fill-binding")).toHaveLength(count));
    };
    await pair(/Orbit QA.*reader/, 2);
    await pair(/Orbit QA.*editor/, 3);
    const rows = [...document.querySelectorAll(".fill-binding")];
    expect(rows[0]).toHaveTextContent(/reader.*1 из 2/);
    expect(rows[1]).toHaveTextContent(/reader.*2 из 2/);
    expect(rows[2]).toHaveTextContent("editor");
    expect(document.body.textContent).not.toMatch(/fixture-|test only/);
    fireEvent.click(screen.getByRole("button", {name: /Убрать связь.*reader.*1 из 2/}));
    await waitFor(() => expect(state().session?.local.autofill?.map(b => b.entryId)).toEqual([entry.id, third.id]));
    expect(screen.queryByText(/1 из 2/)).toBeNull();
  });

  it("revalidates the exact account after confirmation and persists only the approved binding", async () => {
    const entry = await start(async () => target);
    fireEvent.click(await screen.findByText("Orbit QA"));
    expect(await screen.findByText("Разрешить автозаполнение?")).toBeInTheDocument();
    await act(async () => commitDoc((doc) => ({
      ...doc, entries: [{ ...entry, title: "Orbit changed", username: "other", rev: entry.rev + 1 }],
    })));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Связать" })); });
    await waitFor(() => expect(state().toasts.at(-1)?.text).toContain("Аккаунт изменился"));
    expect(state().session?.local.autofill ?? []).toEqual([]);
    fireEvent.click(await screen.findByText("Orbit changed"));
    fireEvent.click(await screen.findByRole("button", { name: "Связать" }));
    await waitFor(() => expect(document.querySelector(".fill-binding")).toBeInTheDocument());
    await act(async () => { await lock(); await unlockWithPassword(pw); });
    expect(state().session?.local.autofill).toEqual([{ entryId: entry.id, signer: target.signer, packageName: target.packageName }]);
    fireEvent.click(screen.getByRole("button", { name: /Убрать связь/ }));
    await waitFor(() => expect(state().session?.local.autofill).toEqual([]));
  });

  it("discards stale app activity results even after a fresh unlock of the same vault", async () => {
    let resolve!: (target: typeof other) => void;
    const pending = new Promise<typeof other>(done => { resolve = done; });
    await start(() => pending);
    await act(async () => { await lock(); await unlockWithPassword(pw); });
    await act(async () => { resolve(other); await pending; });
    expect(screen.queryByText("Связать с аккаунтом")).toBeNull();
    expect(state().session?.local.autofill ?? []).toEqual([]);
  });
});
