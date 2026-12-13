// Alias dei tipi generati: l'unica fonte è `schema.d.ts` (`npm run gen:api`).
import type { components, operations } from "./schema";

type S = components["schemas"];

export type Overview = S["Overview"];
export type Unavailable = S["Unavailable"];
export type SystemStatus = S["SystemStatus"];
export type Throttled = S["Throttled"];
export type DiskUsage = S["DiskUsage"];
export type Memory = S["Memory"];
export type Container = S["Container"];
export type PublishedPort = S["PublishedPort"];
export type Torrent = S["Torrent"];
export type AptStatus = S["AptStatus"];
export type ImageStatus = S["ImageStatus"];
export type SecurityStatus = S["SecurityStatus"];
export type FirewallStatus = S["FirewallStatus"];
export type UfwRule = S["UfwRule"];
export type DockerBypass = S["DockerBypass"];
export type TodoItem = S["TodoItem"];
export type TodoLevel = TodoItem["level"];
export type AptPackage = S["AptPackage"];
export type Job = S["Job"];
export type JobState = Job["state"];
export type ActionResult = S["ActionResult"];
export type MagnetRequest = S["MagnetRequest"];
export type ImagesUpdateRequest = S["ImagesUpdateRequest"];
export type RestartRequest = S["RestartRequest"];
export type ContainerOpRequest = S["ContainerOpRequest"];
export type ProjectOpRequest = S["ProjectOpRequest"];
export type ContainerLogs = S["ContainerLogs"];
export type RuleSpec = S["RuleSpec"];
export type FirewallPreview = S["Preview"];
export type FirewallPending = S["Pending"];
export type FirewallLastChange = S["LastChange"];
export type Settings = S["Settings"];
export type ServiceLink = S["ServiceLink"];
export type CategoryOption = S["CategoryOption"];
export type AuditEntry = S["AuditEntry"];
export type AuditOutcome = AuditEntry["outcome"];
/** Punti dello storico: `[ts in secondi, valore medio del secchio]` (`GET /history/{metric}`). */
export type HistoryPoint = operations["history_history__metric__get"]["responses"][200]["content"]["application/json"][number];

/** Risposta di `/api/me`: la fornisce il backend web, non l'agente, quindi non è nello schema. */
export interface Me {
  login: string;
  name: string | null;
}

export type Library = S["Library"];
export type RecodeReport = S["RecodeReport"];
export type RecodeGroup = S["RecodeGroup"];
export type RecodeFile = S["RecodeFile"];
export type LibraryItem = S["LibraryItem"];
export type LibrarySeason = S["Season"];
export type DeletePreview = S["DeletePreview"];
export type LibraryDeleteRequest = S["LibraryDeleteRequest"];
