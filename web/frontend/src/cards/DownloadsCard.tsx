import { Alert, Chip, ProgressBar, Skeleton, Tooltip } from "@heroui/react";
import { useOverviewPart } from "../api/queries";
import type { Torrent } from "../api/types";
import { BlockCard, PartView } from "../components/Card";
import { ShowMore } from "../components/ShowMore";
import { formatDuration, formatPercent, formatRate } from "../format";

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

function detailText(t: Torrent): string {
  if (t.progress >= 1) return t.upspeed > 0 ? `in condivisione · ↑ ${formatRate(t.upspeed)}` : "completato";
  if (t.dlspeed > 0) {
    return `↓ ${formatRate(t.dlspeed)}${t.eta_s !== null && t.eta_s > 0 ? ` · mancano ${formatDuration(t.eta_s)}` : ""}`;
  }
  return IDLE_TEXT[t.state] ?? t.state;
}

/** Ogni riga ha la stessa forma: nome e %, barra, una riga di dettaglio (chip del problema in linea). */
function TorrentItem({ t }: { t: Torrent }) {
  const done = t.progress >= 1;
  const color = t.problem === "errore" ? "danger" : t.problem === "bloccato" ? "warning" : done ? "success" : "accent";
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
      <div className="flex items-baseline justify-between gap-3">
        <Tooltip delay={400}>
          <Tooltip.Trigger className="min-w-0 rounded-sm outline-none focus-visible:focus-ring">
            <span className="block truncate font-medium">{t.name}</span>
          </Tooltip.Trigger>
          <Tooltip.Content>
            <p>Categoria: {t.category || "nessuna"}</p>
            <p>Stato in qBittorrent: {STATE_IT[t.state] ?? t.state}</p>
            <p className="tabular-nums">
              ↓ {formatRate(t.dlspeed)} · ↑ {formatRate(t.upspeed)}
            </p>
          </Tooltip.Content>
        </Tooltip>
        <span className="shrink-0 text-sm text-muted tabular-nums">{formatPercent(Math.floor(t.progress * 100))}</span>
      </div>
      <ProgressBar aria-label={t.name} value={t.progress * 100} color={color} size="sm">
        <ProgressBar.Track>
          <ProgressBar.Fill />
        </ProgressBar.Track>
      </ProgressBar>
      <div data-slot="torrent-detail" className="flex min-h-5 items-center gap-2 text-xs text-muted tabular-nums">
        {t.problem && (
          <Chip size="sm" variant="soft" color={t.problem === "errore" ? "danger" : "warning"}>
            {t.problem}
          </Chip>
        )}
        <span className="truncate">{detailText(t)}</span>
      </div>
    </li>
  );
}

/** Posto riservato al campo magnet (Task 14: campo, Film/Serie, Aggiungi). */
function MagnetSlot() {
  return (
    <div
      data-slot="magnet"
      className="flex items-center justify-between gap-3 rounded-md border border-dashed border-border px-4 py-3 text-sm text-muted"
    >
      <span>Aggiungi un magnet</span>
      <span className="text-xs">in arrivo</span>
    </div>
  );
}

const skeleton = (
  <>
    {[0, 1, 2].map((i) => (
      <div key={i} className="flex flex-col gap-2">
        <div className="flex justify-between gap-4">
          <Skeleton className="h-4 w-2/3 rounded-sm" />
          <Skeleton className="h-4 w-8 rounded-sm" />
        </div>
        <Skeleton className="h-1 w-full rounded-sm" />
        <Skeleton className="h-3 w-1/2 rounded-sm" />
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
      <QbitSetupWarnings />
      <MagnetSlot />
      <PartView part={part} skeleton={skeleton} isEmpty={(ts) => ts.length === 0} empty="Nessun torrent.">
        {(torrents) => (
          <ShowMore
            items={sortTorrents(torrents)}
            limit={TORRENT_LIMIT}
            fill
            className="flex flex-col divide-y divide-separator"
            render={(t) => <TorrentItem key={t.hash} t={t} />}
          />
        )}
      </PartView>
    </BlockCard>
  );
}
