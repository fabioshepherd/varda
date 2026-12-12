# web/frontend/ — interfaccia della dashboard

React 19 + Vite 8 + TypeScript, **HeroUI v3** (`@heroui/react` 3.2.x, React Aria) + Tailwind CSS v4, TanStack Query 5. Compilato in `dist/`, servito dal backend web (`POKEDEX_STATIC_DIR`).

## HeroUI
- Solo HeroUI **v3**: niente `HeroUIProvider`, niente `framer-motion`, componenti composti (`<Card><Card.Header>`). Le API di v2 non funzionano.
- Prima di comporre un componente leggere la pagina in `node_modules/@heroui/react/docs/components/<nome>.md` (o skill `heroui-react` / server MCP `heroui-react`); per il tema la skill `heroui-theming`.
- Niente CSS fatto a mano se basta un'utility Tailwind o una variante HeroUI. Il tema sta in `src/theme.css` (token in `@layer theme`, chiaro **e** scuro; modificatori nuovi come `.table-root--compact` in `@layer components`).
- Verde/ambra/rosso (`success`/`warning`/`danger`) solo per gli stati. Contrasto AA in entrambi i temi.
- Chiaro/scuro seguono il browser dal vivo: `public/color-scheme.js`, caricato bloccante in `<head>` di `index.html`, mette classe e `data-theme` su `<html>` prima del primo disegno e a ogni cambio di `prefers-color-scheme` (test in `src/colorScheme.test.ts`). Niente `useTheme` di HeroUI (legge `localStorage`) e niente interruttore manuale. File esterno, non inline: compatibile con una CSP senza `'unsafe-inline'`. Lingua di React Aria: `I18nProvider it-IT` in `Providers.tsx`.
- Forme poco arrotondate: `--radius: 3px` e `--radius-3xl: 8px` in `theme.css` → card, avvisi, popover 8 px; chip, pulsanti (`.button` → `rounded-2xl`), intestazioni delle tabelle, avatar 6 px. Pillole (`rounded-full`) solo per i pallini di stato. Anelli di focus fatti a mano con lo stesso raggio dell'elemento (`rounded-2xl` sui chip).
- Focus e tastiera vengono da React Aria: non toglierli. Elementi cliccabili non nativi → `Button` di HeroUI o di `react-aria-components`, con `focus-visible:focus-ring`.

## Convenzioni
- Testi dell'interfaccia in italiano; codice e identificatori in inglese. Numeri e tempi solo da `src/format.ts` (it-IT: "2,1 MB/s", "52 °C", "12 g 3 h").
- Dati solo tramite gli hook di `src/api/queries.ts` (`useOverview`, `useMe`, `useOverviewPart`); chiamate solo con `apiGet`/`apiPost` di `src/api/client.ts` (errori → `ApiError(status, detail)`; 502/504 = "agente non disponibile", 403 = "accesso non consentito").
- Azioni (Task 14–15): `useApiMutation(path)` in `queries.ts` (POST JSON, poi rilegge la panoramica). Dove stanno i pulsanti: dentro l'`Alert` di ciò che va fatto (apt, immagini; `AlertAction` li centra in verticale), nel `Popover` della tessera di un container, e nello slot `actions` di `BlockCard` solo per le azioni di blocco ("Riavvia la Pi"). Un pulsante disabilitato dice perché con `DisabledReason` (Tooltip su un gruppo raggiungibile da tastiera: "in corso: aggiornamento apt"). Intervallo di aggiornamento: `OVERVIEW_REFETCH_MS` / parametro di `useOverview`.
- Ogni azione: pulsante → `ConfirmDialog` (`AlertDialog`, fuoco su "Annulla", Escape annulla, `tone="danger"` per riavvii e firewall, `requireText="RIAVVIA"` solo per la Pi) → mutazione. Annullare non chiama mai l'API (test). Esiti brevi e rifiuti dell'agente (409, 503 "agente occupato", 404) come `Toast` col `detail` dell'agente: `showResult`/`showActionError` in `components/ActionResult.tsx`. Il 400 del magnet va sotto il campo (`FieldError`).
- Job (apt, immagini): `useJob(id)` rilegge ogni 2 s (`JOB_POLL_MS`) finché `state === "in_corso"` **o finché non ha ancora un dato** (apt può riavviare Docker e la dashboard: si continua a provare, il log dice "in attesa dell'agente…"); smette a job finito o con 404. `ConfirmDialog` conferma una volta sola anche con un doppio clic. `JobsProvider` (in `Providers.tsx`, insieme a `Toast.Provider`) segue l'ultimo job avviato (`useJobs().track(job, kind, title)`), apre il log (`Modal`, `<pre>` che segue la coda se non si è scorso in su) e lo tiene in `sessionStorage` (`pokedex.job`): l'agente non espone i job in corso nella panoramica. Chiudere il log non annulla il job. `JobButton` mostra "in corso" (riapre il log) per il suo `kind` (`apt`, `images`, `images:<progetto>`) e si disabilita mentre ne gira un altro. Job finito a log chiuso → toast.
- Pulsanti calmi: `ghost`/`secondary` piccoli, colore solo per ciò che chiede attenzione; icone sole con `aria-label` e `Tooltip`.
- Tipi solo da `src/api/schema.d.ts`, generato (`npm run gen:api`, che esporta prima `agent/openapi.json`); alias in `src/api/types.ts`. Non modificare `schema.d.ts` a mano; rigenerarlo dopo ogni modifica alle rotte dell'agente e versionarlo.
- Titoli: `h1` BadServer, `h2` blocchi (`Card.Title` reso come `h2`), `h3` sezioni (`SectionTitle`); niente livelli saltati (test in `App.test.tsx`).
- Ogni blocco è un `BlockCard` (`src/components/Card.tsx`, regione `blocco-<block>`, titolo `titolo-<block>` con `tabIndex=-1`) e ogni parte passa da `PartView`: quattro stati obbligatori (caricamento con `Skeleton` a forma del contenuto, vuoto, errore, non disponibile con `Unavailable`) più `null` = "non ancora calcolato".
- Valori di `block` (striscia "Da fare"): `sistema`, `container`, `download`, `aggiornamenti`, `sicurezza`, `firewall` (più `storico` solo lato interfaccia).
- Striscia "Da fare": voci brevi (`shortTodoText` in `TodoStrip.tsx`, per `id` dell'agente: via la parentesi finale, `qbit-setup:*` → "qBittorrent da configurare"), testo completo dell'agente nel tooltip e nel nome accessibile; niente separatori tra i chip. Singolare/plurale li sistema l'agente (`pokedex_azioni/todo.py`).
- Righe di numeri (`SystemCard`): ogni cella è `Tile` con etichetta (più un eventuale `badge` a destra), numero grande, didascalia (`data-slot="stat-*"`, stesse altezze), extra sotto. Temperatura e disco (variante C scelta dal proprietario) hanno sotto una `ThresholdBar`: barra colorata per soglia (`tempLevel`/`diskLevel`), tacche alle soglie (`data-tick`) e scala `0 · soglie · massimo` (`data-slot="scale"`; sul disco il 100 si omette con `showMax={false}`, si sovrapporrebbe al 95). Solo la temperatura ha il `Chip` ("nella norma"/"calda"/"troppo calda").
- Torrent (`DownloadsCard`, variante C): `Table` "Torrent" con colonne Nome (troncato, tooltip coi dettagli) / Avanzamento (barra + %) / Velocità (↓ se scarica, altrimenti ↑, altrimenti "—") / Stato (`Chip`: errore, bloccato, ETA, "condivide", "completato", stato a riposo). Ordine: problemi, in download, completati; oltre 5 righe "mostra tutti (N)". Il campo magnet resta sopra la tabella.
- Accessi SSH (`SecurityCard`, variante C): linea del tempo `<ol>` "Ultimi accessi SSH": ora a sinistra, pallino verde (riuscito) o ambra (fallito), "utente è entrato" / "utente ha fallito l'accesso", sotto `IP · provenienza` con `ipOrigin` (LAN 192.168.0.0/16, Tailscale 100.64.0.0/10 e fd7a:115c:a1e0::/48, altrimenti internet).
- Card nella stessa riga della griglia: per le liste `ShowMore fill` distribuisce le righe sull'altezza (le tabelle no: restano in alto).
- Liste lunghe: `ShowMore` (`src/components/ShowMore.tsx`, "mostra tutti (N)"), mai altezze fisse che tagliano righe.
- Dettagli secondari (immagine, categoria, orari assoluti) in un `Tooltip`; stati a parole solo quando non sono normali.

## Schede (spec §5.5)
- Intestazione e striscia "Da fare" sopra le `Tabs` di HeroUI (variante `secondary`): **Panoramica · Sicurezza · Firewall · Storico**.
- Scheda attiva in `location.hash` (`#panoramica`, `#sicurezza`, `#firewall`, `#storico`) tramite `useHashTab` in `src/tabs.ts`; hash sconosciuto → Panoramica.
- Una voce "Da fare" passa alla scheda giusta (`tabForBlock`) e poi scorre e mette il fuoco sul titolo del blocco (`goToBlock`). Blocco nuovo → aggiungerlo a `tabForBlock`.
- Panoramica, in ordine: riga di numeri (`SystemCard`, descrizione "host <nome>": SoC, disco, alimentazione, carico, uptime), poi griglia a 12 colonne: Download (7) + Container (5), Aggiornamenti (12). Celle della stessa riga alla stessa altezza.
- Le schede diverse da Panoramica mostrano il numero di voci "Da fare" in un `Chip` accanto all'etichetta (non un `Badge` sovrapposto).

## Dove vanno le prossime funzioni
- Comandi (Task 14, fatti): `MagnetForm` in cima a `DownloadsCard`. Container (variante D scelta dal proprietario): griglia di tessere (`ContainerTile`: avatar con iniziali nel colore dello stato, pallino `Badge` se aggiornabile, problemi prima); la tessera è un pulsante che apre un `Popover` con dettagli (immagine, stato Docker, progetto) e azioni: "Riavvia" (solo `restartable`) e "Aggiorna immagine" (immagine aggiornabile, progetto compose noto, non escluso). Aggiornamenti (variante C): un `Alert` per apt e uno per le immagini, col pulsante dentro ("Aggiorna apt"; "Aggiorna" se un solo progetto, altrimenti "Aggiorna tutte"); niente da fare → una riga "Tutto aggiornato · controllato …". Gli `Alert` qui non hanno `role="alert"` (non urgenti). "Riavvia la Pi" nelle `actions` di `UpdatesCard`, `ghost` rosso.
- Task 15 (firewall): modifica regole nella scheda Firewall (`FirewallCard`), con il conto alla rovescia di `PendingAlert` (scadenza = `dataUpdatedAt` + `seconds_left`: orologio del browser, mai quello della Pi).
- Task 16 (storico): grafici uPlot e registro azioni in `HistoryCard` (scheda Storico, ora segnaposto "In arrivo").
- Soglie solo per colorare (`src/thresholds.ts`: SoC 65/75 °C su scala 85, disco 85/95 %); le voci "Da fare" le decide l'agente.
- Budget: JS compresso < 300 KB (`npm run build` stampa le dimensioni). Niente librerie di grafici oltre a uPlot (Task 16).

## Test
- Vitest + Testing Library + MSW (`src/test/`; `setup.ts` aggiunge a jsdom `matchMedia`, `scrollIntoView`, `ResizeObserver`, `getAnimations` e azzera `location.hash`, `sessionStorage` e i toast): `handlers.ts` (server MSW, `serveOverview`, `failOverview`, `recordPost` per i corpi delle POST, `serveJob` per una sequenza di stati di un job), `fixtures.ts` (panoramica e risposte delle azioni reali di `serve --fake`), `render.tsx` (`renderWithClient(ui, client, { jobPollMs })`).
- Cercare per ruolo ed etichetta (`getByRole`, `getByLabelText`), non per classi, salvo i colori di stato (`chip--danger`).
- Login nei test solo `fabio@example.com`.
- Comandi: `npm run typecheck && npm test && npm run build`.

## Sviluppo locale
1. Agente finto: `cd agent && uv run pokedex-agent serve --fake --config config.example.toml --socket /tmp/pokedex.sock`
2. Backend web: `cd web && POKEDEX_ALLOWED_LOGIN=fabio@example.com POKEDEX_AGENT_SOCKET=/tmp/pokedex.sock uv run python -m pokedex_web` (porta 8088)
3. `npm run dev`: il proxy di Vite inoltra `/api` al backend (`POKEDEX_DEV_BACKEND`, default `http://127.0.0.1:8088`) aggiungendo `Tailscale-User-Login: fabio@example.com` e `Tailscale-User-Name: Fabio`, **solo** nel server di sviluppo (`vite.config.ts`); il bundle non le contiene.

## Versioni
- TypeScript 6.x, non 7: `openapi-typescript` 7.13 usa l'API JS di `typescript` (`ts.factory`), che il 7 non espone; l'`override` in `package.json` gli fa usare la versione del progetto.
