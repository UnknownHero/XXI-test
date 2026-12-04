import { test, expect } from '@playwright/test'

import { openTicket, seedRegistered } from './registered-fixture'

test('Восстановление Pi сохраняет черновик автора и не переадресует набранное сообщение при смене шага', async ({
  browser,
  baseURL,
}) => {
  const owner = await browser.newContext({ baseURL })
  const dispatcher = await browser.newContext({ baseURL })
  const page = await owner.newPage()
  const control = await dispatcher.newPage()
  await control.goto('/')
  await control.getByRole('button', { name: 'Диспетчер', exact: true }).click()
  await control.getByRole('button', { name: /Елена/ }).click()
  await control.getByRole('button', { name: 'Техническая', exact: true }).click()
  const agent = control.getByRole('switch', { name: 'Агент Pi' })
  const paused = async (on: boolean) => {
    if ((await agent.getAttribute('aria-checked')) === String(on)) await agent.click()
    await expect(agent).toHaveAttribute('aria-checked', String(!on))
  }
  try {
    await paused(true)
    await page.clock.install({ time: new Date('2037-01-03T12:00:00Z') })
    await page.goto('/')
    await page.getByRole('button', { name: /Анна.*МХЦ/ }).click()
    const { number } = await seedRegistered(page, { text: 'Нужны шприцы' })
    await openTicket(page, number)
    const thread = page.locator('.tk-thread')
    const phase = page.locator('main header [data-phase]')
    await expect(phase).toHaveAttribute('data-phase', 'agent_unavailable')
    const form = page.locator(`.tk-thread ~ form[data-composer-for="${number}"]`)
    const send = form.getByRole('button', { name: 'Отправить', exact: true })
    // Even a device years ahead cannot skip the minute. Reloading uses the server clock again.
    const handoff = form.getByRole('button', { name: 'Передать сохранённую заявку диспетчеру' })
    await expect(handoff).toHaveCount(0)
    await page.reload()
    await openTicket(page, number)
    await expect(form).toBeVisible()
    await expect(handoff).toHaveCount(0)
    await page.clock.fastForward(60_000)
    await expect(handoff).toBeEnabled()
    const recipient = form.getByRole('combobox', { name: 'Кому', exact: true })
    await expect(recipient).toHaveValue('dispatcher')
    const note = form.getByRole('textbox', { name: 'Описание или дополнение' })
    await note.fill('Для кабинета 42')
    const mode = form.getByRole('combobox', { name: 'Способ ответа', exact: true })
    const input = form.getByRole('spinbutton', { name: 'Количество', exact: true })
    await expect(form.getByLabel('Шаблон формы')).toHaveCount(0)
    await expect(mode).toHaveCount(0)
    await expect(input).toHaveCount(0)
    await paused(false)
    await expect(control.getByRole('switch', { name: 'Агент Pi' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    // Reloading the ticket resource also happens on its normal polling interval.
    await expect(phase).toHaveAttribute('data-phase', 'author_wait')
    await expect(page.getByRole('main').getByText('Ждём ответа автора.', { exact: true })).toBeVisible()
    // A draft already addressed to the dispatcher must not silently go to the agent.
    await expect(recipient).toHaveValue('')
    await expect(send).toBeDisabled()
    await expect(form.getByLabel('Шаблон формы')).toHaveCount(0)
    await mode.selectOption({ label: 'Текстом' })
    await expect(note).toHaveValue('Для кабинета 42')
    await expect(input).toHaveCount(0)
    await recipient.selectOption('dispatcher')
    await mode.selectOption({ label: 'По форме' })
    await expect(note).toHaveCount(0)
    await input.fill('97')
    await form.getByLabel('К какой дате нужны').fill('2030-10-25')
    await form.getByLabel('Вид шприцев').fill('5 мл')
    await paused(true)
    await expect(recipient).toHaveValue('dispatcher')
    await paused(false)
    await expect(input).toHaveValue('97')
    await send.click()
    const log = thread.getByRole('log', { name: 'Переписка по заявке' })
    await expect(log.locator('[data-history-phase=manual_review]')).toHaveCount(1)
    await expect(log).not.toContainText('Для кабинета 42')
    await expect(log.locator('[data-history-phase=author_replied]')).toContainText(
      'Количество — 97',
    )
  } finally {
    await paused(false)
    await owner.close()
    await dispatcher.close()
  }
})
