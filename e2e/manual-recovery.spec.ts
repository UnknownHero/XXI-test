import { test, expect } from '@playwright/test'

test('Восстановление Pi не стирает черновик автора и не выбирает адресата нового шага', async ({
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
    await page.goto('/')
    await page.getByRole('button', { name: /Анна.*МХЦ/ }).click()
    await page.getByLabel('Что произошло?').fill('Нужны шприцы')
    await page.getByRole('button', { name: 'Зарегистрировать заявку' }).click()
    await page.getByRole('button', { name: 'Открыть карточку' }).click()
    const form = page.getByRole('form', { name: 'Сообщение автора' })
    const recipient = form.getByRole('combobox', { name: 'Кому', exact: true })
    await expect(recipient).toHaveValue('dispatcher')
    const note = form.getByRole('textbox', { name: 'Описание или дополнение' })
    await note.fill('Для кабинета 42')
    await form.getByLabel('Шаблон формы').selectOption('syringes')
    const input = form.getByRole('spinbutton', { name: 'Количество', exact: true })
    await input.fill('97')
    await paused(false)
    await expect(control.getByRole('switch', { name: 'Агент Pi' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    // Reloading the ticket resource also happens on its normal polling interval.
    await expect(page.getByRole('main').getByText(/Кто отвечает · Автор заявки/)).toBeVisible()
    // The question is a new write. Preserve the unsent draft and ask where to send it.
    await expect(recipient).toHaveValue('')
    await expect(form.locator('[type=submit]')).toBeDisabled()
    await expect(form.getByLabel('Шаблон формы')).toHaveValue('syringes')
    await expect(input).toHaveValue('97')
    await expect(note).toHaveValue('Для кабинета 42')
    await recipient.selectOption('dispatcher')
    await form.getByLabel('К какой дате нужны').fill('2030-10-25')
    await form.getByLabel('Вид шприцев').fill('5 мл')
    await paused(true)
    await expect(recipient).toHaveValue('dispatcher')
    await paused(false)
    await form.getByRole('button', { name: 'Передать диспетчеру' }).click()
    const log = page.getByRole('log', { name: 'Переписка по заявке' })
    await expect(log.locator('[data-history-phase=manual_review]')).toHaveCount(1)
    await expect(log.locator('[data-history-phase=author_replied]')).toContainText(
      'Для кабинета 42',
    )
    await expect(log.locator('[data-history-phase=author_replied]')).toContainText(
      'Количество — 97',
    )
  } finally {
    await paused(false)
    await owner.close()
    await dispatcher.close()
  }
})
