# Fixture di ffprobe

`ffprobe_*.json` sono l'output vero di
`ffprobe -v error -print_format json -show_streams -show_format <file>`
su clip generate con `ffmpeg`. I video non sono nel repository.

Strumenti: ffmpeg/ffprobe 6.1.1-3ubuntu5 (libx264, libx265 3.5, libsvtav1 1.7.0), mkvmerge v82.0.
Tutte le clip durano 2 s, 1920x1080 a 24 fps (`testsrc2`) più un sinusoide a 440 Hz in AAC 64k.
Cartella di lavoro fuori dal repository; il campo `format.filename` è solo il nome del file.

```sh
V="-f lavfi -i testsrc2=size=1920x1080:rate=24:duration=2"
A="-f lavfi -i sine=frequency=440:duration=2"
X264="-c:v libx264 -preset ultrafast -crf 30 -pix_fmt yuv420p"
P="ffprobe -v error -print_format json -show_streams -show_format"

# H.264 in MKV senza statistiche (ffmpeg non scrive BPS/NUMBER_OF_BYTES)
ffmpeg $V $A $X264 -c:a aac -b:a 64k -shortest raw_h264.mkv                  # 1946346 B
$P raw_h264.mkv > ffprobe_h264_mkv_nostats.json
# stesso file rimissato con mkvmerge: tag BPS, NUMBER_OF_BYTES, DURATION, NUMBER_OF_FRAMES
mkvmerge -o h264_mkv.mkv raw_h264.mkv                                         # 1951562 B
$P h264_mkv.mkv > ffprobe_h264_mkv.json
# H.264 in MP4 a 3 Mbps: bit_rate nelle tracce
ffmpeg $V $A $X264 -b:v 3M -maxrate 3M -bufsize 6M -c:a aac -b:a 64k -shortest h264_mp4.mp4   # 1197626 B
$P h264_mp4.mp4 > ffprobe_h264_mp4.json
# HEVC, AV1 (rimissati con mkvmerge)
ffmpeg $V $A -c:v libx265 -preset ultrafast -crf 30 -pix_fmt yuv420p -c:a aac -b:a 64k -shortest raw_hevc.mkv
mkvmerge -o hevc.mkv raw_hevc.mkv                                             # 580829 B
$P hevc.mkv > ffprobe_hevc.json
ffmpeg $V $A -c:v libsvtav1 -preset 12 -crf 40 -pix_fmt yuv420p -c:a aac -b:a 64k -shortest raw_av1.mkv
mkvmerge -o av1.mkv raw_av1.mkv                                               # 823698 B
$P av1.mkv > ffprobe_av1.json
# interlacciato (field_order "tt")
ffmpeg $V $A $X264 -flags +ildct+ilme -top 1 -c:a aac -b:a 64k -shortest interlaced.mp4       # 2496809 B
$P interlaced.mp4 > ffprobe_interlaced.json
# HDR10 (color_transfer smpte2084), H.264 10 bit
ffmpeg $V $A -c:v libx264 -preset ultrafast -crf 30 -pix_fmt yuv420p10le \
  -color_primaries bt2020 -color_trc smpte2084 -colorspace bt2020nc -c:a aac -b:a 64k -shortest raw_hdr.mp4   # 2031355 B
$P raw_hdr.mp4 > ffprobe_hdr.json
# MKV con copertina allegata (terza traccia mjpeg, disposition attached_pic = 1)
ffmpeg -f lavfi -i testsrc2=size=600x900:rate=1:duration=1 -frames:v 1 cover.jpg   # 31587 B
mkvmerge -o cover.mkv --attachment-mime-type image/jpeg --attach-file cover.jpg raw_h264.mkv   # 1983202 B
$P cover.mkv > ffprobe_cover.json
```

## Limiti

- **Dolby Vision**: con questi strumenti non si può produrre un file Dolby Vision. I test usano una
  voce sintetica `{"side_data_type": "DOVI configuration record"}` in `side_data_list` (e
  `codec_tag_string` `dvh1`/`dvhe`) costruita nel test sopra un'altra fixture: il formato è quello che
  ffprobe stampa per i file reali, ma non è un output verificato qui.
- Nella copertina dell'MKV ffprobe mette la traccia mjpeg dopo le altre; il test inverte l'ordine delle
  tracce per provare che non venga scelta come video.
- Le clip con `-shortest` durano 2.0–2.04 s (l'audio AAC ha un po' di padding).
