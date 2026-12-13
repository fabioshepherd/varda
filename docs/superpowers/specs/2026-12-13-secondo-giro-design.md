# Varda, secondo giro: container, servizi, libreria, H.265 — design

Data: 13/12/2026 · Fonti: `../2026-12-13-prossima-sessione.md` (brief, punti 1–4 decisi con Fabio) e
brainstorming del 13/12/2026. Estende lo spec principale `2026-12-12-dashboard-badserver-design.md`;
la parte H.265 sta in `2026-12-13-candidati-h265-design.md`.
Legenda: **[F]** deciso da Fabio · **[C]** scelta di Claude, correggibile.

## 1. Perché
Fare a meno di Dockge e Homepage senza sentirne la mancanza, avere in Varda la vista sulla libreria
(Film e Serie) con la cancellazione, e sapere cosa conviene ricodificare sul Mac. [F]
Filebrowser per ora **resta** [F]: il punto 5 del brief (toglierlo e chiudere la 8082) è sospeso.

**Anti-obiettivi** (in più a quelli dello spec principale): un modo di modificare i compose o di aprire
un terminale; una cancellazione che esce dalle cartelle configurate; Varda che tiene sveglio il disco
USB per calcolare dimensioni che nessuno sta guardando.

## 2. Gestione dei container (al posto di Dockge) [F]
- Per **container**: Avvia, Ferma, Riavvia, Log. Per **progetto compose**: Avvia, Ferma, Riavvia.
- Mai su Varda stessa (`excluded_containers`/`excluded_projects`, come oggi per riavvii e aggiornamenti).
- Niente modifica dei compose, niente terminale, niente `up`/`down`/`pull` nuovi: aggiungere o
  togliere servizi resta via SSH o Claude Code. [F]
- Comandi [C], argv fissi, nome del container o del progetto preso dall'elenco reale di `docker ps`:
  `docker start|stop|restart <nome>`; per il progetto
  `docker compose --project-directory <dir> start|stop|restart` (dir dall'etichetta compose, come per
  gli aggiornamenti). `start` e `stop` non ricreano nulla: un progetto mai creato non si avvia da qui.
- Ogni azione passa da conferma e registro [F]; "Ferma" ha la conferma rossa (`tone="danger"`). [C]
- **Log** in sola lettura [F]: `docker logs --tail <N> --timestamps <nome>`, N fra 100 (default) e 500
  [C]; niente `--follow`, si rilegge col pulsante. Leggere un log non va nel registro (è una lettura). [C]
  Uscita troncata a 256 KiB. [C]
- Interfaccia [C]: nel `Popover` della tessera del container si aggiungono "Avvia" (se fermo), "Ferma"
  (se acceso), "Log" (sempre) accanto a "Riavvia"/"Aggiorna immagine". Il log si apre in un `Modal` con
  `<pre>` monospazio, scelta 100/500 righe e "Rileggi". Le azioni di progetto stanno nello stesso
  `Popover`, sotto il nome del progetto ("Progetto emby: Avvia · Ferma · Riavvia"), solo se il progetto
  ha più di un container (con uno solo sono le stesse azioni due volte).

## 3. Blocco "Servizi" (al posto di Homepage) [F]
- Link ai servizi definiti in `config.toml`, nessun widget. [F]
- Configurazione [C]: `[[services]]` con `name`, `url` (solo `http`/`https`), `container` facoltativo.
  Arriva al frontend in `settings.services` (come le altre impostazioni della Pi).
- Interfaccia [C]: blocco "Servizi" in cima alla Panoramica, sotto la riga dei numeri: una riga di
  pulsanti-collegamento (nome + icona di uscita, apre in una nuova scheda). Se `container` è indicato,
  un pallino nel colore dello stato del container (nessuna chiamata al servizio). Nessun servizio
  configurato → il blocco non compare.
- Gli URL sono quelli che Fabio usa dal Mac (nome tailnet o IP LAN): stanno solo in `config.toml`
  sulla Pi, mai nel repo; nell'esempio `http://badpi.example:8096`.

## 4. Scheda "Libreria" (al posto della vista di Filebrowser) [F, approvata]
### 4.1 Cosa si vede
- Nuova scheda **Libreria** (`#libreria`), fra Panoramica e Sicurezza. [C]
- In cima: spazio occupato da Film, Serie, download e spazio libero sul disco. [F]
- Due elenchi, Film e Serie (`Tabs` interne o due sezioni [C: `Tabs` "Film" / "Serie" / "Da ricodificare"]):
  una riga per cartella direttamente dentro `movies`/`tv`, con nome, dimensione, data di arrivo
  (mtime della cartella); dal più recente; ricerca per nome. [F]
- Serie: la riga si apre e mostra le stagioni con la dimensione. [F] Una "stagione" è una sottocartella
  diretta della serie [C]; i file sciolti nella cartella della serie formano la voce "altri file", che
  non si cancella da sola (si cancella la serie).
- File (non cartelle) direttamente dentro `movies`/`tv` compaiono come righe a sé, cancellabili allo
  stesso modo. [C]
- "Da ricodificare": vedi `2026-12-13-candidati-h265-design.md`.

### 4.2 Calcolo delle dimensioni [C]
- L'agente percorre le cartelle con `os.scandir` senza seguire i collegamenti simbolici (lstat), somma
  i byte allocati, tiene il risultato in memoria con l'ora del calcolo.
- Si ricalcola **solo quando serve**: alla richiesta della scheda se il dato ha più di 10 minuti, e
  subito dopo una cancellazione. Niente giro periodico: il disco USB resta a riposo se nessuno guarda.
  La risposta dice quando il dato è stato calcolato; con un calcolo in corso si riceve il dato precedente
  e "in aggiornamento".
- Spazio libero da `statvfs` di `media_mount`; download = dimensione della cartella dei download.

### 4.3 Cancellazione [F]
- Si cancella un film, una serie o una stagione. Conferma con nome e dimensione, voce di registro. [F]
- Se la cartella è ancora in condivisione in qBittorrent, Varda toglie anche il torrent (senza i file,
  che cancella lei) e la conferma lo dice prima. [F] Regola [C]: si toglie ogni torrent i cui file
  stanno dentro la cartella cancellata **o la contengono** (un pacchetto di tutta la serie quando si
  cancella una stagione: smetterebbe comunque di condividere con file mancanti). La conferma elenca i
  torrent e, nel secondo caso, avvisa che il torrent copriva anche altro.
- Flusso: anteprima (`POST /actions/library/preview`: nome, dimensione ricalcolata, torrent coinvolti)
  → conferma → `POST /actions/library/delete`. Se fra anteprima e cancellazione i torrent coinvolti
  cambiano, l'agente risponde 409 e non cancella nulla. [C]
- Ordine [C]: prima i torrent (API qBittorrent `torrents/delete` con `deleteFiles=false`), poi la cartella.
  qBittorrent irraggiungibile o con credenziali errate → 502, nulla di cancellato.
- Corrispondenza dei percorsi [C]: qBittorrent vede `/movies`, `/tv` (percorsi del container), l'agente
  `/mnt/badhd/movies`, `/mnt/badhd/tv`. In `config.toml`, `[library]` mappa ogni sezione alla cartella
  sull'host e alla categoria di qBittorrent (da cui il percorso nel container):
  `film = { path = "/mnt/badhd/movies", qbit_category = "film" }`.
- Emby: niente riscansione forzata, ci pensa il suo monitoraggio. [F]
- **Sicurezza** [F, dettagli C]: dal browser arrivano solo sezione (chiave configurata), nome e
  stagione facoltativa, mai percorsi. Il nome non contiene `/`, NUL, non è `.`/`..`, non è vuoto, ≤ 255
  byte, ed è un elemento reale di `os.listdir` della radice. Il bersaglio non è un collegamento
  simbolico (lstat), il suo `realpath` ha come genitore esatto il `realpath` della radice (o della
  serie, per una stagione). Mai la radice. Cancellazione con `shutil.rmtree` (su Linux usa le funzioni
  `*at` e non segue i collegamenti dentro l'albero). Tutto sotto il lucchetto delle azioni.

## 5. Candidati alla ricodifica H.265 [F]
Vedi `2026-12-13-candidati-h265-design.md`. Si appoggia alla stessa configurazione `[library]` e allo
stesso controllo dei percorsi della §4.3.

## 6. Correzioni allo spec principale
- Le ricodifiche si fanno sul Mac [F]: via "o le ricodifiche" dall'anti-obiettivo del §2 e "da fare tra
  un lotto di ricodifica e l'altro" dal §6.2 (e dal testo dell'avviso apt nell'interfaccia).
- Schede: `Panoramica · Libreria · Sicurezza · Firewall · Storico`.
- §6.3 Comandi: in più avvio/arresto di container e progetti, log, cancellazione dalla libreria.

## 7. Lasciato a chi costruisce
Nomi delle rotte e dei modelli, struttura dei moduli (`library.py`, `media_probe.py` o simili), schema
della cache SQLite di ffprobe, disposizione fine dei componenti HeroUI (con le skill HeroUI, come sempre).
