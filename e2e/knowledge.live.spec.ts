import { expect, test } from '@playwright/test'
import { openTicket, seedRegistered } from './registered-fixture'

test('Pi использует Markdown шаблон шприцев, сохраняет промпт и предлагает новый материал после смены предмета', async ({
  page,
}, info) => {
  test.setTimeout(300_000)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const form = page.getByRole('form', { name: 'Сообщение автора' })
  const mode = form.getByRole('combobox', { name: 'Способ ответа' })
  const input = form.getByRole('textbox', { name: 'Описание или дополнение' })
  const send = form.getByRole('button', { name: 'Отправить', exact: true })
  await page.goto('/')
  await page.getByRole('button', { name: /Анна.*МХЦ/ }).click()
  await page.getByRole('navigation').getByRole('button', { name: 'Новая заявка', exact: true }).click()
  await expect(form.getByLabel('Кому', { exact: true })).toHaveValue('agent')
  await expect(form.getByLabel('Шаблон формы')).toHaveCount(0)
  await expect(mode).toHaveCount(0)
  await input.fill('Нужны шприцы')
  await send.click()
  await expect(page.getByRole('log').getByText(/gpt-6-luna/i)).toHaveCount(1, { timeout: 110_000 })
  await mode.selectOption('form')
  await expect(input).toHaveCount(0)
  for (const label of ['К какой дате нужны', 'Количество', 'Вид шприцев'])
    await expect(form.getByLabel(label, { exact: true })).toBeVisible()
  await page.getByText('Техническая диагностика', { exact: true }).click()
  await expect(page.locator('.tc-diag-body')).toContainText('Выбран проверенный шаблон «Заказ шприцев»')
  const accepted = page.locator('.tc-turn').filter({ has: page.getByText(/^Ответ принят/) })
  const prompt = accepted.locator('.tc-prompt').first()
  await prompt.locator('summary').click()
  await expect(prompt).toContainText('Нужны шприцы')
  await expect(prompt).toContainText('syringes')
  await expect(prompt).toContainText('Инструкция приложения')
  await expect(prompt).toContainText('Ответ модели')
  await info.attach('Форма и действительный промпт Pi', {
    body: await page.screenshot(),
    contentType: 'image/png',
  })
  await mode.selectOption('text')
  await expect(form.getByLabel('Количество', { exact: true })).toHaveCount(0)
  await input.fill(
    'Поправка, шприцы не нужны. Нужен вывоз использованной картонной упаковки из подсобки каждую неделю. Пожалуйста, оформим эту заявку.',
  )
  await send.click()
  await expect(page.getByRole('log').getByText(/gpt-6-luna/i)).toHaveCount(2, { timeout: 110_000 })
  const queued = page.locator('.tc-diag-body').getByText(/^Предложение «.+» поставлено в очередь отправки в базу знаний\.$/)
  await expect(queued).toBeVisible()
  const proposalTitle = (await queued.innerText()).match(/«(.+)»/)![1]
  expect(proposalTitle).not.toBe('Заказ шприцев')
  await expect(form.getByLabel('Шаблон формы')).toHaveCount(0)
  await mode.selectOption('form')
  await expect(form).toContainText(proposalTitle)
  await expect(form.getByLabel('Вид шприцев', { exact: true })).toHaveCount(0)
  await button('Сменить сотрудника').click()
  await button('Диспетчер').click()
  await page.getByRole('button', { name: /Елена/ }).click()
  await button('База знаний').click()
  const proposal = page
    .getByRole('article')
    .filter({ has: page.getByRole('heading', { name: proposalTitle, exact: true }) })
  await expect(proposal).toBeVisible({ timeout: 25_000 })
  await expect(proposal).toContainText('Предложение помощника')
  await expect(proposal).toContainText('На проверке')
  await proposal.getByRole('button', { name: 'Проверить и опубликовать' }).click()
  await expect(proposal).toContainText('Опубликован')
  await info.attach('Диспетчер опубликовал предложение Pi', {
    body: await page.screenshot(),
    contentType: 'image/png',
  })
})

test('Свободное описание сохраняет известные поля и просит исправить несуществующую дату', async ({
  page,
}, info) => {
  test.setTimeout(240_000)
  await page.goto('/')
  await page.getByRole('button', { name: /Анна.*МХЦ/ }).click()
  const { number } = await seedRegistered(page, { text: 'Нужны шприцы' })
  await openTicket(page, number)
  const form = page.getByRole('form', { name: 'Сообщение автора' })
  const mode = form.getByRole('combobox', { name: 'Способ ответа' })
  const reply = form.getByRole('textbox', { name: 'Описание или дополнение' })
  const send = form.getByRole('button', { name: 'Отправить', exact: true })
  await expect(mode).toBeVisible({ timeout: 65_000 })
  await mode.selectOption('text')
  await reply.fill('3 шприца стандартных, дата поставки 31.02.2027')
  await send.click()
  const log = page.getByRole('log', { name: 'Переписка по заявке' })
  await expect(log.locator('[data-history-phase="question_sent"]')).toHaveCount(2, {
    timeout: 70_000,
  })
  await expect(log.locator('[data-history-phase="question_sent"]').last()).toContainText(
    /дат|числ|феврал/i,
  )
  await mode.selectOption('form')
  await expect(reply).toHaveCount(0)
  await expect(form.getByLabel('Количество', { exact: true })).toHaveValue('3')
  await expect(form.getByLabel('Вид шприцев', { exact: true })).toHaveValue(/стандарт/i)
  await expect(form.locator('input[type=date]')).toHaveValue('')
  await info.attach('Корректные значения сохранены, требуется исправить дату', {
    body: await page.screenshot(),
    contentType: 'image/png',
  })
  await mode.selectOption('text')
  await reply.fill('Исправляю дату поставки: 15 марта 2027 года.')
  await send.click()
  await expect(page.locator('.tk-thread [data-phase="service_wait"]')).toBeVisible({
    timeout: 70_000,
  })
})
