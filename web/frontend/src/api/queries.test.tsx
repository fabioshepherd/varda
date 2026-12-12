import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { overview } from "../test/fixtures";
import { server } from "../test/handlers";
import { makeClient } from "../test/render";
import { ActionFailedError, ApiError } from "./client";
import { OVERVIEW_REFETCH_MS, useApiMutation, useOverview } from "./queries";

function countOverviewCalls() {
  const calls = { n: 0 };
  server.use(
    http.get("/api/overview", () => {
      calls.n += 1;
      return HttpResponse.json(overview);
    }),
  );
  return calls;
}

function wrapperFor(client = makeClient()) {
  return {
    client,
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  };
}

describe("useOverview", () => {
  afterEach(() => vi.useRealTimers());

  it("refetches every 30 s", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = countOverviewCalls();
    const { wrapper } = wrapperFor();
    renderHook(() => useOverview(), { wrapper });
    await waitFor(() => expect(calls.n).toBe(1));
    expect(OVERVIEW_REFETCH_MS).toBe(30_000);
    await act(() => vi.advanceTimersByTimeAsync(29_000));
    expect(calls.n).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(1_500));
    await waitFor(() => expect(calls.n).toBe(2));
  });

  it("takes the refetch interval as a parameter", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = countOverviewCalls();
    const { wrapper } = wrapperFor();
    renderHook(() => useOverview(5_000), { wrapper });
    await waitFor(() => expect(calls.n).toBe(1));
    await act(() => vi.advanceTimersByTimeAsync(5_500));
    await waitFor(() => expect(calls.n).toBe(2));
  });

  it("refetches when the window gets the focus back", async () => {
    const calls = countOverviewCalls();
    const { wrapper } = wrapperFor();
    renderHook(() => useOverview(), { wrapper });
    await waitFor(() => expect(calls.n).toBe(1));
    act(() => {
      window.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(calls.n).toBe(2));
  });
});

describe("useApiMutation", () => {
  it("posts JSON and invalidates the overview", async () => {
    let body: unknown;
    server.use(
      http.post("/api/actions/reboot", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ ok: true });
      }),
    );
    const calls = countOverviewCalls();
    const { wrapper } = wrapperFor();
    const { result } = renderHook(() => ({ ov: useOverview(), reboot: useApiMutation<{ ok: boolean }>("/actions/reboot") }), {
      wrapper,
    });
    await waitFor(() => expect(calls.n).toBe(1));
    await act(() => result.current.reboot.mutateAsync({}));
    expect(body).toEqual({});
    await waitFor(() => expect(calls.n).toBe(2));
  });

  it("a result with ok: false is an error, never a success", async () => {
    server.use(http.post("/api/actions/reboot", () => HttpResponse.json({ ok: false, message: "shutdown: rifiutato", audit_id: 3 })));
    const { wrapper } = wrapperFor();
    const onSuccess = vi.fn();
    const onError = vi.fn();
    const { result } = renderHook(() => useApiMutation<{ ok: boolean }>("/actions/reboot"), { wrapper });
    act(() => result.current.mutate({}, { onSuccess, onError }));
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(onSuccess).not.toHaveBeenCalled();
    const err = onError.mock.calls[0]![0];
    expect(err).toBeInstanceOf(ActionFailedError);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.detail).toBe("shutdown: rifiutato");
  });

  it("results without an ok field (jobs, firewall) are untouched", async () => {
    server.use(http.post("/api/actions/apt-upgrade", () => HttpResponse.json({ id: "j1", state: "in_corso" })));
    const { wrapper } = wrapperFor();
    const { result } = renderHook(() => useApiMutation<{ id: string }>("/actions/apt-upgrade"), { wrapper });
    await expect(act(() => result.current.mutateAsync({}))).resolves.toEqual({ id: "j1", state: "in_corso" });
  });
});
