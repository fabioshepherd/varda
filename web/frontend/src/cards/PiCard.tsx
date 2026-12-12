import { Skeleton, Tooltip } from "@heroui/react";
import { useOverviewPart } from "../api/queries";
import { BlockCard, Fact, Facts, PartView } from "../components/Card";
import { formatBytes, formatLoad } from "../format";

const skeleton = (
  <>
    {[0, 1, 2].map((i) => (
      <div key={i} className="flex justify-between gap-4">
        <Skeleton className="h-4 w-20 rounded" />
        <Skeleton className="h-4 w-24 rounded" />
      </div>
    ))}
  </>
);

/** La Pi: dettagli tecnici di contorno e, dal Task 14, "Riavvia la Pi". */
export function PiCard({ className }: { className?: string }) {
  const part = useOverviewPart("system");
  return (
    <BlockCard
      block="pi"
      title="Pi"
      className={className}
      busy={part.kind === "loading"}
      description={part.kind === "ready" ? part.value.hostname : undefined}
      // Task 14: actions={<Button variant="danger-soft">Riavvia la Pi</Button>}
    >
      <PartView part={part} skeleton={skeleton}>
        {(sys) => (
          <Facts>
            <Fact label="Carico">
              <Tooltip delay={300}>
                <Tooltip.Trigger
                  aria-label={`Carico medio a 1, 5 e 15 minuti: ${formatLoad(sys.load)}`}
                  className="rounded-sm outline-none focus-visible:focus-ring"
                >
                  <span className="underline decoration-dotted underline-offset-2">{formatLoad(sys.load)}</span>
                </Tooltip.Trigger>
                <Tooltip.Content>Carico medio a 1, 5 e 15 minuti (4 core)</Tooltip.Content>
              </Tooltip>
            </Fact>
            {sys.disk && (
              <Fact label="Disco usato">
                {formatBytes(sys.disk.used_bytes)} di {formatBytes(sys.disk.total_bytes)}
              </Fact>
            )}
            {sys.throttled && <Fact label="get_throttled">{sys.throttled.raw}</Fact>}
          </Facts>
        )}
      </PartView>
    </BlockCard>
  );
}
