import { expect, test, type Page } from '@playwright/test'

function replyCard(page: Page) {
  return page.locator('main :is(.wb-thread, .tk-thread) ~ .reply-card[data-composer-for]')
}

function transcript(page: Page) {
  return page.locator('main .tk-thread').getByRole('log')
}

async function requestReview(author: Page) {
  await author.goto('/')
  await author.getByRole('button', { name: /Анна.*МХЦ/ }).click()
  await author.getByRole('button', { name: 'Новая заявка', exact: true }).click()
  const form = replyCard(author)
  await form.getByLabel('Кому', { exact: true }).selectOption('dispatcher')
  await expect(form.getByLabel('Шаблон формы')).toHaveCount(0)
  await expect(form.getByLabel('Способ ответа')).toHaveCount(0)
  await form.getByLabel('Описание или дополнение').fill('Не работает компьютер на стойке')
  const number = (await author.locator('main .wb-id-tag').innerText()).trim()
  await form.getByRole('button', { name: 'Отправить', exact: true }).click()
  await expect(transcript(author).locator('[data-history-phase=manual_review]')).toBeVisible()
  return number
}

async function openAs(page: Page, number: string, service = false) {
  await page.goto('/')
  await page
    .getByRole('button', { name: service ? 'Исполнитель' : 'Диспетчер', exact: true })
    .click()
  await page.getByRole('button', { name: service ? /Павел/ : /Елена/ }).click()
  await page.getByRole('navigation').locator(`button[data-number="${number}"]`).click()
}

test('Dispatcher keeps an unsent note but must reselect a route after a new author turn', async ({
  page,
  browser,
}) => {
  const number = await requestReview(page)
  const writer = await browser.newPage()
  const peer = await browser.newPage()
  try {
    await openAs(writer, number)
    await openAs(peer, number)
    const decision = replyCard(writer)
    const to = decision.getByLabel('Кому', { exact: true })
    await to.selectOption('Эксплуатация')
    const note = 'Проверю назначение с автором'
    await decision.getByRole('textbox').fill(note)
    const question = replyCard(peer)
    await question.getByLabel('Кому', { exact: true }).selectOption('Уточнение')
    await question.getByRole('textbox').fill('Где расположен компьютер?')
    await question.getByRole('button', { name: 'Отправить', exact: true }).click()
    const asked = transcript(writer).locator('[data-history-phase=question_sent]')
    await expect(asked).toContainText('Где расположен компьютер?')
    await expect(asked).toContainText(/диспетчер[^→]*→\s*автор/iu)
    const response = replyCard(page)
    await response.getByLabel('Кому').selectOption('dispatcher')
    await response.getByLabel('Описание или дополнение').fill('У регистратуры')
    await response.getByRole('button', { name: 'Отправить', exact: true }).click()
    const answered = transcript(writer).locator('[data-history-phase=author_replied]')
    await expect(answered).toContainText('У регистратуры')
    await expect(answered).toContainText(/автор[^→]*→\s*диспетчер/iu)
    await expect(decision.getByRole('textbox')).toHaveValue(note)
    await expect(to).toHaveValue('')
    const send = decision.getByRole('button', { name: 'Отправить', exact: true })
    await expect(send).toBeDisabled()
    await to.selectOption('ИТ')
    await expect(send).toBeEnabled()
  } finally {
    await writer.close()
    await peer.close()
  }
})

test('Service keeps its comment without promoting a pending acceptance to completion', async ({
  page,
  browser,
}) => {
  const number = await requestReview(page)
  const dispatcher = await browser.newPage()
  const writer = await browser.newPage()
  const peer = await browser.newPage()
  try {
    await openAs(dispatcher, number)
    const route = replyCard(dispatcher)
    await expect(route.getByLabel('Кому', { exact: true })).toHaveValue('agent')
    await route.getByLabel('Кому', { exact: true }).selectOption('ИТ')
    await route.getByRole('button', { name: 'Отправить', exact: true }).click()
    await expect(transcript(dispatcher).locator('[data-history-phase="delivered"]')).toBeVisible()
    await openAs(writer, number, true)
    await openAs(peer, number, true)
    const form = replyCard(writer)
    const note = 'Проверяем питание компьютера'
    await form.getByLabel('Действие').selectOption({ label: 'Принять в работу' })
    await form.getByRole('textbox').fill(note)
    const acceptance = replyCard(peer)
    await acceptance.getByLabel('Действие').selectOption({ label: 'Принять в работу' })
    await acceptance.getByRole('button', { name: 'Принять в работу', exact: true }).click()
    await expect(form.getByRole('button', { name: 'Выберите действие заново', exact: true })).toBeDisabled()
    await expect(form.getByRole('textbox')).toHaveValue(note)
    await form.getByLabel('Действие').selectOption('message')
    await form.getByRole('button', { name: 'Отправить', exact: true }).click()
    await expect(transcript(writer).locator('[data-history-phase=service_message]')).toContainText(note)
    await expect(writer.locator('main .wb-status[data-phase]').first()).toHaveText('В работе')
  } finally {
    await dispatcher.close()
    await writer.close()
    await peer.close()
  }
})
