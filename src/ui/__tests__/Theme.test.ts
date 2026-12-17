// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const styles = readFileSync("src/ui/styles.css", "utf8");
const editorial = readFileSync("src/ui/editorial.css", "utf8");

const style = document.createElement("style");
const root = document.documentElement;
const initial = { accent: root.dataset.accent, theme: root.dataset.theme };

beforeAll(() => {
  style.textContent = styles + "\n" + editorial;
  document.head.appendChild(style);
});
afterAll(() => {
  style.remove();
  for (const [name, value] of Object.entries(initial)) {
    if (value === undefined) delete root.dataset[name];
    else root.dataset[name] = value;
  }
});

type RGB = number[];
function solid(color: string): RGB {
  const raw = color.trim().slice(1);
  const hex = raw.length === 3 ? [...raw].map(c => c + c).join("") : raw;
  if (!/^[a-f0-9]{6}$/i.test(hex)) throw new Error("Expected a solid theme color: " + color);
  return hex.match(/../g)!.map(component => parseInt(component, 16));
}
function over(tint: string, background: RGB): RGB {
  const channels = tint.match(/[0-9.]+/g)?.map(Number);
  if (!channels || channels.length !== 4 || !tint.startsWith("rgba(")) throw new Error("Expected an RGBA tint");
  return background.map((value, i) => Math.round(value * (1 - channels[3]!) + channels[i]! * channels[3]!));
}
function light(color: RGB) {
  const [r, g, b] = color.map(n => n / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return .2126 * r! + .7152 * g! + .0722 * b!;
}
function ratio(first: RGB, second: RGB) {
  const [a, b] = [light(first), light(second)];
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}

describe("editorial theme", () => {
  it("keeps the primary phone navigation layout outside optional color-mix support", () => {
    // A top-level rule, not a nested @supports. The desktop integration
    // check also recomputes the actual mobile layout without that feature.
    const rules = [...(style.sheet?.cssRules ?? [])].filter((r): r is CSSStyleRule =>
      "selectorText" in r && r.selectorText === ".tabbar");
    const property = (name: string) => rules.flatMap(rule => rule.style.getPropertyValue(name) || []);
    expect(property("display")).toContain("grid");
    expect(property("position")).toContain("absolute");
    expect(property("bottom")).toContain("0");
    expect(property("grid-template-columns").some(s => /repeat\(4,\s*1fr\)/.test(s))).toBe(true);
    expect(property("padding").some(s => s.includes("--safe-bottom"))).toBe(true);
  });

  for (const theme of ["dark", "light"]) {
    it.each(["graphite", "mint", "sky", "amber", "rose"])(theme + " %s: contrasts for small text, values and actions", accent => {
      root.dataset.theme = theme;
      root.dataset.accent = accent;
      const computed = getComputedStyle(root);
      const read = (name: string) => computed.getPropertyValue("--" + name).trim();
      const color = (name: string) => solid(read(name));
      // WCAG 2.2 SC 1.4.3, 4.5:1 for normal text. This covers the named
      // solid/tinted surfaces, not all possible controls or device settings.
      for (const surface of ["bg", "bg-elev", "bg-raised", "bg-input"]) {
        const bg = color(surface);
        for (const name of ["text", "text-2", "text-3", "danger", "warn", "ok", "pw-digit", "pw-symbol", "accent"]) {
          for (const tint of ["", "hover", "active"]) {
            const background = tint ? over(read(tint), bg) : bg;
            expect(ratio(color(name), background), [name, surface, tint].join(" ")).toBeGreaterThanOrEqual(4.5);
          }
        }
        expect(ratio(color("danger"), over(read("danger-soft"), bg)), "warning labels").toBeGreaterThanOrEqual(4.5);
      }
      expect(ratio(color("critical"), color("critical-ink")), "warning button, badge and toast").toBeGreaterThanOrEqual(4.5);
      expect(ratio(color("accent"), color("accent-ink")), "primary button").toBeGreaterThanOrEqual(4.5);
    });
  }
});
