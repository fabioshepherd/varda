# Varda

Dashboard per un home server su Raspberry Pi 4 (qui "BadServer"): stato del sistema,
striscia "Da fare", comandi da un elenco chiuso e storico di 90 giorni.
Un solo utente, accesso solo tramite Tailscale. Interfaccia in italiano.

![Panoramica](docs/ux/tutto-ok--panoramica--desktop--light.png)

## Cosa fa

- **Stato:** temperatura del SoC, alimentazione, carico, disco, container, download di qBittorrent.
- **Da fare:** aggiornamenti apt e immagini, container fermi o non sani, disco pieno, torrent bloccati, accessi SSH falliti.
- **Comandi** (con conferma e registro): aggiungi magnet (Film/Serie), aggiorna apt e immagini, riavvia container o la Pi.
- **Firewall ufw:** anteprima, regole di accesso bloccate e annullamento automatico dopo 120 s se non confermi.
- **Storico:** temperature, spazio libero e registro dei comandi.

## Come è fatta

- `agent/`: servizio systemd root (Python, FastAPI) raggiungibile solo dal socket Unix `/run/varda-agent/agent.sock`; contiene tutta la logica, con comandi a lista fissa.
- `web/`: container non root e senza segreti; autentica con le intestazioni di Tailscale Serve, inoltra un elenco chiuso di rotte all'agente e serve il frontend (React 19, HeroUI v3).

Dettagli e modello di sicurezza: [design](docs/superpowers/specs/) e [SECURITY.md](SECURITY.md).

## Installazione

Guida passo passo: [docs/installazione.md](docs/installazione.md).
Immagine del container (arm64): `ghcr.io/fabioshepherd/varda`, pubblicata dalla CI a ogni push su `main`.

## Sviluppo

```bash
cd agent && uv run pytest -q && uv run ruff check
cd web && uv run pytest -q
cd web/frontend && npm ci && npm run typecheck && npm test && npm run build
```

Sviluppato con [Claude Code](https://claude.com/claude-code): vedi `CLAUDE.md` e `docs/superpowers/`.

## Licenza

[MIT](LICENSE)
