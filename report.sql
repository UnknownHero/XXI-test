-- Зарегистрированные обращения до подтверждения доставки во внешнюю очередь.
-- Справочник филиалов обеспечивает строку с нулём для клиники без заявок.
SELECT c.name AS clinic, COUNT(t.id) AS pending
FROM clinics AS c
LEFT JOIN tickets AS t
  ON t.clinic = c.name
 AND t.status IN ('registered', 'review', 'requested_info', 'queued')
GROUP BY c.name, c.sortOrder
ORDER BY c.sortOrder;
