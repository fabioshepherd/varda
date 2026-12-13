import { Skeleton } from "@heroui/react";
import { useState } from "react";
import { type Part, useRecode } from "../../api/queries";
import type { RecodeFile, RecodeGroup, RecodeReport } from "../../api/types";
import { PartView } from "../../components/Card";
import { formatGigabytes, formatMbps, formatSaving, formatScanTime } from "../../format";

const EMPTY = "Niente da ricodificare: tutto è già in HEVC o non conviene.";

function scanLine(report: RecodeReport): string {
  const { scan } = report;
  const total = `recuperabili ~${formatGigabytes(report.total_saving_bytes)}`;
  if (scan.running) return `${total} · analisi in corso: ${scan.done} file su ${scan.total}`;
  if (scan.finished_at === null) return `${total} · analisi non ancora fatta`;
  return `${total} · analisi ${formatScanTime(scan.finished_at)}`;
}

function FileRow({ file }: { file: RecodeFile }) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-1.5 text-sm">
      <span className="min-w-0 break-all">{file.name}</span>
      <span className="flex flex-wrap gap-x-3 text-muted tabular-nums">
        <span>{file.codec.toUpperCase()}</span>
        <span>
          {file.width}×{file.height}
        </span>
        <span>{file.video_mbps === null ? "—" : formatMbps(file.video_mbps)}</span>
        <span>{file.saving_bytes === null ? "—" : formatSaving(file.saving_bytes)}</span>
      </span>
    </li>
  );
}

function GroupRow({ group }: { group: RecodeGroup }) {
  const [open, setOpen] = useState(false);
  const title = group.season === null ? group.title : `${group.title} · ${group.season}`;
  const estimated = group.after_bytes !== null && group.saving_bytes !== null;
  return (
    <li data-slot="recode-group" className="py-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-2xl text-start outline-none focus-visible:focus-ring"
      >
        <span className="min-w-0 font-medium break-words">{title}</span>
        {estimated ? (
          <span className="flex gap-x-3 text-sm tabular-nums">
            <span className="text-muted">
              {formatGigabytes(group.size_bytes)} → ~{formatGigabytes(group.after_bytes!)}
            </span>
            <span>{formatSaving(group.saving_bytes!)}</span>
          </span>
        ) : (
          <span className="text-sm text-muted">stima non disponibile</span>
        )}
      </button>
      {open && (
        <ul aria-label={`File di ${title}`} className="mt-1 ml-3 divide-y divide-separator border-l border-separator pl-3">
          {group.files.map((f) => (
            <FileRow key={f.name} file={f} />
          ))}
        </ul>
      )}
    </li>
  );
}

/** Candidati alla ricodifica H.265 (spec candidati-h265): solo lettura, ordine dell'agente. */
export function RecodeList() {
  const q = useRecode();
  const part: Part<RecodeReport> =
    q.data !== undefined ? { kind: "ready", value: q.data } : q.isError ? { kind: "error", error: q.error } : { kind: "loading" };
  return (
    <PartView
      part={part}
      skeleton={
        <>
          <Skeleton className="h-5 w-72 rounded-2xl" />
          <Skeleton className="h-24 rounded-2xl" />
        </>
      }
    >
      {(report) => (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted">{scanLine(report)}</p>
          {report.groups.length === 0 ? (
            report.scan.running || report.scan.finished_at === null ? null : <p className="py-2 text-sm text-muted">{EMPTY}</p>
          ) : (
            <ul aria-label="Candidati alla ricodifica" className="divide-y divide-separator">
              {report.groups.map((g) => (
                <GroupRow key={`${g.section}/${g.title}/${g.season ?? ""}`} group={g} />
              ))}
            </ul>
          )}
        </div>
      )}
    </PartView>
  );
}
