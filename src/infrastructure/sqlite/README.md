# SQLite-адаптер

[Словарь моделей и ER-схема](../../../docs/architecture.md) · [все миграции по порядку](migrate.ts) · [параметры соединения](open.ts) · [границы транзакций](connection.ts).

| Ищу запрос для…                                    | Файл                                                                                                                                                                          |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| номера, идемпотентного входа, журнала              | [queries/intake.ts](queries/intake.ts), [ledger.ts](ledger.ts)                                                                                                                |
| списка, квитанции, карточки с историей             | [receipts.ts](receipts.ts), [tickets.ts](tickets.ts), [inbox.ts](inbox.ts); общие [колонки](queries/projection.ts), [валидаторы строк](rows.ts) и [условия доступа](scope.ts) |
| контекста модели, назначения, ответа автора        | [queries/dispatch.ts](queries/dispatch.ts), [outbox.ts](outbox.ts)                                                                                                            |
| захвата, продления обработки после аварии, повтора | [lease.ts](lease.ts), [capacity.ts](capacity.ts), [queries/worker.ts](queries/worker.ts)                                                                                      |
| журнала отдельного HTTP-приёмника                  | [receiver.ts](receiver.ts) — другая БД, ни одного JOIN с журналом заявок                                                                                                      |
| чатов, ручных форм, сообщений службы               | [conversations.ts](conversations.ts), [queries/conversation.ts](queries/conversation.ts), [queries/manual.ts](queries/manual.ts), [queries/service.ts](queries/service.ts)    |
| ключей, сессии, диагностики                        | [keys.ts](keys.ts), [sessions.ts](sessions.ts), [telemetry.ts](telemetry.ts)                                                                                                  |
| приёмочного отчёта                                 | [report.sql](../../../report.sql) — один и тот же файл используют CLI, рабочее место и тесты                                                                                  |

`npm run db:schema -- ledger` (журнал) или `-- receiver` (получатель) выводит текущий DDL целиком. Это результат применения миграций в памяти, а не вручную синхронизируемая копия схемы. Новый SQL добавляйте в соответствующий модуль, а не в обработчик HTTP или компонент.
