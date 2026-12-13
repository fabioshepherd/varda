---
paths:
  - "agent/src/varda_azioni/library*.py"
  - "agent/tests/test_library*.py"
---

# Regole per il codice della libreria (spec §4.3)

- Dal browser arrivano solo `section` (chiave di `cfg.library`), `name` e `season` facoltativa (`LibraryTarget`, `extra="forbid"`): mai percorsi.
- Nome e stagione: non vuoti, niente `/` né NUL, non `.`/`..`, ≤ 255 byte, elementi reali di `os.listdir` del genitore. Il bersaglio non è un collegamento simbolico (lstat) e il suo `realpath` ha come genitore esatto il `realpath` della radice (o della serie). Mai la radice della sezione.
- `resolve_target` si richiama subito prima di cancellare; la cancellazione lavora per descrittori dalla radice della sezione (`O_NOFOLLOW` sulla serie, `lstat` del bersaglio: collegamento → 409) con `shutil.rmtree(..., dir_fd=)` o `os.unlink(..., dir_fd=)`. Mai seguire collegamenti, mai `shell=True` né `rm`.
- Ordine obbligatorio: torrent coinvolti ricalcolati e uguali a quelli confermati (altrimenti 409, nulla toccato) → `torrents/delete` con `deleteFiles=false` → cartella. qBittorrent irraggiungibile o con credenziali errate → 502 e nulla cancellato; mai una cartella cancellata con un torrent ancora attivo.
- Corrispondenza container → host per componenti di percorso (`is_relative_to`), mai per prefisso di testo (`/movies2` non è sotto `/movies`). Una riga di `torrents/info` illeggibile fa fallire tutto, non si salta.
- Anteprima senza lucchetto né registro; cancellazione sotto `deps.locked()` con voce `library_delete`.
- Ogni modifica a questi file deve mantenere verdi `test_resolve_rejects_*`, `test_delete_rechecks_symlink_at_delete_time`, `test_remove_season_refuses_series_swapped_after_last_check`, `test_remove_item_refuses_target_swapped_after_last_check`, `test_delete_qbit_down_deletes_nothing`, `test_delete_with_changed_torrents_is_409`.
