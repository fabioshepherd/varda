import { Button, Modal, Spinner, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { useLayoutEffect, useRef, useState } from "react";
import { useContainerLogs } from "../api/queries";
import { actionErrorText } from "../components/ActionResult";

/**
 * Log di un container (sola lettura, anche per quelli esclusi): ultime 100 o 500 righe,
 * `<pre>` che parte dal fondo, "Rileggi" per aggiornare. Gli errori dell'agente stanno
 * dentro la finestra.
 */
export function ContainerLogs({ name, isOpen, onOpenChange }: { name: string; isOpen: boolean; onOpenChange: (open: boolean) => void }) {
  const [lines, setLines] = useState<100 | 500>(100);
  const logs = useContainerLogs(name, lines, isOpen);
  const ref = useRef<HTMLPreElement>(null);
  const text = logs.data?.text;
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [text]);

  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={onOpenChange}>
      <Modal.Container size="lg" scroll="inside">
        <Modal.Dialog aria-label={`Log di ${name}`}>
          <Modal.CloseTrigger aria-label="Chiudi il log" />
          <Modal.Header className="gap-2">
            <Modal.Heading>Log di {name}</Modal.Heading>
            <div className="flex items-center gap-2">
              <ToggleButtonGroup
                aria-label="Numero di righe"
                selectionMode="single"
                disallowEmptySelection
                selectedKeys={new Set([String(lines)])}
                onSelectionChange={(keys) => {
                  const next = [...keys][0];
                  if (next === "100" || next === "500") setLines(Number(next) as 100 | 500);
                }}
              >
                <ToggleButton id="100" aria-label="100">
                  100
                </ToggleButton>
                <ToggleButton id="500" aria-label="500">
                  <ToggleButtonGroup.Separator />
                  500
                </ToggleButton>
              </ToggleButtonGroup>
              <Button size="sm" variant="secondary" isDisabled={logs.isFetching} onPress={() => void logs.refetch()}>
                {logs.isFetching && <Spinner size="sm" color="current" />}
                Rileggi
              </Button>
            </div>
          </Modal.Header>
          <Modal.Body>
            {logs.isError ? (
              <p role="alert" className="text-danger-soft-foreground">
                {actionErrorText(logs.error)}
              </p>
            ) : (
              <>
                {logs.data?.truncated && <p className="mb-2 text-xs text-muted">Mostrate solo le ultime 256 KiB.</p>}
                <pre
                  ref={ref}
                  tabIndex={0}
                  aria-label={`Log di ${name}`}
                  className="max-h-[55vh] min-h-40 overflow-auto rounded-2xl bg-default p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere outline-none focus-visible:focus-ring"
                >
                  {logs.data ? logs.data.text || "Nessun output." : "Lettura in corso…"}
                </pre>
              </>
            )}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
