import { expect, test } from '@playwright/test'
import { openTicket, seedRegistered } from './registered-fixture'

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
  await page.clock.install()
  const { number } = await seedRegistered(page, {
    text: 'Не работает принтер у стойки. Техническая проверка.',
  })
  await openTicket(page, number)
  const thread = page.locator('.tk-thread')
  const log = thread.getByRole('log', { name: 'Переписка по заявке' })
  const unavailableBadge = page.locator('main header [data-phase="agent_unavailable"]')
  await expect(unavailableBadge).toHaveText('Агент недоступен')
  await expect(
    page.locator('nav button[data-number="' + number + '"] [data-phase="agent_unavailable"]'),
  ).toBeVisible()
  const authorForm = page.locator(`.tk-thread ~ form[data-composer-for="${number}"]`)
  await expect(authorForm.locator('button[type="submit"]:enabled')).toHaveCount(0)
  await expect(thread).toContainText('Разбор продолжится, когда помощник будет доступен.')
  await expect(page.locator('[data-audit-phase="analysis_started"]')).toHaveCount(0)
  await expect(page.locator('[data-audit-phase="agent_unavailable"]')).toHaveCount(0)
  await page.getByRole('navigation').getByRole('button', { name: 'Новая заявка', exact: true }).click()
  await expect(unavailableBadge).toHaveText('Агент недоступен')
  const chat = page.locator('section:has([role="log"]) ~ form[data-composer-for][aria-label="Сообщение автора"]')
  const recipient = chat.getByRole('combobox', { name: 'Кому', exact: true })
  await expect(recipient).toHaveValue('agent')
  await recipient.selectOption('dispatcher')
  const send = chat.getByRole('button', { name: 'Отправить', exact: true })
  await expect(send).toBeVisible()
  await recipient.selectOption('agent')
  await chat.getByRole('textbox').fill('Нужны шприцы')
  await send.click()
  await expect(page.getByRole('log')).toContainText('Нужны шприцы')
  await recipient.selectOption('dispatcher')
  const handoff = chat.getByRole('button', { name: 'Передать сохранённую заявку диспетчеру' })
  await expect(handoff.and(page.locator(':enabled'))).toHaveCount(0)
  await page.clock.fastForward(61_000)
  await expect(handoff).toBeEnabled()
  await expect(unavailableBadge).toHaveText('Агент недоступен')
  await expect(
    page.locator('nav button[data-inbox-kind="chat"] [data-phase="agent_unavailable"]').first(),
  ).toBeVisible()
  await sign('Диспетчер', /Елена/)
  await button('Техническая').click()
  await agent.click()
  await expect(agent).toHaveAttribute('aria-checked', 'true')
  await openTicket(page, number)
  await expect(log.locator('[data-history-phase="route_confirmed"]')).toContainText(
    'Автодиспетчер',
  )
  await expect(log.locator('[data-history-phase="delivered"]')).toBeVisible()
  await expect(page.locator('.tk-scope')).toContainText('ИТ')
})
