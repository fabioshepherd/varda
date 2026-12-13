import { Link, Tooltip, buttonVariants } from "@heroui/react";
import { useOverviewPart, useSettings } from "../api/queries";
import type { Container, ServiceLink } from "../api/types";
import { BlockCard } from "../components/Card";
import { StatusDot } from "../components/StatusDot";
import { containerStatus } from "./ContainersCard";

function ServiceButton({ service, container }: { service: ServiceLink; container: Container | undefined }) {
  const status = container ? containerStatus(container) : null;
  const link = (
    <Link
      href={service.url}
      target="_blank"
      rel="noreferrer"
      aria-label={`Apri ${service.name} (nuova scheda)`}
      className={buttonVariants({ variant: "secondary", size: "sm" })}
    >
      {status && (
        <span data-slot="service-dot" data-tone={status.tone} className="inline-flex">
          <StatusDot tone={status.tone} />
        </span>
      )}
      {service.name}
      <Link.Icon />
    </Link>
  );
  // lo stato a parole solo quando non è normale (il colore da solo non basta)
  if (!status || status.tone === "success") return link;
  return (
    <Tooltip delay={300}>
      {link}
      <Tooltip.Content>{status.label}</Tooltip.Content>
    </Tooltip>
  );
}

/**
 * Collegamenti ai servizi della Pi (`settings.services`). Niente finché la panoramica carica
 * o se non ce ne sono (sta sotto la riga di numeri: non deve far saltare la pagina); il
 * pallino compare solo se il container legato esiste nella panoramica.
 */
export function ServicesCard({ className }: { className?: string }) {
  const settings = useSettings();
  const containers = useOverviewPart("containers");
  const services = settings?.services ?? [];
  if (services.length === 0) return null;
  const list = containers.kind === "ready" ? containers.value : [];
  return (
    <BlockCard block="servizi" title="Servizi" className={className}>
      <ul className="flex flex-wrap gap-2">
        {services.map((s) => (
          <li key={`${s.name}|${s.url}`}>
            <ServiceButton service={s} container={s.container ? list.find((c) => c.name === s.container) : undefined} />
          </li>
        ))}
      </ul>
    </BlockCard>
  );
}
