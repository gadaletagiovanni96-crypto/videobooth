# Pipeline FFmpeg

Implementazione: [`server/services/ffmpeg.js`](../server/services/ffmpeg.js) · preset: [`server/services/presets.js`](../server/services/presets.js)

La pipeline ha **due stadi**. Il motivo: le `.webm` di MediaRecorder (Android) spesso non dichiarano la durata e hanno frame rate variabile, e gli `.mp4` iOS portano la rotazione nei metadati. Lo stadio 1 produce un file "pulito" di cui si conosce la durata esatta, necessaria per calcolare i punti dello speed ramp, il taglio della musica e il fade-out.

## Stadio 1 – Normalizzazione (mezzanine)

```bash
ffmpeg -y -fflags +genpts -i raw.webm \
  -map 0:v:0 -an -sn -dn \
  -vf "scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,setsar=1,fps=60" \
  -c:v libx264 -preset ultrafast -crf 12 -pix_fmt yuv420p \
  mezz.mp4
```

| Opzione | Perché |
|---|---|
| `-fflags +genpts` | rigenera i timestamp mancanti delle webm di MediaRecorder |
| (autorotate, attivo di default) | applica la matrice di rotazione dei video iPhone |
| `scale=…:force_original_aspect_ratio=increase,crop=1080:1920` | riempie il 9:16 e ritaglia al centro qualunque sorgente (anche orizzontale) |
| `fps=60` | frame rate costante. Si mantengono **60 fps** in questa fase: uno slow-mo 0.5x di una sorgente a 60 fps produce 30 fps reali, senza fotogrammi duplicati |
| `-an` | l'audio ambientale viene scartato subito |
| `-crf 12 -preset ultrafast` | quasi lossless e molto veloce (file temporaneo) |

La durata si legge poi con `ffprobe -show_format mezz.mp4`.

## Stadio 2 – Speed ramping + cornice + musica

Esempio reale generato dal server per il preset **Classico** (1x → 0.5x → 2x) su un clip di 10 s, con cornice e musica che parte da 20,5 s (scelta nel trimmer):

```bash
ffmpeg -y \
  -i mezz.mp4 \
  -loop 1 -framerate 30 -i cornice.png \
  -stream_loop -1 -ss 20.500 -i musica.mp3 \
  -filter_complex "
    [0:v]split=3[s0][s1][s2];
    [s0]trim=start=0.000:end=3.000,setpts=PTS-STARTPTS[v0];
    [s1]trim=start=3.000:end=6.500,setpts=PTS-STARTPTS,setpts=(PTS-STARTPTS)/0.5[v1];
    [s2]trim=start=6.500:end=10.000,setpts=PTS-STARTPTS,setpts=(PTS-STARTPTS)/2[v2];
    [v0][v1][v2]concat=n=3:v=1:a=0[ramp];
    [ramp]fps=30,format=yuv420p[base];
    [1:v]scale=1080:1920,format=rgba[ovl];
    [base][ovl]overlay=0:0:shortest=1:format=auto,format=yuv420p[vout];
    [2:a]atrim=0:11.750,asetpts=N/SR/TB,aformat=sample_rates=48000:channel_layouts=stereo,
         afade=t=in:st=0:d=0.500,afade=t=out:st=11.250:d=0.500[aout]" \
  -map "[vout]" -map "[aout]" -t 11.750 \
  -c:v libx264 -preset veryfast -crf 18 -profile:v high -level:v 4.2 -pix_fmt yuv420p -r 30 \
  -c:a aac -b:a 192k -ar 48000 -ac 2 \
  -movflags +faststart \
  final.mp4
```

### Come funziona lo speed ramping

1. `split=N` duplica il flusso per gli N segmenti del preset.
2. Ogni ramo: `trim=start:end` isola il segmento, `setpts=PTS-STARTPTS` riporta i timestamp a zero, `setpts=(PTS-STARTPTS)/speed` cambia velocità (`/0.5` = timestamp raddoppiati = slow-mo, `/2` = fast).
3. `concat` riunisce i segmenti; `fps=30` ricampiona a 30 fps costanti (nel fast 2x scarta fotogrammi, nello slow-mo 0.5x da sorgente 60 fps usa tutti i fotogrammi reali).
4. **Durata finale** = Σ (durata segmento / velocità). Per il Classico su 10 s: 3/1 + 3,5/0,5 + 3,5/2 = **11,75 s**. Questo valore guida `atrim`, `afade` e `-t`.

I preset sono definiti in frazioni della durata (0–1), quindi funzionano con qualsiasi durata di registrazione (5–15 s):

| Preset | Segmenti | 10 s registrati → |
|---|---|---|
| Classico | 0–30% @1x · 30–65% @0.5x · 65–100% @2x | 11,75 s |
| Slow-Mo continuo | 0–100% @0.5x | 20 s |
| Epic Ramp | 0–35% @2x · 35–60% @0.4x · 60–100% @2x | 10 s |
| Effetto Boomerang | 35–65% avanti, indietro, avanti, indietro | 12 s |
| Nessun effetto | 0–100% @1x | 10 s |

**Boomerang**: usa il filtro `reverse`, che tiene in RAM tutti i fotogrammi del segmento. Per questo il preset riduce prima a 30 fps (`[0:v]fps=30,split=4…`) e lavora su una finestra centrale (30% del clip): circa 90 fotogrammi 1080×1920 ≈ 280 MB per ramo invertito.

```
[0:v]fps=30,split=4[s0][s1][s2][s3];
[s0]trim=start=3.5:end=6.5,setpts=PTS-STARTPTS[v0];
[s1]trim=start=3.5:end=6.5,setpts=PTS-STARTPTS,reverse,setpts=PTS-STARTPTS[v1];
[s2]trim=start=3.5:end=6.5,setpts=PTS-STARTPTS[v2];
[s3]trim=start=3.5:end=6.5,setpts=PTS-STARTPTS,reverse,setpts=PTS-STARTPTS[v3];
[v0][v1][v2][v3]concat=n=4:v=1:a=0[ramp]
```

Per aggiungere un preset basta aggiungere un oggetto in `presets.js` (`{ from, to, speed, reverse }`). Compare subito in dashboard con il grafico delle velocità.

### Cornice PNG

- `-loop 1 -framerate 30 -i cornice.png` trasforma l'immagine in un flusso video infinito.
- `scale=1080:1920,format=rgba` garantisce dimensione e canale alfa.
- `overlay=0:0:shortest=1` sovrappone e si ferma quando finisce il video.
- Senza cornice il ramo diventa `[base]null[vout]`.

### Musica

- `-stream_loop -1`: se il brano è più corto del video ricomincia.
- `-ss <offset>` (prima di `-i`): inizio del pezzo scelto nel **trimmer stile Instagram** della dashboard (salvato come `audioOffset` dell'evento / `clipStart` del brano).
- `atrim=0:D,asetpts=N/SR/TB`: taglio esatto alla durata finale `D`.
- `afade=t=in:st=0:d=0.5` e `afade=t=out:st=D-0.5:d=0.5`: dissolvenze (configurabili con `AUDIO_FADE`).
- Senza brano si usa `-f lavfi -i anullsrc=channel_layout=stereo:sample_rate=48000`: una traccia muta, perché alcuni social gestiscono male gli MP4 senza traccia audio.

### Output

`libx264 high@4.2, yuv420p, 30 fps, AAC 48 kHz stereo, +faststart` (moov atom in testa, così la riproduzione nel browser e su Drive parte subito). `X264_PRESET`/`X264_CRF` in `.env` regolano velocità e qualità.

## Anteprima

```bash
ffmpeg -y -ss 1 -i final.mp4 -frames:v 1 -vf scale=360:-2 -q:v 4 final.jpg
```

## Avanzamento

Ogni comando usa `-progress pipe:1 -nostats`. Il server legge `out_time_us=` e lo divide per la durata attesa. In dashboard lo stadio 1 vale il 30% della barra, lo stadio 2 il 65%, l'anteprima il 5%.

## Test senza smartphone

```bash
npm run test:pipeline              # tutti i preset su sorgenti sintetiche webm + mp4 ruotato
npm run test:pipeline -- boomerang # un solo preset
PRINT=1 npm run test:pipeline      # stampa anche i comandi completi
```

Tempi indicativi su CPU moderna: 4–10 s per un clip di 8–10 s. Per PC lenti si può impostare `X264_PRESET=superfast`.

## Accelerazione hardware (opzionale)

Su PC con GPU si può sostituire `libx264` nello stadio 2 con `h264_nvenc` (NVIDIA), `h264_qsv` (Intel) o `h264_videotoolbox` (Mac), adattando `-crf` → `-cq`/`-q:v`. Si modifica in `composeArgs()`.
