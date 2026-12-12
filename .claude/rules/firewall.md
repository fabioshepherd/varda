---
paths:
  - "agent/src/pokedex_azioni/firewall.py"
  - "agent/tests/test_firewall*.py"
  - "web/frontend/src/cards/firewall/**"
---

# Regole per il codice del firewall

- Ordine obbligatorio per ogni modifica: snapshot → pending → timer → regola. Mai applicare la regola prima che snapshot, voce "in attesa" e timer di annullamento (120 s) esistano.
- L'eliminazione di una regola avviene sempre per contenuto, mai per numero: si cerca la regola subito prima di cancellarla; se non c'è, 409 e nessuna cancellazione.
- La porta 22 e le regole bloccate sono intoccabili: `22 ALLOW IN 192.168.1.0/24`, `22 ALLOW IN 100.64.0.0/10`, `443/tcp ALLOW IN on tailscale0`.
- Una sola modifica in attesa alla volta: la seconda richiesta riceve 409.
- Ogni modifica a questi file deve mantenere verdi i test di Review Focus 2-4: `test_delete_resolves_number_by_content`, `test_second_apply_while_pending_is_409`, `test_startup_recovery_reverts_when_timer_missing`.
