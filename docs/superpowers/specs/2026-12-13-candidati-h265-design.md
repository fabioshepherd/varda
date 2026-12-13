# Candidati alla ricodifica H.265 — design breve

Data: 13/12/2026 · Fonte: brainstorming con Fabio (punto 4 di `../2026-12-13-prossima-sessione.md`).
Legenda: **[F]** deciso da Fabio · **[C]** scelta di Claude, correggibile.

## Perché
Fabio ricodifica i video in HEVC **sul suo Mac**, con uno script ffmpeg suo, a lotti (di solito una serie
o una stagione). Vuole che Varda gli dica **cosa conviene ricodificare**, per liberare spazio su `badhd`
con il minimo sforzo: apre l'elenco, prende i titoli che liberano più GB, li porta sul Mac. [F]

## Obiettivi, non-obiettivi, anti-obiettivi
- **Obiettivo:** elenco dei candidati ordinato per risparmio stimato, con il totale recuperabile. [F]
- **Non-obiettivi:** avviare, seguire o registrare lotti di ricodifica; ricodificare sulla Pi; spostare
  file tra Pi e Mac. Varda qui è in **sola lettura**: nessuna azione, quindi né conferma né registro. [F]
- **Anti-obiettivi:** l'analisi che rallenta Emby o tiene il disco USB sempre sveglio; un elenco che
  propone file che lo script del Mac poi salta (si perde fiducia nell'elenco).

## La ricetta di Fabio (riferimento per la stima) [F]
`hevc_videotoolbox -q:v 60 -profile:v main10 -pix_fmt p010le -bf 2 -prio_speed 0 -spatial_aq 1`,
audio, sottotitoli, capitoli e allegati copiati così come sono. Resa misurata: −60/−70% sul solo video
H.264 (White Lotus S01–S03 89 → 26 GB, Ted Lasso 90 → 43 GB). La scala di `-q:v` è ripidissima
(55 → 65 raddoppia il peso): le percentuali valgono solo a q 60.

## Approcci considerati
| | Stima del risparmio | Pro | Contro |
|---|---|---|---|
| A | Percentuale fissa (−65%) sul solo video | Semplice, torna con le misure | Sopravvaluta i file H.264 già leggeri |
| B | Calibrata sui file già ricodificati (bit per pixel di q 60) | Più precisa, si riallinea se cambia q | Dipende dalle etichette di ffmpeg, logica delicata |
| **C** | **A con un pavimento per risoluzione** | Evita i falsi candidati leggeri con poca logica in più | Il pavimento va tarato a mano |

**Scelta: C.** [F]

## Come funziona
**Esclusioni, le stesse dello script del Mac** [F]: codec video già HEVC o AV1; HDR o Dolby Vision
(`color_transfer` `smpte2084`/`arib-std-b67`, oppure side data Dolby Vision); interlacciati
(`field_order` diverso da `progressive` e da sconosciuto); risparmio stimato sotto il 10%.

**Stima** [C]:
- `video_attuale` = byte della traccia video: tag `NUMBER_OF_BYTES`/`BPS` delle statistiche MKV se ci sono,
  altrimenti `bit_rate` della traccia × durata, altrimenti dimensione del file meno audio e sottotitoli
  (bitrate × durata). Se nessuna strada funziona: file in elenco senza stima, in fondo, con la dicitura
  "stima non disponibile".
- `video_dopo` = max(`video_attuale` × (1 − 0,65), `pavimento_mbps` × durata), con il pavimento scalato
  sui pixel rispetto al 1080p.
- `risparmio` = `video_attuale` − `video_dopo`; audio e sottotitoli restano invariati.
- In `config.toml`: `recode_reduction = 0.65`, `recode_floor_1080p_mbps = 2.0`,
  `recode_min_saving = 0.10`. I valori iniziali sono [C]: il pavimento si tara al primo giro sulla Pi
  guardando i bitrate video dei file che Fabio ha già ricodificato (tutta la serie White Lotus).

**Raccolta dei dati** [C]:
- `ffprobe` installato sull'host da `install.sh`; argv fisso
  (`ffprobe -v error -print_format json -show_streams -show_format <percorso>`), percorso sotto le
  cartelle di `[library]` (vedi `2026-12-13-secondo-giro-design.md` §4.3), `realpath` controllato, niente collegamenti che escono, timeout.
- Cache in SQLite (percorso, mtime, dimensione → risultato): si analizzano solo i file nuovi o cambiati.
  Un file ricodificato e rimesso al suo posto cambia mtime e dimensione, quindi esce da solo dall'elenco.
- Giro in background **una volta al giorno di notte** e quando la scheda Libreria vede cartelle nuove,
  con `nice` e `ionice -c3`, un file alla volta. I file tolti dal disco escono dalla cache.

**Cosa vede Fabio** [C]: nella scheda Libreria, un filtro "Da ricodificare". Righe per **film o
stagione** (si ricodifica a lotti di serie), ordinate per risparmio stimato: titolo, dimensione attuale,
dimensione stimata dopo, risparmio. In cima il totale recuperabile e quando è finito l'ultimo giro
di analisi (o "analisi in corso: N file su M"). Il dettaglio dei singoli file (codec, risoluzione,
bitrate video) si apre dalla riga. Niente voci nella striscia "Da fare": non è un'urgenza.

```
(cifre di esempio)
Da ricodificare · recuperabili ~142 GB · analisi di stanotte 03:12
Stranger Things · S05        32,0 GB → ~10,4 GB   −21,6 GB
House of the Dragon · S02    50,1 GB → ~35,2 GB   −14,9 GB
Un film qualsiasi (2019)     14,3 GB →  ~5,8 GB    −8,5 GB
```

## Cose da correggere nello spec principale
- Le ricodifiche non avvengono sulla Pi: togliere l'avviso "da fare tra un lotto di ricodifica e
  l'altro" sugli aggiornamenti apt e "o le ricodifiche" dall'anti-obiettivo del §2.
- Filebrowser per ora resta [F]: il punto 5 del brief (toglierlo e chiudere la 8082) è sospeso.

## Lasciato a chi costruisce
Schema SQLite e nomi delle rotte; come il filtro si innesta nella scheda Libreria (che si progetta nello
stesso giro); il dettaglio per gli episodi senza cartella di stagione.
