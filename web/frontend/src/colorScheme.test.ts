import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/**
 * `public/color-scheme.js` si carica in <head> prima di tutto (niente lampo del tema
 * sbagliato) e segue dal vivo prefers-color-scheme. Qui lo eseguiamo come fa il browser.
 */
const script = readFileSync(resolve(__dirname, "../public/color-scheme.js"), "utf8");
const html = readFileSync(resolve(__dirname, "../index.html"), "utf8");

function fakeMedia(dark: boolean) {
  const listeners = new Set<() => void>();
  const media = {
    matches: dark,
    media: "(prefers-color-scheme: dark)",
    addEventListener: (_: string, cb: () => void) => listeners.add(cb),
    removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
  };
  const switchTo = (next: boolean) => {
    media.matches = next;
    listeners.forEach((cb) => cb());
  };
  return { media, switchTo };
}

function run(dark: boolean) {
  const fake = fakeMedia(dark);
  const win = { matchMedia: (q: string) => (q === fake.media.media ? fake.media : { matches: false }) };
  new Function("window", "document", script)(win, document);
  return fake;
}

const root = document.documentElement;

describe("color-scheme.js", () => {
  afterEach(() => {
    root.className = "";
    root.removeAttribute("data-theme");
  });

  it("is loaded in <head>, blocking, before the app", () => {
    const head = html.slice(0, html.indexOf("</head>"));
    expect(head).toMatch(/<script src="\/color-scheme\.js"><\/script>/);
    expect(html.indexOf("color-scheme.js")).toBeLessThan(html.indexOf("/src/main.tsx"));
  });

  it("applies the browser's scheme at once", () => {
    run(true);
    expect(root).toHaveClass("dark");
    expect(root).toHaveAttribute("data-theme", "dark");
  });

  it("follows a live switch without reload", () => {
    const { switchTo } = run(false);
    expect(root).toHaveClass("light");
    switchTo(true);
    expect(root).toHaveClass("dark");
    expect(root).not.toHaveClass("light");
    expect(root).toHaveAttribute("data-theme", "dark");
    switchTo(false);
    expect(root).toHaveClass("light");
    expect(root).not.toHaveClass("dark");
  });
});
