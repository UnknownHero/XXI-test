# Модели, SQL и границы транзакций

Начните с [моделей TypeScript](../src/domain/), затем откройте [SQLite-адаптер](../src/infrastructure/sqlite/). Модели не зависят от UI, HTTP или БД. Прикладные операции находятся в `src/features`, серверные адаптеры — в [`src/server`](../src/server/README.md). Старые импорты `engine/api.ts` и `engine/db.ts` — совместимые точки входа, не второе хранилище. Runtime-схемы проверяют вход, строки SQLite и ответы внешних сервисов на соответствующей границе.

**Граница репозитория:** [контракты](../src/domain/repositories.ts) оперируют событиями, ссылками на регистрацию, рекомендациями и решениями; в них нет SQLite. [Реализации](../src/infrastructure/sqlite/README.md) владеют запросами и отображением результатов в модели. Например, `registrations.findEvent` возвращает исходный текст и оба идентификатора, а `dispatch.recordDecision` сравнивает версию и записывает решение вместе с поручением. Транзакцией управляет прикладной сценарий, чтобы включить и историю. Отчёт и миграции остаются SQL, а не командами репозитория.

## Один номер, две БД

```mermaid
sequenceDiagram
  actor A as Администратор
  participant S as API + requests.sqlite
  participant W as Worker
  participant M as Классификатор
  actor D as Диспетчер
  participant Q as HTTP + queue.sqlite
  A->>S: POST eventId, clinic, text
  S-->>A: COMMIT → 201, номер, registeredAt
  W->>S: Захватить разбор (leaseToken)
  W->>M: Текст и контекст (вне транзакции)
  M-->>W: Предложение и короткий ответ
  W->>S: Сохранить только при действующей аренде
  D->>S: Решение + expectedVersion
  S->>S: COMMIT: назначение + история + снимок в outbox
  W->>Q: POST /tasks с постоянным ticket_id
  Q--xW: Запись есть, ответ потерян
  A->>S: GET по номеру → зарегистрировано, ещё pending
  W->>Q: Повтор того же снимка
  Q-->>W: 200, тот же ticket_id
  W->>S: COMMIT: ACK + статус + история, если токен ещё принадлежит worker
```

`(clinic,eventId)` — ключ **входного** повтора. Сравниваем с неизменным `originalText`, а не с текстом после уточнений. `inbox_entries.seq` — источник публичного номера `E…`; номер сохраняется и при превращении диалога в заявку. `tickets.id` — постоянный ключ **исходящей** задачи. У старых записей это может быть UUID. Сопоставление по строке текста или случайное равенство номеров не используется.

## Журнал заявок (`requests.sqlite`)

| Сущность / модель | Хранение и инвариант | Где читать SQL |
| --- | --- | --- |
| [Сотрудник и принадлежность](../src/domain/access.ts) | [Тестовый реестр](../src/features/access/accounts.ts) задаёт роль и клинику. В БД: пять `clinics`, `demo_sessions`, `integration_api_keys` с хешами случайных ключей. | [Ограничение области](../src/infrastructure/sqlite/scope.ts), [сессии](../src/infrastructure/sqlite/sessions.ts), [ключи](../src/infrastructure/sqlite/keys.ts) |
| [Событие, карточка, квитанция](../src/domain/ticket-card.ts) | `tickets`: `UNIQUE(clinic,eventId)`, FK на клинику, автор, исходный и текущий текст, регистрация, статус. `inbox_entries`: одна публичная запись на ticket / chat. `form_event_counter` резервирует ключи формы. | [Запись](../src/infrastructure/sqlite/repositories/registration.ts), [карточки](../src/infrastructure/sqlite/tickets.ts), [публичные квитанции](../src/infrastructure/sqlite/receipts.ts) |
| [Рекомендация и решение](../src/domain/dispatch.ts) | `suggestion`, `suggestionSource`, `reply` — предложение. `dispatch_decisions` — добавляемый факт выбора: кто (`dispatcher` / `auto`), когда, предложенный и выбранный маршрут, основание. `decisionVersion` меняется при изменении основания решения, не при служебном повторе HTTP. | [Разбор и условный UPDATE](../src/infrastructure/sqlite/repositories/dispatch.ts), [миграция](../src/infrastructure/sqlite/migrations/004-dispatch-ledger.ts) |
| [История и этапы](../src/domain/ticket.ts) | `ticket_history`: последовательность по `ticketId,sequence`, автор реплики, этап, номер попытки, следующий повтор. Исторический текст сохраняется; старым данным не приписывается неизвестный сотрудник. | [Запись истории](../src/infrastructure/sqlite/ledger.ts), [проекция старых записей](../src/infrastructure/sqlite/queries/projection.ts) |
| [Поручение и подтверждение](../src/domain/delivery.ts) | `delivery_outbox.ticket_id` — PK/FK на заявку. До отправки: снимок `clinic,text,route`. После верного ACK: `acknowledged=1` и время. Планирование и токен владения находятся только в `tickets`, общие для разбора и доставки; отдельная копия расписания в outbox не нужна. | [Outbox](../src/infrastructure/sqlite/outbox.ts), [аренда](../src/infrastructure/sqlite/lease.ts), [ошибки и повторы](../src/infrastructure/sqlite/repositories/work.ts) |
| [Диалог](../src/domain/conversation.ts) и [формы](../src/domain/forms.ts) | `chats` → `chat_messages`, `chat_message_sources`, `chat_pending`, `chat_knowledge`. Черновик ещё не заявка. `manual_form_partial`, `manual_form_receipts`, `service_reply_receipts`, `delivered_supplement_receipts` отвечают за черновики и повторы конкретных команд. | [Диалоги](../src/infrastructure/sqlite/conversations.ts), [форма](../src/infrastructure/sqlite/repositories/forms.ts), [исполнение](../src/infrastructure/sqlite/repositories/service.ts) |
| [Каталог](../src/domain/knowledge.ts) и [диагностика](../src/domain/telemetry.ts) | `knowledge_activity`, `knowledge_outbox` — предложения в каталог, **не** очередь заявок; `agent_settings`, `agent_calls` — настройки и наблюдаемые вызовы. Сами документы каталога хранятся отдельно. | [Предложения](../src/infrastructure/sqlite/proposals.ts), [телеметрия](../src/infrastructure/sqlite/telemetry.ts) |

```mermaid
erDiagram
    clinics ||--o{ tickets : clinic
    tickets |o--|| inbox_entries : ticket_id
    chats |o--|| inbox_entries : chat_id
    chats |o--o| tickets : confirms_as
    chats ||--o{ chat_messages : contains
    chat_messages ||--o| chat_message_sources : origin
    chat_messages ||--o| chat_pending : unfinished_turn
    chats ||--o| chat_knowledge : template
    tickets ||--o{ ticket_history : events
    tickets ||--o{ dispatch_decisions : decisions
    tickets ||--o| delivery_outbox : task
    tickets ||--o{ manual_form_receipts : submissions
    tickets ||--o{ service_reply_receipts : replies
    tickets |o..o{ agent_calls : route_context
    chats |o..o{ agent_calls : chat_context
    delivery_outbox |o..o| queue_tasks : HTTP_ticket_id
```

**Как читать связи.** `||` — один, `o|` — ноль или один, `o{` — ноль или много; пунктиром показаны логические связи без внешнего ключа. `Account` берётся из тестового реестра, а не из тела запроса: у администратора одна клиника, у службы один отдел, у диспетчера нет ограничения на клинику. Один `RequestEvent` из этой клиники создаёт один `Ticket`; `RequestReceipt` — проекция того же `Ticket`, а не вторая запись. У черновика `Chat` уже есть `InboxItem` и номер, но ещё нет заявки. Подтверждение добавляет `ticket_id` **в ту же строку** реестра. У заявки без чата заполнен только `ticket_id`.

`Recommendation` — последнее предложение, а `DispatchDecision` — зафиксированный выбор. В истории одной заявки может быть несколько решений (сначала вопрос, потом назначение). Пока ждём ответа, поручения нет. Решение о доставке создаёт один `DeliveryTask`; повторная HTTP-попытка не создаёт модель нового поручения. `Job` — кратковременное владение выполнением, `Call` — диагностика одного вызова Pi (с нулём, одним или двумя наблюдаемыми ходами). Ни то, ни другое не служит квитанцией доставки. Подробно: [workflow агента и отказоустойчивость](agent-workflow.md).

`registered → review → queued → delivered → in_progress → done`. Альтернатива: `review → requested_info → registered` (или `review` при ручном перехвате). **Уточнение — не служба:** пока ждём автора, записи в outbox нет. Принятое назначение можно отозвать до первой попытки отправки; после неё внешняя запись потенциально уже существует. В автоматическом режиме допустимый переход выбирает явная настройка автодиспетчера; это не решение неавторизованной модели.

## Получатель (`queue.sqlite`)

Только [хранилище приёмника](../src/infrastructure/sqlite/receiver.ts) владеет `queue_state` и `queue_tasks`. Уникальный `ticket_id` и неизменный снимок: новый ключ → `201`, точный повтор → `200`, иное содержимое под тем же ключом → `409`. Распределённой транзакции нет: гарантия — **повторяемая отправка и один эффект у идемпотентного получателя**, а не один HTTP-вызов. После сетевого тайм-аута или `503` следует отложенный повтор. При неверном ключе, данных или конфликте оператор видит причину и возобновляет конкретную попытку после исправления.

## Посмотреть схему и данные

```sh
npm run db:schema -- ledger      # полный DDL актуальной схемы: таблицы, индексы, триггеры
npm run db:schema -- receiver    # DDL независимой очереди
```

Команды применяют те же [миграции](../src/infrastructure/sqlite/migrate.ts) в памяти. На живой учебной БД `scripts/inspect.ts` работает только на чтение; с номером выводит историю, без номера — таблицу и [отчёт](../report.sql). `NOT EXISTS(подтверждение)` сохраняет и ожидающие назначения записи, и клиники с нулём. Параметры передаются через prepared statements; ORM здесь скрыла бы две важные детали: `BEGIN IMMEDIATE` при конкуренции и условие фиксации по токену. [Соединение и транзакции](../src/infrastructure/sqlite/connection.ts) используют WAL, FK и синхронные callback; ни HTTP, ни модель не держат SQLite-транзакцию.

**Обновление существующего стенда:** остановить старые web/worker, снять восстанавливаемые копии обоих томов SQLite, затем запустить одну версию приложения. v4 переносит ожидающие задачи под прежними ключами; по уже доставленным сохраняет факт ACK, но не реконструирует неизвестный старый payload или время. Возврат на прежнюю схему — восстановление согласованных копий, не редактирование `user_version`. [Тест обновления](../tests/outbox-upgrade.test.ts) · [поздний ACK и неверный ключ](../tests/outbox.test.ts).
