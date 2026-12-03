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
  const authorForm = page.getByRole('form', { name: 'Сообщение автора' })
  await expect(authorForm.getByRole('button', { name: 'Передать диспетчеру', exact: true })).toBeVisible()
  await expect(
    page.getByText(/Можно передать диспетчеру или дождаться автоматического повтора/),
  ).toBeVisible()
  await expect(page.locator('[data-history-phase="analysis_started"]')).toHaveCount(0)
  await expect(page.locator('[data-history-phase="agent_unavailable"]')).toHaveCount(0)
  await button('Новая заявка').click()
  await button('Начать диалог').click()
  await expect(unavailableBadge).toHaveText('Агент недоступен')
  const chat = page.locator('.wb-thread ~ form.reply-card[data-composer-for][aria-label="Сообщение автора"]')
  const recipient = chat.getByRole('combobox', { name: 'Кому', exact: true })
  await recipient.selectOption('dispatcher')
  const handover = chat.getByRole('button', { name: 'Передать диспетчеру', exact: true })
  await expect(handover).toBeVisible()
  await recipient.selectOption('agent')
  await chat.getByRole('textbox').fill('Нужны шприцы')
  await chat.getByRole('button', { name: 'Отправить помощнику', exact: true }).click()
  await expect(page.getByRole('log')).toContainText('Нужны шприцы')
  await recipient.selectOption('dispatcher')
  await expect(handover).toBeEnabled()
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
