import { Button, FieldError, Form, Input, Label, Spinner, TextField, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { useState } from "react";
import { ApiError } from "../api/client";
import { useApiMutation, useSettings } from "../api/queries";
import type { ActionResult, MagnetRequest } from "../api/types";
import { showActionError, showResult } from "../components/ActionResult";
import { ConfirmDialog } from "../components/ConfirmDialog";


/** Nome leggibile del torrent (`dn=`), se il magnet lo porta. */
export function magnetName(uri: string): string | null {
  const q = uri.indexOf("?");
  if (q < 0) return null;
  try {
    return new URLSearchParams(uri.slice(q + 1)).get("dn")?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Aggiunta di un magnet, in cima alla card Download: campo a riga singola, le categorie
 * configurate sulla Pi (`settings.qbit_categories`, in ordine, la prima di partenza),
 * "Aggiungi" → conferma → agente. Il 400 dell'agente va sotto il campo. Finché la panoramica
 * non arriva non ci sono categorie: niente scelta e "Aggiungi" disabilitato.
 */
export function MagnetForm() {
  const categories = useSettings()?.qbit_categories ?? [];
  const [uri, setUri] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  // la scelta vale finché la categoria esiste ancora; altrimenti la prima configurata
  const category = categories.find((c) => c.key === chosen) ?? categories[0];
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const add = useApiMutation<ActionResult, MagnetRequest>("/actions/magnet");
  const value = uri.trim();
  const name = magnetName(value);

  const submit = () => {
    if (!category) return;
    const { label } = category;
    const body: MagnetRequest = { uri: value, kind: category.key };
    add.mutate(body, {
      onSuccess: (result) => {
        showResult(result, `Torrent aggiunto in ${label}`);
        if (result.ok) setUri("");
      },
      onError: (err) => {
        if (err instanceof ApiError && err.status === 400) setError(err.detail);
        else showActionError("Torrent non aggiunto", err);
      },
    });
  };

  return (
    <>
      <Form
        aria-label="Aggiungi un magnet"
        className="flex flex-wrap items-start gap-2 pb-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (value && category) setConfirming(true);
        }}
      >
        <TextField
          className="min-w-48 flex-1"
          value={uri}
          onChange={(v) => {
            setUri(v);
            setError(null);
          }}
          isInvalid={error !== null}
          autoComplete="off"
          spellCheck="false"
        >
          <Label className="sr-only">Magnet</Label>
          <Input variant="secondary" placeholder="magnet:?xt=urn:btih:…" className="w-full" />
          <FieldError className="break-words">{error}</FieldError>
        </TextField>
        {category && (
          <ToggleButtonGroup
            aria-label="Categoria"
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={new Set([category.key])}
            onSelectionChange={(keys) => {
              const next = [...keys][0];
              if (typeof next === "string") setChosen(next);
            }}
          >
            {categories.map((c, i) => (
              <ToggleButton key={c.key} id={c.key}>
                {i > 0 && <ToggleButtonGroup.Separator />}
                {c.label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        )}
        <Button type="submit" variant="secondary" isDisabled={!value || !category} isPending={add.isPending}>
          {({ isPending }) => (
            <>
              {isPending && <Spinner size="sm" color="current" />}
              Aggiungi
            </>
          )}
        </Button>
      </Form>
      <ConfirmDialog
        isOpen={confirming}
        onOpenChange={setConfirming}
        title={`Aggiungere il torrent in ${category?.label ?? ""}?`}
        confirmLabel="Aggiungi"
        onConfirm={submit}
      >
        {name ? <p className="font-medium break-words">{name}</p> : null}
        <p className="text-muted">
          qBittorrent lo scarica e a fine download lo sposta nella cartella della categoria {category?.label}.
        </p>
      </ConfirmDialog>
    </>
  );
}
