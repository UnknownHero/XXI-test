# Подать заявку через API

Проверим две вещи: можно ли получить номер, когда ИТ недоступна, и что будет, если отправить ту же заявку ещё раз. Для примера нужны Docker Compose, `curl` и один терминал Bash или Zsh. Node на компьютер устанавливать не нужно.

**Куда отправлять запрос:** на обычном локальном стенде — `http://127.0.0.1:4173/api/v1/requests`. На размещённом — `https://xxi.unknownlab.io/api/v1/requests`; там помимо ключа API нужен HTTP Basic (`curl --user "$STAND_LOGIN"` спросит пароль). Версия размещённого стенда зависит от того, какой коммит туда выложили.

## 1. Подготовить отдельный учебный стенд

Команды ниже выполняйте из корня проекта в одном терминале. Они **не трогают обычный стенд**: у этого примера свои тома и свободный порт. Нужен первый прогон на пустой базе? Выберите ещё не использованное имя вместо `clinic-api-demo`.

```sh
desk() { DESK_BIND=127.0.0.1 DESK_PORT=0 docker compose -p clinic-api-demo -f compose.yaml -f compose.demo.yaml "$@"; }
desk up -d --wait --build web queue
desk stop worker
BASE="http://$(desk port web 3000)/api/v1/requests"
printf 'Адрес этого стенда: %s\n' "$BASE"
```

Выдадим два ключа: Анна из МХЦ подаёт заявку, Елена как диспетчер выбирает службу. `run` запускает команду в контейнере; `json` — [TypeScript-утилиту](../scripts/api-json.ts) для чтения и сборки JSON. Не публикуйте значения ключей.

```sh
run() { desk exec -T web ./node_modules/.bin/tsx "$@"; }
json() { desk exec -T web node scripts/api-json.ts "$@"; }
CREDENTIALS=$(run scripts/api-key.ts create admin_mhc)
ADMIN=$(json key <<< "$CREDENTIALS")
KEY_ID=$(json key-id <<< "$CREDENTIALS")
CREDENTIALS=$(run scripts/api-key.ts create dispatcher)
DISPATCH=$(json key <<< "$CREDENTIALS")
DISPATCH_ID=$(json key-id <<< "$CREDENTIALS")
unset CREDENTIALS
run scripts/queue-control.ts down
```

## 2. Получить номер, затем повторить отправку

```sh
EVENT='{"eventId":"printer-17","clinic":"МХЦ","text":"Не печатает принтер регистратуры"}'
submit() {
  curl -sS -D /dev/stderr -H "X-API-Key: $ADMIN" -H 'Content-Type: application/json' \
    --data "$EVENT" "$BASE"
}
FIRST=$(submit)
json show <<< "$FIRST"
NUMBER=$(json number <<< "$FIRST")
submit | json show
```

Первый ответ — **`201`** и адрес квитанции в заголовке `Location`. В теле есть `receipt.number`, время `registeredAt` и `deliveryStatus: pending`. То есть обращение сохранено, но ИТ ещё не подтвердила приём. Обработчик до сих пор выключен.

Второй ответ — **`200`**, `duplicate: true` и **тот же номер**. Если под ключом `printer-17` передать уже другой текст, сервер ответит `409`. Новое обращение подают с новым `eventId`.

Проверьте обе стороны, пока обработчик ещё выключен: Анна уже может открыть квитанцию, а список задач у получателя пуст (`tasks: []`).

```sh
RESOURCE="$BASE/$NUMBER"
receipt() { curl -fsS -H "X-API-Key: $1" "$RESOURCE"; }
receipt "$ADMIN" | json show
run scripts/queue-control.ts list
```

## 3. Посмотреть предложение и назначить службу

```sh
desk up -d --build worker
CARD=$(receipt "$DISPATCH"); json show <<< "$CARD"
```

Повторяйте **последнюю строку**, пока не увидите `status: review`. Теперь в `suggestion` стоит `ИТ`, а `reply` начинается со слов «Предлагаю передать обращение ИТ-службе». Поле `suggestionSource` указывает «Локальный имитатор». При этом `route: null` — Елена ещё ничего не назначила. Используйте версию именно этой карточки:

```sh
VERSION=$(json version <<< "$CARD")
curl -fsS -H "X-API-Key: $DISPATCH" -H 'Content-Type: application/json' \
  --data "$(json decision "$VERSION" ИТ 'Принтер обслуживает ИТ')" \
  "$RESOURCE/decisions" | json show
run scripts/inspect.ts "$NUMBER"
```

Теперь `decidedBy: dispatcher`, `route: ИТ`. Дождитесь ошибки `503` в истории (повторите `inspect.ts`). Если вместо решения пришёл `409`, карточка успела измениться. Прочитайте её заново и проверьте, подходит ли выбор; не просто подставляйте свежую версию в старую команду.

## 4. Восстановить приём и проверить обе стороны

```sh
run scripts/queue-control.ts drop_ack
run scripts/queue-control.ts list
receipt "$ADMIN" | json show
```

`drop_ack` означает «запиши новую задачу и оборви соединение до первого ответа». Повторяйте последние две команды. Сначала задача может быть в списке службы, пока у Анны ещё `pending`. В конце в списке **одна задача**, а в квитанции `deliveryStatus: delivered` и заполнено `acknowledgedAt`. [Почему это работает](architecture.md#что-произойдёт-при-сбое).

`delivered` означает «ИТ получила задачу», не «принтер починен». Для завершения откройте в браузере адрес стенда из `$BASE` **без** `/api/v1/requests`. Войдите как Павел из ИТ, откройте `$NUMBER`, нажмите «Принять в работу» и после ремонта «Завершить задачу». Ещё раз выполните `receipt "$ADMIN" | json show`: под тем же номером будет `status: done`. Эти действия исполнителя доступны через рабочее место, а не через маршрут `/decisions`.

Чтобы закончить, верните очередь в обычный режим и отзовите оба тестовых ключа. Запрос от имени Анны теперь должен вернуть `401`:

```sh
run scripts/queue-control.ts up
run scripts/api-key.ts revoke "$DISPATCH_ID"
run scripts/api-key.ts revoke "$KEY_ID"
curl -sS -o /dev/null -w '%{http_code}\n' -H "X-API-Key: $ADMIN" "$RESOURCE"  # 401
unset ADMIN DISPATCH
desk down
```

## Остальные операции

- **Список:** `GET /api/v1/requests?limit=20`. В `receipts` придут доступные сотруднику заявки, в `next` — номер для следующей страницы (`before=<номер>`), либо `null`. Роль и клинику определяет ключ, а не тело запроса. Для пяти клиник это отдельно проверяет [тест прав](../tests/access-matrix.test.ts).
- **Вопрос вместо назначения:** пока заявка в `review`, Елена отправляет на `POST /api/v1/requests/{number}/decisions` решение с `route: Уточнение`, текстом вопроса в `note` и `expectedVersion`. Пример тела создаёт `json decision "$VERSION" Уточнение 'В каком кабинете?'`. Этот шаг выполняют **вместо** решения про ИТ, не после доставки.
- **Ответ автора:** Анна читает квитанцию со своим ключом, берёт версию открытого вопроса и отправляет `POST /api/v1/requests/{number}/clarifications`. Тело создаёт `json clarification "$VERSION" 'Кабинет 24'`. Номер заявки не меняется.

**Как читать ошибки:** `400` — неверные поля (например, неизвестная клиника, пустой вопрос или дробная версия); `401` — ключ не действует; `403` — сотруднику нельзя выполнить действие. Чужая квитанция при чтении даст `404`, чтобы не раскрывать её существование. `409` — конфликт ключа события или версии карточки. Сервер принимает только `application/json` (`415` для другого типа) и не больше 32 КиБ (`413`, если больше).

[Полный контракт с примерами полей и ограничениями](openapi.yaml) · [где сервер проверяет ввод](../src/domain/request-contract.ts) · [тесты API](../scripts/tests/public-api.test.ts).
