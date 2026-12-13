# Decisioni prese durante lo sviluppo e cose rimandate (12/12/2026)

Raccolta delle scelte fatte al posto di Fabio durante l'esecuzione del piano e delle piccole cose lasciate per dopo. Ogni voce dice cosa costa se la scelta è sbagliata.

## Scelte di Fabio (in chat)

- **R21:** interfaccia a schede (Panoramica, Sicurezza, Firewall, Storico). La Panoramica sta tutta in una pagina, con uno stile calmo e arioso.
- **R22:** l'interfaccia è progettata partendo dai componenti di HeroUI v3.
- **R23:** angoli meno arrotondati (8 px per i blocchi, 6 px per i controlli). Il tema segue il browser in tempo reale, senza interruttore.
- **R24 (galleria):** Temperatura C, Disco C, Container D, Download C, Aggiornamenti C, Da fare A, SSH C.
- **R25:** pulsante "Annulla ora" per una modifica del firewall in attesa. La dashboard mostra anche com'è finita l'ultima modifica.
- **R27:** soglie, categorie e porte protette arrivano dalla configurazione sulla Pi, non sono scritte fisse nell'interfaccia. L'agente controlla anche che le cartelle delle categorie siano montate in qBittorrent.

## Scelte tecniche prese durante l'esecuzione

| # | Scelta | Costo se sbagliata |
|---|---|---|
| R1–R6, R11, R13, R14 | Tipi e interfacce interne. Un unico lock per le azioni che cambiano qualcosa. L'esito dei lavori lo scrive il lavoro stesso. `varda_azioni` non dipende dal servizio. | basso |
| R7 | La percentuale del disco è calcolata come `df`, cioè senza i blocchi riservati. | basso |
| R8 | Stati dei container: le righe anomale sono saltate e registrate nel log. | basso |
| R9–R10 | Un client qBittorrent per ogni richiesta. All'avvio l'agente crea solo le categorie mancanti e non sposta mai quelle già esistenti. | basso |
| R12 | Il primo avvio dei controlli SSH è segnato da un flag salvato. | basso |
| R15–R16 | Il firewall è più severo del piano: rifiuta aggiunte che coprono le porte 22 o 443 e cancellazioni di regole che toccano la 22 o che non sono numeriche. | qualche regola va gestita via SSH |
| R17–R18 | Controllo del firewall ogni minuto. Il timer è preciso a 1 s e la conferma viene rifiutata dopo la scadenza. | basso |
| R19 | `smartctl -n standby`: il disco USB non viene svegliato. Mentre dorme non ci sono campioni di temperatura. | buchi nel grafico dei dischi |
| R20 | apt aspetta fino a 300 s il lock di dpkg. | basso |
| R26 | Un ripristino del firewall senza copia delle regole non sembra mai riuscito: compare un avviso critico, che si chiude con "Ho controllato ufw". | basso |
| Task 17 | Il servizio sulla Pi tiene `/run/varda-agent` tra un riavvio e l'altro e cancella il proprio socket quando si ferma. | basso |
| Revisione finale | Tutte le correzioni in un solo giro. SO_PEERCRED è documentato come passo futuro: oggi il controllo è il gruppo `varda` su cartella e socket. | basso |
| Aggiorna tutte | Aggiorna solo i progetti che hanno un aggiornamento e almeno un container avviato. | basso |
| **Da confermare** | "Aggiorna immagine" dalla tessera di un singolo container avvia il progetto anche se era fermo. | un container fermato apposta ripartirebbe |

## Rimandi (piccoli, nessuno blocca il rilascio)

Da fare **sulla Pi dopo l'installazione**:
- Catturare gli output reali e sostituire i fixture inventati: `ufw status numbered`, `ufw --dry-run --force delete N`, `lsblk`, `smartctl`, `tailscale serve status --json` senza configurazione.
- Verificare `RemainAfterElapse` del timer del firewall.
- Dopo un giorno di uso, controllare la memoria con `systemctl show varda-agent -p MemoryPeak`. Oggi il servizio ha `MemoryHigh` a 80 MB e `MemoryMax` a 192 MB.
- Sulla Pi il controller `memory` dei cgroup è spento (`cgroup.controllers`: `cpuset cpu io pids`): `MemoryHigh`/`MemoryMax` dell'agente e `mem_limit` del container sono ignorati. Fabio ha deciso (13/12/2026) di non attivarlo per ora: al prossimo riavvio utile aggiungere `cgroup_enable=memory cgroup_memory=1` in fondo all'unica riga di `/boot/firmware/cmdline.txt` (dopo una copia `.bak`).
- Al primo aggiornamento lungo, controllare che il lavoro risulti "in corso". Appena lanciato con `--no-block`, un lavoro potrebbe risultare chiuso come errore per un istante.

Codice:
- "Aggiorna tutte": l'agente ricalcola l'elenco dei progetti invece di ricevere quello mostrato nel dialogo. Se nel frattempo un container cambia stato, l'elenco mostrato e quello aggiornato possono differire; il registro riporta quello vero.
- Un errore permanente diverso da 404 sul log di un lavoro continua a interrogare ogni 2 s.
- Una cancellazione nel firewall tocca una famiglia IP alla volta (IPv4 o IPv6).
- Le immagini base sono fissate per tag, non per digest.
- `install.sh`: con Tailscale disconnesso il messaggio parla di certificati HTTPS. Nel test, `kill` non è seguito da `wait`.
- Interfaccia:
  - Download con qBittorrent spento: c'è solo la scritta "non disponibile" e resta spazio vuoto sotto;
  - "solo errori" poco visibile in tema scuro;
  - un titolo dello Storico si sposta durante il caricamento;
  - lo script degli screenshot è fuori dal typecheck.
- Igiene dei test e altre piccole cose: elenco completo nella revisione finale del branch.
