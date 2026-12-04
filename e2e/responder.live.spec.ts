import { expect, test } from '@playwright/test'
import { openTicket, seedRegistered } from './registered-fixture'

test('Автодиспетчер в зарегистрированной заявке сам задаёт вопрос автору, затем доставляет полную заявку в Эксплуатацию', async ({
  page,
}, info) => {
  test.setTimeout(280_000)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/')
  await page.getByRole('button', { name: /Анна.*МХЦ/ }).click()
  const { number } = await seedRegistered(page, { text: 'Нужны шприцы' })
  await openTicket(page, number)
  const log = page.getByRole('log', { name: 'Переписка по заявке' })
  await expect(log).toContainText('Нужны шприцы')
  const form = page.getByRole('form', { name: 'Сообщение автора' })
  await expect(page.locator('.tk-thread [data-phase="author_wait"]')).toBeVisible({ timeout: 110_000 })
  await expect(form).toBeVisible()
  const composer = form.getByRole('textbox', { name: 'Описание или дополнение' })
  await expect(form.getByLabel('Кому', { exact: true })).toHaveValue('agent')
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
  await expect(page.locator('.tk-thread [data-phase="service_wait"]')).toBeVisible({ timeout: 110_000 })
  await expect(page.locator('.tk-scope')).toContainText('Эксплуатация')
  await expect(log.locator('[data-history-phase="route_confirmed"]')).toContainText('Эксплуатация')
  await expect(log.locator('[data-history-phase="delivered"]')).toHaveCount(1)
  await expect(form.getByLabel('Кому', { exact: true }).locator('option')).toHaveText(['Эксплуатация'])
  await button('Сменить сотрудника').click()
  await button('Исполнитель').click()
  await page.getByRole('button', { name: /Илья/ }).click()
  await openTicket(page, number)
  await expect(log).toContainText(answer)
  const service = page
    .getByRole('form', { name: `Ответ в диалоге ${number}` })
    .and(page.locator('.tk-thread ~ .reply-card'))
  await expect(service).toBeVisible()
  await expect(service.getByRole('combobox', { name: 'Кому', exact: true })).toHaveCount(0)
  await service.getByRole('combobox', { name: 'Действие' }).selectOption({ label: 'Принять в работу' })
  await expect(service.getByRole('button', { name: 'Принять в работу' })).toBeEnabled()
  await info.attach('Служба эксплуатации получила заполненную заявку автоматически', {
    body: await page.screenshot(),
    contentType: 'image/png',
  })
})
