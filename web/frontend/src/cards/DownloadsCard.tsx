import { Alert, Button, Chip, ProgressBar, Skeleton, Table, Tooltip } from "@heroui/react";
import { useState } from "react";
import { useOverviewPart } from "../api/queries";
import type { Torrent } from "../api/types";
import { BlockCard, PartView } from "../components/Card";
import { formatDuration, formatPercent, formatRate } from "../format";
import { MagnetForm } from "./MagnetForm";

const STATE_IT: Record<string, string> = {
  downloading: "in download",
  forcedDL: "in download",
  metaDL: "metadati",
  forcedMetaDL: "metadati",
  stalledDL: "in attesa di fonti",
  queuedDL: "in coda",
  checkingDL: "verifica",
  pausedDL: "in pausa",
  stoppedDL: "fermo",
  uploading: "in condivisione",
  forcedUP: "in condivisione",
  stalledUP: "completato",
  queuedUP: "completato",
  checkingUP: "verifica",
  pausedUP: "completato",
  stoppedUP: "completato",
  checkingResumeData: "verifica",
  moving: "spostamento",
  error: "errore",
  missingFiles: "file mancanti",
};

/** Riga di dettaglio quando il torrent non scarica né condivide: lo stato a parole. */
const IDLE_TEXT: Record<string, string> = { ...STATE_IT, stalledDL: "nessuna fonte" };

/** Colonna Stato: il problema, altrimenti cosa sta facendo (tempo mancante, condivisione, stato a riposo). */
function stateChip(t: Torrent): { text: string; color: "danger" | "warning" | "success" | "default" } {
  if (t.problem === "errore") return { text: "errore", color: "danger" };
  if (t.problem === "bloccato") return { text: "bloccato", color: "warning" };
  if (t.progress >= 1) return { text: t.upspeed > 0 ? "condivide" : "completato", color: "success" };
  if (t.dlspeed > 0 && t.eta_s !== null && t.eta_s > 0) return { text: formatDuration(t.eta_s), color: "default" };
  return { text: IDLE_TEXT[t.state] ?? t.state, color: "default" };
}

function speedText(t: Torrent): string {
  if (t.dlspeed > 0) return `↓ ${formatRate(t.dlspeed)}`;
  if (t.upspeed > 0) return `↑ ${formatRate(t.upspeed)}`;
  return "—";
}

function barColor(t: Torrent) {
  return t.problem === "errore" ? "danger" : t.problem === "bloccato" ? "warning" : t.progress >= 1 ? "success" : "accent";
}

/** Tabella dei torrent: nome troncato (tooltip con i dettagli), barra con %, velocità, stato. */
function TorrentTable({ torrents }: { torrents: Torrent[] }) {
  const [showAll, setShowAll] = useState(false);
  const sorted = sortTorrents(torrents);
  const visible = showAll ? sorted : sorted.slice(0, TORRENT_LIMIT);
  const hidden = sorted.length - TORRENT_LIMIT;
  return (
    <div className="flex min-w-0 flex-col">
      <Table variant="secondary" className="table-root--compact">
        <Table.ScrollContainer>
          <Table.Content aria-label="Torrent" className="min-w-0 table-fixed">
            <Table.Header>
              <Table.Column isRowHeader>Nome</Table.Column>
              <Table.Column className="w-40">Avanzamento</Table.Column>
              <Table.Column className="w-28">Velocità</Table.Column>
              <Table.Column className="w-28">Stato</Table.Column>
            </Table.Header>
            <Table.Body>
              {visible.map((t) => {
                const chip = stateChip(t);
                const pct = Math.floor(t.progress * 100);
                return (
                  <Table.Row key={t.hash} id={t.hash}>
                    <Table.Cell className="max-w-0">
                      <Tooltip delay={400}>
                        <Tooltip.Trigger className="block min-w-0 rounded-sm outline-none focus-visible:focus-ring">
                          <span className="block truncate font-medium">{t.name}</span>
                        </Tooltip.Trigger>
                        <Tooltip.Content>
                          <p className="font-medium">{t.name}</p>
                          <p>Categoria: {t.category || "nessuna"}</p>
                          <p>Stato in qBittorrent: {STATE_IT[t.state] ?? t.state}</p>
                          <p className="tabular-nums">
                            ↓ {formatRate(t.dlspeed)} · ↑ {formatRate(t.upspeed)}
                          </p>
                        </Tooltip.Content>
                      </Tooltip>
                    </Table.Cell>
                    <Table.Cell>
                      <div className="flex items-center gap-2">
                        <ProgressBar aria-label={t.name} value={t.progress * 100} color={barColor(t)} size="sm" className="min-w-0 flex-1">
                          <ProgressBar.Track>
                            <ProgressBar.Fill />
                          </ProgressBar.Track>
                        </ProgressBar>
                        <span className="w-9 shrink-0 text-end text-xs text-muted tabular-nums">{formatPercent(pct)}</span>
                      </div>
                    </Table.Cell>
                    <Table.Cell className="text-xs whitespace-nowrap text-muted tabular-nums">{speedText(t)}</Table.Cell>
                    <Table.Cell>
                      <Chip size="sm" variant="soft" color={chip.color}>
                        {chip.text}
                      </Chip>
                    </Table.Cell>
                  </Table.Row>
                );
              })}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
      </Table>
      {hidden > 0 && (
        <Button size="sm" variant="ghost" className="mt-2 self-start text-muted" onPress={() => setShowAll((v) => !v)}>
          {showAll ? "mostra meno" : `mostra tutti (${sorted.length})`}
        </Button>
      )}
    </div>
  );
}

const skeleton = (
  <>
    {[0, 1, 2].map((i) => (
      <div key={i} className="flex items-center gap-4 py-1">
        <Skeleton className="h-4 flex-1 rounded-2xl" />
        <Skeleton className="h-1 w-32 rounded-2xl" />
        <Skeleton className="h-4 w-16 rounded-2xl" />
      </div>
    ))}
  </>
);

/** Impostazioni di qBittorrent da sistemare (categorie, cartelle): l'agente le segnala per nome. */
function QbitSetupWarnings() {
  const setup = useOverviewPart("qbit_setup");
  if (setup.kind !== "ready" || setup.value.length === 0) return null;
  return (
    <Alert status="warning">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>Configurazione di qBittorrent da sistemare</Alert.Title>
        <Alert.Description>
          <ul className="list-disc ps-4">
            {setup.value.map((msg) => (
              <li key={msg}>{msg}</li>
            ))}
          </ul>
        </Alert.Description>
      </Alert.Content>
    </Alert>
  );
}

const MOUNTS_TITLE = "Cartelle di qBittorrent non montate";

/**
 * Cartelle delle categorie (o la temporanea) che non stanno su un mount del container di
 * qBittorrent (`qbit_mounts` dell'agente): i file finirebbero dentro il container. Se il
 * controllo non è disponibile (container assente, Docker giù) non si dice niente.
 */
function QbitMountWarnings() {
  const mounts = useOverviewPart("qbit_mounts");
  if (mounts.kind !== "ready" || mounts.value.length === 0) return null;
  return (
    <Alert status="warning" role="region" aria-label={MOUNTS_TITLE}>
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{MOUNTS_TITLE}</Alert.Title>
        <Alert.Description>
          A fine download qBittorrent sposta i file in queste cartelle: senza un mount restano dentro il container. Aggiungili al suo compose.
        </Alert.Description>
        <Alert.Description>
          <ul className="list-disc ps-4 font-mono">
            {mounts.value.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
        </Alert.Description>
      </Alert.Content>
    </Alert>
  );
}

const TORRENT_LIMIT = 5;

/** Prima i problemi, poi quelli in download, poi i completati. */
function sortTorrents(ts: Torrent[]): Torrent[] {
  const rank = (t: Torrent) => (t.problem ? 0 : t.progress < 1 ? 1 : 2);
  return [...ts].sort((a, b) => rank(a) - rank(b));
}

export function DownloadsCard({ className }: { className?: string }) {
  const part = useOverviewPart("downloads");
  const totalDown = part.kind === "ready" ? part.value.reduce((sum, t) => sum + t.dlspeed, 0) : 0;
  return (
    <BlockCard
      block="download"
      title="Download"
      className={className}
      busy={part.kind === "loading"}
      description={part.kind === "ready" && part.value.length > 0 ? `↓ ${formatRate(totalDown)}` : undefined}
    >
      <MagnetForm />
      <QbitSetupWarnings />
      <QbitMountWarnings />
      <PartView part={part} skeleton={skeleton} isEmpty={(ts) => ts.length === 0} empty="Nessun torrent.">
        {(torrents) => (
          <>
            <TorrentTable torrents={torrents} />
            {/* in fondo alla card (accanto ai Container, più alti): il riassunto chiude la tabella */}
            <p className="mt-auto text-xs text-muted tabular-nums">
              {torrents.length} torrent · ↑ {formatRate(torrents.reduce((sum, t) => sum + t.upspeed, 0))} in condivisione
            </p>
          </>
        )}
      </PartView>
    </BlockCard>
  );
}
