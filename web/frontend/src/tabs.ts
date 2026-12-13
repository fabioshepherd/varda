import { useCallback, useEffect, useState } from "react";

/** Schede in alto (spec §5.5); l'id è anche l'ancora nell'indirizzo (`#sicurezza`). */
export const TABS = [
  { id: "panoramica", label: "Panoramica" },
  { id: "libreria", label: "Libreria" },
  { id: "sicurezza", label: "Sicurezza" },
  { id: "firewall", label: "Firewall" },
  { id: "storico", label: "Storico" },
] as const;

export type TabId = (typeof TABS)[number]["id"];

const TAB_IDS = new Set<string>(TABS.map((t) => t.id));

export function isTabId(value: string): value is TabId {
  return TAB_IDS.has(value);
}

/** Scheda che contiene un blocco (valori di `TodoItem.block`). */
export function tabForBlock(block: string): TabId {
  if (block === "libreria") return "libreria";
  if (block === "sicurezza") return "sicurezza";
  if (block === "firewall") return "firewall";
  if (block === "registro" || block.startsWith("storico")) return "storico";
  return "panoramica";
}

function tabFromHash(): TabId {
  const id = window.location.hash.replace(/^#/, "");
  return isTabId(id) ? id : "panoramica";
}

/**
 * Scheda attiva legata a `location.hash`: cambiarla aggiunge una voce alla cronologia, quindi
 * indietro e i segnalibri funzionano.
 */
export function useHashTab(): [TabId, (tab: TabId) => void] {
  const [tab, setTabState] = useState<TabId>(tabFromHash);
  useEffect(() => {
    const onHash = () => setTabState(tabFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const setTab = useCallback((next: TabId) => {
    if (`#${next}` !== window.location.hash) window.location.hash = next;
    setTabState(next);
  }, []);
  return [tab, setTab];
}
