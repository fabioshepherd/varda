import type { FirewallPreview } from "../../api/types";
import { SectionTitle } from "../../components/Card";

/**
 * Anteprima di una modifica: cosa cambia in parole, il comando esatto che l'agente eseguirà
 * (`argv`, elenco fisso, mai una stringa di shell) e l'uscita di `ufw --dry-run`.
 */
export function PreviewPanel({ summary, preview }: { summary: string; preview: FirewallPreview }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-base font-medium text-foreground">{summary}</p>
      <section className="flex flex-col gap-1.5" aria-labelledby="fw-preview-argv">
        <SectionTitle id="fw-preview-argv">Comando</SectionTitle>
        <code className="block rounded-2xl bg-default px-3 py-2 font-mono text-sm text-foreground wrap-break-word">{preview.argv.join(" ")}</code>
      </section>
      <section className="flex flex-col gap-1.5" aria-labelledby="fw-preview-dry">
        <SectionTitle id="fw-preview-dry">Prova senza applicare (ufw --dry-run)</SectionTitle>
        <pre className="max-h-64 overflow-auto rounded-2xl bg-default px-3 py-2 font-mono text-xs whitespace-pre-wrap wrap-break-word text-foreground">
          {preview.dry_run_output.trimEnd() || "(nessuna uscita)"}
        </pre>
      </section>
    </div>
  );
}
