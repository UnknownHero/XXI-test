#!/usr/bin/env bash
# Independent acceptance client: no imports from src or tests, no application writes via SQL.
# Only a generated, isolated Compose project is stopped/removed. Real desk volumes are never mounted.
set -euo pipefail
cd "$(dirname "$0")/.."
for cmd in docker curl jq; do command -v "$cmd" >/dev/null || { echo "Missing: $cmd" >&2; exit 1; }; done
scratch=$(mktemp -d "${TMPDIR:-/tmp}/clinic-review-XXXXXXXX")
project=$(basename "$scratch" | tr '[:upper:]' '[:lower:]')
export DESK_PORT=0 DESK_BIND=127.0.0.1
stack() { docker compose -p "$project" -f compose.yaml -f compose.demo.yaml "$@"; }
cleanup() { stack down --volumes --rmi local >/dev/null 2>&1 || true; rm -rf "$scratch"; }
trap cleanup EXIT
stack up -d --wait --build web queue >&2
base="http://$(stack port web 3000)/api/v1/requests"
key() { stack exec -T web ./node_modules/.bin/tsx scripts/api-key.ts create "$1" | jq -er .apiKey; }
admin=$(key admin_mhc); child=$(key admin_child); dispatcher=$(key dispatcher)

# The recipient is not published to the host. This probe uses only its documented HTTP protocol.
receiver() {
  stack exec -T web node --input-type=module -e '
    const mode = process.argv[1]; const headers = {"x-queue-key":process.env.QUEUE_KEY,"content-type":"application/json"};
    const r = await fetch(process.env.QUEUE_URL + (mode ? "/mode" : "/tasks"),
      {method:mode ? "POST" : "GET",headers,body:mode ? JSON.stringify({mode}) : undefined});
    if (!r.ok) throw Error("Receiver HTTP " + r.status); console.log(JSON.stringify(await r.json()));' "$@"
}
# Run the deliverable report, or a read-only reviewer assertion on the sender database.
sql() {
  stack exec -T web node --no-warnings --input-type=module -e '
    import {DatabaseSync} from "node:sqlite"; import {readFileSync} from "node:fs";
    const db=new DatabaseSync(process.env.DB_PATH,{readOnly:true});
    console.log(JSON.stringify(db.prepare(process.argv[1] || readFileSync("report.sql","utf8")).all())); db.close();' "$@"
}
request() {
  local expected=$1 account=$2 path=$3 code
  shift 3
  code=$(curl -sS -o "$scratch/response" -w '%{http_code}' -H "X-API-Key: $account" "$@" "$base$path")
  if [[ $code != "$expected" ]]; then echo "Expected $expected, got $code at $path" >&2; jq . "$scratch/response" >&2; return 1; fi
}
post() { request "$1" "$2" "$3" -H 'Content-Type: application/json' --data "$4"; }
# Bound polling by the actual condition, not a guessed sleep before an assertion.
wait_for() {
  local attempt
  for ((attempt=0;attempt<120;attempt++)); do if "$@"; then return; fi; sleep 0.25; done
  echo "Condition never became true: $1" >&2; return 1
}
receipt() { request 200 "$dispatcher" "/$1" && jq -c .receipt "$scratch/response"; }
review_ready() { receipt "$1" | jq -e --arg route "$2" '.status=="review" and .route==null and .suggestion==$route and .suggestionSource=="Локальный имитатор" and (.reply|length)>0' >/dev/null; }
report_is() {
  sql | jq -e --argjson mhc "$1" --argjson child "$2" '
    map({key:.clinic,value:.pending}) | from_entries == {"МХЦ":$mhc,"Детская":$child,"Реабилитация":0,"Стоматология":0,"Диагностика":0}' >/dev/null
}
register() {
  local actor=$1 event=$2 clinic=$3 text=$4 expected=$5
  post "$expected" "$actor" '' "$(jq -nc --arg id "$event" --arg c "$clinic" --arg t "$text" '{eventId:$id,clinic:$c,text:$t}')" || return 1
  jq -e --argjson repeated "$([[ $expected == 200 ]] && echo true || echo false)" \
    '.duplicate==$repeated and .receipt.status=="registered" and .receipt.deliveryStatus=="pending" and .receipt.acknowledgedAt==null' "$scratch/response" >/dev/null || return 1
  jq -er .receipt.number "$scratch/response"
}
receiver down >/dev/null
n1=$(register "$admin" E01 МХЦ 'Не печатает принтер регистратуры' 201)
n2=$(register "$child" E02 Детская 'Протекает кран в подсобке' 201)
n3=$(register "$admin" E03 МХЦ 'В кабинете опять проблема' 201)
replay=$(register "$admin" E01 МХЦ 'Не печатает принтер регистратуры' 200)
[[ $replay == "$n1" && $n1 != "$n2" && $n1 != "$n3" && $n2 != "$n3" ]]
request 404 "$child" "/$n1"
sql 'SELECT count(*) AS n FROM tickets' | jq -e '.[0].n==3' >/dev/null
printf 'worker выключен: HTTP 201/%s, 201/%s, 201/%s, 200/%s; три строки в tickets; чужая квитанция → 404\n' "$n1" "$n2" "$n3" "$replay"

stack up -d --build worker >&2
choose() {
  local number=$1 route=$2 note=$3 version
  wait_for review_ready "$number" "$route"
  version=$(receipt "$number" | jq -er .decisionVersion)
  post 200 "$dispatcher" "/$number/decisions" "$(jq -nc --arg r "$route" --arg n "$note" --argjson v "$version" '{route:$r,note:$n,expectedVersion:$v}')"
  jq -e '.receipt.decidedBy=="dispatcher" and .receipt.deliveryStatus=="pending"' "$scratch/response" >/dev/null
}
choose "$n1" ИТ 'Подтверждаю'
choose "$n2" Эксплуатация 'Подтверждаю'
choose "$n3" Уточнение 'Что произошло и в каком кабинете?'
failed_both() { sql "SELECT count(DISTINCT ticketId) AS n FROM ticket_history WHERE status='delivery_retry' AND note LIKE '%503%'" | jq -e '.[0].n==2' >/dev/null; }
wait_for failed_both
receiver | jq -e '(.tasks|length)==0' >/dev/null
report_is 2 1
printf 'решения сотрудника: ИТ / Эксплуатация / вопрос; очередь 503, задач 0; SQL: %s\n' "$(sql)"

stack stop worker >&2
receiver drop_ack >/dev/null
stack start worker >&2
wait_for report_is 1 0
receiver | jq -e --arg a "$n1" --arg b "$n2" '(.tasks|length)==2 and any(.tasks[];.ticket_id==$a and .route=="ИТ") and any(.tasks[];.ticket_id==$b and .route=="Эксплуатация")' >/dev/null
receipt "$n1" | jq -e '.deliveryStatus=="delivered" and .acknowledgedAt!=null' >/dev/null
receipt "$n3" | jq -e '.currentQuestion=="Что произошло и в каком кабинете?" and .deliveryStatus=="pending"' >/dev/null
sql "SELECT attempts FROM tickets WHERE status='delivered'" | jq -e 'length==2 and all(.[];.attempts>=3)' >/dev/null
printf 'после перезапуска и потери ACK: уникальных задач 2, E03 ждёт автора; SQL: %s\n' "$(sql)"
echo 'PASS • технические пункты ТЗ на изолированном Compose-стенде'
