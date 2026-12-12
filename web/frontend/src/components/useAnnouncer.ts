import { useCallback, useEffect, useRef, useState } from "react";

/** Pausa fra lo svuotamento della regione e il nuovo testo: abbastanza perché i lettori di schermo vedano un cambio. */
export const ANNOUNCE_GAP_MS = 100;

/**
 * Testo per una regione live cortese sempre montata. Ogni annuncio prima svuota la regione,
 * poi mette il testo: così anche lo stesso testo una seconda volta viene letto. Di due
 * annunci ravvicinati vale l'ultimo.
 */
export function useAnnouncer() {
  const [text, setText] = useState("");
  const timer = useRef<number | undefined>(undefined);

  const announce = useCallback((next: string) => {
    window.clearTimeout(timer.current);
    setText("");
    timer.current = window.setTimeout(() => setText(next), ANNOUNCE_GAP_MS);
  }, []);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  return { text, announce };
}
