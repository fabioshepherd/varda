import { Alert, Button, Chip, Tabs } from "@heroui/react";
import { useCallback, useEffect, useState } from "react";
import { describeError } from "./api/client";
import { useOverview } from "./api/queries";
import { AuditCard } from "./cards/AuditCard";
import { ContainersCard } from "./cards/ContainersCard";
import { DownloadsCard } from "./cards/DownloadsCard";
import { FirewallCard } from "./cards/FirewallCard";
import { HistoryCard } from "./cards/HistoryCard";
import { LibraryCard } from "./cards/library/LibraryCard";
import { SecurityCard } from "./cards/SecurityCard";
import { ServicesCard } from "./cards/ServicesCard";
import { SystemCard } from "./cards/SystemCard";
import { UpdatesCard } from "./cards/UpdatesCard";
import { Header } from "./components/Header";
import { TodoStrip, goToBlock } from "./components/TodoStrip";
import { TABS, type TabId, isTabId, tabForBlock, useHashTab } from "./tabs";

/** Avviso in cima quando l'ultima richiesta della panoramica è fallita (502/504, 403, rete). */
function OverviewError() {
  const { error, isError, data, refetch, isFetching } = useOverview();
  if (!isError) return null;
  const { title, detail } = describeError(error);
  return (
    <Alert status="danger" role="alert">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{title}</Alert.Title>
        <Alert.Description>{detail}</Alert.Description>
        {data && <Alert.Description>I dati mostrati sono dell'ultimo aggiornamento riuscito.</Alert.Description>}
      </Alert.Content>
      <Button size="sm" variant="danger-soft" isPending={isFetching} onPress={() => void refetch()}>
        Riprova
      </Button>
    </Alert>
  );
}

/** Voci "Da fare" per scheda, per il numerino sulle schede che non sono la Panoramica. */
function useTodoCount(tab: TabId): { count: number; critical: boolean } {
  const { data } = useOverview();
  const items = (data?.todo ?? []).filter((t) => tabForBlock(t.block) === tab);
  return { count: items.length, critical: items.some((t) => t.level === "critico") };
}

function TabLabel({ id, label }: { id: TabId; label: string }) {
  const { count, critical } = useTodoCount(id);
  if (id === "panoramica" || count === 0) return <>{label}</>;
  return (
    <span className="flex items-center gap-2">
      {label}
      <Chip aria-hidden="true" size="sm" variant="soft" color={critical ? "danger" : "warning"} className="min-w-5 justify-center px-1.5 tabular-nums">
        {count}
      </Chip>
      <span className="sr-only">, {count} da fare</span>
    </span>
  );
}

/** Panoramica (spec §5.5): numeri grandi, poi Download | Container, poi Aggiornamenti. */
function Overview() {
  return (
    <div className="flex flex-col gap-6">
      <SystemCard />
      <ServicesCard />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <DownloadsCard className="lg:col-span-7" />
        <ContainersCard className="lg:col-span-5" />
        <UpdatesCard className="lg:col-span-12" />
      </div>
    </div>
  );
}

export function App() {
  const [tab, setTab] = useHashTab();
  const [target, setTarget] = useState<string | null>(null);

  // Voce "Da fare": prima la scheda giusta, poi (a scheda montata) scorrimento e focus.
  const navigate = useCallback(
    (block: string) => {
      setTab(tabForBlock(block));
      setTarget(block);
    },
    [setTab],
  );
  useEffect(() => {
    if (target === null) return;
    goToBlock(target);
    setTarget(null);
  }, [target, tab]);

  return (
    <div className="mx-auto flex min-h-dvh max-w-[1280px] flex-col gap-5 px-4 py-6 sm:px-8">
      <Header />
      <OverviewError />
      <TodoStrip onNavigate={navigate} />
      <Tabs
        variant="secondary"
        selectedKey={tab}
        onSelectionChange={(key) => isTabId(String(key)) && setTab(String(key) as TabId)}
        className="flex-col gap-6"
      >
        <Tabs.ListContainer>
          <Tabs.List aria-label="Sezioni">
            {TABS.map((t) => (
              <Tabs.Tab key={t.id} id={t.id} className="w-auto px-5">
                <TabLabel id={t.id} label={t.label} />
                <Tabs.Indicator />
              </Tabs.Tab>
            ))}
          </Tabs.List>
        </Tabs.ListContainer>
        <Tabs.Panel id="panoramica" className="tab-panel rounded-3xl p-0 outline-none focus-visible:focus-ring">
          <Overview />
        </Tabs.Panel>
        <Tabs.Panel id="libreria" className="tab-panel rounded-3xl p-0 outline-none focus-visible:focus-ring">
          <LibraryCard />
        </Tabs.Panel>
        <Tabs.Panel id="sicurezza" className="tab-panel rounded-3xl p-0 outline-none focus-visible:focus-ring">
          <SecurityCard />
        </Tabs.Panel>
        <Tabs.Panel id="firewall" className="tab-panel rounded-3xl p-0 outline-none focus-visible:focus-ring">
          <FirewallCard />
        </Tabs.Panel>
        <Tabs.Panel id="storico" className="tab-panel rounded-3xl p-0 outline-none focus-visible:focus-ring">
          <div className="flex flex-col gap-6">
            <HistoryCard />
            <AuditCard />
          </div>
        </Tabs.Panel>
      </Tabs>
    </div>
  );
}
