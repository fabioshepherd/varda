# web/frontend/ — interfaccia della dashboard

React 19 + Vite 8 + TypeScript, **HeroUI v3** (`@heroui/react` 3.2.x, React Aria) + Tailwind CSS v4, TanStack Query 5. Compilato in `dist/`, servito dal backend web (`POKEDEX_STATIC_DIR`).

## HeroUI
- Solo HeroUI **v3**: niente `HeroUIProvider`, niente `framer-motion`, componenti composti (`<Card><Card.Header>`). Le API di v2 non funzionano.
- Prima di comporre un componente leggere la pagina in `node_modules/@heroui/react/docs/components/<nome>.md` (o skill `heroui-react` / server MCP `heroui-react`); per il tema la skill `heroui-theming`.
- Niente CSS fatto a mano se basta un'utility Tailwind o una variante HeroUI. Il tema sta in `src/theme.css` (token in `@layer theme`, chiaro **e** scuro; modificatori nuovi come `.table-root--compact` in `@layer components`).
- Verde/ambra/rosso (`success`/`warning`/`danger`) solo per gli stati. Contrasto AA in entrambi i temi.
- Chiaro/scuro seguono il sistema (`useTheme("system")` in `App.tsx`). Lingua di React Aria: `I18nProvider it-IT` in `Providers.tsx`.
- Focus e tastiera vengono da React Aria: non toglierli. Elementi cliccabili non nativi → `Button` di HeroUI o di `react-aria-components`, con `focus-visible:focus-ring`.

## Convenzioni
- Testi dell'interfaccia in italiano; codice e identificatori in inglese. Numeri e tempi solo da `src/format.ts` (it-IT: "2,1 MB/s", "52 °C", "12 g 3 h").
- Dati solo tramite gli hook di `src/api/queries.ts` (`useOverview`, `useMe`, `useOverviewPart`); chiamate solo con `apiGet`/`apiPost` di `src/api/client.ts` (errori → `ApiError(status, detail)`; 502/504 = "agente non disponibile", 403 = "accesso non consentito").
- Azioni (Task 14–15): `useApiMutation(path)` in `queries.ts` (POST JSON, poi rilegge la panoramica); pulsanti nello slot `actions` di `BlockCard`. Intervallo di aggiornamento: `OVERVIEW_REFETCH_MS` / parametro di `useOverview`.
- Tipi solo da `src/api/schema.d.ts`, generato (`npm run gen:api`, che esporta prima `agent/openapi.json`); alias in `src/api/types.ts`. Non modificare `schema.d.ts` a mano; rigenerarlo dopo ogni modifica alle rotte dell'agente e versionarlo.
- Titoli: `h1` BadServer, `h2` blocchi (`Card.Title` reso come `h2`), `h3` sezioni (`SectionTitle`); niente livelli saltati (test in `App.test.tsx`).
- Ogni blocco è un `BlockCard` (`src/components/Card.tsx`, regione `blocco-<block>`, titolo `titolo-<block>` con `tabIndex=-1`) e ogni parte passa da `PartView`: quattro stati obbligatori (caricamento con `Skeleton` a forma del contenuto, vuoto, errore, non disponibile con `Unavailable`) più `null` = "non ancora calcolato".
- Valori di `block` (striscia "Da fare"): `sistema`, `container`, `download`, `aggiornamenti`, `sicurezza`, `firewall` (più `pi` e `storico` solo lato interfaccia).
- Liste lunghe: `ShowMore` (`src/components/ShowMore.tsx`, "mostra tutti (N)"), mai altezze fisse che tagliano righe.
- Dettagli secondari (immagine, categoria, orari assoluti) in un `Tooltip`; stati a parole solo quando non sono normali.

## Schede (spec §5.5)
- Intestazione e striscia "Da fare" sopra le `Tabs` di HeroUI (variante `secondary`): **Panoramica · Sicurezza · Firewall · Storico**.
- Scheda attiva in `location.hash` (`#panoramica`, `#sicurezza`, `#firewall`, `#storico`) tramite `useHashTab` in `src/tabs.ts`; hash sconosciuto → Panoramica.
- Una voce "Da fare" passa alla scheda giusta (`tabForBlock`) e poi scorre e mette il fuoco sul titolo del blocco (`goToBlock`). Blocco nuovo → aggiungerlo a `tabForBlock`.
- Le schede diverse da Panoramica mostrano un `Badge` con le voci "Da fare" che le riguardano.
- Panoramica, in ordine: riga di numeri (`SystemCard`: SoC, disco, alimentazione, uptime), poi griglia a 12 colonne: Download (7) + Container (5), Aggiornamenti (8) + Pi (4). Celle della stessa riga alla stessa altezza.

## Dove vanno le prossime funzioni
- Task 14 (comandi): campo magnet in `MagnetSlot` (`DownloadsCard`); Riavvia/Aggiorna immagine nella riga di `ContainerRow`; "Aggiorna pacchetti"/"Aggiorna immagini" nello slot azione di `SummaryLine` (`UpdatesCard`); Riavvia il Pi nelle `actions` di `PiCard`; categoria Film/Serie con `ToggleButtonGroup`; esito delle azioni con `Toast`. Sempre `useApiMutation` + conferma.
- Task 15 (firewall): modifica regole nella scheda Firewall (`FirewallCard`), con il conto alla rovescia di `PendingAlert`.
- Task 16 (storico): grafici uPlot e registro azioni in `HistoryCard` (scheda Storico, ora segnaposto "In arrivo").
- Soglie solo per colorare (`src/thresholds.ts`); le voci "Da fare" le decide l'agente.
- Budget: JS compresso < 300 KB (`npm run build` stampa le dimensioni). Niente librerie di grafici oltre a uPlot (Task 16).

## Test
- Vitest + Testing Library + MSW (`src/test/`; `setup.ts` aggiunge a jsdom `matchMedia`, `scrollIntoView`, `ResizeObserver`, `getAnimations` e azzera `location.hash`): `handlers.ts` (server MSW, `serveOverview`, `failOverview`), `fixtures.ts` (panoramica reale di `serve --fake` in `overview.json`), `render.tsx` (`renderWithClient`).
- Cercare per ruolo ed etichetta (`getByRole`, `getByLabelText`), non per classi, salvo i colori di stato (`chip--danger`).
- Login nei test solo `fabio@example.com`.
- Comandi: `npm run typecheck && npm test && npm run build`.

## Sviluppo locale
1. Agente finto: `cd agent && uv run pokedex-agent serve --fake --config config.example.toml --socket /tmp/pokedex.sock`
2. Backend web: `cd web && POKEDEX_ALLOWED_LOGIN=fabio@example.com POKEDEX_AGENT_SOCKET=/tmp/pokedex.sock uv run python -m pokedex_web` (porta 8088)
3. `npm run dev`: il proxy di Vite inoltra `/api` al backend (`POKEDEX_DEV_BACKEND`, default `http://127.0.0.1:8088`) aggiungendo `Tailscale-User-Login: fabio@example.com` e `Tailscale-User-Name: Fabio`, **solo** nel server di sviluppo (`vite.config.ts`); il bundle non le contiene.

## Versioni
- TypeScript 6.x, non 7: `openapi-typescript` 7.13 usa l'API JS di `typescript` (`ts.factory`), che il 7 non espone; l'`override` in `package.json` gli fa usare la versione del progetto.
