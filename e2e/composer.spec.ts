import { expect, test } from '@playwright/test'

test('Автор выбирает отдел только после назначения: ввод сохранён, повторного поручения нет', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Анна.*МХЦ/ }).click()
  await page.getByRole('button', { name: 'Новая заявка', exact: true }).click()
  const main = page.getByRole('main')
  const number = (await main.getByRole('heading', { level: 1 }).locator('.wb-id-tag').innerText()).trim()
  const thread = main
    .locator('.wb-thread, .tk-thread')
    .filter({ has: page.getByText(number, { exact: true }) })
  const form = main.locator(`:is(.wb-thread, .tk-thread) ~ form.reply-card[data-composer-for="${number}"]`)
  const to = form.getByRole('combobox', { name: 'Кому', exact: true })
  const send = form.locator('[type=submit]')
  await expect(form).toHaveCount(1)
  await expect(send).toHaveCount(1)
  await expect(to).toHaveValue('agent')
  const writes: string[] = []
  page.on('request', (r) => {
    const op = r.postData()?.match(/manualFormSubmit|confirmChat|\bsay\b/)
    if (r.method() === 'POST' && op) writes.push(op[0])
  })
  const description = form.getByLabel('Описание или дополнение')
  const mode = form.getByRole('combobox', { name: 'Способ ответа', exact: true })
  const quantity = form.getByLabel('Количество', { exact: true })
  await expect(mode).toHaveCount(0)
  await expect(form.getByLabel('Шаблон формы')).toHaveCount(0)
  await expect(quantity).toHaveCount(0)
  await expect(send).toHaveAccessibleName('Отправить')
  await description.fill('Нужны шприцы')
  await send.click()
  await mode.selectOption({ label: 'Текстом' })
  await expect(mode).toHaveValue('text')
  await expect(form.getByLabel('Шаблон формы')).toHaveCount(0)
  await expect(quantity).toHaveCount(0)
  const note = 'Нужна поставка на склад клиники'
  await description.fill(note)
  await mode.selectOption({ label: 'По форме' })
  await expect(mode).toHaveValue('form')
  await expect(description).toHaveCount(0)
  await form.getByLabel('К какой дате нужны').fill('2030-10-25')
  await form.getByLabel('Вид шприцев').fill('5 мл')
  await quantity.fill('14')
  await expect(to.locator('option')).toHaveText(['ИИ-помощник', 'Диспетчер'])
  for (const recipient of ['dispatcher', 'agent', 'dispatcher']) {
    await to.selectOption(recipient)
    await expect(send).toHaveCount(1)
    await expect(send).toHaveAccessibleName('Отправить')
    await expect(quantity).toHaveValue('14')
    await mode.selectOption('text')
    await expect(description).toHaveValue(note)
    await expect(quantity).toHaveCount(0)
    await mode.selectOption('form')
    await expect(description).toHaveCount(0)
  }
  expect(writes).toEqual(['say'])
  // Two submissions in the same event turn must not race past the disabled state.
  await send.evaluate((button: HTMLButtonElement) => {
    button.form!.requestSubmit()
    button.form!.requestSubmit()
  })
  const log = thread.getByRole('log')
  await expect(log).toContainText('Количество — 14')
  await expect(log).not.toContainText(note)
  await expect(main.locator('.wb-id-tag')).toHaveText(number)
  await expect(main.locator('.tk-scope')).toHaveCount(0)
  await expect(log.locator('[data-history-phase=registered]')).toHaveCount(1)
  expect(writes).toEqual(['say', 'manualFormSubmit'])

  await page.getByRole('button', { name: 'Сменить сотрудника' }).click()
  await page.getByRole('button', { name: 'Диспетчер', exact: true }).click()
  await page.getByRole('button', { name: /Елена/ }).click()
  await page.getByRole('navigation').locator(`button[data-number="${number}"]`).click()
  await expect(form).toHaveCount(1)
  await expect(to).toHaveValue('agent')
  await expect(send).toHaveCount(1)
  await expect(send).toHaveAccessibleName('Отправить')
  await to.selectOption('message')
  const text = 'Склад пополняет Эксплуатация'
  await form.getByRole('textbox').fill(text)
  for (const recipient of ['agent', 'Уточнение', 'Эксплуатация']) {
    await to.selectOption(recipient)
    await expect(form.getByRole('textbox')).toHaveValue(text)
    await expect(send).toHaveAccessibleName('Отправить')
  }
  await expect(main.locator('.tk-scope')).toHaveCount(0)
  await send.click()
  await expect(main.locator('.tk-scope')).toHaveText('Назначен отдел: Эксплуатация')
  await expect(log.locator('[data-history-phase=delivered]')).toBeVisible()

  await page.getByRole('button', { name: 'Сменить сотрудника' }).click()
  await page.getByRole('button', { name: 'Администратор', exact: true }).click()
  await page.getByRole('button', { name: /Анна.*МХЦ/ }).click()
  await page.getByRole('navigation').locator(`button[data-number="${number}"]`).click()
  await expect(to.locator('option')).toHaveText(['Эксплуатация'])
  await expect(to).toHaveValue('Эксплуатация')
  const message = 'Поставка нужна в кабинет 14'
  await description.fill(message)
  await send.click()
  const posted = log.locator('[data-history-phase=author_message]')
  await expect(posted).toHaveCount(1)
  await expect(posted).toContainText(message)
  await expect(posted).toContainText(/Автор[^→]*Анна[^→]*→\s*Эксплуатация/u)
  await expect(log.locator('[data-history-phase=route_confirmed]')).toHaveCount(1)
})

test('Передача человеку не дожидается ответа помощника и не дублирует задержанное сообщение', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Анна.*МХЦ/ }).click()
  await page.getByRole('button', { name: 'Новая заявка', exact: true }).click()
  const form = page.locator('main .wb-thread ~ .reply-card[data-composer-for]')
  const number = (await page.getByRole('heading', { level: 1 }).locator('.wb-id-tag').innerText()).trim()
  const note = 'Нужна помощь с принтером на посту'
  await form.getByRole('textbox', { name: 'Описание или дополнение' }).fill(note)
  let release!: () => void
  const delayed = new Promise<void>((resolve) => {
    release = resolve
  })
  let held = false
  let processed = false
  await page.route('**/*', async (route) => {
    if (route.request().method() === 'POST' && /\bsay\b/.test(route.request().postData() ?? '')) {
      held = true
      await delayed
      const result = await route.fetch()
      processed = result.ok()
      await route.fulfill({ response: result })
    } else await route.continue()
  })
  try {
    const send = form.getByRole('button', { name: 'Отправить', exact: true })
    await send.click()
    await expect.poll(() => held).toBe(true)
    await form.getByRole('combobox', { name: 'Кому' }).selectOption('dispatcher')
    await send.click()
    const log = page.locator('main .tk-thread').getByRole('log')
    await expect(log.locator('[data-history-phase=manual_review]')).toHaveCount(1)
    release()
    await expect.poll(() => processed).toBe(true)
    await page.reload()
    await page.getByRole('navigation').locator(`button[data-number="${number}"]`).click()
    await expect(log.getByText(note, { exact: true })).toHaveCount(1)
    await expect(log.locator('[data-history-phase=registered]')).toHaveCount(1)
  } finally {
    release()
  }
})
