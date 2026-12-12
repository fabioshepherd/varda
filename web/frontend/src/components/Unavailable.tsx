import { Alert } from "@heroui/react";

/** Una fonte dell'agente non ha risposto (`Unavailable` nello schema). */
export function Unavailable({ error }: { error: string }) {
  return (
    <Alert status="warning" className="py-2">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Description>non disponibile: {error}</Alert.Description>
      </Alert.Content>
    </Alert>
  );
}
