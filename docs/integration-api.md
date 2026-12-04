# API заявок: подключить внешнюю систему

[Карта продукта](../README.md) · [Модели и ключи](data-model.md) · [Очередь служб](queue.md) · [OpenAPI 3.1](openapi.yaml)

**Клиент работает с квитанцией, а не с таблицей или внутренней очередью.** Отправитель даёт событию свой `eventId`. Сервер отвечает публичным `receipt.number`; по нему можно читать текущее состояние, задавать вопросы и принимать решения. В кабинете «Новая заявка» открывает чат. Интеграция регистрирует событие напрямую, без чата, в том же реестре. Через внешний API нельзя публиковать шаблоны или закрывать работу от имени службы.

| Метод относительно `/api/v1` | Кто и что получает |
| --- | --- |
| `POST /requests` | Администратор регистрирует в своей клинике; `201` или `200` при точном повторе. |
| `GET /requests` | Список квитанций в области доступа ключа, начиная с новых; без черновиков чата. |
| `GET /requests/{number}` | Текущая квитанция доступной заявки: этап, совет, решение, подтверждение. |
| `POST /requests/{number}/decisions` | Диспетчер отвечает на вопрос «что дальше»: назначить ИТ/эксплуатацию или запросить сведения. |
| `POST /requests/{number}/clarifications` | **Автор** отвечает на открытый вопрос. Это не создание новой заявки. |

## Подключение и права

На обычном локальном стенде базовый адрес — `http://127.0.0.1:4173/api/v1`. Все операции требуют `X-API-Key`, все POST — `Content-Type: application/json`. Роль и принадлежность берутся из тестовой учётки ключа; поле `clinic` во входном событии должно с ней совпасть. Диспетчер читает все пять клиник, служба — свои назначенные заявки. Ключ интеграции не является ни сессией браузера, ни ключом получателя задач.

Ниже — **один копируемый пример всех пяти операций** в Bash. Нужны Docker с Compose, `curl` и `jq` (только для разбора JSON в этом примере). Выполняйте блоки по порядку из корня репозитория в одном терминале. Будут отдельные тома, свободный локальный порт, имитатор и ручное назначение; ваши текущие заявки не изменятся.

```bash
PROJECT="clinic-api-$(date +%Y%m%d%H%M%S)-$$"
desk() { DESK_PORT=0 DESK_BIND=127.0.0.1 docker compose -p "$PROJECT" -f compose.yaml -f compose.demo.yaml "$@"; }
run() { desk exec -T web ./node_modules/.bin/tsx "$@"; }
desk up -d --wait --build web queue
API="http://$(desk port web 3000)/api/v1"
A=$(run scripts/api-key.ts create admin_child); ADMIN=$(jq -er .apiKey <<<"$A")
D=$(run scripts/api-key.ts create dispatcher); DISPATCH=$(jq -er .apiKey <<<"$D")
get()  { curl -fsS -H "X-API-Key: $1" "$2"; }
post() { curl -fsS -H "X-API-Key: $1" -H 'Content-Type: application/json' --data "$3" "$2"; }
```

[Операторская команда](../scripts/api-key.ts) возвращает `id` для отзыва и **один раз** секрет `apiKey`. Не сохраняйте их в репозитории и протоколах. Здесь worker ещё не запущен — удобно посмотреть, что именно обещает регистрация.

## Регистрация и повтор

```bash
EVENT='{"eventId":"desk-17","clinic":"Детская","text":"В подсобке опять проблема"}'
FIRST=$(curl -fsS -D /dev/stderr -H "X-API-Key: $ADMIN" -H 'Content-Type: application/json' \
  --data "$EVENT" "$API/requests")
NUMBER=$(jq -er .receipt.number <<<"$FIRST"); ITEM="$API/requests/$NUMBER"
jq '{duplicate, receipt: (.receipt | {number,eventId,status,deliveryStatus})}' <<<"$FIRST"
post "$ADMIN" "$API/requests" "$EVENT" | jq '{duplicate,number:.receipt.number}'
```

Сначала `201 Created`, `Location: /api/v1/requests/…`, `duplicate: false`, `status: registered`, `deliveryStatus: pending`. При повторе — `200`, `duplicate: true` и прежний номер. Совпасть должны **клиника, `eventId` и исходный текст**. Тот же `eventId` в этой клинике с другим текстом даёт `409`, даже если автор позже дополнил заявку. Тот же `eventId` у другой клиники — независимое событие. Это ключ события, не секрет `X-API-Key`.

## Квитанция и страницы реестра

```bash
get "$ADMIN" "$ITEM" | jq '.receipt | {number,clinic,registeredAt,suggestion,route}'
post "$ADMIN" "$API/requests" '{"eventId":"desk-18","clinic":"Детская","text":"Не включается монитор на стойке"}' | jq -r .receipt.number
PAGE=$(get "$DISPATCH" "$API/requests?limit=1")
jq '{numbers:[.receipts[].number],next}' <<<"$PAGE"
CURSOR=$(jq -er .next <<<"$PAGE")
get "$DISPATCH" "$API/requests?limit=1&before=$CURSOR" | jq '{numbers:[.receipts[].number],next}'
```

В свежем примере первая страница содержит более новый номер, вторая — `$NUMBER`, затем `next: null`. `before` — **не включительно**; используйте `next` сервера, а не вычисляйте номер. `limit` по умолчанию 20, допустимы целые 1–100. Для чтения квитанции используется публичный номер, а не `desk-17`.

## Вопрос диспетчера и ответ автора

Запустим разбор. Функция ниже только ждёт состояния `review`, **не принимает решение вместо сотрудника**. В полном режиме с включённым автоназначением ручного этапа может не быть.

```bash
desk up -d --build worker
wait_review() {
  local card i
  for ((i=0; i<45; i++)); do
    card=$(get "$DISPATCH" "$ITEM") || return 1
    if jq -e '.receipt.status == "review"' <<<"$card" >/dev/null; then printf '%s\n' "$card"; return 0; fi
    sleep 1
  done
  printf 'Нет review: проверьте worker, режим назначения и состояние заявки.\n' >&2; return 1
}
CARD=$(wait_review)
jq '.receipt | {suggestion,suggestionSource,reply,route,decisionVersion}' <<<"$CARD"
VERSION=$(jq -er .receipt.decisionVersion <<<"$CARD")
ASK=$(jq -nc --argjson v "$VERSION" '{expectedVersion:$v,route:"Уточнение",note:"Что именно случилось в подсобке?"}')
post "$DISPATCH" "$ITEM/decisions" "$ASK" | jq '.receipt | {status,currentQuestion,decidedBy}'
```

Вместо догадки о службе у автора теперь **действующий вопрос**, `status: requested_info`; поручения у службы ещё нет. Автор читает его в своей квитанции и отвечает на ту версию, которую видел:

```bash
QUESTION=$(get "$ADMIN" "$ITEM"); jq -r .receipt.currentQuestion <<<"$QUESTION"
VERSION=$(jq -er .receipt.decisionVersion <<<"$QUESTION")
ANSWER=$(jq -nc --argjson v "$VERSION" '{expectedVersion:$v,text:"Протекает кран в подсобке."}')
post "$ADMIN" "$ITEM/clarifications" "$ANSWER" | jq '.receipt | {number,status,currentQuestion}'
```

Номер прежний. После повторного разбора имитатор предложит эксплуатацию. Теперь можно выбрать **службу** тем же методом `/decisions`:

```bash
CARD=$(wait_review); jq '.receipt | {number,suggestion,reply,route}' <<<"$CARD"
VERSION=$(jq -er .receipt.decisionVersion <<<"$CARD")
CHOOSE=$(jq -nc --argjson v "$VERSION" '{expectedVersion:$v,route:"Эксплуатация",note:"Нужен ремонт крана"}')
post "$DISPATCH" "$ITEM/decisions" "$CHOOSE" | jq '.receipt | {route,decidedBy,deliveryStatus}'
get "$ADMIN" "$ITEM" | jq '.receipt | {status,deliveryStatus,acknowledgedAt}'
```

С выбором службы появляется поручение. Последний `GET` можно повторить: `pending` сменится на `delivered` после подтверждения. Принять и завершить **саму работу** исполнитель сможет в своём кабинете, а не через `/decisions`. Если в любой момент получен `409` из-за версии — перечитайте квитанцию **и решение человека**: новая версия не делает прежний выбор правильным.

### С чем сравнить свой вывод

Это **выборки полей** из ответов в свежем стенде, как в командах `jq` выше. В другом журнале номера могут отличаться; состав полного JSON описан в [OpenAPI](openapi.yaml).

| Запрос | Пример результата | Что он подтверждает |
| --- | --- | --- |
| `POST /requests`, новая подача / точный повтор | `201` → `{"duplicate":false,"receipt":{"number":"E01","status":"registered"}}`; повтор `200` → `{"duplicate":true,"number":"E01"}` после `jq` | Сервер зарегистрировал одно событие, даже без worker. |
| `GET /requests?limit=1` | `{"numbers":["E02"],"next":"E02"}`; следующая страница `{"numbers":["E01"],"next":null}` | `next` подходит в качестве значения `before`. |
| `GET /requests/E01` до запуска worker | `{"number":"E01","clinic":"Детская","suggestion":null,"route":null}` | Квитанция существует до совета и назначения. |
| `POST /requests/E01/decisions` | При вопросе `{"status":"requested_info","currentQuestion":"Что именно случилось в подсобке?","decidedBy":"dispatcher"}`. При выборе службы `{"route":"Эксплуатация","decidedBy":"dispatcher","deliveryStatus":"pending"}` | Уточнение адресовано человеку. Назначение создаёт поручение, но ещё не подтверждает доставку. |
| `POST /requests/E01/clarifications` | `{"number":"E01","status":"registered","currentQuestion":null}` | Ответ сохранён под прежним номером, вопрос закрыт; следующий разбор асинхронный. |

## Внутренний получатель и завершение примера

У службы свой HTTP-сервис в сети Compose: `POST http://queue:8765/tasks`, заголовок `X-Queue-Key`, тело `{ticket_id, clinic, text, route}`. Это адрес для worker, не маршрут под `/api/v1`. Не публикуйте его и не отправляйте туда заявку вручную в обход решения. `GET /health` сообщает режим; `GET /tasks` и `POST /mode` требуют внутреннего ключа. Для локального оператора предусмотрена команда просмотра без вывода ключа. Перед сверкой дадим worker до 30 секунд на доставку; при истечении срока не отправляем событие заново, а смотрим состояние и причину в «Доставке»:

```bash
for ((i=0; i<30; i++)); do
  get "$ADMIN" "$ITEM" | jq -e '.receipt.deliveryStatus == "delivered"' >/dev/null && break
  sleep 1
done
run scripts/queue-control.ts list | jq '{mode,tasks:[.tasks[] | {ticket_id,route}]}'
run scripts/api-key.ts revoke "$(jq -er .id <<<"$A")"
run scripts/api-key.ts revoke "$(jq -er .id <<<"$D")"
curl -sS -o /dev/null -w '%{http_code}\n' -H "X-API-Key: $ADMIN" "$ITEM"  # 401
unset A D ADMIN DISPATCH
desk down
```

В этом примере при доступном получателе в списке будет одна задача «Эксплуатация»; E02 ещё ждёт решения. Обычная остановка сохраняет тома своего проекта. Сценарии `503`, потерянного ответа и сверки на стороне получателя — в [руководстве по очереди](queue.md).

## Как читать отказ API

| Код | Что проверить |
| --- | --- |
| `400` | JSON, допустимые поля и длины; непустой `note` для уточнения; для списка — единственные `before`/`limit` без неизвестных параметров. |
| `401` / `403` | Ключ отсутствует/отозван **или** ключ действителен, но роль, клиника или авторство не дают права на действие. |
| `404` / `405` | Чужая или отсутствующая заявка не раскрывается; при неверном методе см. заголовок `Allow`. |
| `409` | Под ключом другое исходное событие, этап изменился или устарела версия. Для нового обращения нужен новый `eventId`, для решения — заново получить квитанцию. |
| `413` / `415` | Тело превышает 32 КиБ или передано не как `application/json`. |

[Схемы входа](../src/domain/request-contract.ts) · [HTTP-обработчик](../src/server/http/requests.ts) · [проверки публичного API](../scripts/tests/public-api.test.ts) · [матрица прав](../tests/access-matrix.test.ts) · [к запуску](quickstart.md).
