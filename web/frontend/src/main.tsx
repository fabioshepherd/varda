import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { shouldRetry } from "./api/queries";
import { Providers } from "./Providers";
import "./styles.css";

const client = new QueryClient({ defaultOptions: { queries: { retry: shouldRetry } } });

/**
 * Solo in sviluppo: `?mock=<scenario>` avvia MSW nel browser con uno scenario finto
 * (`src/mocks/`). In produzione `import.meta.env.DEV` è falso e il ramo sparisce dal bundle.
 */
async function startDevMock() {
  if (!import.meta.env.DEV) return;
  const scenario = new URLSearchParams(location.search).get("mock");
  if (scenario === null) return;
  const { isScenario } = await import("./mocks/scenarios");
  if (!isScenario(scenario)) return;
  const { startMock } = await import("./mocks/browser");
  await startMock(scenario);
}

await startDevMock();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <Providers>
        <App />
      </Providers>
    </QueryClientProvider>
  </StrictMode>,
);
