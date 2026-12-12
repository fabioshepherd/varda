import { Alert, Button, useTheme } from "@heroui/react";
import { describeError } from "./api/client";
import { useOverview } from "./api/queries";
import { ContainersCard } from "./cards/ContainersCard";
import { DownloadsCard } from "./cards/DownloadsCard";
import { FirewallCard } from "./cards/FirewallCard";
import { SecurityCard } from "./cards/SecurityCard";
import { SystemCard } from "./cards/SystemCard";
import { UpdatesCard } from "./cards/UpdatesCard";
import { Header } from "./components/Header";
import { TodoStrip } from "./components/TodoStrip";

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

export function App() {
  // Chiaro/scuro come il sistema; HeroUI mette classe e data-theme su <html>.
  useTheme("system");
  return (
    <div className="mx-auto flex min-h-dvh max-w-[1600px] flex-col gap-4 p-4 sm:p-6">
      <Header />
      <OverviewError />
      <TodoStrip />
      <main className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] items-start gap-4">
        <SystemCard />
        <ContainersCard />
        <DownloadsCard />
        <UpdatesCard />
        <SecurityCard className="lg:col-span-2" />
        <FirewallCard />
      </main>
    </div>
  );
}
