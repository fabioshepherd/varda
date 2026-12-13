#!/usr/bin/env bash
# Installazione di varda-agent sulla Pi (BadServer). Guida: docs/installazione.md
#
#   sudo bash agent/install.sh            # installa (si può ripetere: non duplica nulla)
#   bash agent/install.sh --dry-run       # mostra i 13 passi senza eseguire nulla
#
# Non sovrascrive mai /etc/varda-agent/config.toml né /etc/mcp-homeserver.env se esistono.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PREFIX=/opt/varda-agent
AGENT="$PREFIX/bin/varda-agent"
CONFIG_DIR=/etc/varda-agent
CONFIG="$CONFIG_DIR/config.toml"
SECRETS=/etc/mcp-homeserver.env
UNIT=varda-agent.service
SOCKET=/run/varda-agent/agent.sock
GROUP=varda
WEB_PORT=8088
# se manca un Python 3.13 di sistema, uv lo scarica qui (non nella home di root)
export UV_PYTHON_INSTALL_DIR=/opt/varda-python

DRY_RUN=0
STEPS=(
  "verifica root, architettura aarch64 e Debian 13"
  "verifica che i certificati HTTPS di Tailscale siano attivi"
  "crea il gruppo di sistema $GROUP"
  "installa uv se manca"
  "installa ffmpeg (ffprobe) se manca"
  "crea $PREFIX con uv venv e installa ./agent"
  "crea $CONFIG se assente (chiede il login Tailscale ammesso) e lo controlla con check-config"
  "crea $SECRETS se assente (600, QBIT_USER/QBIT_PASS)"
  "installa e avvia l'unità systemd $UNIT"
  "aggiunge la regola ufw: 443/tcp in entrata su tailscale0"
  "tailscale serve --bg --https=443 http://127.0.0.1:$WEB_PORT (salta se c'è già, si ferma se la 443 è usata per altro)"
  "esegue varda-agent setup-qbit (categorie e cartelle di qBittorrent)"
  "stampa VARDA_GID e VARDA_ALLOWED_LOGIN per il .env del compose"
)

die() {
  echo "ERRORE: $*" >&2
  exit 1
}

info() {
  echo "    $*"
}

usage() {
  sed -n '2,7p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

# --- passi ------------------------------------------------------------------------------

step_1() {
  [[ $EUID -eq 0 ]] || die "serve root: rilancia con sudo bash agent/install.sh"
  local arch
  arch="$(uname -m)"
  [[ $arch == aarch64 ]] || die "architettura $arch: serve aarch64 (Raspberry Pi 4 a 64 bit)"
  [[ -r /etc/os-release ]] || die "/etc/os-release mancante: non riesco a riconoscere il sistema"
  local id version
  # shellcheck source=/dev/null
  id="$(. /etc/os-release && echo "${ID:-}")"
  # shellcheck source=/dev/null
  version="$(. /etc/os-release && echo "${VERSION_ID:-}")"
  [[ $id == debian && $version == 13 ]] || die "sistema $id $version: serve Debian 13"
  info "root, aarch64, Debian 13: ok"
}

cert_domains() {
  # dal JSON di `tailscale status --json` ($1) stampa i domini dei certificati HTTPS,
  # uno per riga (niente se assenti)
  if command -v python3 >/dev/null; then
    python3 -c 'import json,sys; print("\n".join(json.load(sys.stdin).get("CertDomains") or []))' <<<"$1"
  elif command -v jq >/dev/null; then
    jq -r '.CertDomains // [] | .[]' <<<"$1"
  else
    die "serve python3 o jq per leggere lo stato di Tailscale (apt install jq)"
  fi
}

tailscale_json() {
  tailscale status --json || die "tailscale status --json non riuscito: Tailscale è collegato?"
}

step_2() {
  command -v tailscale >/dev/null || die "tailscale non installato"
  local json domains
  json="$(tailscale_json)" || exit 1
  domains="$(cert_domains "$json")" || die "stato di Tailscale illeggibile: Tailscale è collegato?"
  [[ -n $domains ]] || die "Attiva HTTPS Certificates nella console Tailscale (DNS)"
  info "certificati HTTPS attivi per: ${domains//$'\n'/, }"
}

step_3() {
  if getent group "$GROUP" >/dev/null; then
    info "gruppo $GROUP già presente"
  else
    groupadd --system "$GROUP"
    info "gruppo $GROUP creato"
  fi
}

UV=""
find_uv() {
  UV="$(command -v uv || true)"
  [[ -n $UV ]] || { [[ -x /usr/local/bin/uv ]] && UV=/usr/local/bin/uv; } || true
}

step_4() {
  find_uv
  if [[ -n $UV ]]; then
    info "uv già presente: $UV"
    return
  fi
  local tmp
  tmp="$(mktemp)"
  curl -LsSf https://astral.sh/uv/0.11.32/install.sh -o "$tmp"  # stessa versione del Dockerfile
  env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh "$tmp"
  rm -f "$tmp"
  find_uv
  [[ -n $UV ]] || die "installazione di uv non riuscita"
  info "uv installato: $UV"
}

step_5() {
  if command -v ffprobe >/dev/null; then
    info "ffprobe già presente: $(command -v ffprobe)"
    return
  fi
  # niente apt-get update: se l'installazione fallisce l'elenco dei pacchetti è vecchio
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    -o DPkg::Lock::Timeout=300 ffmpeg \
    || die "installazione di ffmpeg non riuscita: prova 'apt-get update' e rilancia lo script"
  info "ffmpeg installato (ffprobe: $(command -v ffprobe || echo non trovato))"
}

step_6() {
  find_uv
  [[ -n $UV ]] || die "uv non trovato (passo 4)"
  [[ -f $REPO/agent/pyproject.toml ]] || die "$REPO/agent non sembra il pacchetto dell'agente"
  if [[ -x $PREFIX/bin/python ]]; then
    info "ambiente $PREFIX già presente"
  else
    "$UV" venv --python 3.13 --python-preference system "$PREFIX"
  fi
  # --reinstall-package: rilanciando lo script si installa il codice aggiornato
  "$UV" pip install --python "$PREFIX/bin/python" --reinstall-package varda-agent "$REPO/agent"
  [[ -x $AGENT ]] || die "$AGENT non installato"
  info "varda-agent installato in $PREFIX"
}

ask_login() {
  local login=""
  read -r -p "    Login Tailscale ammesso (es. fabio@example.com): " login
  [[ -n $login ]] || die "login vuoto: nessuno potrebbe entrare nella dashboard"
  [[ $login =~ ^[^[:space:]\"\\]+@[^[:space:]\"\\]+$ ]] ||
    die "login non valido: serve un login Tailscale come nome@dominio, senza spazi né virgolette"
  LOGIN="$login"
}

LOGIN=""
step_7() {
  install -d -m 0755 -o root -g root "$CONFIG_DIR"
  if [[ -f $CONFIG ]]; then
    info "$CONFIG già presente: non lo tocco"
  else
    ask_login
    local tmp
    tmp="$(mktemp)"
    awk -v login="$LOGIN" '
      /^allowed_login = / { print "allowed_login = \"" login "\""; next }
      { print }
    ' "$REPO/agent/config.example.toml" >"$tmp"
    install -m 0644 -o root -g root "$tmp" "$CONFIG"
    rm -f "$tmp"
    info "$CONFIG creato"
  fi
  # stessa lettura e stessi controlli del servizio: se fallisce, l'unità non partirebbe
  "$AGENT" check-config --config "$CONFIG" ||
    die "correggi $CONFIG e rilancia lo script (il servizio non è stato avviato)"
}

step_8() {
  if [[ -f $SECRETS ]]; then
    info "$SECRETS già presente: non lo sovrascrivo"
  else
    local user="" pass=""
    read -r -p "    Utente di qBittorrent: " user
    [[ -n $user ]] || die "utente di qBittorrent vuoto"
    IFS= read -r -s -p "    Password di qBittorrent (non viene mostrata): " pass
    echo
    [[ -n $pass ]] || die "password di qBittorrent vuota"
    (
      umask 077
      printf 'QBIT_USER="%s"\nQBIT_PASS="%s"\n' "$user" "$pass" >"$SECRETS"
    )
    unset pass
    info "$SECRETS creato"
  fi
  chown root:root "$SECRETS"
  chmod 600 "$SECRETS"
  local key
  for key in QBIT_USER QBIT_PASS; do
    grep -q "^$key=" "$SECRETS" || die "$SECRETS esiste ma manca $key: aggiungilo a mano (riga $key=...)"
  done
  info "$SECRETS: root, 600, QBIT_USER e QBIT_PASS presenti"
}

step_9() {
  install -m 0644 -o root -g root "$REPO/agent/systemd/$UNIT" "/etc/systemd/system/$UNIT"
  systemctl daemon-reload
  systemctl enable "$UNIT" >/dev/null
  # /run/varda-agent resta tra i riavvii: conta solo un socket più recente di questo segno
  local mark i ok=0
  mark="$(mktemp)"
  systemctl restart "$UNIT"
  for i in $(seq 1 30); do
    if systemctl is-active --quiet "$UNIT" && [[ -S $SOCKET && $SOCKET -nt $mark ]]; then
      ok=1
      break
    fi
    sleep 1
  done
  rm -f "$mark"
  if [[ $ok -ne 1 ]]; then
    echo "ERRORE: l'agente non è partito entro 30 s. Ultime righe del journal:" >&2
    journalctl -u "$UNIT" -n 30 --no-pager >&2 || true
    exit 1
  fi
  info "$UNIT attivo, socket $SOCKET"
}

step_10() {
  command -v ufw >/dev/null || die "ufw non installato"
  local status
  status="$(ufw status)"
  if grep -Eq '^443/tcp on tailscale0 +ALLOW' <<<"$status"; then
    info "regola 443/tcp su tailscale0 già presente"
  else
    ufw allow in on tailscale0 to any port 443 proto tcp
    info "regola 443/tcp su tailscale0 aggiunta"
  fi
}

serve_443() {
  # dal JSON di `tailscale serve status --json` ($1): "libera", "nostra" o "altro: <dettagli>"
  # senza configurazione tailscale stampa `null`; una sessione in primo piano
  # (`tailscale serve` senza --bg, in "Foreground") sulla 443 conta come "altro"
  "$PREFIX/bin/python" - "$1" "http://127.0.0.1:$WEB_PORT" <<'PY'
import json, sys
raw, ours = sys.argv[1].strip(), sys.argv[2]
cfg = (json.loads(raw) if raw else None) or {}


def on_443(c):
    c = c or {}
    tcp = (c.get("TCP") or {}).get("443")
    web = {k: v for k, v in (c.get("Web") or {}).items() if k.endswith(":443")}
    return tcp, web


tcp, web = on_443(cfg)
fg = {k: v for k, v in (cfg.get("Foreground") or {}).items() if any(on_443(v))}
if fg:
    print("altro: " + json.dumps({"Foreground": fg}, ensure_ascii=False))
elif not tcp and not web:
    print("libera")
elif tcp == {"HTTPS": True} and web and all(
    (v.get("Handlers") or {}) == {"/": {"Proxy": ours}} for v in web.values()
):
    print("nostra")
else:
    print("altro: " + json.dumps({"TCP": tcp, "Web": web}, ensure_ascii=False))
PY
}

step_11() {
  local serve state json domain
  serve="$(tailscale serve status --json)" || die "tailscale serve status non riuscito"
  state="$(serve_443 "$serve")" || die "configurazione di tailscale serve illeggibile"
  # non dentro un'altra sostituzione: lì il `die` di tailscale_json uscirebbe solo dalla subshell
  json="$(tailscale_json)" || exit 1
  domain="$(cert_domains "$json" | head -n 1)" || die "stato di Tailscale illeggibile: Tailscale è collegato?"
  case "$state" in
    nostra)
      info "tailscale serve già attivo: https://$domain → 127.0.0.1:$WEB_PORT"
      ;;
    libera)
      tailscale serve --bg --https=443 "http://127.0.0.1:$WEB_PORT"
      info "tailscale serve: https://$domain → 127.0.0.1:$WEB_PORT"
      ;;
    *)
      echo "    ${state}" >&2
      die "la porta 443 di tailscale serve è già usata per altro: non la sostituisco. Controlla con 'tailscale serve status' e, se va tolta, 'tailscale serve --https=443 off', poi rilancia lo script"
      ;;
  esac
}

step_12() {
  # non blocca l'installazione: senza qBittorrent la dashboard lo segnala in "Da fare"
  if ! "$AGENT" setup-qbit --config "$CONFIG"; then
    echo "    ATTENZIONE: qBittorrent non configurato. Quando è acceso, ripeti:" >&2
    echo "    sudo $AGENT setup-qbit" >&2
  fi
}

step_13() {
  local gid login
  gid="$(getent group "$GROUP" | cut -d: -f3)"
  login="$(sed -n 's/^allowed_login = "\(.*\)"$/\1/p' "$CONFIG")"
  echo
  echo "Fatto. Nel file .env accanto al compose di varda scrivi:"
  echo
  echo "VARDA_GID=$gid"
  echo "VARDA_ALLOWED_LOGIN=$login"
}

# --- main -------------------------------------------------------------------------------

main() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --dry-run) DRY_RUN=1 ;;
      -h | --help)
        usage
        exit 0
        ;;
      *) die "opzione sconosciuta: $1 (usa --dry-run o --help)" ;;
    esac
    shift
  done

  if [[ $DRY_RUN -eq 1 ]]; then
    echo "Prova (--dry-run): elenco dei passi, nessuno viene eseguito."
    echo "Root, aarch64 e Debian 13 non vengono controllati ora: il passo 1 li verificherebbe."
  fi
  local i
  for i in "${!STEPS[@]}"; do
    echo "[$((i + 1))/${#STEPS[@]}] ${STEPS[$i]}"
    [[ $DRY_RUN -eq 1 ]] || "step_$((i + 1))"
  done
}

# eseguito, non incluso con `source` (così i passi si possono provare uno per uno)
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  main "$@"
fi
