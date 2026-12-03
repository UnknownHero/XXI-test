import { expect, test } from '@playwright/test'

test('Автодиспетчер в зарегистрированной заявке сам задаёт вопрос автору, затем доставляет полную заявку в Эксплуатацию', async ({
  page,
}, info) => {
  test.setTimeout(280_000)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/')
  await page.getByRole('button', { name: /Анна.*МХЦ/ }).click()
  await page.getByLabel('Что произошло?').fill('Нужны шприцы')
  await button('Зарегистрировать заявку').click()
  const number = await page.locator('.wb-receipt-code b').innerText()
  await button('Открыть карточку').click()
  const log = page.getByRole('log', { name: 'Переписка по заявке' })
  await expect(log).toContainText('Нужны шприцы')
  const form = page.getByRole('form', { name: 'Сообщение автора' })
  await expect(form).toBeVisible({ timeout: 110_000 })
  const composer = form.getByRole('textbox', { name: 'Описание или дополнение' })
  await expect(page.locator('main [data-phase="author_wait"]').first()).toBeVisible()
  await expect(log).toContainText(/шприц/i)
  await info.attach('Pi задал вопрос прямо автору в зарегистрированной заявке', {
    body: await page.screenshot(),
    contentType: 'image/png',
  })
  const answer =
    'Нужно 120 стерильных одноразовых трёхкомпонентных шприцев 5 мл. Поставка 15 декабря 2026 года в процедурный кабинет 11 МХЦ.'
  await form.getByLabel('Способ ответа', { exact: true }).selectOption('text')
  await composer.fill(answer)
  await form.getByRole('button', { name: 'Отправить', exact: true }).click()
  await expect(log).toContainText(answer)
  await expect(page.locator('main [data-phase="service_wait"]').first()).toBeVisible({ timeout: 110_000 })
  await expect(page.locator('[data-history-phase="route_confirmed"]')).toContainText('Эксплуатация')
  await expect(page.locator('[data-history-phase="delivered"]')).toHaveCount(1)
  await expect(form).toHaveCount(0)
  await button('Сменить сотрудника').click()
  await button('Исполнитель').click()
  await page.getByRole('button', { name: /Илья/ }).click()
  await page.locator('nav button[data-number="' + number + '"]').click()
  await expect(log).toContainText(answer)
  const service = page.getByRole('form', { name: `Ответ в диалоге ${number}` })
  await service.getByRole('combobox', { name: 'Действие' }).selectOption({ label: 'Принять в работу' })
  await expect(service.getByRole('button', { name: 'Принять в работу' })).toBeEnabled()
  await info.attach('Служба эксплуатации получила заполненную заявку автоматически', {
    body: await page.screenshot(),
    contentType: 'image/png',
  })
})
