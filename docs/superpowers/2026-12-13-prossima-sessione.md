# Prossima sessione: container, servizi, libreria e H.265 (13/12/2026)

Brief per la sessione che continua Varda dopo l'installazione sulla Pi. Prima di tutto
leggere `CLAUDE.md` (radice e pacchetti), lo spec in `docs/superpowers/specs/`, il piano in
`docs/superpowers/plans/` e `docs/superpowers/2026-12-12-decisioni-e-rimandi.md`.
Percorso: brainstorming con Fabio sulle domande aperte → aggiornare lo spec → piano → esecuzione.

## Situazione sulla Pi (13/12/2026)
- Varda installata e funzionante (agente `varda-agent` + container `varda` dietro `tailscale serve`).
- Container rimasti: `emby`, `qbittorrent`, `filebrowser`, `varda`. Tolti Plex, Homepage e Dockge.
- Stack compose in `~/docker/<nome>` (home dell'utente sulla Pi; nella guida `/home/pi` è un esempio).
- Media: `/mnt/badhd/movies` (Film), `/mnt/badhd/tv` (Serie), download in `/mnt/badhd/download`.
- Filebrowser sulla 8082 (regole ufw per LAN e Tailscale); Fabio lo usa solo per vedere e cancellare film e serie.
- Controller `memory` dei cgroup spento: limiti di memoria ignorati (rimandato, vedi decisioni).

## Scopo: poter togliere Dockge, Homepage e Filebrowser senza sentirne la mancanza

### 1. Gestione dei container (al posto di Dockge)
- Avvia, ferma, riavvia (container o stack compose), log in sola lettura (ultime N righe).
- Mai su Varda stessa; niente modifica dei compose, niente terminale (sarebbero comandi
  liberi / root mascherato). Aggiungere servizi nuovi resta via SSH o Claude Code.
- Ogni azione da elenco chiuso, con conferma e registro.

### 2. Blocco "Servizi" (al posto di Homepage)
- Link ai servizi (Emby, qBittorrent, …) definiti in `config.toml`, nessun widget.

### 3. Scheda "Libreria" (al posto di Filebrowser) — approvata da Fabio
- Elenchi Film e Serie: una riga per cartella direttamente dentro `movies`/`tv`, con nome,
  dimensione, data di arrivo; dal più recente, ricerca per nome. In cima: spazio di Film,
  Serie, download e libero sul disco. Serie: stagioni con dimensione.
- Cancellare film, serie o stagione: conferma con nome e dimensione, voce di registro.
- Se la cartella è ancora in condivisione in qBittorrent, Varda toglie da sola anche il
  torrent (deciso da Fabio), e la conferma lo dice prima.
- Sicurezza: solo figli diretti delle cartelle configurate (o una stagione dentro una serie),
  mai le cartelle radice, niente collegamenti simbolici che escono, realpath controllato;
  dal browser arriva solo il nome, validato dall'agente.
- Da chiedere: far rifare subito la scansione a Emby (serve una chiave API di Emby)?

### 4. Candidati alla ricodifica in H.265 — richiesta nuova di Fabio
- Per ogni file video: codec, risoluzione, bitrate, dimensione (`ffprobe`, da installare
  sull'host con `install.sh`; argv fisso, percorso validato). Lento sul disco USB: cache in
  SQLite, ricalcolo solo dei file nuovi o cambiati (mtime + dimensione), in background.
- Elenco dei file non HEVC ordinati per risparmio stimato, con il totale recuperabile.
- Da chiedere a Fabio prima di progettare: come sono state fatte le ricodifiche finora
  (dove, con quale strumento e impostazioni: la Pi 4 non ha un encoder HEVC hardware e x265
  sulla sua CPU è lentissimo; i "lotti di ricodifica" citati nei requisiti), e se Varda deve
  solo elencare i candidati o anche avviare/seguire i lotti.

### 5. Dopo — SOSPESO per decisione di Fabio (Filebrowser resta); vedi `docs/superpowers/plans/2026-12-13-secondo-giro.md`
- (Sospeso) Togliere Filebrowser come Dockge e chiudere le regole 8082 dalla scheda Firewall.

## Regole da ricordare
- Repository pubblico: niente nomi utente, email, IP, nome della tailnet reali nel codice,
  nei test o nei commit; login nei test `fabio@example.com`.
- Sulla Pi l'agente si aggiorna con `git pull` + `sudo bash agent/install.sh`, il container
  con `docker compose pull && docker compose up -d`: dire sempre a Fabio quali dei due servono.
- Su `main` solo dopo la CI verde (protezione del branch).
