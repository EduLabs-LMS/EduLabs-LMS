#!/bin/sh
# EduLabs' Jitsi web build: make browsers fetch a patched build at once (JITSI-PATCHES-FIX-2, 2026-12-12).
#
# The image's nginx (meet.conf) answers every /libs/ and /css/ request that carries ?v= with "expires 1y", and the pages load
# libs/lib-jitsi-meet.min.js, libs/app.bundle.min.js and css/all.css with upstream's ?v= (9442 in index.html, 139 in static/*.html). A
# browser that opened a class before keeps those files for a year, so a patched build would never reach it. This adds the stamp to
# those versions (?v=9442 -> ?v=9442-<stamp12>) in every .html file under the app root, so each patch set has its own URLs and nothing
# cached under an older version is used; one-year caching stays right for each version.
#
#   version-urls.sh <app root, e.g. /usr/share/jitsi-meet> <stamp12>
#
# Run by the Dockerfile ONLY when the release's edulabs/STAMP lists a patch; with zero patches the image keeps upstream's bytes. It
# fails (exit 1) when index.html has none of the three URLs (upstream changed its pages: look before you deploy), and when any
# unrewritten version of them is left in any .html file. Running it twice changes nothing.
set -eu
# Arguments are read with ${N-}, never ${N:?}: a failed ${N:?} exits 1 in bash but 2 in dash (the build container's sh), and every refusal exits 1.
root=${1-}
stamp=${2-}
[ -n "$root" ] || { echo "usage: version-urls.sh <app root> <stamp12>" >&2; exit 1; }
case "$stamp" in *[!0-9a-f]*|'') echo "version-urls.sh: the stamp must be lowercase hex, got '$stamp'" >&2; exit 1 ;; esac
[ ${#stamp} = 12 ] || { echo "version-urls.sh: the stamp must be 12 characters (the first 12 of the stamp hash), got ${#stamp}" >&2; exit 1; }
[ -f "$root/index.html" ] || { echo "version-urls.sh: $root/index.html is missing" >&2; exit 1; }

# The URLs (and index.html's criticalFiles entry "all.css?v=N", which is matched against the link's href) end in ?v=<digits>"; only
# a bare number is rewritten, so the rewritten form (digits-stamp) never matches again.
targets='(lib-jitsi-meet\.min\.js|app\.bundle\.min\.js|all\.css)\?v=([0-9]+)"'
grep -Eq '(lib-jitsi-meet\.min\.js|app\.bundle\.min\.js|all\.css)\?v=[0-9]+(-[0-9a-f]{12})?"' "$root/index.html" || { echo "version-urls.sh: $root/index.html loads none of lib-jitsi-meet.min.js, app.bundle.min.js, all.css with ?v=<number>; upstream changed it" >&2; exit 1; }

find "$root" -type f -name '*.html' | LC_ALL=C sort | while IFS= read -r f; do
  if grep -Eq "$targets" "$f"; then
    sed -E -i "s/$targets/\\1?v=\\2-$stamp\"/g" "$f"
    echo "versioned: ${f#"$root"/}"
  fi
done

left=$(find "$root" -type f -name '*.html' -exec grep -El "$targets" {} + || true)
[ -z "$left" ] || { echo "version-urls.sh: still unversioned: $left" >&2; exit 1; }
grep -Eq "app\.bundle\.min\.js\?v=[0-9]+-$stamp\"" "$root/index.html" || { echo "version-urls.sh: index.html does not load app.bundle.min.js?v=<number>-$stamp" >&2; exit 1; }
