#!/usr/bin/env bash
# Sources are public in the browser, but Actions logs identify them only by number.
# Keep downloaded sound data in runner temp, outside the site.
set -euo pipefail
case "$1" in
  font) name=GM.SF2 key=RETROMIDI_SF2 urls=${GM_SOURCE:-} ext=sf2 ;;
  canvas) name=SC-55 key=RETROMIDI_SC55_ROMS urls=${ROLAND_SOURCE:-} ext=zip ;;
  *) exit 2 ;;
esac
sources=()
while IFS= read -r line; do sources+=("$line"); done < <(printf '%s\n' "$urls" | tr -d '\r' | sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//' | grep -v '^$' || true)
if [ "${#sources[@]}" = 0 ]; then
  echo "::warning::No $name source configured. Visitors will be asked for local files."
  exit 0
fi
csp="$(curl -fsSI --max-time 15 "$SITE_URL/" 2>/dev/null | tr -d '\r' | grep -i '^content-security-policy:' || true)"
connect="$(grep -oiE "connect-src[^;]*" <<< "$csp" || true)"
good=0
for i in "${!sources[@]}"; do
  n=$((i + 1))
  url="${sources[$i]}" f="$RUNNER_TEMP/$name-$n.$ext" h="$RUNNER_TEMP/$name-$n.headers"
  if [[ ! "$url" =~ ^https://[^/]+/ ]]; then echo "::warning::$name source $n isn't an https:// URL"; continue; fi
  if ! res="$(curl -fsL --proto-redir =https --retry 3 --retry-all-errors --retry-delay 5 --max-time 120 \
      -H "Origin: $SITE_URL" -D "$h" -o "$f" -w '%{http_code} %{url_effective}' "$url" 2>/dev/null)"; then
    echo "::warning::$name source $n: download failed (HTTP ${res%% *})"; continue
  fi
  final="${res#* }" # where a redirect ended up: the browser needs that host allowed and readable too
  if [ "$1" = canvas ]; then
    if ! python3 scripts/check-sc55-zip.py "$f" 2>/dev/null; then
      echo "::warning::$name source $n: incorrect ROM archive"; continue
    fi
  elif [ "$(sha256sum "$f" | cut -d' ' -f1)" != "$(jq -r .sf2 tests/fixtures/golden.json)" ]; then
    echo "::warning::$name source $n: SHA-256 mismatch"; continue
  fi
  # -D keeps every response's headers; the final one's are what the browser reads.
  if ! tr -d '\r' < "$h" | awk 'BEGIN { RS = "" } { last = $0 } END { print last }' \
      | grep -qiE "^access-control-allow-origin: *(\*|$SITE_URL) *$"; then
    echo "::warning::$name source $n: no CORS header (Access-Control-Allow-Origin), so browsers can't read it"; continue
  fi
  allowed=1
  for u in "$url" "$final"; do
    origin="$(grep -oE '^https://[^/]+' <<< "$u" || true)"
    [[ -n "$origin" && " $connect " == *" $origin "* ]] || allowed=0
  done
  if [ "$allowed" = 0 ]; then
    echo "::warning::$name source $n: the site's security policy (connect-src, in the Caddy config) doesn't allow its host (or where it redirects)"; continue
  fi
  echo "ok   $name source $n"
  good=$((good + 1))
  if [ "$good" = 1 ]; then echo "$key=$f" >> "$GITHUB_ENV"; fi
done
if [ "$good" = 0 ]; then
  if [ "$1" = canvas ]; then
    echo "::error::No configured SC-55 source passed the download, ROM, CORS and site policy checks"
    exit 1
  fi
  echo "::warning::No GM.SF2 source works. Windows 98 mode will ask visitors for the file."
fi
