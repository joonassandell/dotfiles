# Shared by android.zsh and ios.zsh: where screenshots and recordings from a phone are saved.
#
# Settings, read each time. Set them in the private zshrc to customize:
#   DEVICE_REC_DIR          folder for the files. Default: ~/Desktop
#   DEVICE_REC_BY_WORKTREE  set to 1 to save in a subfolder named after the current git worktree
#                           (created if missing). Outside a git repo the files go straight in the folder.

# Prints the folder to save in, and creates it.
_ios-android-capture-dir() {
  local dir="${DEVICE_REC_DIR:-$HOME/Desktop}"
  if [[ -n "$DEVICE_REC_BY_WORKTREE" ]]; then
    local top
    top=$(git rev-parse --show-toplevel 2>/dev/null) && dir="$dir/${top:t}"
  fi
  mkdir -p "$dir" && print -r -- "$dir"
}

# Compresses a recording to a small H.264 MP4 (screen recordings are mostly still UI, so this
# shrinks them 10-30x with no visible loss) and prints the saved path. Replaces the original only
# when the conversion worked; without ffmpeg, or when it fails, the original stays as it was.
#   _ios-android-capture-compress <recording> <output.mp4>
_ios-android-capture-compress() {
  local in="$1" out="$2" tmp="${2:h}/.${2:t:r}-$$.mp4"
  if ! command -v ffmpeg >/dev/null; then
    echo "ffmpeg not found, kept the original." >&2
    print -r -- "$in"
    return
  fi
  echo "Compressing…" >&2
  if ffmpeg -v error -nostdin -y -i "$in" -c:v libx264 -crf 23 -preset medium -pix_fmt yuv420p \
      -c:a aac -b:a 128k -movflags +faststart "$tmp" && [[ -s "$tmp" ]]; then
    rm -f "$in" && mv "$tmp" "$out" && print -r -- "$out"
  else
    rm -f "$tmp"
    echo "Compression failed, kept the original." >&2
    print -r -- "$in"
  fi
}

# Prints a model as a file name prefix: "iPhone 14 Pro" -> iphone-14-pro, "Pixel 8a" -> pixel-8a.
# Anything in parentheses is dropped, so a phone name like "iPhone 13 (Joonas)" works too.
_ios-android-capture-slug() {
  print -r -- "$1" | sed -E 's/\([^)]*\)//g; s/[^A-Za-z0-9]+/-/g; s/^-+//; s/-+$//' | tr '[:upper:]' '[:lower:]'
}
