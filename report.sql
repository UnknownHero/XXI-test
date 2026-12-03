-- Все зарегистрированные заявки без локально зафиксированного подтверждения получателя.
-- У запроса на уточнение ещё нет поручения; клиника без обращений остаётся в отчёте с нулём.
SELECT c.name AS clinic, COUNT(t.id) AS pending
FROM clinics AS c
LEFT JOIN tickets AS t ON t.clinic = c.name
  AND NOT EXISTS (
    SELECT 1 FROM delivery_outbox AS d
    WHERE d.ticket_id = t.id AND d.acknowledged = 1
  )
GROUP BY c.name, c.sortOrder
ORDER BY c.sortOrder;
