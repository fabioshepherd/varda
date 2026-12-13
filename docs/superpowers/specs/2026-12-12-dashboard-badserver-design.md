# Varda — dashboard di BadServer — design

Data: 12/12/2026 · Fonte dei requisiti: "Dashboard di BadServer — requisiti (12/12/2026)", raccolti in chat con Fabio.
Nome: **Varda** (veneziano, "guarda!"), prima "project-pokedex" [F]. Lo usano repo (`fabioshepherd/varda`), immagine (`varda`), agente (`varda-agent`), gruppo di sistema e pacchetti. Nella pagina la dashboard resta intestata "BadServer".
Legenda: **[F]** deciso da Fabio · **[C]** scelta di Claude, correggibile.

## 1. Perché

Fabio vuole aprire una pagina e vedere subito lo stato di BadPi/BadServer (Raspberry Pi 4, 4 GB, Debian 13; oggi ci girano Emby, Plex, qBittorrent, Homepage, Dockge, Filebrowser) e cosa richiede il suo intervento, e lanciare le operazioni di tutti i giorni (magnet, aggiornamenti, riavvii, firewall) senza passare da SSH o dalla chat con Claude. [F]

Successo: in 5 secondi dall'apertura sa se c'è qualcosa da fare; ogni operazione ricorrente si fa in due clic con conferma; non può chiudersi fuori dal server.

## 2. Obiettivi, non-obiettivi, anti-obiettivi

**Obiettivi (prima versione)**
- Stato di sistema, container, download, aggiornamenti, sicurezza e rete (sola lettura).
- Striscia "Da fare" in cima con tutte le segnalazioni.
- Comandi da elenco chiuso: aggiungi magnet, aggiornamenti apt e immagini, riavvio container e Pi, regole firewall.
- Storico essenziale (90 giorni).
- Installabile come pacchetto nello stack ("tipo Homepage"). [F]

**Non-obiettivi** [F]: chat con LLM locale (dopo, ma il design non deve impedirla); notifiche di qualsiasi tipo; più utenti o ruoli; accesso da Internet.

**Anti-obiettivi** (fallimento anche se "funziona")
- Qualunque modo di eseguire comandi arbitrari dalla dashboard.
- Codice con privilegi root raggiungibile dalla rete.
- Fabio che si chiude fuori dal server per una regola firewall.
- Dashboard che appesantisce la Pi al punto da disturbare Emby.
- Azioni scritte due volte (una per la dashboard, una per il server MCP).

## 3. Vincoli

- Accesso solo tramite Tailscale, anche da casa: nessuna porta della dashboard aperta sulla LAN. [F: "se Tailscale può avere un senso di autenticazione ok usiamolo"]
- Mai esposta su Internet: niente port forwarding, Funnel, tunnel pubblici. [F]
- Un solo utente ammesso: il login Tailscale di Fabio (tutti i dispositivi della tailnet sono suoi; il login sta nella configurazione, non nel codice). [F]
- **Niente Radarr né Sonarr**: non ci sono e non vanno aggiunti. [F] Questo sostituisce il §6 dei requisiti sull'import via Radarr/Sonarr.
- Segreti in `/etc/mcp-homeserver.env` (root, chmod 600), come previsto per il server MCP. Il file oggi non esiste sulla Pi: lo crea lo script di installazione dell'agente.
- La dashboard non modifica sé stessa; Claude Code resta il canale di sviluppo.
- Frontend React. [F]
- Hardware condiviso con Emby e Plex: budget indicativo [C] ≤ 100 MB RAM per il container web e ≤ 60 MB per l'agente, CPU trascurabile a riposo.

## 4. Approcci considerati

| | Strada | Pro | Contro |
|---|---|---|---|
| **A** | **Container web non privilegiato + agente root sull'host via socket Unix** | Niente root nella parte esposta; il container non ha né socket Docker né segreti; installabile con compose; l'agente è l'unico punto dove vivono le azioni, riusabile dal server MCP | Due pezzi da installare (immagine + servizio systemd) |
| B | Tutto sull'host, utente normale + sudoers puntuali | Un solo processo, più leggero | Non è un pacchetto; il processo esposto può alzare i privilegi via sudo; sudoers con argomenti è fragile |
| C | Container privilegiato o con socket Docker (anche con socket-proxy) | Un solo pezzo | È root mascherato; il socket Docker equivale a root sull'host |

**Scelta: A.** [F] Ricerca a supporto: Tailscale Serve inietta l'identità e richiede che il servizio ascolti solo su localhost (docs Tailscale Serve); ufw non ha un'applicazione temporanea nativa e la pratica comune è un timer systemd programmato prima della modifica (bug Launchpad #1736127 e guide 2026), operazione che richiede root sull'host.

## 5. Architettura

```
 Mac (Tailscale) ──HTTPS──► tailscale serve (host) ──► 127.0.0.1:8088
                                                            │
                                            ┌───────────────▼───────────────┐
                                            │ container "varda"    │
                                            │ utente non-root, nessun       │
                                            │ socket Docker, nessun segreto │
                                            │ FastAPI + React compilato     │
                                            └───────────────┬───────────────┘
                                                            │ /run/varda-agent/agent.sock
                                            ┌───────────────▼───────────────┐
 server MCP (/home/pi/mcp-system) ────►│ varda-agent (systemd,root)│──► ufw, apt, systemctl,
                                            │ elenco chiuso di azioni       │    docker, vcgencmd,
                                            │ storico in SQLite             │    journalctl, tailscale,
                                            └───────────────────────────────┘    qBittorrent API
```

### 5.1 Ingresso e autenticazione
- `tailscale serve` sull'host pubblica la dashboard sul nome della Pi nella tailnet in HTTPS e inoltra a `127.0.0.1:8088`. [C]
- Il container pubblica la porta **solo** su `127.0.0.1` (Docker scavalca ufw sulle porte pubblicate su tutte le interfacce, quindi non va mai pubblicata su `0.0.0.0`).
- Il backend accetta una richiesta solo se `Tailscale-User-Login` è uguale al login ammesso (configurato nel file env, non nel codice); altrimenti risponde 403. Serve scarta le intestazioni falsificate dall'esterno; dentro la Pi solo processi locali possono raggiungere `127.0.0.1:8088`, accettato come rischio residuo.
- Limite noto: le intestazioni non ci sono per richieste da dispositivi con tag Tailscale; il Mac di Fabio non deve essere taggato.
- Le richieste che cambiano qualcosa (POST) richiedono anche un controllo anti-CSRF (es. verifica di `Origin`/`Sec-Fetch-Site`). [C]

### 5.2 Agente (`varda-agent`)
- Servizio systemd con privilegi root, in Python. Ascolta **solo** su un socket Unix `/run/varda-agent/agent.sock`, gruppo dedicato `varda`, permessi 660. Nessuna porta di rete.
- Protocollo [C]: HTTP/JSON sul socket Unix (es. FastAPI/uvicorn con `--uds`), così container e server MCP usano lo stesso client. Il controllo d'accesso è il filesystem: cartella `/run/varda-agent` `0750 root:varda` e socket `0660 root:varda`, cioè solo root e i processi col gruppo `varda` (il container lo riceve con `group_add`) possono collegarsi; l'agente non verifica altro. Verificare il chiamante con `SO_PEERCRED` (uid/gid ammessi) è un passo futuro, da fare quando il server MCP diventa client dell'agente (§5.3). [C, rivisto nella revisione finale]
- Espone un **elenco chiuso** di azioni, ciascuna con parametri validati (tipi e valori ammessi: nomi di container presi dalla lista reale, regole firewall con schema rigido, URI magnet con formato verificato). Nessun parametro finisce in una shell; i comandi si lanciano con lista di argomenti.
- Legge i segreti (credenziali qBittorrent) da `/etc/mcp-homeserver.env`. Il container non vede nessun segreto.
- Scrive il registro dei comandi e lo storico in SQLite in `/var/lib/varda-agent/`.
- Le operazioni lunghe (apt, pull immagini) girano come job: l'azione restituisce subito un id, il log e l'esito si leggono dopo. apt gira in un'unità transitoria `systemd-run` così sopravvive a un riavvio dell'agente o di Docker.

### 5.3 Condivisione con il server MCP
- Le azioni vivono in un solo pacchetto Python (nome di lavoro `varda_azioni`) usato dall'agente.
- Il server MCP esistente diventa un **client** dell'agente (stesso socket, stesso elenco di azioni) invece di avere una propria implementazione. Così le azioni root stanno in un posto solo e il server MCP smette di aver bisogno di privilegi propri per quelle operazioni.
- Il codice del server MCP (`/home/pi/mcp-system/`) e la bozza della sessione precedente non sono disponibili qui; `/etc/mcp-homeserver.env` non esiste sulla Pi. Quindi l'agente nasce come **casa unica delle azioni** con un'API pensata per essere usata anche da un client MCP; il collegamento del server MCP all'agente è una fase separata, dopo la dashboard. [C]

### 5.4 Container web (`varda`)
- Un'immagine sola: build multi-stage (Node per compilare il frontend, Python slim per il runtime), arm64. Gira come utente non root, filesystem in sola lettura, `cap_drop: ALL`, `no-new-privileges`. [C]
- Backend FastAPI: autentica, fa da tramite verso l'agente, serve il frontend statico. Non ha logica privilegiata.
- Monta il socket dell'agente; il gruppo del processo nel container coincide col gid `varda` dell'host.
- Lo spazio per la futura chat LLM: un nuovo router del backend e un nuovo blocco del frontend; nulla nel design lo impedisce.

### 5.5 Frontend
- Vite + React + TypeScript. [C]
- TanStack Query per i dati: aggiornamento automatico ogni 30 s, pulsante "aggiorna ora", ora dell'ultimo aggiornamento visibile.
- Interfaccia con **HeroUI v3** (`@heroui/react`, basato su React Aria e Tailwind CSS v4) [F]; la qualità di UX e UI è un requisito [F]. Lo sviluppo usa le skill ufficiali `heroui-react`/`heroui-theming` e il server MCP `@heroui/react-mcp`. [F]
- Grafici dello storico con una libreria leggera (uPlot o equivalente), con i colori del tema HeroUI. [C]
- Desktop first. **Organizzazione rivista con Fabio dopo la prima versione (12/12/2026), che risultava "molto confusionaria"** [F]:
  - **Schede in alto** [F]: `Panoramica` · `Libreria` · `Sicurezza` · `Firewall` · `Storico` (la scheda Libreria è del secondo giro, vedi `2026-12-13-secondo-giro-design.md`). L'intestazione (BadServer, utente, "aggiornato HH:MM", Aggiorna) e la striscia "Da fare" restano visibili sopra le schede, su tutte. Un elemento della striscia porta alla scheda e al blocco giusti. La scheda attiva sta nell'indirizzo (`#sicurezza`), così il tasto indietro e un segnalibro funzionano. [C]
  - **Panoramica = tutto in una pagina** [F], con solo ciò che Fabio usa spesso [F]: stato della Pi, download e aggiunta magnet, container (riavvio e **aggiornamento dell'immagine del singolo container**), aggiornamenti apt e immagini, riavvio della Pi; sotto la riga dei numeri, il blocco Servizi con i collegamenti ai servizi. Libreria, sicurezza e rete, firewall e storico/registro hanno la loro scheda.
  - **Stile calmo e arioso** [F]: pochi numeri grandi e leggibili, molto spazio, colori solo per gli stati (verde/ambra/rosso), niente tabelle dense in Panoramica; i dettagli secondari (nome immagine, IP, versioni) in un `Tooltip` o in una riga espandibile. Ciò che funziona occupa poco (una riga), ciò che richiede attenzione si vede. [C]
  - Niente buchi: i blocchi di una riga hanno altezza coerente; le liste lunghe mostrano i primi elementi e "mostra tutti". [C]

```
┌ BadServer ─────────────────────────────────── fabio · aggiornato 12:43 [Aggiorna] ┐
│ ⚠ Da fare: 61 aggiornamenti apt (toccano Docker) · disco 87% · 1 torrent in errore │
│ [Panoramica]  Libreria   Sicurezza   Firewall   Storico                            │
├───────────────────────────────────────────────────────────────────────────────────┤
│  52 °C SoC      77 % disco (900 GB liberi)      alimentazione ok      su da 12 g   │
├──────────────────────────────────────────┬────────────────────────────────────────┤
│ Download                    ↓ 2,1 MB/s   │ Container                 6 su 8 ok    │
│ [magnet:?…                ] Film|Serie [+]│ ● emby                  [↻] [⬆ aggiorna]│
│ Film X        ██████░░░  64 %  30 min    │ ● qbittorrent  non sano  [↻]            │
│ Serie Y       ██████████ in condivisione │ ○ filebrowser  fermo     [↻]            │
├──────────────────────────────────────────┼────────────────────────────────────────┤
│ Aggiornamenti                            │ Pi                                     │
│ apt: 61 pacchetti (toccano Docker) [Aggiorna]  immagini: 3 [Aggiorna tutte] │ [Riavvia]│
└──────────────────────────────────────────┴────────────────────────────────────────┘
```

## 6. Funzioni

### 6.1 Sola lettura
- **Sistema**: temperatura SoC, `get_throttled` decodificato (sottotensione/throttling ora e dall'avvio), uptime, carico, spazio su `/mnt/badhd`.
- **Container**: tutti quelli in esecuzione sull'host, con stato (avviato, fermo, in errore, healthcheck).
- **Download**: torrent di qBittorrent con nome, categoria, avanzamento, velocità, stato.
- **Aggiornamenti**: pacchetti apt aggiornabili (simulazione, senza installare) con segnalazione se toccano Docker (`docker-ce`, `docker-ce-cli`, `containerd.io`, `docker-compose-plugin` o equivalenti); immagini dei container con una versione più recente nel registro (confronto del digest locale con quello remoto, senza scaricare). La lista apt si ricalcola al più ogni poche ore, non a ogni aggiornamento della pagina. [C]
- **Sicurezza e rete**: regole ufw; porte in ascolto e processo che le apre; IP LAN e Tailscale; dispositivi della tailnet; utenti collegati ora; ultimi accessi SSH e tentativi falliti (24 h); utenti con uid 0 o nel gruppo sudo.

### 6.2 "Da fare"
Fonti e soglie [P dei requisiti, adattate]:
- aggiornamenti apt in sospeso (evidenziando quelli che toccano Docker: "i container verranno riavviati");
- immagini aggiornabili;
- container fermi, in errore o non sani;
- disco `/mnt/badhd` ≥ 85% avviso, ≥ 95% critico;
- throttling o sottotensione attivi o avvenuti dall'avvio;
- SoC > 75 °C;
- **torrent in errore o bloccati** (es. file mancanti, nessun avanzamento per molto tempo) — sostituisce "import fallito", che senza Radarr/Sonarr non esiste più;
- accessi SSH falliti nelle ultime 24 h o accessi riusciti da IP mai visti;
- modifica firewall in attesa di conferma (conto alla rovescia).

### 6.3 Comandi
Ogni comando che cambia qualcosa: conferma prima, esito e log dopo, voce nel registro.

**Aggiungi magnet** [F]
- Campo magnet incollato a mano + scelta Film / Serie.
- L'agente aggiunge il torrent a qBittorrent con la categoria `film` o `serie`; le categorie hanno percorso di salvataggio `/mnt/badhd/movies` e `/mnt/badhd/tv`. [C]
- **Stato attuale della Pi**: il container `qbittorrent` (linuxserver, compose in `/home/pi/docker/qbittorrent`) monta solo `/mnt/badhd/download -> /downloads` (e la config). Va quindi modificato il suo compose aggiungendo `/mnt/badhd/movies -> /movies` e `/mnt/badhd/tv -> /tv`; i percorsi delle categorie sono quelli visti dal container (`/movies`, `/tv`). Lo spostamento a fine download tra due mount diversi diventa copia + cancellazione (stesso disco: qualche minuto per file grandi, serve spazio libero temporaneo pari al file). Alternativa scartata: un unico mount di `/mnt/badhd`, che darebbe a qBittorrent accesso anche alle configurazioni degli altri servizi. [C]
- Il download avviene in una cartella temporanea di qBittorrent (`/downloads/incomplete`, sul disco esterno) e qBittorrent lo sposta da solo nella cartella della categoria quando finisce. Il seed continua dalla posizione finale; nessuno rinomina o sposta i file dopo (rinominare romperebbe il seed). [C]
- Limite noto: la cartella finale ha il nome del torrent; Emby di solito lo riconosce, ma per le serie l'organizzazione in cartelle `Serie/Stagione` non è garantita. Fuori dalla prima versione.
- Le categorie e la cartella temporanea si configurano una volta in qBittorrent (via API all'installazione o a mano); l'agente controlla all'avvio che esistano e segnala in "Da fare" se mancano.
- I torrent aggiunti in altro modo non vengono toccati.

**Aggiornamenti**
- apt: `apt-get update` + `upgrade` non interattivo, come job; avviso in conferma se tocca Docker.
- Immagini: pull e ricreazione con docker compose. Sulla Pi ogni servizio è un progetto compose in `/home/pi/docker/<nome>` (gestiti anche da Dockge): l'agente ricava i progetti dalle etichette compose dei container, aggiorna un progetto alla volta o tutti. Escluso il progetto della dashboard (la dashboard non aggiorna sé stessa). [C]

**Riavvii**
- Un container fra quelli in esecuzione sull'host (escluso `varda`). [C]
- Dal secondo giro: avvio e arresto di container e progetti compose, lettura dei log, cancellazione di film, serie o stagioni dalla libreria (con il torrent collegato); dettagli in `2026-12-13-secondo-giro-design.md`. [F]
- La Pi intera, con doppia conferma. [C]

**Firewall**
- Vedere le regole; aggiungere ed eliminare regole con un modulo a schema fisso (azione allow/deny, porta o intervallo, protocollo, sorgente: LAN, tailscale0, IP/rete specifica). Niente testo libero.
- **Regole bloccate**, non modificabili né eliminabili dalla dashboard: le attuali `22 ALLOW IN 192.168.1.0/24` e `22 ALLOW IN 100.64.0.0/10` (SSH da LAN e da Tailscale) e `443/tcp ALLOW IN on tailscale0`, aggiunta dall'installazione: il traffico verso `tailscale serve` entra da `tailscale0` e può essere filtrato da ufw. [C, corretto nel piano] L'elenco è configurato nell'agente, non nel frontend; il confronto con le regole reali è sul contenuto, non sul numero (i numeri cambiano).
- **Porte di Docker**: le porte pubblicate dai container su tutte le interfacce scavalcano ufw (Docker scrive le proprie regole iptables). Il blocco Firewall le mostra a parte, con l'avviso "non governata da ufw", così la vista non inganna. Le regole ufw esistenti per 32400 (Plex) e 8082 vanno lette con questo in mente.
- **Anteprima**: prima di applicare, l'agente mostra le righe risultanti (`ufw --dry-run`).
- **Annullamento automatico dopo 2 minuti**: l'agente salva una copia delle regole (`/etc/ufw/*.rules`), programma un timer systemd transitorio di 120 s che ripristina la copia e ricarica ufw, **poi** applica la modifica. "Tutto ok" dalla dashboard cancella il timer. Se l'agente o la Pi si riavviano nella finestra, all'avvio l'agente trova la modifica non confermata e ripristina. Una sola modifica in attesa alla volta.
- Applicazioni, conferme e annullamenti automatici vanno nel registro.

## 7. Storico
- Raccolto dall'agente in SQLite [C]: temperatura SoC ogni minuto, spazio libero su `/mnt/badhd` ogni ora, temperatura dischi ogni 10 minuti quando disponibile (da `smartctl`; il blocco si nasconde se il dato non c'è).
- Registro comandi: quando, cosa, parametri, esito, log (troncato).
- Conservazione 90 giorni, pulizia giornaliera. Grafici: SoC 24 h / 7 g, disco 30 g, dischi 7 g.

## 8. Pacchetto e installazione [C]
- Repo con: `agent/` (pacchetto Python + unità systemd + script di installazione), `web/` (backend + frontend + Dockerfile), `compose.yaml` d'esempio, documentazione di installazione.
- Codice in questo repo (`fabioshepherd/varda`). [F]
- Immagine `varda` arm64 compilata da GitHub Actions e pubblicata **pubblica** su GHCR, così la Pi la scarica senza token [F]; si aggiunge come progetto compose in `/home/pi/docker/varda`, come gli altri servizi.
- Agente installato sull'host (Debian 13 trixie, aarch64, Python 3.13) con uv in un ambiente dedicato; lo script crea gruppo, cartelle, `/etc/mcp-homeserver.env`, unità systemd e configura `tailscale serve` (oggi nessuna configurazione serve attiva). Prerequisito da verificare: certificati HTTPS abilitati nella tailnet (console Tailscale, DNS → HTTPS); lo script lo controlla e si ferma con un messaggio chiaro se mancano.
- Configurazione (login ammesso, soglie, regole bloccate, percorsi) in un file di configurazione dell'agente; segreti solo in `/etc/mcp-homeserver.env`.

## 9. Sviluppo con Claude Code [F]
- `CLAUDE.md` breve alla radice (sempre caricato) e `CLAUDE.md` per pacchetto (`agent/`, `web/`, `web/frontend/`), caricati solo quando si lavora lì; una regola con percorsi per i file del firewall in `.claude/rules/`; skill HeroUI e server MCP nel progetto. Dettagli nel Task 0 del piano.

## 10. Lasciato a chi costruisce
- Struttura interna dei pacchetti, nomi delle rotte, schema SQLite.
- Libreria CSS/componenti e grafici, purché leggera.
- Come si interroga il registro per i digest delle immagini.
- Dettagli di decodifica di `get_throttled`, parsing di journalctl, ss, ufw.
- Strategia di test: le azioni dell'agente vanno testate con i comandi di sistema simulati; il flusso firewall (applica → timer → ripristino) va testato a fondo, anche il caso di riavvio dell'agente nella finestra.
