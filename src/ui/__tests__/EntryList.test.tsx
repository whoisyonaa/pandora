// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Entry } from "../../core/types";
import { blankEntry } from "../../core/vault";
import { EntryList } from "../vault/EntryList";

const fixture = blankEntry("synthetic");
const rows = Array.from({ length: 5_000 }, (_, i) => ({ ...fixture, id: "id-" + i, title: "Example " + i }));
const active = (list: HTMLElement) => document.getElementById(list.getAttribute("aria-activedescendant") ?? "")!;
const key = (list: HTMLElement, value: string) => fireEvent.keyDown(list, { key: value });

function DesktopList({ selected, scope = "" }: { selected: number; scope?: string }) {
  const [id, set] = useState(rows[selected]?.id ?? null);
  return <EntryList entries={rows} selectedId={id} scope={scope} onOpen={(entry: Entry) => set(entry.id)} />;
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("Bounded vault lists", () => {
  it("distinguishes same-name restores without changing content or using any secret as the label", () => {
    const old = { ...fixture, title: "Atlas", username: "qa", id: "old", createdAt: "2025-01-01T00:00:00Z",
      password: "old-qa-secret", notes: "old-qa-private-note" };
    const copy = { ...old, username: " qa ", id: "copy", createdAt: "2026-01-01T00:00:00Z", password: "new-qa-secret" };
    const distinct = { ...copy, username: "admin", id: "other" };
    const open = vi.fn();
    const { rerender } = render(<EntryList entries={[copy, distinct, old]} selectedId={null} onOpen={open} />);
    const list = screen.getByRole("listbox");
    const labels = () => [...list.querySelectorAll(".entry-similar")].map(el => el.textContent);
    expect(labels()).toEqual(["2/2", "1/2"]);
    expect(list.innerHTML).not.toMatch(/qa-secret|qa-private-note/);
    expect(screen.getAllByText("Atlas")).toHaveLength(3);
    fireEvent.click(screen.getByLabelText(/Похожие записи в этом списке: 2 из 2, по дате создания/));
    expect(open).toHaveBeenCalledWith(copy);
    rerender(<EntryList entries={[old, copy]} selectedId={null} onOpen={open} scope="oldest" />);
    expect(labels()).toEqual(["1/2", "2/2"]);
    rerender(<EntryList entries={[copy, distinct]} selectedId={null} onOpen={open} scope="filtered" />);
    expect(labels()).toHaveLength(0);
  });

  it("uses the visible host for empty logins and keeps equal creation times deterministic", () => {
    const original = { ...fixture, title: "Portal", username: "", url: "https://qa.test/one", id: "a" };
    const sibling = { ...original, url: "https://qa.test/two", id: "b" };
    const other = { ...original, url: "https://other.test", id: "c" };
    render(<EntryList entries={[sibling, other, original]} selectedId={null} onOpen={vi.fn()} />);
    expect(screen.getByLabelText(/Похожие записи в этом списке: 1 из 2, по дате создания/).closest("li")).toHaveAttribute("id", "entry-a");
    expect(screen.getByLabelText(/Похожие записи в этом списке: 2 из 2, по дате создания/).closest("li")).toHaveAttribute("id", "entry-b");
    expect(screen.getAllByText("qa.test")).toHaveLength(2);
  });

  it("does not mount the entire vault; Home/End and page changes reveal one active option with its absolute position", async () => {
    const { rerender } = render(<DesktopList selected={4_612} />);
    const list = screen.getByRole("listbox");
    expect(list.querySelectorAll(".entry-row").length).toBeLessThan(40);
    expect(active(list)).toHaveAttribute("aria-posinset", "4613");
    expect(active(list)).toHaveAttribute("aria-setsize", "5000");
    key(list, "End");
    expect(active(list)).toHaveAttribute("aria-posinset", "5000");
    key(list, "PageUp");
    expect(active(list)).toHaveAttribute("aria-posinset", "4990");
    key(list, "Home");
    expect(active(list)).toHaveAttribute("aria-posinset", "1");
    expect(list.scrollTop).toBe(0);
    key(list, "ArrowDown");
    expect(active(list)).toHaveAttribute("aria-posinset", "2");
    expect(list).toHaveFocus();
    list.scrollTop = 2_000 * 64;
    fireEvent.scroll(list);
    await waitFor(() => expect(screen.queryByText("Example 2000")).not.toBeNull());
    expect(list).not.toHaveAttribute("aria-activedescendant");
    rerender(<DesktopList selected={4_612} scope="new search" />);
    expect(list.scrollTop).toBe(0);
    expect(screen.getByText("Example 0")).toBeInTheDocument();
    expect(list.querySelectorAll(".entry-row").length).toBeLessThan(40);
  });

  it("tracks the phone's outer scroller and lets a physical keyboard navigate before opening", async () => {
    const open = vi.fn();
    const actions = vi.fn();
    render(<div className="mob-page-body"><EntryList entries={rows} selectedId={null} onOpen={open} onLongPress={actions}/></div>);
    const list = screen.getByRole("listbox");
    const scroller = list.parentElement!;
    vi.spyOn(list, "getBoundingClientRect").mockImplementation(() => ({top: 110 - scroller.scrollTop} as DOMRect));
    scroller.scrollTop = 110 + 2_200 * 64;
    fireEvent.scroll(scroller);
    await waitFor(() => expect(screen.queryByText("Example 2200")).not.toBeNull());
    expect(list.scrollTop).toBe(0);
    key(list, "End");
    expect(open).not.toHaveBeenCalled();
    expect(active(list)).toHaveAttribute("aria-posinset", "5000");
    key(list, "ContextMenu");
    expect(actions).toHaveBeenCalledWith(rows.at(-1));
    key(list, "Enter");
    expect(open).toHaveBeenCalledExactlyOnceWith(rows.at(-1));
  });

  it("does not point to removed or filtered entries and does not manufacture gaps on short lists", () => {
    const open = vi.fn();
    const { rerender } = render(<EntryList entries={rows} selectedId="id-3000" onOpen={open} />);
    rerender(<EntryList entries={rows.slice(0, 4)} selectedId="id-3000" onOpen={open} scope="short" />);
    expect(screen.getByRole("listbox")).not.toHaveAttribute("aria-activedescendant");
    expect(screen.getAllByRole("option")).toHaveLength(4);
    expect(document.querySelector(".entry-list [aria-hidden=true][role=presentation]")).toBeNull();
    fireEvent.click(screen.getByText("Example 2"));
    expect(open).toHaveBeenCalledExactlyOnceWith(rows[2]);
  });
});
