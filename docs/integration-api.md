# Интеграция через HTTP

После `docker compose up -d --build` API доступен по адресу `http://127.0.0.1:4173/api/v1`. Ключ привязан к тестовому сотруднику. Администратор регистрирует заявки своей клиники и читает её квитанции. Диспетчер читает квитанции всех пяти клиник, сотрудник службы видит назначенные ей заявки. Для размещённого стенда укажите его HTTPS-адрес и добавьте к командам curl параметр `--user "$STAND_LOGIN"`. Curl отдельно запросит пароль внешнего HTTP Basic.

## Зарегистрировать событие и повторить его

Команды выполняются из корня проекта в одном терминале с `curl` и `jq`. Ключ выдаёт оператор с доступом к Docker. Команду выдачи достаточно выполнить один раз. В SQLite остаются идентификатор ключа, SHA-256 случайного 256-битного секрета, привязка к сотруднику и даты выпуска и отзыва.

```sh
BASE=http://127.0.0.1:4173
CREDENTIALS=$(docker compose exec -T web ./node_modules/.bin/tsx scripts/api-key.ts create admin_mhc)
API_KEY=$(jq -er .apiKey <<< "$CREDENTIALS")
KEY_ID=$(jq -er .id <<< "$CREDENTIALS")
unset CREDENTIALS

EVENT='{"eventId":"E01","clinic":"МХЦ","text":"Не печатает принтер регистратуры"}'
submit() {
  curl -sS -D /dev/stderr "$BASE/api/v1/requests" \
    -H "X-API-Key: $API_KEY" -H 'Content-Type: application/json' --data "$EVENT"
}
FIRST=$(submit)
echo "$FIRST" | jq
NUMBER=$(jq -er .receipt.number <<< "$FIRST")
submit | jq
curl -sS "$BASE/api/v1/requests/$NUMBER" -H "X-API-Key: $API_KEY" | jq
```

Первая отправка нового события возвращает `201`, `duplicate: false`, номер квитанции и заголовок `Location`. Повтор того же события в той же клинике возвращает `200`, `duplicate: true` и тот же номер. Если `E01` уже участвовал в демонстрации, для новой регистрации задайте свежий `eventId`. Два обращения с одинаковым текстом и разными ключами создают две заявки. При переиспользовании ключа в одной клинике с изменённым первоначальным текстом сервер отвечает `409`.

GET возвращает текущие статус, шаг обработки, предложенный и подтверждённый маршруты. Поле `registeredAt` фиксирует приём, `deliveryStatus: pending` означает, что подтверждение очереди ещё не сохранено. После подтверждения поле принимает значение `delivered`.

## Прочитать реестр, назначить службу или уточнить

`GET /api/v1/requests?limit=20` возвращает `{receipts,next}`; следующий запрос использует `before=<next>`. Граница клиники применяется до пагинации. Номер из Location уникален в сети; `eventId` уникален только внутри клиники.

В ручном режиме дождитесь `status: review`. Пример решения (переменные `BASE`, `API_KEY`, `NUMBER` — выше, `DISPATCH_KEY` выпущен тем же CLI для `dispatcher`):

```sh
RESOURCE="$BASE/api/v1/requests/$NUMBER"
VERSION=$(curl -fsS -H "X-API-Key: $DISPATCH_KEY" "$RESOURCE" | jq -er .receipt.decisionVersion)
curl -fsS -H "X-API-Key: $DISPATCH_KEY" -H 'Content-Type: application/json' \
  --data "$(jq -nc --argjson v "$VERSION" '{route:"Уточнение",note:"В каком кабинете?",expectedVersion:$v}')" \
  "$RESOURCE/decisions" | jq
VERSION=$(curl -fsS -H "X-API-Key: $API_KEY" "$RESOURCE" | jq -er .receipt.decisionVersion)
curl -fsS -H "X-API-Key: $API_KEY" -H 'Content-Type: application/json' \
  --data "$(jq -nc --argjson v "$VERSION" '{text:"Кабинет 24",expectedVersion:$v}')" \
  "$RESOURCE/clarifications" | jq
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
