import { expect, test } from '@playwright/test'

test('Pi использует Markdown шаблон шприцев, сохраняет промпт и предлагает новый материал после смены предмета', async ({
  page,
}, info) => {
  test.setTimeout(300_000)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const input = page.getByRole('textbox', { name: 'Сообщение помощнику' })
  await page.goto('/')
  await page.getByRole('button', { name: /Анна.*МХЦ/ }).click()
  await button('Начать диалог').click()
  await input.fill('Нужны шприцы')
  await button('Отправить').click()
  await expect(page.getByRole('log').getByText(/gpt-6-luna/i)).toHaveCount(1, { timeout: 110_000 })
  await expect(page.getByRole('button', { name: /^Заполнить форму/ })).toHaveCount(1)
  await expect(page.getByRole('heading', { name: /Форма.*Заказ шприцев/ })).toBeHidden()
  await button('Заполнить форму вручную').click()
  await expect(page.getByRole('textbox', { name: 'Сообщение помощнику' })).toBeHidden()
  await expect(page.getByRole('heading', { name: /Форма.*Заказ шприцев/ })).toBeVisible({
    timeout: 110_000,
  })
  for (const label of ['К какой дате нужны', 'Количество', 'Вид шприцев'])
    await expect(page.getByLabel(label, { exact: true })).toBeVisible()
  await page.getByText('Техническая диагностика', { exact: true }).click()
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
  await button('Вернуться к переписке').click()
  await input.fill(
    'Поправка, шприцы не нужны. Нужен вывоз использованной картонной упаковки из подсобки каждую неделю. Пожалуйста, оформим эту заявку.',
  )
  await button('Отправить').click()
  await expect(page.getByRole('log').getByText(/gpt-6-luna/i)).toHaveCount(2, { timeout: 110_000 })
  await expect(page.getByRole('heading', { name: /Форма.*Заказ шприцев/ })).toHaveCount(0)
  await button('Заполнить форму вручную').click()
  const newForm = page.locator('.kx-chat-form h3')
  await expect(newForm).toBeVisible()
  const proposalTitle = (await newForm.innerText()).replace(/^Форма\s*·\s*/u, '').trim()
  expect(proposalTitle).not.toBe('Заказ шприцев')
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
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await page.goto('/')
  await page.getByRole('button', { name: /Анна.*МХЦ/ }).click()
  await page.getByLabel('Что произошло?').fill('Нужны шприцы')
  await button('Зарегистрировать заявку').click()
  await button('Открыть карточку').click()
  const reply = page.getByRole('textbox', { name: 'Ответ по заявке', exact: true })
  await expect(reply).toBeVisible({ timeout: 65_000 })
  await reply.fill('3 шприца стандартных, дата поставки 31.02.2027')
  await button('Отправить ответ').click()
  const log = page.getByRole('log', { name: 'Переписка по заявке' })
  await expect(log.locator('[data-history-phase="question_sent"]')).toHaveCount(2, {
    timeout: 70_000,
  })
  await expect(log.locator('[data-history-phase="question_sent"]').last()).toContainText(
    /дат|числ|феврал/i,
  )
  await button('Заполнить форму вручную').click()
  const form = page.getByRole('form', { name: 'Ручная форма заявки' })
  await expect(form.getByLabel('Количество', { exact: true })).toHaveValue('3')
  await expect(form.getByLabel('Вид шприцев', { exact: true })).toHaveValue(/стандарт/i)
  await expect(form.locator('input[type=date]')).toHaveValue('')
  await info.attach('Корректные значения сохранены, требуется исправить дату', {
    body: await page.screenshot(),
    contentType: 'image/png',
  })
  await button('Вернуться к переписке').click()
  await reply.fill('Исправляю дату поставки: 15 марта 2027 года.')
  await button('Отправить ответ').click()
  await expect(page.locator('main [data-phase="service_wait"]').first()).toBeVisible({
    timeout: 70_000,
  })
})
