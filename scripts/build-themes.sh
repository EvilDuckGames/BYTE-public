#!/usr/bin/env bash
# Makes the files BYTE serves for each theme from the licensed originals.
# The originals are only read, never changed or copied. Output goes to
# media/themes/<id>/ (outside public/, not in git, not in the npm package).
#   SRC=/path/to/originals scripts/build-themes.sh [id ...]
set -euo pipefail
cd "$(dirname "$0")/.."
SRC="${SRC:-$HOME/Downloads}"
OUT=media/themes
ids=("$@")
[ ${#ids[@]} -eq 0 ] && mapfile -t ids < <(node -e 'for (const t of require("./themes.json").themes) console.log(t.id)')
for id in "${ids[@]}"; do
  src="$SRC/$(node -e "console.log(require('./themes.json').themes.find(t => t.id === '$id').source)")"
  light=$(node -e "console.log(require('./themes.json').themes.find(t => t.id === '$id').mode === 'light' ? 1 : 0)")
  [ -f "$src" ] || { echo "missing $src" >&2; exit 1; }
  d="$OUT/$id"; mkdir -p "$d"
  echo "== $id  <- $(basename "$src")"
  # Background: 1080p, 30 fps, whole clip (the originals loop seamlessly).
  [ -s "$d/loop.mp4" ] || nice -n 10 ffmpeg -v error -y -i "$src" -an -vf "scale=1920:1080:flags=lanczos,fps=30" \
    -c:v libx264 -preset medium -crf 23 -profile:v high -pix_fmt yuv420p -g 60 -movflags +faststart -threads 12 "$d/loop.mp4"
  # Small preview for the theme picker.
  [ -s "$d/preview.mp4" ] || nice -n 10 ffmpeg -v error -y -i "$src" -an -vf "scale=640:360:flags=bicubic,fps=24" \
    -c:v libx264 -preset medium -crf 28 -pix_fmt yuv420p -g 48 -movflags +faststart -threads 12 "$d/preview.mp4"
  ffmpeg -v error -y -ss 2 -i "$src" -frames:v 1 -vf "scale=1920:1080:flags=lanczos" -q:v 3 "$d/poster.jpg"
  ffmpeg -v error -y -ss 2 -i "$src" -frames:v 1 -vf "scale=480:270:flags=lanczos" -q:v 4 "$d/thumb.jpg"
  if [ "$light" = 1 ]; then soft="scale=960:540,gblur=sigma=22,eq=brightness=0.02"; else soft="scale=960:540,gblur=sigma=22,eq=brightness=-0.10:saturation=1.15"; fi
  ffmpeg -v error -y -i "$d/poster.jpg" -vf "$soft" -q:v 6 "$d/soft.jpg"
done
echo done
