import { test, expect } from '@playwright/test'

test('После восстановления Pi пустая аварийная форма уступает место ответу автора, заполненная форма сохраняется', async ({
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
    const form = page.getByRole('form', { name: 'Ручная форма заявки' })
    await expect(form).toBeVisible()
    await paused(false)
    await expect(page.getByRole('textbox', { name: 'Ответ по заявке', exact: true })).toBeVisible({
      timeout: 25_000,
    })
    await expect(form).toBeHidden()
    await paused(true)
    await expect(form).toBeVisible()
    const input = form.getByRole('spinbutton', { name: 'Количество', exact: true })
    await input.fill('97')
    await paused(false)
    await expect(control.getByRole('switch', { name: 'Агент Pi' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    // Reloading the ticket resource also happens on its normal polling interval.
    await expect(page.getByRole('main').getByText(/Кто отвечает · Автор заявки/)).toBeVisible()
    await expect(input).toHaveValue('97')
  } finally {
    await paused(false)
    await owner.close()
    await dispatcher.close()
  }
})
