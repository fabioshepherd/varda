import { Alert, Chip, Label, ProgressBar, Skeleton } from "@heroui/react";
import { useOverviewPart } from "../api/queries";
import type { Torrent } from "../api/types";
import { BlockCard, PartView } from "../components/Card";
import { formatDuration, formatRate } from "../format";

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

function TorrentItem({ t }: { t: Torrent }) {
  const done = t.progress >= 1;
  const color = t.problem === "errore" ? "danger" : t.problem === "bloccato" ? "warning" : done ? "success" : "accent";
  const eta = !done && t.eta_s !== null && t.eta_s > 0 ? `mancano ${formatDuration(t.eta_s)}` : null;
  return (
    <li className="flex flex-col gap-1.5">
      <ProgressBar value={t.progress * 100} color={color} size="sm" formatOptions={{ style: "percent", maximumFractionDigits: 0 }}>
        <Label className="min-w-0 truncate font-medium">{t.name}</Label>
        <ProgressBar.Output />
        <ProgressBar.Track>
          <ProgressBar.Fill />
        </ProgressBar.Track>
      </ProgressBar>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <Chip size="sm" variant="soft">
          {t.category || "senza categoria"}
        </Chip>
        {t.problem && (
          <Chip size="sm" variant="soft" color={t.problem === "errore" ? "danger" : "warning"}>
            {t.problem}
          </Chip>
        )}
        <span>{STATE_IT[t.state] ?? t.state}</span>
        <span className="tabular-nums">
          ↓ {formatRate(t.dlspeed)} · ↑ {formatRate(t.upspeed)}
        </span>
        {eta && <span className="tabular-nums">{eta}</span>}
      </div>
    </li>
  );
}

const skeleton = (
  <>
    {[0, 1, 2].map((i) => (
      <div key={i} className="flex flex-col gap-2">
        <div className="flex justify-between gap-4">
          <Skeleton className="h-4 w-2/3 rounded" />
          <Skeleton className="h-4 w-8 rounded" />
        </div>
        <Skeleton className="h-1.5 w-full rounded-full" />
        <Skeleton className="h-3 w-1/2 rounded" />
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

export function DownloadsCard() {
  const part = useOverviewPart("downloads");
  const totalDown = part.kind === "ready" ? part.value.reduce((sum, t) => sum + t.dlspeed, 0) : 0;
  return (
    <BlockCard
      block="download"
      title="Download"
      busy={part.kind === "loading"}
      description={part.kind === "ready" && part.value.length > 0 ? `↓ ${formatRate(totalDown)} in totale` : undefined}
    >
      <QbitSetupWarnings />
      <PartView part={part} skeleton={skeleton} isEmpty={(ts) => ts.length === 0} empty="Nessun torrent.">
        {(torrents) => (
          <ul className="flex flex-col gap-4" aria-label="Torrent">
            {torrents.map((t) => (
              <TorrentItem key={t.hash} t={t} />
            ))}
          </ul>
        )}
      </PartView>
    </BlockCard>
  );
}
