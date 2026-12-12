import { I18nProvider, Toast } from "@heroui/react";
import type { ReactNode } from "react";
import { JobsProvider } from "./components/JobLog";

/**
 * Contesto comune all'app e ai test (dentro `QueryClientProvider`): lingua italiana per
 * React Aria, job seguiti col loro log (Task 14), regione dei toast per gli esiti brevi.
 */
export function Providers({ jobPollMs, children }: { jobPollMs?: number; children: ReactNode }) {
  return (
    <I18nProvider locale="it-IT">
      <JobsProvider pollMs={jobPollMs}>{children}</JobsProvider>
      <Toast.Provider placement="bottom end" aria-label="Notifiche" />
    </I18nProvider>
  );
}
