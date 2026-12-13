import { AlertDialog, Button, Spinner, toast } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { ActionFailedError, ApiError, apiPost } from "../../api/client";
import { libraryKey, useApiMutation } from "../../api/queries";
import type { ActionResult, DeletePreview, LibraryDeleteRequest } from "../../api/types";
import { actionErrorText, showActionError } from "../../components/ActionResult";
import { formatBytes } from "../../format";

/** Cosa si vuole cancellare: mai percorsi, solo sezione, nome e (se serve) stagione. */
export interface DeleteTarget {
  section: string;
  name: string;
  season: string | null;
}

export const QBIT_DOWN_TEXT = "qBittorrent non raggiungibile: nulla è stato cancellato";

const targetLabel = (t: DeleteTarget) => (t.season ? `${t.name} · ${t.season}` : t.name);

const previewBody = (t: DeleteTarget) => ({ section: t.section, name: t.name, ...(t.season ? { season: t.season } : {}) });

/**
 * Conferma della cancellazione dalla libreria. All'apertura chiede l'anteprima (POST, mai in
 * cache) e abilita "Cancella" solo quando è arrivata. `onClose(true)` se la cancellazione è
 * stata tentata (riuscita o con `ok: false`), `onClose(false)` se si annulla.
 */
export function DeleteDialog({ target, onClose }: { target: DeleteTarget | null; onClose: (deleted: boolean) => void }) {
  // Durante la cancellazione la finestra non si chiude: altrimenti toast e rilettura andrebbero persi.
  const [busy, setBusy] = useState(false);
  return (
    <AlertDialog.Backdrop
      isOpen={target !== null}
      onOpenChange={(o) => !o && !busy && onClose(false)}
      isKeyboardDismissDisabled={busy}
    >
      <AlertDialog.Container size="sm">
        <AlertDialog.Dialog>{target && <DeleteBody target={target} onClose={onClose} onBusy={setBusy} />}</AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}

function DeleteBody({ target, onClose, onBusy }: { target: DeleteTarget; onClose: (deleted: boolean) => void; onBusy: (busy: boolean) => void }) {
  const client = useQueryClient();
  const preview = useQuery({
    queryKey: ["library-preview", target.section, target.name, target.season] as const,
    queryFn: () => apiPost<DeletePreview>("/actions/library/preview", previewBody(target)),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const del = useApiMutation<ActionResult, LibraryDeleteRequest>("/actions/library/delete");
  const [refusal, setRefusal] = useState<string | null>(null);
  const fired = useRef(false);

  const loading = preview.isFetching;
  const data = loading ? undefined : preview.data;
  const error = loading ? null : preview.error;
  const label = targetLabel(target);

  const confirm = () => {
    if (!data || fired.current) return;
    fired.current = true;
    setRefusal(null);
    onBusy(true);
    const { section, name, season } = target;
    del.mutate(
      { section, name, ...(season ? { season } : {}), torrents: data.torrents.map((t) => t.hash) },
      {
        onSuccess: () => {
          onBusy(false);
          toast.success(`Cancellato: ${label}`);
          void client.invalidateQueries({ queryKey: libraryKey });
          onClose(true);
        },
        onError: (err) => {
          onBusy(false);
          if (err instanceof ActionFailedError) {
            // i torrent possono essere già stati tolti: la libreria va riletta comunque
            showActionError(`Cancellazione di ${label} non completata`, err);
            void client.invalidateQueries({ queryKey: libraryKey });
            onClose(true);
            return;
          }
          fired.current = false;
          setRefusal(err instanceof ApiError && err.status === 502 ? QBIT_DOWN_TEXT : actionErrorText(err));
          if (err instanceof ApiError && err.status === 409) void preview.refetch();
        },
      },
    );
  };

  const errorText = error ? (error instanceof ApiError && error.status === 502 ? QBIT_DOWN_TEXT : actionErrorText(error)) : null;
  const title = data ? `Cancellare ${label} (${formatBytes(data.size_bytes)})?` : `Cancellare ${label}?`;

  return (
    <>
      <AlertDialog.Header>
        <AlertDialog.Icon status="danger" />
        <AlertDialog.Heading>{title}</AlertDialog.Heading>
      </AlertDialog.Header>
      <AlertDialog.Body className="flex flex-col gap-3 text-sm">
        {loading && (
          <p className="flex items-center gap-2 text-muted" role="status">
            <Spinner size="sm" />
            Controllo i torrent coinvolti…
          </p>
        )}
        {errorText && (
          <p role="alert" className="text-danger">
            {errorText}
          </p>
        )}
        {refusal && (
          <p role="alert" className="text-danger">
            {refusal}
          </p>
        )}
        {data && (
          <>
            <p className="text-muted">I file vengono cancellati dal disco: non si torna indietro.</p>
            {data.torrents.length > 0 && (
              <div className="flex flex-col gap-1">
                <p>Verrà tolto da qBittorrent anche:</p>
                <ul className="flex list-disc flex-col gap-1 ps-5">
                  {data.torrents.map((t) => (
                    <li key={t.hash}>
                      <span className="break-all font-medium">{t.name}</span>
                      {t.covers_more && (
                        <span className="block text-warning">questo torrent contiene anche altri file della serie: smetterà di condividerli</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </AlertDialog.Body>
      <AlertDialog.Footer>
        <Button variant="tertiary" autoFocus isDisabled={del.isPending} onPress={() => onClose(false)}>
          Annulla
        </Button>
        {error && (
          <Button variant="secondary" onPress={() => void preview.refetch()}>
            Riprova
          </Button>
        )}
        <Button variant="danger" isDisabled={!data || del.isPending} onPress={confirm}>
          Cancella
        </Button>
      </AlertDialog.Footer>
    </>
  );
}
