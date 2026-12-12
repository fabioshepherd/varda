import "@testing-library/jest-dom/vitest";
import { toastQueue } from "@heroui/react";
import { cleanup } from "@testing-library/react";
import { UNSTABLE_ToastQueue } from "react-aria-components/Toast";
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

/**
 * Toglie subito tutti i toast. La coda di HeroUI è globale e `toast.clear()` li lascia montati
 * per l'animazione d'uscita (300 ms): il test successivo li vedrebbe ancora (CI rossa a caso su
 * `queryByText(...)).not.toBeInTheDocument()`). `destroy()` ferma timer e uscite in corso, poi
 * il `clear()` di React Aria svuota la coda senza animazione. Test in `setup.test.tsx`.
 */
function removeAllToasts() {
  toastQueue.destroy(); // la coda di `toast()`
  UNSTABLE_ToastQueue.prototype.clear.call(toastQueue.getQueue());
}

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  cleanup();
  window.location.hash = "";
  sessionStorage.clear(); // ultimo job seguito (JobLog)
  localStorage.clear(); // avvisi chiusi (esito del firewall)
  removeAllToasts();
  server.resetHandlers();
});
afterAll(() => server.close());

// Tabs (React Aria) aspetta la fine delle animazioni: jsdom non ha getAnimations.
if (!Element.prototype.getAnimations) {
  Element.prototype.getAnimations = () => [];
}
