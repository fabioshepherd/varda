import "@testing-library/jest-dom/vitest";
import { toast } from "@heroui/react";
import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, vi } from "vitest";
import { server } from "./handlers";

// jsdom non implementa matchMedia (tema di sistema), scrollIntoView (striscia "Da fare")…
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }),
});
Element.prototype.scrollIntoView = vi.fn();
// …né ResizeObserver (indicatore delle schede, ScrollShadow).
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  window.location.hash = "";
  sessionStorage.clear(); // ultimo job seguito (JobLog)
  localStorage.clear(); // avvisi chiusi (esito del firewall)
  toast.clear();
  server.resetHandlers();
});
afterAll(() => server.close());

// Tabs (React Aria) aspetta la fine delle animazioni: jsdom non ha getAnimations.
if (!Element.prototype.getAnimations) {
  Element.prototype.getAnimations = () => [];
}
