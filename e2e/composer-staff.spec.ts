import { expect, test, type Page } from '@playwright/test'

async function requestIT(author: Page) {
  await author.goto('/')
  await author.getByRole('button', { name: /Анна.*МХЦ/ }).click()
  await author.getByRole('button', { name: 'Начать диалог' }).click()
  const form = author.getByRole('main').locator('form')
  await form.getByLabel('Кому', { exact: true }).selectOption('ИТ')
  await form.getByLabel('Шаблон формы').selectOption('')
  await form.getByLabel('Описание или дополнение').fill('Не работает компьютер на стойке')
  const number = (await author.locator('main .wb-id-tag').innerText()).trim()
  await form.getByRole('button', { name: 'Запросить ИТ' }).click()
  await expect(author.locator('main .tk-scope')).toContainText('Запрошен отдел: ИТ')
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
  const number = await requestIT(page)
  const writer = await browser.newPage()
  const peer = await browser.newPage()
  try {
    await openAs(writer, number)
    await openAs(peer, number)
    const decision = writer.locator('form.tk-compose')
    await decision.getByLabel('Действие').selectOption('Эксплуатация')
    const note = 'Проверю назначение с автором'
    await decision.getByRole('textbox').fill(note)
    await peer.getByLabel('Действие').selectOption('Уточнение')
    await peer.getByLabel('Вопрос автору').fill('Где расположен компьютер?')
    await peer.getByRole('button', { name: 'Отправить вопрос' }).click()
    await expect(writer.getByRole('log')).toContainText('Где расположен компьютер?')
    const response = page.getByRole('form', { name: 'Сообщение автора' })
    await response.getByLabel('Кому').selectOption('dispatcher')
    await response.getByLabel('Описание или дополнение').fill('У регистратуры')
    await response.getByRole('button', { name: 'Передать диспетчеру' }).click()
    await expect(writer.getByRole('log')).toContainText('У регистратуры')
    await expect(decision.getByRole('textbox')).toHaveValue(note)
    await expect(decision.getByLabel('Действие')).toHaveValue('')
    await expect(decision.getByRole('button', { name: 'Выберите действие заново' })).toBeDisabled()
    await decision.getByLabel('Действие').selectOption('ИТ')
    await expect(decision.getByRole('button', { name: 'Отправить в службу · ИТ' })).toBeEnabled()
  } finally {
    await writer.close()
    await peer.close()
  }
})

test('Service keeps its comment without promoting a pending acceptance to completion', async ({
  page,
  browser,
}) => {
  const number = await requestIT(page)
  const dispatcher = await browser.newPage()
  const writer = await browser.newPage()
  const peer = await browser.newPage()
  try {
    await openAs(dispatcher, number)
    await dispatcher.getByRole('button', { name: 'Отправить в службу · ИТ' }).click()
    await expect(dispatcher.locator('[data-history-phase="delivered"]').first()).toBeVisible()
    await openAs(writer, number, true)
    await openAs(peer, number, true)
    const form = writer.getByRole('form', { name: 'Ответ назначенной службы' })
    const note = 'Проверяем питание компьютера'
    await form.getByLabel('Действие').selectOption({ label: 'Принять в работу' })
    await form.getByRole('textbox').fill(note)
    await peer.getByLabel('Действие').selectOption({ label: 'Принять в работу' })
    await peer.getByRole('button', { name: 'Принять в работу' }).click()
    await expect(form.getByRole('button', { name: 'Выберите действие заново' })).toBeDisabled()
    await expect(form.getByRole('textbox')).toHaveValue(note)
    await form.getByLabel('Действие').selectOption('message')
    await form.getByRole('button', { name: 'Отправить сообщение' }).click()
    await expect(writer.getByRole('log')).toContainText(note)
    await expect(writer.locator('main .wb-status[data-phase]').first()).toHaveText('В работе')
  } finally {
    await dispatcher.close()
    await writer.close()
    await peer.close()
  }
})
