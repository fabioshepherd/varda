import { Button, SearchField, Table } from "@heroui/react";
import { useMemo, useRef, useState } from "react";
import type { LibraryItem } from "../../api/types";
import { RelativeTime } from "../../components/RelativeTime";
import { formatBytes } from "../../format";
import { type DeleteTarget, DeleteDialog } from "./DeleteDialog";

/** Righe mostrate prima di "mostra tutti". */
const VISIBLE_ROWS = 30;

const fold = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** Ricerca per nome senza maiuscole né accenti, da entrambe le parti. */
export function matchesQuery(name: string, query: string): boolean {
  const q = fold(query).trim();
  return q === "" || fold(name).includes(q);
}

function TrashIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9h6.6L12 4M6.5 7v4M9.5 7v4" />
    </svg>
  );
}

/** Sotto-riga dei file fuori dalle stagioni: non si cancella da sola. */
const LOOSE_FILES = "altri file";

/** Una riga si apre solo se ha stagioni o file sciolti da mostrare. */
const expandable = (item: LibraryItem) => item.seasons.length > 0 || item.loose_bytes > 0;

interface LibraryTableProps {
  section: string;
  /** Nome della sezione ("Film"): nome accessibile di ricerca e tabella. */
  label: string;
  items: LibraryItem[];
  /** La sezione ha serie con stagioni: le righe si possono aprire. */
  withSeasons: boolean;
}

/** Elenco di una sezione: una riga per cartella (o file), dal più recente, con ricerca per nome. */
export function LibraryTable({ section, label, items, withSeasons }: LibraryTableProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [all, setAll] = useState(false);
  const [target, setTarget] = useState<DeleteTarget | null>(null);
  // il pulsante che ha aperto la conferma: da solo il fuoco andrebbe alla cella della tabella
  const opener = useRef<HTMLElement | null>(null);

  const deleteButton = (name: string, season: string | null) => (
    <Button
      size="sm"
      variant="ghost"
      isIconOnly
      aria-label={season ? `Cancella ${name} · ${season}` : `Cancella ${name}`}
      onPress={(e) => {
        opener.current = e.target instanceof HTMLElement ? (e.target.closest("button") ?? e.target) : null;
        setTarget({ section, name, season });
      }}
      className="ms-auto shrink-0 text-muted hover:text-danger"
    >
      <TrashIcon />
    </Button>
  );

  const closeDialog = (deleted: boolean) => {
    setTarget(null);
    const el = opener.current;
    opener.current = null;
    if (!deleted && el) setTimeout(() => el.isConnected && el.focus(), 0);
  };

  const rows = useMemo(
    () => items.filter((i) => matchesQuery(i.name, query)).sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name, "it")),
    [items, query],
  );
  const shown = all ? rows : rows.slice(0, VISIBLE_ROWS);

  const toggle = (name: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(name)) next.add(name);
      return next;
    });

  if (items.length === 0) return <p className="text-sm text-muted">Nessun elemento in {label}.</p>;

  return (
    <div className="flex flex-col gap-3">
      <SearchField aria-label={`Cerca in ${label}`} value={query} onChange={setQuery} variant="secondary" className="max-w-sm">
        <SearchField.Group>
          <SearchField.SearchIcon />
          <SearchField.Input placeholder="Cerca per nome" />
          <SearchField.ClearButton />
        </SearchField.Group>
      </SearchField>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">Nessun risultato per “{query.trim()}”.</p>
      ) : (
        <Table variant="secondary" className="table-root--compact">
          <Table.ScrollContainer>
            <Table.Content aria-label={label} className="min-w-0 table-fixed">
              <Table.Header>
                <Table.Column isRowHeader>Nome</Table.Column>
                <Table.Column className="w-28">Dimensione</Table.Column>
                <Table.Column className="w-36">Arrivo</Table.Column>
              </Table.Header>
              <Table.Body>
                {shown.flatMap((item) => {
                  const isOpen = open.has(item.name);
                  const canOpen = withSeasons && expandable(item);
                  const main = (
                    <Table.Row key={`${section}/${item.name}`} id={`${section}/${item.name}`}>
                      <Table.Cell className="max-w-0">
                        <div className="flex items-center gap-1">
                          {canOpen && (
                            <Button
                              size="sm"
                              variant="ghost"
                              isIconOnly
                              aria-expanded={isOpen}
                              aria-label={`Mostra le stagioni di ${item.name}`}
                              onPress={() => toggle(item.name)}
                              className="shrink-0 text-muted"
                            >
                              <svg aria-hidden="true" viewBox="0 0 16 16" className={`size-4 transition-transform motion-reduce:transition-none ${isOpen ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.5">
                                <path d="M6 3l5 5-5 5" />
                              </svg>
                            </Button>
                          )}
                          <span className="truncate">{item.name}</span>
                          {deleteButton(item.name, null)}
                        </div>
                      </Table.Cell>
                      <Table.Cell className="whitespace-nowrap tabular-nums">{formatBytes(item.size_bytes)}</Table.Cell>
                      <Table.Cell className="whitespace-nowrap text-muted">
                        <RelativeTime ms={item.mtime * 1000} />
                      </Table.Cell>
                    </Table.Row>
                  );
                  if (!canOpen || !isOpen) return [main];
                  const parts = [
                    ...item.seasons.map((s) => ({ name: s.name, size: s.size_bytes })),
                    ...(item.loose_bytes > 0 ? [{ name: LOOSE_FILES, size: item.loose_bytes }] : []),
                  ];
                  return [
                    main,
                    ...parts.map((p) => (
                      <Table.Row key={`${section}/${item.name}/${p.name}`} id={`${section}/${item.name}/${p.name}`}>
                        <Table.Cell className="max-w-0">
                          <div className="flex items-center gap-1 ps-9">
                            <span className="truncate text-muted">{p.name}</span>
                            {p.name !== LOOSE_FILES && deleteButton(item.name, p.name)}
                          </div>
                        </Table.Cell>
                        <Table.Cell className="whitespace-nowrap text-muted tabular-nums">{formatBytes(p.size)}</Table.Cell>
                        <Table.Cell />
                      </Table.Row>
                    )),
                  ];
                })}
              </Table.Body>
            </Table.Content>
          </Table.ScrollContainer>
        </Table>
      )}
      {rows.length > VISIBLE_ROWS && (
        <Button size="sm" variant="ghost" className="self-start text-muted" onPress={() => setAll((v) => !v)}>
          {all ? "mostra meno" : `mostra tutti (${rows.length})`}
        </Button>
      )}
      <DeleteDialog target={target} onClose={closeDialog} />
    </div>
  );
}
