import { Alert, Chip, Separator, Skeleton, Table } from "@heroui/react";
import { useOverviewPart } from "../api/queries";
import type { AptStatus, ImageStatus } from "../api/types";
import { BlockCard, PartView, SectionTitle } from "../components/Card";
import { RelativeTime } from "../components/RelativeTime";

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

function AptSection({ apt }: { apt: AptStatus }) {
  const n = apt.packages.length;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        {n > 0 ? (
          <Chip size="sm" variant="soft" color="warning">
            {plural(n, "pacchetto da aggiornare", "pacchetti da aggiornare")}
          </Chip>
        ) : (
          <Chip size="sm" variant="soft" color="success">
            sistema aggiornato
          </Chip>
        )}
        <span className="text-xs text-muted">
          <RelativeTime ms={apt.checked_at * 1000} prefix="controllato" />
        </span>
      </div>
      {apt.touches_docker.length > 0 && (
        <Alert status="warning" className="py-2">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>Toccano Docker: {apt.touches_docker.join(", ")}</Alert.Title>
            <Alert.Description>Da fare tra un lotto di ricodifica e l'altro.</Alert.Description>
          </Alert.Content>
        </Alert>
      )}
      {n > 0 && (
        <Table variant="secondary" className="table-root--compact">
          <Table.ScrollContainer className="max-h-72">
            <Table.Content aria-label="Pacchetti apt aggiornabili" className="min-w-0">
              <Table.Header>
                <Table.Column isRowHeader className="w-32">Pacchetto</Table.Column>
                <Table.Column>Nuova versione</Table.Column>
              </Table.Header>
              <Table.Body>
                {apt.packages.map((p) => (
                  <Table.Row key={p.name} id={p.name}>
                    <Table.Cell className="font-medium">{p.name}</Table.Cell>
                    <Table.Cell className="text-xs break-all text-muted">
                      {p.current ? `${p.current} → ` : "nuovo: "}
                      <span className="text-foreground">{p.candidate}</span>
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table.Content>
          </Table.ScrollContainer>
        </Table>
      )}
    </>
  );
}

function ImagesSection({ images }: { images: ImageStatus[] }) {
  const updatable = images.filter((i) => i.update_available && !i.error);
  const failed = images.filter((i) => i.error);
  const upToDate = images.length - updatable.length - failed.length;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {updatable.length > 0 ? (
          <Chip size="sm" variant="soft" color="warning">
            {plural(updatable.length, "immagine aggiornabile", "immagini aggiornabili")}
          </Chip>
        ) : (
          <Chip size="sm" variant="soft" color="success">
            immagini aggiornate
          </Chip>
        )}
        {upToDate > 0 && updatable.length > 0 && (
          <span className="text-xs text-muted">{plural(upToDate, "già aggiornata", "già aggiornate")}</span>
        )}
      </div>
      {(updatable.length > 0 || failed.length > 0) && (
        <ul className="flex flex-col gap-1.5 text-sm" aria-label="Immagini">
          {updatable.map((i) => (
            <li key={i.image} className="truncate font-medium" title={i.image}>
              {i.image}
            </li>
          ))}
          {failed.map((i) => (
            <li key={i.image} className="flex min-w-0 flex-col">
              <span className="truncate">{i.image}</span>
              <span className="text-xs text-muted">controllo non riuscito: {i.error}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

const skeleton = (
  <>
    <div className="flex justify-between gap-4">
      <Skeleton className="h-5 w-40 rounded-2xl" />
      <Skeleton className="h-4 w-24 rounded" />
    </div>
    {[0, 1, 2].map((i) => (
      <Skeleton key={i} className="h-4 w-full rounded" />
    ))}
  </>
);

export function UpdatesCard() {
  const apt = useOverviewPart("apt");
  const images = useOverviewPart("images");
  return (
    <BlockCard block="aggiornamenti" title="Aggiornamenti" busy={apt.kind === "loading" || images.kind === "loading"}>
      <section className="flex flex-col gap-3" aria-labelledby="aggiornamenti-apt">
        <SectionTitle id="aggiornamenti-apt">Pacchetti apt</SectionTitle>
        <PartView part={apt} skeleton={skeleton} pending="Primo controllo dei pacchetti in corso.">
          {(value) => <AptSection apt={value} />}
        </PartView>
      </section>
      <Separator />
      <section className="flex flex-col gap-3" aria-labelledby="aggiornamenti-immagini">
        <SectionTitle id="aggiornamenti-immagini">Immagini dei container</SectionTitle>
        <PartView
          part={images}
          skeleton={skeleton}
          isEmpty={(list) => list.length === 0}
          empty="Nessuna immagine da controllare."
          pending="Primo controllo delle immagini in corso."
        >
          {(value) => <ImagesSection images={value} />}
        </PartView>
      </section>
    </BlockCard>
  );
}
