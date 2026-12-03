# Модели приложения

- **Что принял сервер?** [request-contract.ts](request-contract.ts) — схемы `eventId,clinic,text`, решения диспетчера и ответа автора. Тип входного события выводится из той же схемы.
- **Что читает сотрудник?** [ticket-card.ts](ticket-card.ts) — `Ticket`, `RequestReceipt`, `HistoryItem`; [ticket.ts](ticket.ts) — статусы, этапы, службы и маршруты. `Уточнение` допустимо в рекомендации, но не как служба доставки. [inbox.ts](inbox.ts) описывает строку реестра, а не новую сущность заявки.
- **Кто принимает решение?** [access.ts](access.ts) и [clinics.ts](clinics.ts) описывают область сотрудника; [dispatch.ts](dispatch.ts) различает предложение, окончательное решение и следующий шаг. Эти правила можно вызвать без базы.
- **Что уходит в очередь?** [delivery.ts](delivery.ts) — wire-контракт задачи, ACK и состояния приёмника; [retry.ts](retry.ts) — политика ошибок; [work.ts](work.ts) — арендованная работа, не идентификатор внешнего события.
- **Дополнительные рабочие сценарии:** [conversation.ts](conversation.ts), [forms.ts](forms.ts), [knowledge.ts](knowledge.ts), [template-schema.ts](template-schema.ts), [telemetry.ts](telemetry.ts).

- **Как модели сохраняются?** [repositories.ts](repositories.ts) — порты регистрации и маршрутизации. `RegistrationRef` связывает публичный номер с внутренним ID. `DispatchRepository.recordDecision` принимает `DispatchDecision`, а не SQL-поля. [Карта реализаций](../infrastructure/sqlite/README.md).

Структура таблиц и связи — в [описании хранения](../../docs/architecture.md). В этом каталоге нет запросов к БД и HTTP-клиентов.
