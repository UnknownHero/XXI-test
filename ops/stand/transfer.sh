#!/usr/bin/env bash
# Upload a release file through the stand's SFTP-only machine account.
# On success stdout contains the path used by the guest-side installer.
set -euo pipefail

if [[ $# != 2 ]]; then
  echo "Usage: $0 LOCAL_FILE UPLOAD_NAME" >&2
  exit 2
fi
file=$1
name=$2
host=${STAND_SSH:-unknownlab}
vm=${STAND_VM:-100}
key=${STAND_UPLOAD_KEY:-$HOME/.config/unknownlab/automation/keys/entry-upload}
[[ -f $file && -r $file ]] || { echo "Cannot read release file: $file" >&2; exit 1; }
[[ -r $key ]] || { echo "Cannot read the stand SFTP key: $key" >&2; exit 1; }
[[ $name =~ ^[[:alnum:]][[:alnum:]_.-]{0,150}$ ]] || { echo "Invalid upload filename" >&2; exit 2; }
[[ $vm =~ ^[1-9][0-9]{2,8}$ && $host =~ ^[[:alnum:]][[:alnum:]_.@-]*$ ]] || { echo "Invalid stand target" >&2; exit 2; }
[[ $file = /* ]] || file=$PWD/$file
[[ $key = /* ]] || key=$PWD/$key

umask 077
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
ln -s "$file" "$temp/payload"
cd "$temp"

# Learn the guest address and host key over the already authenticated PVE channel.
identity=$(ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=8 "$host" \
  "qm guest exec $vm -- /bin/sh -eu -c 'ip -o -4 addr show dev eth0 scope global; cat /etc/ssh/ssh_host_ed25519_key.pub'" \
  | jq -er 'if .exitcode == 0 then ."out-data" else error(."err-data" // "Guest identity unavailable") end')
address=$(awk '$3 == "inet" {split($4, a, "/"); print a[1]; exit}' <<< "$identity")
public_key=$(awk '$1 == "ssh-ed25519" {print $1, $2; exit}' <<< "$identity")
[[ $address =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ && $public_key == ssh-ed25519\ * ]] || { echo "Incomplete guest SSH identity" >&2; exit 1; }
alias_name=xxi-stand-vm-$vm
printf '%s %s\n' "$alias_name" "$public_key" > known_hosts

upload() {
  sftp -q -b - -J "$host" -i "$key" -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=8 \
    -o "HostKeyAlias=$alias_name" -o "UserKnownHostsFile=$temp/known_hosts" \
    -o StrictHostKeyChecking=yes -o GlobalKnownHostsFile=/dev/null -o HostKeyAlgorithms=ssh-ed25519 \
    "ulab-upload@$address"
}
partial=/upload/.xxi-part-${temp##*/}
if ! upload >&2 <<SFTP
put payload $partial
rename $partial /upload/$name
SFTP
then
  printf '%s\n' "-rm $partial" | upload >&2 || true
  exit 1
fi
printf '%s\n' "/var/lib/unknownlab-automation/upload-root/upload/$name"
