import { expect, test, type Page } from '@playwright/test'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const schema = [
  ['Кабинет', 'text'],
  ['Примечание', 'textarea'],
  ['Объём', 'number'],
  ['Дата поставки', 'date'],
  ['Место', 'select'],
  ['Комплект', 'multiselect'],
] as const

async function publishForm(page: Page, title: string) {
  await button(page, 'База знаний').click()
  await button(page, 'Добавить материал').click()
  const editor = page.locator('form').filter({ has: page.getByLabel('Название', { exact: true }) })
  await editor.getByLabel('Название', { exact: true }).fill(title)
  await editor.getByLabel('Когда использовать').fill('Для проверки поставки в клинику.')
  for (const [i, [label, type]] of schema.entries()) {
    if (i) await editor.getByRole('button', { name: 'Добавить поле', exact: true }).click()
    const row = editor.locator('.tf-builder-row').nth(i)
    await row.getByLabel('Название поля', { exact: true }).fill(label)
    await row.getByLabel('Тип поля').selectOption(type)
    if (type === 'textarea') await row.getByLabel('Обязательное поле').uncheck()
    if (type === 'number') {
      await row.getByLabel('Минимум').fill('1')
      await row.getByLabel('Максимум').fill('10')
    }
    if (type === 'select') await row.getByLabel('Варианты ответа').fill('Склад\nСтойка')
    if (type === 'multiselect')
      await row.getByLabel('Варианты ответа').fill('Бумага\nПапки\nКонверты')
  }
  await editor.getByRole('button', { name: 'Сохранить материал', exact: true }).click()
  const card = page
    .getByRole('article')
    .filter({ has: page.getByRole('heading', { name: title, exact: true }) })
  const publish = page.waitForRequest(
    (r) => r.method() === 'POST' && /\bknowledgeVerify\b/.test(r.postData() ?? ''),
  )
  await card.getByRole('button', { name: 'Проверить и опубликовать' }).click()
  await expect(card).toContainText('Опубликован')
  const command = (await publish).postData()!
  await button(page, 'Все заявки').click()
  return { card, command }
}

test('При паузе автора не направляют в каталог: дополнение к зарегистрированной заявке получает диспетчер', async ({
  page,
  browser,
}) => {
  const control = await browser.newPage()
  try {
    await control.goto('/')
    await button(control, 'Диспетчер').click()
    await control.getByRole('button', { name: /Елена/ }).click()
    await button(control, 'Техническая').click()
    const enabled = control.getByRole('switch', { name: 'Агент Pi' })
    const wasOn = (await enabled.getAttribute('aria-checked')) === 'true'
    try {
      if (wasOn) await enabled.click()
      await expect(enabled).toHaveAttribute('aria-checked', 'false')
      await page.clock.install()
      await page.goto('/')
      await page.getByRole('button', { name: /Анна.*МХЦ/ }).click()
      const { openTicket, seedRegistered } = await import('./registered-fixture')
      const { number } = await seedRegistered(page, { text: 'Нужны шприцы' })
      await openTicket(page, number)
      const thread = page.locator('.tk-thread')
      await expect(page.locator('main header [data-phase]')).toHaveAttribute('data-phase', 'agent_unavailable')
      const form = page.locator(`.tk-thread ~ form[data-composer-for="${number}"]`)
      const send = form.getByRole('button', { name: 'Отправить', exact: true })
      await expect(form.locator('button[type="submit"]:enabled')).toHaveCount(0)
      await page.reload()
      await openTicket(page, number)
      await expect(form).toBeVisible()
      await page.clock.fastForward(60_000)
      await expect(form.getByRole('button', { name: 'Передать сохранённую заявку диспетчеру' })).toBeEnabled()
      await expect(form.getByLabel('Кому')).toHaveValue('dispatcher')
      await expect(form.getByLabel('Шаблон формы')).toHaveCount(0)
      await expect(form.getByLabel('Способ ответа')).toHaveCount(0)
      const note = 'Нужны 70 шприцев по 10 мл для перевязочной.'
      await form.getByLabel('Описание или дополнение').fill(note)
      await send.click()
      const log = thread.getByRole('log', { name: 'Переписка по заявке' })
      await expect(log.locator('[data-history-phase="manual_review"]')).toBeVisible()
      await expect(
        page.getByRole('navigation').locator(`button[data-number="${number}"]`),
      ).toHaveCount(1)
      await expect(log.getByText('Нужны шприцы', { exact: true })).toBeVisible()
      await expect(log).toContainText(note)
      await expect(page.locator('[data-audit-phase="analysis_started"]')).toHaveCount(0)
    } finally {
      if (wasOn && (await enabled.getAttribute('aria-checked')) === 'false') await enabled.click()
    }
  } finally {
    await control.close()
  }
})

for (const typed of [true, false]) {
  test(`Диспетчер запрашивает опубликованную форму, автор отвечает ${typed ? 'по снимку с шестью типами полей' : 'текстом вместо полей'}`, async ({
    page,
  }) => {
    const title = typed ? `Поставка в клинику ${Date.now()}` : 'Заказ шприцев'
    const question = `Заполните форму «${title}»`
    await page.goto('/')
    const anna = page.getByRole('button', { name: /Анна.*МХЦ/ })
    await anna.click()
    await button(page, 'Новая заявка').click()
    const author = page.getByRole('form', { name: 'Сообщение автора' })
    const text = author.getByLabel('Описание или дополнение')
    const mode = author.getByLabel('Способ ответа', { exact: true })
    const picker = author.getByLabel('Шаблон формы', { exact: true })
    const number = (await page.locator('.wb-thread .wb-id-tag').innerText()).trim()
    const ticket = page.getByRole('navigation').locator(`button[data-number="${number}"]`)
    await expect(text).toBeVisible()
    await expect(picker).toHaveCount(0)
    await expect(mode).toHaveCount(0)
    await author.getByLabel('Кому', { exact: true }).selectOption('dispatcher')
    await expect(picker).toHaveCount(0)
    await text.fill('Нужны материалы для отделения')
    const send = author.getByRole('button', { name: 'Отправить', exact: true })
    await send.click()
    const phase = page.locator('main [data-current-phase]')
    await expect(phase).toHaveAttribute('data-current-phase', 'manual_review')

    await button(page, 'Сменить сотрудника').click()
    await button(page, 'Диспетчер').click()
    await page.getByRole('button', { name: /Елена/ }).click()
    const published = typed ? await publishForm(page, title) : null
    await ticket.click()
    const dispatcher = page.getByRole('form', { name: `Ответ в диалоге ${number}`, exact: true })
    const to = dispatcher.getByRole('combobox', { name: 'Кому', exact: true })
    const method = dispatcher.getByRole('combobox', { name: 'Способ ответа', exact: true })
    const template = dispatcher.getByRole('combobox', { name: 'Шаблон формы', exact: true })
    const log = page.getByRole('log', { name: 'Переписка по заявке' })
    const pending = log.locator('[data-history-phase="question_sent"]')
    const audit = page.locator('main [data-audit-phase]')
    await expect(dispatcher).toBeVisible()
    await expect(audit.first()).toBeAttached()
    const before = await audit.count()
    const writes: string[] = []
    page.on('request', (r) => {
      const body = r.postData() ?? ''
      if (
        r.method() === 'POST' &&
        /\b(askWithForm|decide|manualFormSubmit|clarify|delegateToAgent|dispatcherReply|manual)\b/.test(
          body,
        )
      )
        writes.push(body)
    })
    await expect(to.getByRole('option', { name: 'Автор заявки', exact: true })).toHaveAttribute(
      'value',
      'Уточнение',
    )
    await to.selectOption('Уточнение')
    await expect(method).toHaveValue('text')
    await expect(template).toHaveCount(0)
    await expect(method.getByRole('option', { name: 'Текстом', exact: true })).toHaveAttribute(
      'value',
      'text',
    )
    await expect(method.getByRole('option', { name: 'По форме', exact: true })).toHaveAttribute(
      'value',
      'form',
    )
    const hiddenQuestion = 'Эту запись диспетчер не отправлял.'
    const questionText = dispatcher.getByRole('textbox', { name: 'Вопрос автору' })
    await questionText.fill(hiddenQuestion)
    await method.selectOption('form')
    await expect(dispatcher.getByRole('textbox')).toHaveCount(0)
    await expect(dispatcher.getByRole('button')).toBeDisabled()
    const option = template.getByRole('option', { name: title, exact: true })
    await expect(option).toHaveCount(1)
    const id = (await option.getAttribute('value'))!
    expect(id).toBeTruthy()
    if (published) expect(published.command).toContain(JSON.stringify(id))
    else expect(id).toBe('syringes')
    await template.selectOption(id)
    await method.selectOption('text')
    await expect(questionText).toHaveValue(hiddenQuestion)
    await method.selectOption('form')
    await expect(template).toHaveValue(id)
    await expect(dispatcher.getByRole('button')).toHaveCount(1)
    await expect(dispatcher.getByRole('button')).toHaveAccessibleName('Отправить')
    await expect(phase).toHaveAttribute('data-current-phase', 'manual_review')
    await expect(audit).toHaveCount(before)
    await expect(pending).toHaveCount(0)
    expect(writes).toEqual([])
    await dispatcher.getByRole('button').click()
    await expect(pending).toContainText(question)
    expect(writes).toHaveLength(1)
    expect(writes[0]).toContain(JSON.stringify(id))
    expect(writes[0]).not.toContain(hiddenQuestion)
    await expect(pending).not.toContainText(hiddenQuestion)
    await page.reload()
    await ticket.click()
    await expect(pending).toHaveCount(1)
    await expect(pending).toContainText(question)
    await expect(phase).toHaveAttribute('data-current-phase', 'author_wait')
    if (published) {
      // Remove the published source before the author has ever opened the question.
      await button(page, 'База знаний').click()
      await published.card.getByRole('button', { name: 'Удалить', exact: true }).click()
      await published.card.getByRole('button', { name: 'Подтвердить удаление' }).click()
      await expect(published.card).toHaveCount(0)
    }
    await button(page, 'Сменить сотрудника').click()
    await button(page, 'Администратор').click()
    await anna.click()
    await ticket.click()
    await expect(author).toContainText(question)
    await expect(picker).toHaveCount(0)
    await expect(mode.getByRole('option', { name: 'Текстом', exact: true })).toHaveAttribute(
      'value',
      'text',
    )
    await expect(mode.getByRole('option', { name: 'По форме', exact: true })).toHaveAttribute(
      'value',
      'form',
    )
    await expect(mode).toHaveValue('form')
    await expect(author.getByLabel('Кому', { exact: true })).toHaveValue('agent')
    await author.getByLabel('Кому', { exact: true }).selectOption('dispatcher')
    await expect(author).toContainText(title)
    await expect(text).toHaveCount(0)
    const field = author.getByLabel(typed ? 'Кабинет' : 'Вид шприцев', { exact: true })
    const fieldValue = typed ? 'Корпус Б-21' : 'Неотправленный вид шприцев'
    await field.fill(fieldValue)
    await mode.selectOption('text')
    await expect(field).toHaveCount(0)
    const note = 'Спецификацию передадим завтра отдельно.'
    await text.fill(note)
    if (typed) {
      await mode.selectOption('form')
      await expect(text).toHaveCount(0)
      await expect(field).toHaveValue(fieldValue)
      await author.getByLabel('Примечание', { exact: true }).fill('Первый этаж\nУ стойки')
      await author.getByLabel('Дата поставки').fill('2030-12-15')
      await author.getByLabel('Место', { exact: true }).selectOption('Стойка')
      await author.getByRole('checkbox', { name: 'Бумага' }).check()
      await author.getByRole('checkbox', { name: 'Конверты' }).check()
      const amount = author.getByRole('spinbutton', { name: 'Объём' })
      await amount.fill('11')
      await expect(amount).toHaveAttribute('aria-invalid', 'true')
      await expect(send).toBeDisabled()
      await amount.fill('4')
    }
    await expect(author.getByRole('button')).toHaveCount(1)
    const answer = log.locator('[data-history-phase="author_replied"]')
    await expect(answer).toHaveCount(0)
    expect(writes).toHaveLength(1)
    await send.click()
    await expect(answer).toHaveCount(1)
    expect(writes).toHaveLength(2)
    const active = typed ? fieldValue : note
    const inactive = typed ? note : fieldValue
    expect(writes[1]).toContain(active)
    expect(writes[1]).not.toContain(inactive)
    await expect(answer).toContainText(active)
    await expect(answer).not.toContainText(inactive)
    if (typed) {
      for (const value of [
        'Первый этаж',
        'У стойки',
        'Объём — 4',
        '2030-12-15',
        'Стойка',
        'Бумага',
        'Конверты',
      ])
        await expect(answer).toContainText(value)
    }
    await button(page, 'Сменить сотрудника').click()
    await button(page, 'Диспетчер').click()
    await page.getByRole('button', { name: /Елена/ }).click()
    await ticket.click()
    await expect(answer).toContainText(active)
    await expect(answer).not.toContainText(inactive)
    await expect(phase).toHaveAttribute('data-current-phase', 'manual_review')
  })
}
