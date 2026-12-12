import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ANNOUNCE_GAP_MS, useAnnouncer } from "./useAnnouncer";

describe("useAnnouncer", () => {
  afterEach(() => vi.useRealTimers());

  it("sets the text after clearing the region, so the same text is read again", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useAnnouncer());
    act(() => result.current.announce("Modifica applicata: conferma entro 2 minuti"));
    expect(result.current.text).toBe("");
    await act(() => vi.advanceTimersByTimeAsync(ANNOUNCE_GAP_MS));
    expect(result.current.text).toBe("Modifica applicata: conferma entro 2 minuti");
    // stesso testo una seconda volta: la regione si svuota prima di riceverlo
    act(() => result.current.announce("Modifica applicata: conferma entro 2 minuti"));
    expect(result.current.text).toBe("");
    await act(() => vi.advanceTimersByTimeAsync(ANNOUNCE_GAP_MS));
    expect(result.current.text).toBe("Modifica applicata: conferma entro 2 minuti");
  });

  it("only the last of two quick announcements is set", async () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useAnnouncer());
    act(() => {
      result.current.announce("primo");
      result.current.announce("secondo");
    });
    await act(() => vi.advanceTimersByTimeAsync(ANNOUNCE_GAP_MS));
    expect(result.current.text).toBe("secondo");
  });
});
