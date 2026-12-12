import { Alert, Description, FieldError, Form, Input, Label, Radio, RadioGroup, TextField, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { useSettings } from "../../api/queries";
import { type Action, type Proto, type RuleDraft, type Source, draftErrors, draftSummary, draftWarnings, isRange } from "./ruleSpec";

const PROTOS: { id: Proto; label: string }[] = [
  { id: "tcp", label: "tcp" },
  { id: "udp", label: "udp" },
  { id: "both", label: "entrambi" },
];

const SOURCES: { id: Source; label: string; hint: string }[] = [
  { id: "lan", label: "LAN", hint: "Solo dai dispositivi della rete di casa." },
  { id: "tailscale", label: "Tailscale", hint: "Solo dai dispositivi della tailnet (interfaccia tailscale0)." },
  { id: "any", label: "ovunque", hint: "Da qualsiasi indirizzo, internet compreso." },
  { id: "cidr", label: "rete specifica", hint: "Un indirizzo o una rete in forma CIDR." },
];

function RadioItem({ value, label, isDisabled }: { value: string; label: string; isDisabled?: boolean }) {
  return (
    <Radio value={value} isDisabled={isDisabled}>
      <Radio.Content>
        {/* tondo: un quadrato col raggio del tema sembrerebbe una casella di spunta */}
        <Radio.Control className="rounded-full">
          <Radio.Indicator className="rounded-full before:rounded-full" />
        </Radio.Control>
        {label}
      </Radio.Content>
    </Radio>
  );
}

export interface RuleFormProps {
  id: string;
  draft: RuleDraft;
  onChange: (draft: RuleDraft) => void;
  /** Dopo il primo invio gli errori si vedono (e si aggiornano mentre si corregge). */
  showErrors: boolean;
  /** Rifiuto dell'agente all'anteprima (400/409…), mostrato così com'è. */
  serverError: { title: string; detail: string } | null;
  /** Il pulsante di invio sta fuori, nel piede della finestra, con `form={id}`. */
  onSubmit: () => void;
}

/**
 * Modulo a schema fisso (spec §6.3): azione, porta o intervallo, protocollo, sorgente.
 * Niente testo libero oltre a porta e rete. I controlli rispecchiano l'agente, che decide.
 */
export function RuleForm({ id, draft, onChange, showErrors, serverError, onSubmit }: RuleFormProps) {
  const errors = showErrors ? draftErrors(draft) : {};
  const accessPorts = useSettings()?.access_ports;
  // senza impostazioni (panoramica non ancora arrivata) niente avviso sulle porte: decide l'agente
  const warnings = draftWarnings(draft, accessPorts ?? []);
  const range = isRange(draft.port);
  const set = (patch: Partial<RuleDraft>) => onChange({ ...draft, ...patch });

  return (
    <Form
      id={id}
      aria-label="Nuova regola"
      className="flex flex-col gap-5"
      validationBehavior="aria"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <div className="flex flex-wrap items-start gap-x-6 gap-y-4">
        <div className="flex flex-col gap-1.5">
          <Label id={`${id}-action`}>Azione</Label>
          <ToggleButtonGroup
            aria-labelledby={`${id}-action`}
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={new Set([draft.action])}
            onSelectionChange={(keys) => {
              const next = [...keys][0];
              if (next === "allow" || next === "deny") set({ action: next as Action });
            }}
          >
            <ToggleButton id="allow">Consenti</ToggleButton>
            <ToggleButton id="deny">
              <ToggleButtonGroup.Separator />
              Blocca
            </ToggleButton>
          </ToggleButtonGroup>
        </div>
        <TextField
          className="min-w-44 flex-1"
          value={draft.port}
          onChange={(port) => {
            // un intervallo vuole tcp o udp: "entrambi" torna a tcp
            set({ port, proto: isRange(port) && draft.proto === "both" ? "tcp" : draft.proto });
          }}
          isInvalid={errors.port !== undefined}
          autoComplete="off"
          spellCheck="false"
          inputMode="numeric"
        >
          <Label>Porta</Label>
          <Input variant="secondary" placeholder="8080 o 6000:6010" className="font-mono tabular-nums" />
          <Description>Una porta o un intervallo (prima:ultima).</Description>
          <FieldError>{errors.port}</FieldError>
        </TextField>
      </div>

      <RadioGroup
        variant="secondary"
        className="gap-2"
        value={draft.proto}
        onChange={(v) => set({ proto: v as Proto })}
        isInvalid={errors.proto !== undefined}
      >
        <Label>Protocollo</Label>
        <div className="flex flex-wrap gap-x-5 gap-y-2 [&_[data-slot=radio]]:mt-0">
          {PROTOS.map((p) => (
            <RadioItem key={p.id} value={p.id} label={p.label} isDisabled={p.id === "both" && range} />
          ))}
        </div>
        {range ? <Description>Per un intervallo scegli tcp o udp.</Description> : <Description>Nel dubbio tcp: quasi tutti i servizi web lo usano.</Description>}
        <FieldError>{errors.proto}</FieldError>
      </RadioGroup>

      <RadioGroup variant="secondary" className="gap-2" value={draft.source} onChange={(v) => set({ source: v as Source })}>
        <Label>Da dove</Label>
        <div className="flex flex-wrap gap-x-5 gap-y-2 [&_[data-slot=radio]]:mt-0">
          {SOURCES.map((s) => (
            <RadioItem key={s.id} value={s.id} label={s.label} />
          ))}
        </div>
        <Description>{SOURCES.find((s) => s.id === draft.source)?.hint}</Description>
      </RadioGroup>

      {draft.source === "cidr" && (
        <TextField value={draft.cidr} onChange={(cidr) => set({ cidr })} isInvalid={errors.cidr !== undefined} autoComplete="off" spellCheck="false">
          <Label>Rete</Label>
          <Input variant="secondary" placeholder="10.0.0.0/8" className="font-mono" />
          <FieldError>{errors.cidr}</FieldError>
        </TextField>
      )}

      <div className="flex flex-col gap-1 rounded-2xl bg-default px-3 py-2.5">
        <span className="text-xs text-muted">La regola</span>
        <p className="text-base font-medium text-foreground tabular-nums">{draftSummary(draft)}</p>
      </div>

      {warnings.map((w) => (
        <Alert key={w} status="warning" className="py-2.5">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{w}</Alert.Description>
          </Alert.Content>
        </Alert>
      ))}

      {serverError && (
        <Alert status="danger" role="alert" className="py-2.5">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{serverError.title}</Alert.Title>
            <Alert.Description>{serverError.detail}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}
    </Form>
  );
}
