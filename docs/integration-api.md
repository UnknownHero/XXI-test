# Интеграция через HTTP

После `docker compose up -d --build` API доступен по адресу `http://127.0.0.1:4173/api/v1`. Ключ привязан к тестовому сотруднику. Администратор регистрирует заявки своей клиники и читает её квитанции. Диспетчер читает квитанции всех пяти клиник, сотрудник службы видит назначенные ей заявки. Для размещённого стенда укажите его HTTPS-адрес и добавьте к командам curl параметр `--user "$STAND_LOGIN"`. Curl отдельно запросит пароль внешнего HTTP Basic.

## Зарегистрировать событие и повторить его

Команды выполняются из корня проекта в одном терминале с `curl` и Docker Compose. Типизированный CLI выполняется внутри `web`, проверяет обязательные поля и не исполняет выражения из входных данных. Ключ выдаёт оператор с доступом к Docker. Команду выдачи достаточно выполнить один раз. В SQLite остаются идентификатор ключа, SHA-256 случайного 256-битного секрета, привязка к сотруднику и даты выпуска и отзыва.

```sh
BASE=http://127.0.0.1:4173
api_json() { docker compose exec -T web node scripts/api-json.ts "$@"; }
CREDENTIALS=$(docker compose exec -T web ./node_modules/.bin/tsx scripts/api-key.ts create admin_mhc)
API_KEY=$(api_json key <<< "$CREDENTIALS")
KEY_ID=$(api_json key-id <<< "$CREDENTIALS")
unset CREDENTIALS

EVENT='{"eventId":"E01","clinic":"МХЦ","text":"Не печатает принтер регистратуры"}'
submit() {
  curl -sS -D /dev/stderr "$BASE/api/v1/requests" \
    -H "X-API-Key: $API_KEY" -H 'Content-Type: application/json' --data "$EVENT"
}
FIRST=$(submit)
api_json show <<< "$FIRST"
NUMBER=$(api_json number <<< "$FIRST")
submit | api_json show
curl -sS "$BASE/api/v1/requests/$NUMBER" -H "X-API-Key: $API_KEY" | api_json show
```

Первая отправка нового события возвращает `201`, `duplicate: false`, номер квитанции и заголовок `Location`. Повтор того же события в той же клинике возвращает `200`, `duplicate: true` и тот же номер. Если `E01` уже участвовал в демонстрации, для новой регистрации задайте свежий `eventId`. Два обращения с одинаковым текстом и разными ключами создают две заявки. При переиспользовании ключа в одной клинике с изменённым первоначальным текстом сервер отвечает `409`.

GET возвращает текущие статус, шаг обработки, предложенный и подтверждённый маршруты. Поле `registeredAt` фиксирует приём, `deliveryStatus: pending` означает, что подтверждение очереди ещё не сохранено. После подтверждения поле принимает значение `delivered`.

**Что отсекается до записи.** Принимается объект UTF-8 `application/json` до 32 КиБ. `eventId` (1–200 символов) и `text` (1–4000) не могут состоять из пробелов или содержать NUL / одиночный UTF-16-суррогат. `clinic` должна быть одной из пяти. Неизвестная клиника, лишнее поле вроде `actorId`, пустой вопрос при `route: Уточнение`, дробная или отрицательная версия — `400`. Известная, но чужая клиника — `403`, а не `400`: формат правильный, нет права. [Общие схемы REST и UI](../src/domain/request-contract.ts) · [HTTP-проверка отсутствия побочных эффектов](../scripts/tests/public-api.test.ts).

## Прочитать реестр, назначить службу или уточнить

`GET /api/v1/requests?limit=20` возвращает `{receipts,next}`; следующий запрос использует `before=<next>`. Другие или повторяющиеся параметры и `limit` вне диапазона `1`–`100` дают `400`. Граница клиники применяется до пагинации. Номер из Location уникален в сети; `eventId` уникален только внутри клиники.

В ручном режиме дождитесь `status: review`. Пример решения (переменные `BASE`, `API_KEY`, `NUMBER` — выше; не смешивайте ключи из разных Compose-проектов):

```sh
DISPATCH_KEY=$(docker compose exec -T web ./node_modules/.bin/tsx scripts/api-key.ts create dispatcher | api_json key)
RESOURCE="$BASE/api/v1/requests/$NUMBER"
CARD=$(curl -fsS -H "X-API-Key: $DISPATCH_KEY" "$RESOURCE"); api_json show <<< "$CARD"
VERSION=$(api_json version <<< "$CARD")
curl -fsS -H "X-API-Key: $DISPATCH_KEY" -H 'Content-Type: application/json' \
  --data "$(api_json decision "$VERSION" Уточнение 'В каком кабинете?')" \
  "$RESOURCE/decisions" | api_json show
CARD=$(curl -fsS -H "X-API-Key: $API_KEY" "$RESOURCE"); api_json show <<< "$CARD"
VERSION=$(api_json version <<< "$CARD")
curl -fsS -H "X-API-Key: $API_KEY" -H 'Content-Type: application/json' \
  --data "$(api_json clarification "$VERSION" 'Кабинет 24')" \
  "$RESOURCE/clarifications" | api_json show
```

Старое решение или ответ на прежний вопрос возвращают `409`. Прочитайте карточку и проверьте новое основание, **не подставляйте новую версию автоматически**. `suggestionSource` указывает происхождение рекомендации, `decidedBy` — автора последнего решения. `acknowledgedAt` записывается только после положительной квитанции очереди; для перенесённой старой записи время может быть неизвестно. В ручном учебном профиле используйте те же параметры Compose, что и при запуске (см. [README](../README.md)).

## Отозвать ключ

```sh
docker compose exec -T web ./node_modules/.bin/tsx scripts/api-key.ts revoke "$KEY_ID"
curl -i "$BASE/api/v1/requests/$NUMBER" -H "X-API-Key: $API_KEY"
unset API_KEY KEY_ID
```

Следующий запрос с отозванным ключом получает `401`. Коды ошибок, поля и допустимые значения приведены в [контракте OpenAPI](openapi.yaml).

## Проверить адаптер на локальном сервере

```sh
npm run build
node --import tsx --test scripts/tests/public-api.test.ts
```

Проверка создаёт ключи через CLI и запускает собранный сервер на свободном порту с временной SQLite. Исполнитель и очередь остановлены на протяжении теста. Проверяются ответы на повтор, конфликт и запрос чужой квитанции, отсутствие открытого секрета в таблице и немедленный отзыв доступа.
