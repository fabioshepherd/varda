import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { Providers } from "../Providers";

/**
 * `refetchOnWindowFocus: false` di default: così i test dimostrano che è `useOverview` ad
 * attivarlo, non il default di TanStack Query.
 */
export function makeClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
}

/** Rende con un QueryClient nuovo (niente cache condivisa fra i test) e i provider dell'app. */
export function renderWithClient(ui: ReactElement, client = makeClient(), options: { jobPollMs?: number } = {}) {
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <Providers jobPollMs={options.jobPollMs}>{ui}</Providers>
      </QueryClientProvider>,
    ),
  };
}
