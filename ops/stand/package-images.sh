#!/usr/bin/env bash
# Build a sparse OCI archive for the stand's containerd content store.
set -euo pipefail

if (( $# < 3 )); then
  echo "Usage: $0 DEST_TAR_GZ DIGEST_LIST IMAGE_TAG..." >&2
  exit 2
fi
destination=$1
known_digests=$2
shift 2
export LC_ALL=C
umask 077
work=$(mktemp -d "${TMPDIR:-/tmp}/xxi-oci.XXXXXXXX")
packed=''
cleanup() {
  rm -r -- "$work"
  if [[ -n $packed ]]; then rm -f -- "$packed"; fi
}
trap cleanup EXIT

mkdir "$work/layout"
docker image save "$@" | tar -xf - -C "$work/layout"
# containerd uses the full image name to create the tag Compose will start.
jq -e '.schemaVersion == 2 and (.manifests | length > 0) and
       all(.manifests[]; (.annotations["io.containerd.image.name"] | length > 0))' \
  "$work/layout/index.json" >/dev/null
sed -nE 's|^sha256:([a-f0-9]{64})$|blobs/sha256/\1|p' "$known_digests" | sort -u > "$work/known"
# docker save can also include legacy per-layer JSON unrelated to the OCI image.
# Walk only the referenced manifests, image configs and filesystem layers.
image_blobs() {
  local descriptor=$1 digest blob
  while IFS= read -r digest; do
    blob=blobs/sha256/${digest#sha256:}
    printf '%s\n' "$blob"
    image_blobs "$work/layout/$blob"
  done < <(jq -r '.manifests[]?.digest' "$descriptor")
  jq -r '(.config?, .layers[]?) | objects | .digest | sub("^sha256:"; "blobs/sha256/")' "$descriptor"
}
image_blobs "$work/layout/index.json" | sort -u > "$work/all"
comm -23 "$work/all" "$work/known" > "$work/missing"
{ printf '%s\n' oci-layout index.json; cat "$work/missing"; } > "$work/files"
packed=$(mktemp "${destination}.XXXXXXXX")
COPYFILE_DISABLE=1 tar -cf - -C "$work/layout" -T "$work/files" | gzip -1 > "$packed"
mv -f -- "$packed" "$destination"
packed=''
echo "OCI: $(wc -l < "$work/missing" | tr -d ' ') new blobs of $(wc -l < "$work/all" | tr -d ' ')." >&2
