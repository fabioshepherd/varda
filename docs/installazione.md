# Installare la dashboard su BadServer

Questa guida porta la dashboard sulla Pi, un passo alla volta. Servono circa 20 minuti.
I comandi si scrivono in un terminale collegato alla Pi via SSH (`ssh pi@badpi`).

La dashboard ha due pezzi:

- **l'agente** (`varda-agent`): un servizio di sistema che gira sulla Pi come root e fa
  davvero le cose (legge lo stato, aggiorna, cambia il firewall). Lo installa `install.sh`.
- **il container** `varda`: la pagina web. Non ha privilegi né password; parla solo con
  l'agente. Si avvia con Docker Compose, come gli altri servizi.

Nella guida `fabio@example.com` è un esempio: al suo posto metti il **tuo** login Tailscale
(quello che vedi in alto a destra nella console di Tailscale).

## 1. Prerequisiti

Controlla che sulla Pi ci sia tutto:

- Debian 13 a 64 bit (`uname -m` deve dire `aarch64`);
- Docker con il plugin Compose (`docker compose version`);
- Tailscale collegato (`tailscale status`);
- ufw attivo (`sudo ufw status`);
- qBittorrent nel suo container, compose in `/home/pi/docker/qbittorrent`;
- `git` e `curl` (`sudo apt install git curl` se mancano).

Nella guida `/home/pi` è un esempio: usa la home del tuo utente sulla Pi.

Nella console di Tailscale (<https://login.tailscale.com/admin/dns>):

1. MagicDNS deve essere attivo;
2. in fondo alla pagina, **HTTPS Certificates** → **Enable HTTPS**.

Senza i certificati `install.sh` si ferma con il messaggio
"Attiva HTTPS Certificates nella console Tailscale (DNS)".

L'immagine del container deve essere già pubblicata: la CI la costruisce a ogni push su
`main` (job `image`). Al primo push vedi il passo 5.

## 2. Cartelle di qBittorrent

Oggi il container di qBittorrent vede solo `/mnt/badhd/download` (come `/downloads`).
La dashboard manda i film in `/movies` e le serie in `/tv`, quindi qBittorrent deve vedere
anche quelle cartelle.

1. Apri il compose:

   ```
   cd /home/pi/docker/qbittorrent
   nano compose.yaml        # o docker-compose.yml, il nome che c'è nella cartella
   ```

2. Sotto `volumes:` del servizio aggiungi le due righe nuove, lasciando quelle che ci sono:

   ```yaml
       volumes:
         - /mnt/badhd/download:/downloads     # c'era già
         - /mnt/badhd/movies:/movies          # nuova
         - /mnt/badhd/tv:/tv                  # nuova
   ```

3. Salva (Ctrl+O, Invio, Ctrl+X) e riavvia il container:

   ```
   docker compose up -d
   ```

Perché tre cartelle separate e non tutto `/mnt/badhd`: qBittorrent così non vede le
configurazioni degli altri servizi. Il prezzo: a fine download qBittorrent **copia** il file
da `/downloads/incomplete` alla cartella finale e poi cancella l'originale. Per qualche minuto
il file occupa il doppio dello spazio: tieni libero sul disco almeno quanto il download più
grande.

Se ti dimentichi questo passo, la dashboard lo dice nella striscia "Da fare"
("Cartelle di qBittorrent non montate").

## 3. Installare l'agente

1. Scarica il progetto (la prima volta):

   ```
   cd ~
   git clone https://github.com/fabioshepherd/varda.git
   cd varda
   ```

   Le volte successive basta `cd ~/varda && git pull`.

2. Guarda cosa farà lo script, senza che faccia nulla:

   ```
   bash agent/install.sh --dry-run
   ```

   Stampa i 13 passi.

3. Lancialo davvero:

   ```
   sudo bash agent/install.sh
   ```

   Ti chiede:
   - il **login Tailscale ammesso** (es. `fabio@example.com`): solo questo utente potrà aprire
     la dashboard;
   - **utente e password di qBittorrent** (la password non si vede mentre la scrivi).
     Finiscono in `/etc/mcp-homeserver.env`, leggibile solo da root.

   Cosa fa, in ordine: controlla Pi, Debian e certificati; crea il gruppo `varda`; installa
   `uv` e `ffmpeg` (serve il suo `ffprobe`, che legge codec e bitrate dei video per la scheda
   Libreria e i candidati alla ricodifica; se manca lo installa con `apt-get`, senza
   `apt-get update`: se fallisce lo script si ferma e ti dice di lanciarlo tu) e l'agente in `/opt/varda-agent`; scrive `/etc/varda-agent/config.toml` e lo
   controlla; scrive `/etc/mcp-homeserver.env`; avvia il servizio `varda-agent`; apre la
   porta 443 solo su Tailscale (`ufw allow in on tailscale0 to any port 443 proto tcp`);
   attiva `tailscale serve` (se la porta 443 di Tailscale è già usata per altro, anche da un
   `tailscale serve` lanciato in primo piano in un altro terminale, si ferma e non tocca nulla); crea in qBittorrent le categorie `film` e `serie`; stampa due
   righe da copiare.

4. Alla fine lo script stampa qualcosa come:

   ```
   VARDA_GID=995
   VARDA_ALLOWED_LOGIN=fabio@example.com
   ```

   Tienile: servono al passo 4.

**Non rilanciarlo mentre una modifica del firewall aspetta la conferma** (il conto alla
rovescia nella dashboard): lo script riavvia l'agente e il riavvio annulla la modifica.

Puoi rilanciare lo script quando vuoi (per esempio dopo un `git pull`): aggiorna l'agente,
non duplica la regola del firewall e **non** sovrascrive configurazione e password già
scritte. Per cambiare il login ammesso modifica `allowed_login` in
`/etc/varda-agent/config.toml` (e nel `.env` del passo 4).

Se lo script dice "configurazione non valida", leggi le righe sotto: dicono quale voce di
`/etc/varda-agent/config.toml` correggere. Poi rilancia lo script. Puoi controllare il file
anche da solo con `sudo /opt/varda-agent/bin/varda-agent check-config`.

Se qBittorrent era spento, lo script avvisa e continua; quando è acceso:
`sudo /opt/varda-agent/bin/varda-agent setup-qbit`.

## 4. Avviare il container

1. Crea la cartella del progetto e copia il compose di esempio:

   ```
   mkdir -p /home/pi/docker/varda
   cp ~/varda/compose.example.yaml /home/pi/docker/varda/compose.yaml
   cd /home/pi/docker/varda
   ```

2. Crea il file `.env` con le due righe stampate da `install.sh`:

   ```
   nano .env
   ```

   ```
   VARDA_GID=995
   VARDA_ALLOWED_LOGIN=fabio@example.com
   ```

3. Scarica l'immagine e avvia:

   ```
   docker compose pull
   docker compose up -d
   docker compose ps          # lo stato deve diventare "healthy" entro un paio di minuti
   ```

Il progetto si chiama `varda`: la dashboard non aggiorna né riavvia sé stessa. Per
aggiornarla: `cd /home/pi/docker/varda && docker compose pull && docker compose up -d`.

## 5. Primo push: rendere pubblica l'immagine

La prima volta che la CI pubblica l'immagine su GitHub, il pacchetto è **privato** e la Pi
non riesce a scaricarlo (`docker compose pull` dà "denied" o "unauthorized"). Una volta sola:

1. su GitHub apri il tuo profilo → **Packages** → `varda`;
2. **Package settings** (in basso a destra);
3. **Danger Zone** → **Change visibility** → **Public** → conferma scrivendo il nome.

L'immagine non contiene segreti: il login ammesso e le password stanno solo sulla Pi.

## 6. Verifica

1. Dal Mac (collegato a Tailscale) apri `https://badpi.<tailnet>.ts.net`, dove `<tailnet>` è
   il nome della tua tailnet (lo stampa `install.sh` al passo 11, ed è in
   `tailscale status --json`, voce `CertDomains`).
2. Deve comparire la pagina **BadServer** con lo stato della Pi.
3. Se vedi "accesso non consentito": il login con cui sei entrato in Tailscale non è quello
   del `.env`, oppure il Mac è un dispositivo con tag (vedi i limiti sotto).
4. Se vedi "agente non disponibile": `sudo systemctl status varda-agent` e
   `sudo journalctl -u varda-agent -n 50`.

Controlli dalla Pi:

```
curl -s http://127.0.0.1:8088/healthz        # deve rispondere: ok
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8088/   # 403: senza login niente pagina
sudo tailscale serve status
```

Memoria, dopo un giorno di uso normale (con almeno un aggiornamento o una modifica del
firewall): l'agente e i comandi che lancia (docker, ufw, tailscale, journalctl, ss) stanno
nello stesso cgroup, frenato sopra `MemoryHigh=80M` e fermato a `MemoryMax=192M`.

```
systemctl show varda-agent -p MemoryPeak -p MemoryHigh -p MemoryMax
```

Se `MemoryPeak` si avvicina a 192M (o nel journal compare `oom-kill`), alza i due valori con
`sudo systemctl edit varda-agent` (sezione `[Service]`: il file dell'unità lo riscrive
`install.sh`, la modifica fatta così resta), poi `sudo systemctl restart varda-agent` (meglio
senza una modifica del firewall in attesa).

## 7. Disinstallare

Nell'ordine:

```
# container
cd /home/pi/docker/varda && docker compose down
# accesso da Tailscale
sudo tailscale serve --https=443 off
sudo ufw delete allow in on tailscale0 to any port 443 proto tcp
# agente
sudo systemctl disable --now varda-agent
sudo rm /etc/systemd/system/varda-agent.service
sudo systemctl daemon-reload
sudo rm -rf /opt/varda-agent /opt/varda-python /etc/varda-agent
sudo groupdel varda
```

Facoltativo:

- `sudo rm -rf /var/lib/varda-agent` cancella storico e registro dei comandi;
- `/etc/mcp-homeserver.env` lascialo se lo usa anche il server MCP;
- le categorie `film`/`serie` in qBittorrent e le cartelle `/movies` e `/tv` nel suo compose
  possono restare: non danno fastidio.

## 8. Limiti noti

- **Il Mac non deve avere tag Tailscale.** Tailscale aggiunge il login dell'utente alle
  richieste solo per i dispositivi personali; da un dispositivo con tag la dashboard risponde
  sempre "accesso non consentito". Anche il login ammesso deve essere un utente, mai un tag.
- **Nomi delle cartelle delle serie.** Il download finisce in una cartella col nome del
  torrent. Emby di solito lo riconosce, ma per le serie l'ordine `Serie/Stagione` non è
  garantito: a volte va sistemato a mano in Emby.
- Chi ha accesso alla Pi (SSH) può raggiungere `127.0.0.1:8088` e fingersi l'utente ammesso:
  è un rischio accettato, la Pi ha un solo utente.
- La dashboard non si aggiorna da sola: si aggiorna con `docker compose pull` (passo 4) e
  l'agente rilanciando `install.sh` dopo un `git pull`.

## 9. Da "pokedex" a "varda"

Il progetto prima si chiamava `pokedex`. Se sulla Pi c'è ancora la versione con il vecchio
nome, prima di installare questa (con nessuna modifica del firewall in attesa):

```
cd /home/pi/docker/pokedex && docker compose down
sudo systemctl disable --now pokedex-agent
sudo rm /etc/systemd/system/pokedex-agent.service
sudo systemctl daemon-reload
# configurazione e storico passano sotto il nuovo nome
sudo mv /etc/pokedex-agent /etc/varda-agent
sudo sed -i 's/pokedex/varda/g' /etc/varda-agent/config.toml   # state_dir ed esclusioni
sudo mkdir -p /var/lib/varda-agent
sudo mv /var/lib/pokedex-agent/pokedex.db /var/lib/varda-agent/varda.db
sudo rm -rf /opt/pokedex-agent /opt/pokedex-python /var/lib/pokedex-agent
sudo groupdel pokedex
```

Anche il repo su GitHub ora si chiama `varda`; sposta la copia sulla Pi:

```
mv ~/project-pokedex ~/varda
cd ~/varda && git remote set-url origin https://github.com/fabioshepherd/varda.git && git pull
```

Poi segui i passi 3 e 4: `install.sh` crea il gruppo `varda` e stampa il nuovo `VARDA_GID`;
il `.env` del compose va riscritto con le variabili `VARDA_…` in `/home/pi/docker/varda`.
La regola ufw e `tailscale serve` restano come sono.
