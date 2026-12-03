import { expect, test } from '@playwright/test'

test('Диспетчер приостанавливает разбор, меняет расчёт и возобновляет автоматическую доставку', async ({
  page,
}) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const sign = async (role: string, name: RegExp) => {
    await button('Сменить сотрудника').click()
    await button(role).click()
    await page.getByRole('button', { name }).click()
  }
  await page.goto('/')
  await button('Диспетчер').click()
  await page.getByRole('button', { name: /Елена/ }).click()
  await button('Техническая').click()
  const agent = page.getByRole('switch', { name: 'Агент Pi' })
  const auto = page.getByRole('switch', { name: 'Автоматический диспетчер' })
  if ((await auto.getAttribute('aria-checked')) === 'false') await auto.click()
  if ((await agent.getAttribute('aria-checked')) === 'true') await agent.click()
  await expect(agent).toHaveAttribute('aria-checked', 'false')
  await page.getByLabel('Минут сотрудника на заявку').fill('12')
  await page.getByLabel('Стоимость часа сотрудника, ₽').fill('720')
  await button('Сохранить параметры').click()
  await expect(page.locator('main')).toContainText('144 ₽')
  await sign('Администратор', /Анна/)
  await page
    .getByPlaceholder(/Опишите|Например/)
    .last()
    .fill('Не работает принтер у стойки. Техническая проверка.')
  await button('Зарегистрировать заявку').click()
  const unavailableBadge = page.locator('main [data-phase="agent_unavailable"]')
  await expect(unavailableBadge).toHaveText('Агент недоступен')
  const number = await page.locator('.wb-receipt-code b').innerText()
  await button('Открыть карточку').click()
  await expect(unavailableBadge).toHaveText('Агент недоступен')
  await expect(
    page.locator('nav button[data-number="' + number + '"] [data-phase="agent_unavailable"]'),
  ).toBeVisible()
  await expect(button('Передать диспетчеру')).toBeVisible()
  await expect(
    page.getByText(/Можно передать диспетчеру или дождаться автоматического повтора/),
  ).toBeVisible()
  await expect(page.locator('[data-history-phase="analysis_started"]')).toHaveCount(0)
  await expect(page.locator('[data-history-phase="agent_unavailable"]')).toHaveCount(0)
  await button('Новая заявка').click()
  await button('Начать диалог').click()
  await expect(unavailableBadge).toHaveText('Агент недоступен')
  await expect(page.getByRole('button', { name: 'Отправить диспетчеру' })).toBeVisible()
  await page.getByRole('button', { name: 'Вернуться к переписке' }).click()
  await page.getByLabel('Сообщение помощнику').fill('Нужны шприцы')
  await button('Отправить').click()
  await expect(button('Передать диспетчеру')).toBeVisible()
  await expect(unavailableBadge).toHaveText('Агент недоступен')
  await expect(
    page.locator('nav button[data-inbox-kind="chat"] [data-phase="agent_unavailable"]').first(),
  ).toBeVisible()
  await sign('Диспетчер', /Елена/)
  await button('Техническая').click()
  await agent.click()
  await expect(agent).toHaveAttribute('aria-checked', 'true')
  await page.locator('button[data-number="' + number + '"]').click()
  await expect(page.locator('[data-history-phase="route_confirmed"]')).toContainText(
    'Автодиспетчер',
  )
  await expect(page.locator('[data-history-phase="delivered"]')).toBeVisible()
})
