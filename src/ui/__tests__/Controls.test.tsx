// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SecretField, Segmented } from "../primitives";
import { Sheet } from "../Sheet";
import { CodeEditor } from "../vault/BackupCodes";

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("Keyboard and short-lived secret controls", () => {
  it("has one tab stop and follows selection when moving between options with arrows, Home and End", () => {
    const Group = () => {
      const [value, setValue] = useState("b");
      return <Segmented label="Параметр" options={["a", "b", "c", "d"].map((v) => ({ value:v, label:v }))} value={value} onChange={setValue}/>;
    };
    render(<Group />);
    const buttons = screen.getAllByRole("radio");
    expect(buttons.map((button) => button.tabIndex)).toEqual([-1, 0, -1, -1]);
    buttons[1]!.focus();
    for (const [key, expected] of [["ArrowRight", "c"], ["End", "d"], ["ArrowDown", "a"], ["ArrowLeft", "d"], ["Home", "a"], ["ArrowUp", "d"]]) {
      fireEvent.keyDown(document.activeElement!, { key });
      const selected = screen.getByRole("radio", { checked: true });
      expect(selected).toHaveTextContent(expected!);
      expect(selected).toHaveFocus();
      expect(selected.tabIndex).toBe(0);
    }
  });

  it("masks exposed text after timeout, background, focus loss or submission", () => {
    vi.useFakeTimers();
    const field = <SecretField label="Тестовый ключ" value="sample" readOnly />;
    const { rerender } = render(field);
    const input = screen.getByLabelText("Тестовый ключ");
    const reveal = () => {
      fireEvent.click(screen.getByRole("button", { name: "Показать: Тестовый ключ" }));
      expect(input).toHaveAttribute("type", "text");
    };
    reveal();
    fireEvent.blur(window);
    expect(input).toHaveAttribute("type", "password");
    reveal();
    fireEvent(document, new Event("visibilitychange"));
    expect(input).toHaveAttribute("type", "password");
    reveal();
    act(() => { vi.advanceTimersByTime(20_001); });
    expect(input).toHaveAttribute("type", "password");
    reveal();
    rerender(<SecretField label="Тестовый ключ" value="sample" disabled readOnly/>);
    expect(input).toHaveAttribute("type", "password");
    rerender(field);
    expect(input).toHaveAttribute("type", "password");
  });

  it("isolates nested sheets, skips hidden controls and restores focus even after an autoFocus child", () => {
    function Layers() {
      const [outer, showOuter] = useState(false);
      const [inner, showInner] = useState(false);
      return <div id="root">
        <button onClick={() => showOuter(true)}>Открыть файл</button>
        <Sheet open={outer} title="Проверка" onClose={() => showOuter(false)}>
          <input type="file" hidden />
          <input disabled />
          <button onClick={() => showInner(true)}>Сверить</button>
          <Sheet open={inner} title="Подтверждение" onClose={() => showInner(false)}>
            <input aria-label="Подтвердите" autoFocus/>
            <button>Принять</button>
          </Sheet>
        </Sheet>
      </div>;
    }
    render(<Layers/>);
    const root = document.getElementById("root")!;
    const opener = screen.getByText("Открыть файл");
    opener.focus();
    fireEvent.click(opener);
    const compare = screen.getByText("Сверить");
    expect(compare).toHaveFocus();
    expect(root).toHaveAttribute("inert");
    fireEvent.click(compare);
    const outerLayer = compare.closest(".sheet-root")!;
    expect(outerLayer).toHaveAttribute("inert");
    const confirm = screen.getByLabelText("Подтвердите");
    expect(confirm).toHaveFocus();
    fireEvent.keyDown(confirm, { key: "Escape" });
    expect(screen.queryByLabelText("Подтвердите")).toBeNull();
    expect(compare).toHaveFocus();
    expect(outerLayer).not.toHaveAttribute("inert");
    expect(root).toHaveAttribute("inert");
    fireEvent.keyDown(compare, { key: "Escape" });
    expect(opener).toHaveFocus();
    expect(root).not.toHaveAttribute("inert");
  });

  it("traps Tab when the current control disappears and does not undo unrelated inert state", () => {
    const content = (extra: boolean) => <div id="root" inert>
      <Sheet open onClose={() => undefined}>
        {extra && <input aria-label="Удаляемое поле"/>}
        <button>Сначала</button><button hidden>Пропустить</button><button>В конце</button>
      </Sheet>
    </div>;
    const { rerender, unmount } = render(content(true));
    const root = document.getElementById("root")!;
    expect(screen.getByLabelText("Удаляемое поле")).toHaveFocus();
    rerender(content(false));
    fireEvent.keyDown(document, { key: "Tab" });
    expect(screen.getByText("Сначала")).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(screen.getByText("В конце")).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(screen.getByText("Сначала")).toHaveFocus();
    unmount();
    expect(root).toHaveAttribute("inert");
  });

  it("hides the 2FA batch draft without discarding the user's work", () => {
    render(<CodeEditor set={() => undefined}/>);
    fireEvent.click(screen.getByRole("button", { name: "Добавить коды" }));
    const codes = screen.getByLabelText("Коды");
    fireEvent.change(codes, { target: { value: "code-one\ncode-two" } });
    fireEvent.click(screen.getByRole("button", { name: "Показать коды" }));
    expect(codes).not.toHaveClass("masked-codes");
    fireEvent.blur(window);
    expect(codes).toHaveClass("masked-codes");
    expect(codes).toHaveValue("code-one\ncode-two");
  });
});
