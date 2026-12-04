# Из чего складывается заявка

Анна видит в кабинете один номер. За ним могут стоять беседа, несколько решений и несколько попыток отправки, но не несколько ремонтов. Для вопроса «что произошло?» выбирайте запись по тому факту, который хотите проверить.

[Начало](../README.md) · [Запуск](quickstart.md) · [Архитектура](architecture.md) · [API и квитанции](integration-api.md) · [Сценарии](scenarios.md) · [Доставка](queue.md)

## Три идентификатора, два представления заявки

| Что известно | Как найти нужную запись |
| --- | --- |
| Идентификатор события отправителя | [RequestEvent](../src/domain/request-contract.ts) содержит `clinic`, `eventId`, `text`. Уникальна **пара** `(clinic, eventId)`. Повтор с тем же первоначальным текстом возвращает прежнюю квитанцию; другой текст под этой парой — `409`. Сравнивают с `originalText`, а не с обновлённым после уточнения `text`. [Регистрация](../src/features/intake/requests.ts). |
| Номер в кабинете или API | Это `E` и `inbox_entries.seq` минимум в две цифры. Беседа получает номер до регистрации и сохраняет его при подтверждении. Номер ищут по реестру, не по `eventId`. [Нумерация](../src/infrastructure/sqlite/ledger.ts) и [запись в реестр](../src/infrastructure/sqlite/repositories/registration.ts). |
| `ticket_id` в поручении | Это `tickets.id`, внутренний ключ. В новой базе он может выглядеть как публичный номер; в обновлённой базе это может быть UUID. Для сверки с очередью берите **`delivery_outbox.ticket_id`**, а не номер с экрана. |

[Ticket и RequestReceipt](../src/domain/ticket-card.ts) — **проекции, не строки одной таблицы**. Подробное представление заявки для сотрудника объединяет автора, исходный и текущий текст, состояние формы, рекомендацию, решение и диагностику попыток. Квитанция интеграции показывает номер, регистрацию, состояние и результат доставки, но не внутренний ID и не журнал ошибок. `deliveryStatus = delivered` означает локально записанный ACK (`acknowledged = 1`); до него квитанция показывает `pending`, даже если поручения ещё нет. Это не статус ремонта `done`. [Построение представления заявки](../src/infrastructure/sqlite/queries/projection.ts) · [Чтение квитанции по номеру](../src/infrastructure/sqlite/receipts.ts).

[![Клиника хранит регистрацию и решение; приёмник отдельно хранит принятое поручение](figures/records.png)](figures/records.svg)

## Как читать реестр клиники

Ниже стрелка `→` обозначает внешний ключ SQLite, если не оговорено иное. Основная БД общая у `web` и `worker`; у приёмника свой файл. Версии схемы клиники: [001 — реестр](../src/infrastructure/sqlite/migrations/001-ticket-ledger.ts), [002 — поддержка процессов](../src/infrastructure/sqlite/migrations/002-workflow-support.ts), [003 — ключи API](../src/infrastructure/sqlite/migrations/003-integration-keys.ts), [004 — решения и отправка](../src/infrastructure/sqlite/migrations/004-dispatch-ledger.ts), [005 — запрошенный отдел](../src/infrastructure/sqlite/migrations/005-requested-service.ts), [006 — адреса сообщений](../src/infrastructure/sqlite/migrations/006-message-addresses.ts).

| Вопрос | Записи и связи |
| --- | --- |
| Где регистрация и её история? (001) | `tickets.id` — PK, `tickets.clinic → clinics.name`: у клиники 0…N заявок. `form_event_counter` — отдельный счётчик событий формы, не реестр публичных номеров. `ticket_history.ticketId → tickets.id`: 0…N событий в порядке `sequence`; непустой `messageKey` уникален внутри заявки. Здесь `status` обозначает **фазу события**, а в `tickets.status` — [крупный этап работы](../src/domain/ticket.ts). |
| Что в списке сотрудника? (001) | [InboxItem](../src/domain/inbox.ts) бывает `chat` или `ticket`. В `inbox_entries` оба FK (`chat_id → chats.id`, `ticket_id → tickets.id`) по отдельности уникальны; хотя бы один заполнен. После регистрации беседы одна запись ссылается на оба объекта. Прямая регистрация через API не требует чата. [Выборка списка](../src/infrastructure/sqlite/inbox.ts) не считает связанную беседу вторым обращением. |
| Кого попросил автор? (005) | `tickets.requestedService` хранит пожелание автора из прежних версий; у новых заявок — `NULL`. Поле не создаёт поручение, не открывает службе доступ и не используется для выбора адресата. Автор может написать только в текущий `tickets.route` у открытой назначенной заявки. |
| Кто кому написал? (006) | `chat_messages.recipient` и `ticket_history.recipient` фиксируют адресата **конкретной реплики**. `ticket_history.speaker` — роль, `senderId` — учётная запись, когда действие выполнено сотрудником. Передача диспетчером на разбор ИИ — событие `agent_delegated` в том же журнале, не новая заявка и не поручение службе. У прежних реплик адресат может быть неизвестен; его нельзя восстановить по сегодняшнему маршруту. |
| Помощник предложил или служба уже назначена? (004) | [Recommendation и DispatchDecision](../src/domain/dispatch.ts) — разные факты. Текущая рекомендация: `tickets.suggestion`, `suggestionSource`, `suggestedResponder`, `reply`. `dispatch_decisions.ticket_id → tickets.id`: 0…N решений, каждое с историческим снимком предложения, автором, выбором и основанием. После уточнения может быть новое решение. `decisionVersion` защищает от решения по устаревшей версии заявки. Только выбор службы создаёт поручение; «Уточнение» оставляет `route` пустым. [Запись решения](../src/infrastructure/sqlite/repositories/dispatch.ts). |
| Что поручили и что приняли? (004) | `delivery_outbox.ticket_id` — одновременно PK и FK на `tickets.id`: 0…1 снимок поручения на заявку. `clinic → clinics.name`; снимок текста и службы сохраняется для повторов. У перенесённых подтверждённых записей снимок или время ACK могут отсутствовать. По ту сторону HTTP — `queue_tasks.ticket_id` (PK), `clinic`, `text`, `route`, `created_at` и режим `queue_state` (единственная строка `id=1`). Между файлами **нет FK**. [DeliveryTask](../src/domain/delivery.ts) · [Хранилище отправителя](../src/infrastructure/sqlite/outbox.ts) · [Схема приёмника](../src/infrastructure/sqlite/receiver.ts). |

## Беседа, форма и знания

[![Беседа и сообщения связаны с формой конкретного обращения и зарегистрированной заявкой](figures/conversation-data.png)](figures/conversation-data.svg)

- **Разговор (001).** [Chat и ChatMessage](../src/domain/conversation.ts): `chats.id` — PK; `chats.ticket_id` — необязательный уникальный FK на заявку (0…1 с каждой стороны). `chat_messages.chat_id → chats.id`: много реплик, порядок по `seq`; `(chat_id,event_key)` распознаёт повтор именованного сообщения. `chat_message_sources.seq → chat_messages.seq` — 0…1 отметка источника и модели. `chat_pending.chat_id` — PK/FK: максимум один незавершённый ход беседы; составной FK `(chat_id,event_key)` указывает на конкретную реплику. Токен, срок аренды и время повтора относятся к ответу в чате, не к доставке поручения. [Сохранение ходов](../src/infrastructure/sqlite/repositories/chat-turns.ts).
- **Ответы по форме (001/002).** `chat_knowledge.chat_id → chats.id` (PK, 0…1) хранит `template` с состоянием формы этой беседы; `tickets.fieldState` — состояние уже зарегистрированного обращения. Это JSON, не таблица по строке на поле. Когда диспетчер выбирает автора адресатом и отправляет ему форму, приложение сохраняет в `fieldState` снимок опубликованной формы с её `version` и номером события вопроса `assignedQuestion`. Автору возвращается только форма текущего вопроса; другой шаблон или ответ по устаревшей форме не принимаются. Поля открыты у автора: он может отправить заполненную форму без сопроводительного текста или ответить обычным сообщением. [FieldSpec и ChatTemplate](../src/domain/knowledge.ts) разделяют описание поля (например, дата или целое число) и результат: ответы, ошибки, недостающие поля. [Ручная форма](../src/domain/forms.ts) сохраняет черновик в `manual_form_partial` по `(actor,kind,target)` с ревизией; `target` может быть чатом или заявкой, не FK. `manual_form_receipts` по `(actor,request_id)` связывает хеш отправки с `ticket_id → tickets.id`. Аналогично повторы ответа службы и дополнения после доставки распознаются по `(ticketId,actor,event)` в `service_reply_receipts` и `(ticket_id,event_key)` в `delivered_supplement_receipts`, обе с FK на заявку. Это служебные записи для повторов, не публичная квитанция. [Репозиторий форм](../src/infrastructure/sqlite/repositories/forms.ts).
- **Что сделал помощник (002).** `agent_settings` — одна запись настроек. `agent_calls.id` — PK вызова; по `chatId` или `ticketId` могут находиться многие вызовы. Это индексированные необязательные ссылки **без FK**. В строке хранятся вид `chat`/`route`, источник, модель, результат или ошибка, JSON ходов `turns`. `agent_calls.decision` описывает результат вызова, но не заменяет `dispatch_decisions`. [Типы Call и Turn](../src/domain/telemetry.ts) · [Запись телеметрии](../src/infrastructure/sqlite/telemetry.ts).
- **Каталог не в SQLite.** Файлы [сервиса знаний](../knowledge/server.mjs) находятся в `/data/knowledge` (в [Compose](../compose.yaml) — `./knowledge-files`). Например, [карточка шприцев](../knowledge/seeds/syringes.md) описывает поля, а не ответы Анны. Предложение `proposed` не равно опубликованной версии. В БД клиники (002) `knowledge_activity.chat_id → chats.id` хранит N событий, `knowledge_outbox.id` — ключ предложения с необязательным FK `chat_id → chats.id` и сроком повтора. Это **другая очередь**, не поручения службам. [Передача предложения](../src/features/knowledge/proposal-outbox.ts).

**Чьи записи видны.** Пользователи — [учётные записи приложения](../src/features/access/accounts.ts), не пользователи SQLite и не таблица `users`. Пять администраторов видят заявки своих клиник, диспетчер — всех пяти, две служебные роли — заявки назначенного отдела от `queued` до `done`, а не просто предложенные помощником. Владелец видит свой черновик; диспетчер — беседу с сообщением пользователя. [Тип Account](../src/domain/access.ts) · [Условия видимости заявок](../src/infrastructure/sqlite/scope.ts). В `demo_sessions` (002) токен связан с `actor` и сроком действия; в `integration_api_keys` (003) ID ключа связан с `actor_id`, уникальным хешем секрета и признаком отзыва. Идентификаторы сотрудников проверяются приложением, не FK. Прямой SQL ниже — для владельца стенда: фильтры кабинета к нему не применяются.

## Сверка только для чтения

Из корня проекта, в Bash или Zsh, на **уже запущенном** [демо](quickstart.md). Имя `clinic-demo` должно совпадать с именем при запуске. Функция принимает один SELECT со стандартного ввода, открывает существующий файл в режиме чтения и не требует `sqlite3` в образе. `web` читает том клиники, `queue` — том приёмника.

```sh
desk() { docker compose -p clinic-demo -f compose.yaml -f compose.demo.yaml "$@"; }
readsql() {
  desk exec -T "$1" node -e '
    const {DatabaseSync}=require("node:sqlite");
    const db=new DatabaseSync(process.argv[1], {readOnly:true});
    console.table(db.prepare(require("node:fs").readFileSync(0,"utf8")).all()); db.close();
  ' "$2"
}
clinic() { readsql web /data/requests.sqlite; }
receiver() { readsql queue /data/queue.sqlite; }
```

**1. Что происходило с принтером?** В примере известна пара отправителя. Для другого события замените оба значения; сортировка по последовательности журнала не зависит от точности часов.

```sh
clinic <<'SQL'
SELECT printf('E%02d',i.seq) AS number, t.id AS ticket_id,
       h.sequence, h.status AS phase, h.note, h.attempt, h.nextAttemptAt
FROM tickets t JOIN inbox_entries i ON i.ticket_id=t.id
JOIN ticket_history h ON h.ticketId=t.id
WHERE t.clinic='МХЦ' AND t.eventId='E01' ORDER BY h.sequence;
SQL
```

**2. Предложение и решение совпали?** Пустой `selected` — решения ещё нет. Для сравнения с выбором используйте снимок `proposed_then`, а не сегодняшнее предложение.

```sh
clinic <<'SQL'
SELECT t.clinic, t.eventId, t.suggestion AS proposed_now, d.sequence,
       d.suggestion AS proposed_then, d.suggestion_source, d.decided_by,
       d.selected, d.note, t.route AS current_service
FROM tickets t LEFT JOIN dispatch_decisions d ON d.ticket_id=t.id
ORDER BY t.clinic, t.eventId, d.sequence;
SQL
```

**3. Что ещё нужно подтвердить? Что уже приняла служба?** Выполните независимо; сравнивайте по `ticket_id` и содержимому. Между выборками worker может успеть получить ACK. Время повтора и аренды в `tickets` — миллисекунды Unix, `0` означает отсутствие назначенного срока.

```sh
clinic <<'SQL'
SELECT o.ticket_id, o.clinic, o.text, o.route, t.phase, t.attempts,
       t.lastError, t.dueAt, t.leaseUntil
FROM delivery_outbox o JOIN tickets t ON t.id=o.ticket_id
WHERE o.acknowledged=0 ORDER BY o.ticket_id;
SQL
receiver <<'SQL'
SELECT ticket_id, clinic, text, route, created_at FROM queue_tasks ORDER BY ticket_id;
SQL
```

**4. Сколько зарегистрированных заявок без подтверждения в каждой клинике?** Выполните оригинальный [report.sql](../report.sql), а не подсчёт строк предыдущей выборки:

```sh
clinic < report.sql
```

```sql
SELECT c.name AS clinic, COUNT(t.id) AS pending
FROM clinics AS c
LEFT JOIN tickets AS t ON t.clinic = c.name
  AND NOT EXISTS (
    SELECT 1 FROM delivery_outbox AS d
    WHERE d.ticket_id = t.id AND d.acknowledged = 1
  )
GROUP BY c.name, c.sortOrder
ORDER BY c.sortOrder;
```

Запрос начинает с `clinics`, сохраняет строки без заявок через `LEFT JOIN` и считает только заявки, для которых **не существует** строки outbox с `acknowledged=1`. Не нужны ни время последней попытки, ни дата ACK, ни предположение, что каждая заявка уже назначена. На чистой базе — пять нулей. Для [четырёх подач](../fixtures/events.json) (E01 принтер, E02 кран, E03 неясная проблема, точный повтор E01), после назначения первых двух и вопроса по третьей ожидайте:

| `clinic` | `pending`: приёмник отвечает 503 | `pending`: обе доставки подтверждены |
| --- | ---: | ---: |
| МХЦ | 2 | 1 |
| Детская | 1 | 0 |
| Реабилитация | 0 | 0 |
| Стоматология | 0 | 0 |
| Диагностика | 0 | 0 |

После восстановления у служб **две задачи**, неподтверждённый outbox пуст, а E03 в фазе `author_wait` закономерно остаётся в отчёте: решение «Уточнение» не создаёт поручения. Не нужно повторять отправку этой заявки. [Сквозная проверка условий](../tests/assignment.test.ts) · [Сохранённый вывод](../evidence/refactor/stand.txt).

**5. Стал ли разговор заявкой и какую форму выбрали?** На стенде с каталогом откройте новый диалог, отправьте реплику и выполните запрос до и после подтверждения. Он не выводит содержание переписки. Идентификатор формы — ссылка по значению на материал, а не внешний ключ в файловое хранилище.

```sh
clinic <<'SQL'
SELECT printf('E%02d',i.seq) AS number, c.owner, c.clinic,
       (SELECT COUNT(*) FROM chat_messages m WHERE m.chat_id=c.id) AS messages,
       c.draft IS NOT NULL AS has_draft, i.ticket_id IS NOT NULL AS registered,
       json_extract(k.template,'$.title') AS form_title, t.status AS ticket_status
FROM chats c JOIN inbox_entries i ON i.chat_id=c.id
LEFT JOIN chat_knowledge k ON k.chat_id=c.id LEFT JOIN tickets t ON t.id=i.ticket_id
ORDER BY i.seq DESC LIMIT 10;
SQL
```

Только у чата без заявки `registered=0` и `ticket_status=NULL`. После подтверждения номер тот же, `registered=1`; `form_title` может оставаться пустым у обращения без формы. В базовом Compose можно увидеть чаты, но не упражнения с опубликованными шаблонами. Для другого стенда переопределите функцию `desk` под **свой** проект, для Node-стека выполняйте SELECT через SQLite с его временной БД `tickets.sqlite`, а не `requests.sqlite` контейнера.

Как объединить вызовы чата и разбора под одним номером, не удваивая время при повторном ходе модели, — [два запроса к `agent_calls`](evaluation.md#скопировать-измерение-без-выгрузки-переписки). Что в таблицах действительно определено как FK, можно сверить без рабочего стенда: из корня с установленными зависимостями выполните `npm run db:schema -- ledger` и `npm run db:schema -- receiver`.
