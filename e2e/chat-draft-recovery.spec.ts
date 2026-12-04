import { expect, test } from '@playwright/test'

for (const edited of [true, false]) {
  test(`Dispatcher takeover ${edited ? 'preserves unsent text and form edits' : 'opens the ticket after acknowledgement'}`, async ({
    page,
    browser,
  }) => {
    await page.goto('/')
    await page.getByRole('button', { name: /Анна.*МХЦ/ }).click()
    await page.getByRole('button', { name: 'Новая заявка', exact: true }).click()
    const composer = page.getByRole('form', { name: 'Сообщение автора' })
    const text = composer.getByLabel('Описание или дополнение')
    const sent = 'Нужны шприцы'
    await text.fill(sent)
    await composer.getByRole('button', { name: 'Отправить' }).click()
    await expect(text).toHaveValue('')
    const number = await composer.getAttribute('data-composer-for')
    const note = 'Неотправленное уточнение о поставке'
    const field = 'Отдельная упаковка'
    if (edited) {
      await text.fill(note)
      await composer.getByLabel('Способ ответа').selectOption('form')
      await composer.getByLabel('Вид шприцев').fill(field)
    }

    const dispatcher = await browser.newPage()
    try {
      await dispatcher.goto('/')
      await dispatcher.getByRole('button', { name: 'Диспетчер', exact: true }).click()
      await dispatcher.getByRole('button', { name: /Елена/ }).click()
      await dispatcher.getByRole('navigation').locator(`button[data-number="${number}"]`).click()
      await dispatcher.getByRole('button', { name: 'Взять в работу', exact: true }).click()
      if (edited) {
        const recovery = page.getByRole('region', { name: 'Неотправленный черновик' })
        await expect(recovery.getByRole('textbox')).toHaveValue(note)
        await expect(recovery.getByRole('textbox')).not.toBeEditable()
        await expect(recovery).toContainText(field)
        await expect(composer).toHaveCount(0)
        await recovery.getByRole('button', { name: 'Открыть зарегистрированную заявку' }).click()
      }
      const log = page.locator('main .tk-thread').getByRole('log')
      await expect(log.getByText(sent, { exact: true })).toHaveCount(1)
      await expect(log).not.toContainText(note)
      await expect(log).not.toContainText(field)
    } finally {
      await dispatcher.close()
    }
  })
}
