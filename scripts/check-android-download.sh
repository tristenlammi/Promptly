#!/usr/bin/env bash
# Is the Android app people download from this server (Install apps -> Android)
# the app in this source tree? A release that changes android/ without a new
# signed build leaves sideloaders on an old app and nothing tells them.
#
# Fails when:
#   * the version in android/app/build.gradle.kts isn't the one in
#     frontend/public/downloads/Promptly.json,
#   * /downloads/Promptly.apk (frontend/nginx.spa.conf) leads somewhere else than Promptly.json says,
#   * android/dist/Promptly.apk, when it is here, isn't the file Promptly.json describes, or
#   * the app's source changed after Promptly.json was last written.
# Fix: bump versionCode/versionName, run android/build-release.ps1, commit
# Promptly.json and nginx.spa.conf. That the file is really on GitHub is
# checked by scripts/publish-android.mjs, which puts it there.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"
gradle="android/app/build.gradle.kts"
apk="android/dist/Promptly.apk"
json="frontend/public/downloads/Promptly.json"
fail() { echo "error: the Android download is out of date: $1" >&2; echo "  Bump the version in $gradle, run android/build-release.ps1, then try again." >&2; exit 1; }

code="$(grep -Eo 'versionCode *= *[0-9]+' "$gradle" | head -1 | grep -Eo '[0-9]+')"
name="$(grep -Eo 'versionName *= *"[^"]+"' "$gradle" | head -1 | sed -E 's/.*"([^"]+)"/\1/')"
jcode="$(grep -Eo '"version_code" *: *[0-9]+' "$json" | grep -Eo '[0-9]+$')"
jname="$(grep -Eo '"version" *: *"[^"]+"' "$json" | sed -E 's/.*"([^"]+)"$/\1/')"
[ "$code" = "$jcode" ] && [ "$name" = "$jname" ] || fail "the source is $name ($code), the download is $jname ($jcode)."

want="$(grep -Eo '"sha256" *: *"[0-9a-f]+"' "$json" | sed -E 's/.*"([0-9a-f]+)"$/\1/')"
if [ -f "$apk" ]; then
  have="$(sha256sum "$apk" | cut -d' ' -f1)"
  [ "$want" = "$have" ] || fail "$apk isn't the file Promptly.json describes."
fi
url="$(grep -Eo '"url" *: *"[^"]+"' "$json" | sed -E 's/.*"([^"]+)"$/\1/' || true)"
[ -n "$url" ] && grep -Fq "return 302 $url;" frontend/nginx.spa.conf || fail "nginx.spa.conf doesn't lead to the file Promptly.json names."

# A fresh build (not committed yet) is taken at its word.
if [ -z "$(git status --porcelain -- "$json")" ]; then
  src=(android ':(exclude)android/app/src/test' ':(exclude)android/app/src/androidTest' ':(exclude)android/*.ps1' ':(exclude)android/*.md')
  built="$(git log -1 --format=%H -- "$json")"
  since="$(git log --oneline "$built..HEAD" -- "${src[@]}")"
  dirty="$(git status --porcelain -- "${src[@]}")"
  if [ -n "$since$dirty" ]; then
    fail "the app's source changed after $name ($code) was built:
$(printf '%s\n%s' "$since" "$dirty" | sed '/^$/d; s/^/    /' | head -8)"
  fi
fi
echo "Android download: $name ($code), matches the source."
