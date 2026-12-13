import { Alert, Chip, Tooltip } from "@heroui/react";
import { Button as AriaButton } from "react-aria-components";
import { useOverview } from "../api/queries";
import type { TodoItem, TodoLevel } from "../api/types";
import { blockElementId, blockHeadingId } from "./Card";

/** Colore e segno visibile per livello: il colore da solo non basta. */
const LEVEL: Record<TodoLevel, { color: "danger" | "warning" | "default"; label: string; mark: string }> = {
  critico: { color: "danger", label: "critico", mark: "‼" },
  avviso: { color: "warning", label: "avviso", mark: "!" },
  info: { color: "default", label: "informazione", mark: "" },
};

const HIGHLIGHT_MS = 1600;

/**
 * Testo breve per la striscia, dal tipo di voce (`id` dell'agente, `varda_azioni/todo.py`):
 * il testo completo dell'agente resta nel tooltip e nel nome accessibile.
 */
export function shortTodoText(item: Pick<TodoItem, "id" | "text">): string {
  if (item.id.startsWith("qbit-setup:")) return "qBittorrent da configurare";
  if (item.id === "reboot-required") return "Riavvio necessario";
  // "4 aggiornamenti apt (toccano Docker: …)", "RAM quasi piena (92 %)": via la parentesi finale
  return item.text.replace(/\s*\([^()]*\)$/, "");
}

/** Porta al blocco: scorre fino alla card, sposta il focus sul titolo e la evidenzia un attimo. */
export function goToBlock(block: string) {
  const card = document.getElementById(blockElementId(block));
  const heading = document.getElementById(blockHeadingId(block));
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  card?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  heading?.focus({ preventScroll: true });
  if (card) {
    card.dataset.highlight = "true";
    window.setTimeout(() => delete card.dataset.highlight, HIGHLIGHT_MS);
  }
}

/**
 * Striscia "Da fare": nascosta se vuota; ogni voce porta al blocco che la riguarda.
 * `onNavigate` (da App) cambia prima scheda; senza, va direttamente al blocco.
 */
export function TodoStrip({ onNavigate = goToBlock }: { onNavigate?: (block: string) => void }) {
  const { data } = useOverview();
  const todo = data?.todo ?? [];
  if (todo.length === 0) return null;

  const status = todo.some((t) => t.level === "critico")
    ? "danger"
    : todo.some((t) => t.level === "avviso")
      ? "warning"
      : "default";

  return (
    <Alert status={status} role="region" aria-label="Da fare" className="items-center py-3">
      <Alert.Content>
        <div className="flex items-center gap-x-3">
          <span className="shrink-0 text-sm font-semibold">Da fare</span>
          <ul className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            {todo.map((item) => {
              const short = shortTodoText(item);
              const chip = (
                <AriaButton
                  aria-label={`${item.text} (${LEVEL[item.level].label}): vai al blocco`}
                  className="cursor-(--cursor-interactive) rounded-2xl outline-none focus-visible:focus-ring data-[hovered=true]:opacity-80"
                  onPress={() => onNavigate(item.block)}
                >
                  <Chip color={LEVEL[item.level].color} variant="soft">
                    {LEVEL[item.level].mark && (
                      <span aria-hidden="true" className="ps-0.5 font-bold">
                        {LEVEL[item.level].mark}
                      </span>
                    )}
                    <Chip.Label>{short}</Chip.Label>
                  </Chip>
                </AriaButton>
              );
              return (
                <li key={item.id} className="flex">
                  {short === item.text ? (
                    chip
                  ) : (
                    <Tooltip delay={300}>
                      {chip}
                      {/* solo per gli occhi: il testo completo è già nel nome del pulsante,
                          come descrizione (aria-describedby del tooltip) si sentirebbe due volte */}
                      <Tooltip.Content>
                        <span aria-hidden="true">{item.text}</span>
                      </Tooltip.Content>
                    </Tooltip>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </Alert.Content>
    </Alert>
  );
}
