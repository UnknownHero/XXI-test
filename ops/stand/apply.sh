#!/usr/bin/env bash
# Executed in the stand VM by the deployment command.
set -euo pipefail
umask 077

root=/opt/xxi
revision=${1:?missing git revision}
stage=$(realpath -e -- "${2:?missing release staging directory}")
[[ $revision =~ ^[0-9a-f]{7,64}$ ]]
[[ -d $stage && ${stage%/*} == "$root/releases" && -f $stage/SHA256SUMS ]]
cd "$root"
test -s compose.yaml

compose=(docker compose --project-directory "$root" -f "$root/compose.yaml")
switched=0
finish() {
  local rc=$?
  trap - EXIT INT TERM
  set +e
  if (( rc != 0 && switched )); then
    echo 'Rolling back to the previous stand configuration' >&2
    if mv -fT "$stage/previous.yaml" "$root/compose.yaml"; then
      "${compose[@]}" up -d --no-build --wait --wait-timeout 60 >&2 ||
        echo 'Previous configuration restored; service recovery needs attention.' >&2
    else
      echo "Could not restore the previous configuration from $stage/previous.yaml" >&2
      exit "$rc"
    fi
  fi
  rm -f -- "$stage"/{images.oci.tar.gz,compose.json,normalized.json,SHA256SUMS,apply.sh,previous.yaml,current}
  rmdir "$stage" 2>/dev/null || true
  exit "$rc"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
exec 8>/run/lock/xxi-web-release.lock
flock -w 120 8

(cd "$stage" && sha256sum --strict -c SHA256SUMS)
docker compose --project-directory "$root" -f "$stage/compose.json" config --format json > "$stage/normalized.json"
jq -e '
  .name == "xxi" and
  (.services.web.ports | length) == 1 and
  (.services.web.ports[0] | .host_ip == "127.0.0.1" and .target == 3000 and
                            (.published | tostring) == "4173" and .protocol == "tcp") and
  ([.services[] | .ports[]?] | length) == 1
' "$stage/normalized.json" >/dev/null

if [[ -f $stage/images.oci.tar.gz ]]; then
  gzip -dc "$stage/images.oci.tar.gz" | ctr -n moby images import --local --platform linux/amd64 --no-unpack -
  rm -- "$stage/images.oci.tar.gz"
fi
mapfile -t images < <(jq -r '.services[].image' "$stage/normalized.json" | sort -u)
docker image inspect "${images[@]}" >/dev/null

if ! cmp -s "$stage/compose.json" compose.yaml; then
  cp -p compose.yaml "$stage/previous.yaml"
  chmod 600 "$stage/compose.json"
  switched=1
  mv -fT "$stage/compose.json" "$root/compose.yaml"
fi
"${compose[@]}" up -d --no-build --wait --wait-timeout 60

base=http://127.0.0.1:4173
curl --noproxy '*' -fsS --retry 8 --retry-all-errors --retry-delay 1 --max-time 6 -o /dev/null "$base/"
curl --noproxy '*' -fsS --max-time 12 -o /dev/null "$base/openai-device"
curl --noproxy '*' -fsS --max-time 12 "$base/openai-device/api/status" |
  jq -er '.state | select(type == "string" and length > 0) | "Pi: " + .'
"${compose[@]}" exec -T web node --input-type=module -e '
  for (const key of ["AGENT_URL", "QUEUE_URL", "KNOWLEDGE_URL"]) {
    const url = new URL("/health", process.env[key]);
    const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!response.ok || !(await response.json()).ok) throw Error(key + " health check failed");
    console.log(url.host + " OK");
  }
'
printf '%s\n' "$revision" > "$stage/current"
mv -fT "$stage/current" "$root/releases/current"
switched=0
if [[ -f $stage/previous.yaml ]]; then
  mv -fT "$stage/previous.yaml" "$root/releases/previous-compose.yaml"
fi
printf 'Stand revision: %s\n' "$revision"
