# Sicurezza

Varda gira con un agente root sull'host: le segnalazioni di sicurezza sono benvenute.

**Non aprire una issue pubblica.** Usa la segnalazione privata di GitHub:
scheda **Security** → **Report a vulnerability**.

Indica la versione (tag dell'immagine `ghcr.io/fabioshepherd/varda:sha-…` o commit),
i passi per riprodurre e l'impatto. Risposta di massima entro una settimana.

Il modello di sicurezza è descritto nel design (`docs/superpowers/specs/`, §5) e in
`CLAUDE.md` ("Invarianti di sicurezza"): nessun comando arbitrario, root solo
nell'agente su socket Unix, accesso solo tramite Tailscale Serve, firewall con regole
bloccate e annullamento automatico.

---

*English:* please report vulnerabilities privately via GitHub's **Security → Report a
vulnerability**, not in public issues.
