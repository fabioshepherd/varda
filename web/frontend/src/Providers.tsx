import { I18nProvider } from "@heroui/react";
import type { ReactNode } from "react";

/** Contesto comune all'app e ai test: lingua italiana per React Aria (numeri, annunci). */
export function Providers({ children }: { children: ReactNode }) {
  return <I18nProvider locale="it-IT">{children}</I18nProvider>;
}
