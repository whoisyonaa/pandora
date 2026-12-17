// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boot, commitDoc, createVault, lock, useStore } from "../../app/store";
import { ruleFor, saveRule } from "../../core/features";
import { DEFAULT_PASSWORD, DEFAULT_PASSPHRASE } from "../../core/generator";
import { platform, setPlatform } from "../../platform";
import { memoryPlatform } from "../../test/memoryPlatform";
import { Generator } from "../Generator";

const key = "pandora.generator.v2";
const device = "pc";
const domain = "example.org";
const output = () => document.querySelector(".gen-value")!.textContent!;
const type = (field: string, value: string) => fireEvent.change(screen.getByLabelText(field), { target: { value } });
const click = (title: string) => fireEvent.click(screen.getByRole("button", { name: title }));

async function start() {
  setPlatform(memoryPlatform().p);
  await boot();
  await createVault("Sample only • October morning 587");
  render(<Generator />);
}

afterEach(async () => {
  cleanup();
  if (useStore.getState().session) await lock();
  localStorage.clear();
});

describe("Generator scopes and recoverable preferences", () => {
  it("recovers from stale, malformed preferences without persisting unknown data or weakening the generated value", async () => {
    localStorage.setItem(key, JSON.stringify({
      mode: "password", password: { ...DEFAULT_PASSWORD, length: "bad", symbols: true, allowedSymbols: "" },
      passphrase: { ...DEFAULT_PASSPHRASE, words: 0 }, domain: "should-not-be-persisted",
    }));
    await start();
    expect(output()).toHaveLength(DEFAULT_PASSWORD.length);
    const saved = JSON.parse(localStorage.getItem(key)!);
    expect(saved.password).toEqual(DEFAULT_PASSWORD);
    expect(saved.passphrase).toEqual(DEFAULT_PASSPHRASE);
    expect(saved.domain).toBeUndefined();
  });

  it("keeps a domain's symbol set in the encrypted document only and never applies it to a different scope", async () => {
    await start();
    const original = localStorage.getItem(key);
    type("Правило для сайта", domain);
    type("Допустимые спецсимволы", "!^~");
    const generated = output();
    click("Запомнить правило");
    await screen.findByText("Применено правило");
    expect(output()).toBe(generated);
    expect(ruleFor(useStore.getState().session!.doc, domain)?.allowedSymbols).toBe("!^~");
    type("Правило для сайта", "auth.example.org");
    expect(screen.getByLabelText("Допустимые спецсимволы")).toHaveValue("");
    type("Правило для сайта", "");
    expect(localStorage.getItem(key)).toBe(original);
    type("Правило для сайта", "https://example.org/form?p=2");
    expect(screen.getByLabelText("Допустимые спецсимволы")).toHaveValue("!^~");
    expect(localStorage.getItem(key)).not.toContain(domain);
  });

  it("separates invalid input from a disk failure so a valid save can be retried without losing the generated value", async () => {
    await start();
    type("Правило для сайта", domain);
    type("Допустимые спецсимволы", "abc");
    expect(screen.getByRole("alert")).toHaveTextContent(/пунктуации/);
    expect(screen.getByRole("button", {name:"Запомнить правило"})).toBeDisabled();
    expect(screen.getByRole("button", {name:"Скопировать"})).toBeDisabled();
    type("Допустимые спецсимволы", "^@");
    const before = output();
    vi.spyOn(platform().vaultFile, "write").mockRejectedValueOnce(new Error("Storage unavailable"));
    click("Запомнить правило");
    expect(await screen.findByRole("alert")).toHaveTextContent("Storage unavailable");
    expect(ruleFor(useStore.getState().session!.doc, domain)).toBeUndefined();
    expect(screen.getByRole("button", {name:"Запомнить правило"})).toBeEnabled();
    click("Запомнить правило");
    await screen.findByText("Применено правило");
    expect(output()).toBe(before);
    expect(ruleFor(useStore.getState().session!.doc, domain)?.allowedSymbols).toBe("^@");
  });

  it("lets an incomplete symbol set be edited, but it cannot be copied or saved until it can vary", async () => {
    await start();
    type("Правило для сайта", domain);
    for (const name of ["Строчные буквы", "Заглавные буквы", "Цифры"]) {
      fireEvent.click(screen.getByRole("switch", { name }));
    }
    type("Допустимые спецсимволы", "!");
    expect(screen.getByLabelText("Допустимые спецсимволы")).toHaveValue("!");
    expect(screen.getByRole("alert")).toHaveTextContent(/разных символа/);
    expect(screen.getByRole("button", { name:"Скопировать" })).toBeDisabled();
    expect(screen.getByRole("button", { name:"Запомнить правило" })).toBeDisabled();
    expect(output()).not.toContain("!!!!!");
    type("Допустимые спецсимволы", "!?");
    expect(screen.getByRole("button", { name:"Скопировать" })).toBeEnabled();
    expect(output()).toMatch(/^[!?]+$/);
    click("Запомнить правило");
    await screen.findByText("Применено правило");
    expect(ruleFor(useStore.getState().session!.doc, domain)?.allowedSymbols).toBe("!?");
  });

  it("reads a prior one-symbol rule without using it, and lets the owner repair it", async () => {
    await start();
    await act(async () => {
      await commitDoc(doc => ({ ...doc, generatorRules:[{
        id:domain, rev:1, updatedAt:"2026-04-04T00:00:00.000Z", deletedAt:null, deviceId:device,
        options:{ ...DEFAULT_PASSWORD, lower:false, upper:false, digits:false, allowedSymbols:"!!" },
      }] }));
    });
    type("Правило для сайта", domain);
    expect(screen.getByRole("alert")).toHaveTextContent(/неприменимо/);
    expect(output()).not.toBe("!".repeat(DEFAULT_PASSWORD.length));
    expect(screen.getByRole("button", {name:"Скопировать"})).toBeDisabled();
    type("Допустимые спецсимволы", "!@");
    click("Обновить правило");
    await screen.findByText("Применено правило");
    expect(screen.getByRole("button", {name:"Скопировать"})).toBeEnabled();
    expect(ruleFor(useStore.getState().session!.doc, domain)?.allowedSymbols).toBe("!@");
  });

  it("shows saved domains only on request, pages the list and removes a selected rule without affecting its neighbour", async () => {
    await start();
    const records = Array.from({ length:1000 }, (_,i) => ({ id:"host-" + String(i).padStart(4,"0") + ".example.org",
      rev:1, updatedAt:"2026-04-04T00:00:00.000Z", deletedAt:null, deviceId:device, options:{...DEFAULT_PASSWORD, length:29} }));
    await act(async () => {
      await commitDoc(doc => ({ ...doc, generatorRules:[
        ...records, { ...records[0]!, id:"retired.example.org", deletedAt:"2026-04-05T00:00:00.000Z" },
      ] }));
    });
    const chosen = records.at(-1)!.id;
    expect(document.body.innerText ?? document.body.textContent).not.toContain(chosen);
    click("Сохранённые правила: 1000");
    expect(document.querySelectorAll(".pick-item")).toHaveLength(40);
    click("Дальше по списку");
    type("Найти домен", "RETIRED");
    expect(screen.getByText("Такого правила нет")).toBeInTheDocument();
    type("Найти домен", "0999");
    expect(document.querySelectorAll(".pick-item")).toHaveLength(1);
    click(chosen);
    expect(screen.getByLabelText("Правило для сайта")).toHaveValue(chosen);
    expect(output()).toHaveLength(29);
    click("Удалить правило");
    await waitFor(() => expect(ruleFor(useStore.getState().session!.doc, chosen)).toBeUndefined());
    expect(ruleFor(useStore.getState().session!.doc, records.at(-2)!.id)?.length).toBe(29);
    expect(localStorage.getItem(key)).not.toContain("example.org");
  });

  it("keeps an in-progress rule across unrelated saves and exposes concurrent changes before a replacement", async () => {
    await start();
    type("Правило для сайта", domain);
    type("Допустимые спецсимволы", "!?");
    await act(async () => { await commitDoc(d => saveRule(d, "second.example", DEFAULT_PASSWORD, device)); });
    expect(screen.getByLabelText("Допустимые спецсимволы")).toHaveValue("!?");
    await act(async () => { await commitDoc(d => saveRule(d, domain, { ...DEFAULT_PASSWORD, allowedSymbols: "#" }, "phone")); });
    expect(screen.getByText(/Правило изменилось/)).toBeInTheDocument();
    expect(screen.getByLabelText("Допустимые спецсимволы")).toHaveValue("!?");
    click("Применить новую версию");
    await waitFor(() => expect(screen.getByLabelText("Допустимые спецсимволы")).toHaveValue("#"));
  });
});
