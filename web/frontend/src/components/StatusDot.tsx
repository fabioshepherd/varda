import { cn } from "@heroui/react";

export type Tone = "success" | "warning" | "danger" | "default";

const BG: Record<Tone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  default: "bg-muted",
};

/**
 * Pallino di stato. Il colore non deve essere l'unica informazione: senza `label` il pallino è
 * decorativo e lo stato va scritto accanto (es. in un `Chip`).
 */
export function StatusDot({ tone, label, className }: { tone: Tone; label?: string; className?: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center", className)}>
      <span aria-hidden="true" className={cn("size-2 rounded-full", BG[tone])} />
      {label && <span className="sr-only">{label}</span>}
    </span>
  );
}
