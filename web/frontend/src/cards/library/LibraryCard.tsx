import { Alert, Meter, Skeleton, Tabs } from "@heroui/react";
import { useState } from "react";
import { type Part, useLibrary, useSettings } from "../../api/queries";
import type { Library, LibraryItem, Settings } from "../../api/types";
import { BlockCard, PartView } from "../../components/Card";
import { RelativeTime } from "../../components/RelativeTime";
import { ThresholdBar, Tile } from "../../components/Tile";
import { Unavailable } from "../../components/Unavailable";
import { formatBytes, formatPercent } from "../../format";
import { diskLevel } from "../../thresholds";
import { LibraryTable } from "./LibraryTable";
import { RecodeList } from "./RecodeList";

const RECODE_TAB = "recode";
const dash = <span className="text-muted">—</span>;

/** Chiave di `errors` che non è una sezione: la scansione intera non è riuscita. */
const SCAN_ERROR = "_scan";

function FreeTile({ space, settings }: { space: Library["space"]; settings: Settings | undefined }) {
  if (space.total_bytes <= 0) return <Tile label="Libero" value={<span className="text-xl">non disponibile</span>} caption="disco non montato" />;
  const usedPct = ((space.total_bytes - space.free_bytes) / space.total_bytes) * 100;
  return (
    <Tile
      label="Libero"
      value={formatBytes(space.free_bytes)}
      caption={`su ${formatBytes(space.total_bytes)} · ${formatPercent(usedPct)} occupato`}
      extra={
        settings && (
          <ThresholdBar
            max={100}
            marks={[
              { at: settings.disk_warn_pct, level: "warning" },
              { at: settings.disk_crit_pct, level: "danger" },
            ]}
          >
            <Meter aria-label="Spazio occupato" value={usedPct} color={diskLevel(usedPct, settings)} size="sm">
              <Meter.Track>
                <Meter.Fill />
              </Meter.Track>
            </Meter>
          </ThresholdBar>
        )
      }
    />
  );
}

function plural(n: number) {
  return n === 1 ? "1 elemento" : `${n} elementi`;
}

function LibraryBody({ data, settings }: { data: Library; settings: Settings }) {
  const sections = settings.library_sections;
  const [selected, setSelected] = useState<string>(sections[0]?.key ?? RECODE_TAB);
  const scanError = data.errors[SCAN_ERROR];
  const items = (key: string): LibraryItem[] => data.sections[key] ?? [];
  return (
    <>
      {scanError && (
        <Alert status="warning">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{scanError}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}
      <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
        {sections.map((s) => (
          <Tile
            key={s.key}
            label={s.label}
            value={data.space.sections[s.key] === undefined ? dash : formatBytes(data.space.sections[s.key]!)}
            caption={data.errors[s.key] ? "non disponibile" : plural(items(s.key).length)}
          />
        ))}
        <Tile
          label="Download"
          value={data.space.downloads_bytes === null ? dash : formatBytes(data.space.downloads_bytes)}
          caption={data.space.downloads_bytes === null ? "non calcolato" : "cartella dei download"}
        />
        <FreeTile space={data.space} settings={settings} />
      </div>
      <Tabs selectedKey={selected} onSelectionChange={(k) => setSelected(String(k))} className="flex-col gap-4">
        <Tabs.ListContainer>
          <Tabs.List aria-label="Elenchi della libreria">
            {[...sections.map((s) => ({ id: s.key, label: s.label })), { id: RECODE_TAB, label: "Da ricodificare" }].map((t) => (
              <Tabs.Tab key={t.id} id={t.id} className="w-auto px-4">
                {t.label}
                <Tabs.Indicator />
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs.ListContainer>
        {sections.map((s) => (
          <Tabs.Panel key={s.key} id={s.key} className="rounded-2xl outline-none focus-visible:focus-ring">
            {data.errors[s.key] ? (
              <Unavailable error={data.errors[s.key]!} />
            ) : (
              <LibraryTable
                section={s.key}
                label={s.label}
                items={items(s.key)}
                withSeasons={items(s.key).some((i) => i.seasons.length > 0)}
              />
            )}
          </Tabs.Panel>
        ))}
        <Tabs.Panel id={RECODE_TAB} className="rounded-2xl outline-none focus-visible:focus-ring">
          {selected === RECODE_TAB && <RecodeList />}
        </Tabs.Panel>
      </Tabs>
    </>
  );
}

/** Scheda Libreria (spec secondo giro §4.1): spazio in cima, poi Film / Serie / Da ricodificare. */
export function LibraryCard() {
  const q = useLibrary();
  const settings = useSettings();
  const data = q.data;
  const part: Part<{ library: Library; settings: Settings }> =
    data === undefined
      ? q.isError
        ? { kind: "error", error: q.error }
        : { kind: "loading" }
      : settings === undefined
        ? { kind: "loading" }
        : data.computed_at === null &&
        Object.keys(data.sections).length === 0 &&
        data.refreshing &&
        !data.errors[SCAN_ERROR]
          ? { kind: "pending" }
          : { kind: "ready", value: { library: data, settings } };
  const description = data?.refreshing ? (
    "aggiornamento in corso…"
  ) : data?.computed_at ? (
    <RelativeTime ms={data.computed_at * 1000} prefix="calcolato" />
  ) : undefined;
  return (
    <BlockCard block="libreria" title="Libreria" description={description} busy={part.kind === "loading"}>
      <PartView
        part={part}
        pending="Nessun dato ancora: il primo calcolo è in corso."
        skeleton={
          <>
            <Skeleton className="h-24 rounded-2xl" />
            <Skeleton className="h-48 rounded-2xl" />
          </>
        }
      >
        {({ library, settings: s }) => <LibraryBody data={library} settings={s} />}
      </PartView>
    </BlockCard>
  );
}
