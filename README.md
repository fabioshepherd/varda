# Varda

*[English](#english) · [Italiano](#italiano)*

## English

Self-hosted dashboard for a Raspberry Pi 4 home server ("BadServer"): system status, a "to do" strip,
commands from a closed list and 90 days of history. Single user, reachable only through Tailscale.
The user interface is in Italian.

![Overview](docs/ux/tutto-ok--panoramica--desktop--light.png)

### What it does

- **Status:** SoC temperature, power/throttling, load, disk, containers, qBittorrent downloads.
- **To do:** pending apt and image updates, stopped or unhealthy containers, full disk, stalled torrents, failed SSH logins.
- **Commands** (confirmed and audited): add a magnet (Movies/Series), update apt and images, restart a container or the Pi.
- **ufw firewall:** preview, locked access rules, automatic rollback after 120 s unless you confirm.
- **History:** temperatures, free space and the command log.

### How it is built

- `agent/`: root systemd service (Python, FastAPI) reachable only through the Unix socket `/run/varda-agent/agent.sock`; it holds all the logic, and every command is a fixed argument list.
- `web/`: non-root container with no secrets; it authenticates with Tailscale Serve identity headers, forwards a closed set of routes to the agent and serves the frontend (React 19, HeroUI v3).

Design and security model: [design](docs/superpowers/specs/) (Italian) and [SECURITY.md](SECURITY.md).

### Install

Step-by-step guide (Italian): [docs/installazione.md](docs/installazione.md).
Container image (arm64): `ghcr.io/fabioshepherd/varda`, published by CI on every push to `main`.

### Development

```bash
cd agent && uv run pytest -q && uv run ruff check
cd web && uv run pytest -q
cd web/frontend && npm ci && npm run typecheck && npm test && npm run build
```

Built with [Claude Code](https://claude.com/claude-code): see `CLAUDE.md` and `docs/superpowers/`.

### License

[MIT](LICENSE)

---

## Italiano

Dashboard per un home server su Raspberry Pi 4 (qui "BadServer"): stato del sistema,
striscia "Da fare", comandi da un elenco chiuso e storico di 90 giorni.
Un solo utente, accesso solo tramite Tailscale. Interfaccia in italiano.

### Cosa fa

- **Stato:** temperatura del SoC, alimentazione, carico, disco, container, download di qBittorrent.
- **Da fare:** aggiornamenti apt e immagini, container fermi o non sani, disco pieno, torrent bloccati, accessi SSH falliti.
- **Comandi** (con conferma e registro): aggiungi magnet (Film/Serie), aggiorna apt e immagini, riavvia container o la Pi.
- **Firewall ufw:** anteprima, regole di accesso bloccate e annullamento automatico dopo 120 s se non confermi.
- **Storico:** temperature, spazio libero e registro dei comandi.

### Come è fatta

- `agent/`: servizio systemd root (Python, FastAPI) raggiungibile solo dal socket Unix `/run/varda-agent/agent.sock`; contiene tutta la logica, con comandi a lista fissa.
- `web/`: container non root e senza segreti; autentica con le intestazioni di Tailscale Serve, inoltra un elenco chiuso di rotte all'agente e serve il frontend (React 19, HeroUI v3).

Dettagli e modello di sicurezza: [design](docs/superpowers/specs/) e [SECURITY.md](SECURITY.md).

### Installazione

Guida passo passo: [docs/installazione.md](docs/installazione.md).
Immagine del container (arm64): `ghcr.io/fabioshepherd/varda`, pubblicata dalla CI a ogni push su `main`.

### Sviluppo

```bash
cd agent && uv run pytest -q && uv run ruff check
cd web && uv run pytest -q
cd web/frontend && npm ci && npm run typecheck && npm test && npm run build
```

Sviluppato con [Claude Code](https://claude.com/claude-code): vedi `CLAUDE.md` e `docs/superpowers/`.

### Licenza

[MIT](LICENSE)
