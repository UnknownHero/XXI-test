import { test, expect, type Locator, type Page } from '@playwright/test'
import { openTicket, seedRegistered } from './registered-fixture'

async function login(page: Page, role: string, name: RegExp) {
  await page.goto('/')
  const change = page.getByRole('button', { name: 'Сменить сотрудника' })
  await expect(page.getByRole('heading', { name: 'Вход в систему' }).or(change)).toBeVisible()
  if (await change.isVisible()) await change.click()
  await page.getByRole('button', { name: role, exact: true }).click()
  await page.getByRole('button', { name }).click()
}
const nav = (p: Page, name: string) =>
  p.getByRole('navigation').getByRole('button', { name, exact: true }).click()
const replyForm = (page: Page) => page.locator('.tk-thread ~ form.reply-card[data-composer-for]')
const dispatcherRecipient = (page: Page) => replyForm(page).getByLabel('Кому', { exact: true })
const send = (form: Locator) => form.getByRole('button', { name: 'Отправить', exact: true })
const currentPhase = (page: Page) => page.locator('main header [data-phase]')
async function chooseRecommendation(page: Page, route: string) {
  await expect(page.locator('[data-audit-phase="recommendation_ready"]').last()).toContainText(`маршрут «${route}»`)
  const recipient = dispatcherRecipient(page)
  await expect(recipient).toHaveValue('agent')
  await recipient.selectOption(route)
}
const event = (page: Page, phase: string) => page.locator(`[data-history-phase="${phase}"]`)
const ticketRow = (p: Page, number: string) =>
  p.getByRole('region', { name: 'Список заявок' }).locator('button[data-number="' + number + '"]')
async function verifyHidden(page: Page, number: string) {
  await nav(page, 'Все заявки')
  await page.getByRole('searchbox', { name: 'Поиск заявок' }).fill(number)
  await expect(page.getByText('Заявки не найдены', { exact: true })).toBeVisible()
  await expect(ticketRow(page, number)).toHaveCount(0)
}
const queueTicket = (page: Page, table: string, number: string) =>
  page
    .getByRole('table', { name: table, exact: true })
    .getByRole('row')
    .filter({ has: page.getByRole('button', { name: number, exact: true }) })
async function answerAsAuthor(page: Page, text: string, recipient: 'agent' | 'dispatcher') {
  const form = page.getByRole('form', { name: 'Сообщение автора' })
  const to = form.getByRole('combobox', { name: 'Кому' })
  if (recipient === 'agent') await expect(to).toHaveValue('agent')
  else await to.selectOption(recipient)
  await expect(form.getByRole('combobox', { name: 'Шаблон формы' })).toHaveCount(0)
  await form.getByRole('textbox', { name: 'Описание или дополнение' }).fill(text)
  await send(form).click()
}
async function advanceService(page: Page, step: 'Принять в работу' | 'Завершить задачу') {
  const form = page.getByRole('form', { name: /^Ответ в диалоге E\d+$/ })
  await form.getByRole('combobox', { name: 'Действие' }).selectOption({ label: step })
  await expect(form.getByRole('button')).toHaveCount(1)
  await form.getByRole('button', { name: step, exact: true }).click()
}
async function finishAs(page: Page, number: string, worker: RegExp, owner: RegExp) {
  await login(page, 'Исполнитель', worker)
  await openTicket(page, number)
  await advanceService(page, 'Принять в работу')
  await expect(currentPhase(page)).toHaveText('В работе')
  await advanceService(page, 'Завершить задачу')
  await expect(currentPhase(page)).toHaveText('Завершена')
  await login(page, 'Администратор', owner)
  await openTicket(page, number)
  await expect(currentPhase(page)).toHaveText('Завершена')
}
async function verifyQueueFilters(
  page: Page,
  table: string,
  number: string,
  clinic: string,
  service: string,
) {
  const clinics = page.getByLabel('Клиника', { exact: true })
  const services = page.getByLabel('Служба', { exact: true })
  const row = queueTicket(page, table, number)
  await clinics.selectOption(clinic)
  await services.selectOption(service)
  await expect(row).toHaveCount(1)
  await clinics.selectOption(clinic === 'МХЦ' ? 'Детская' : 'МХЦ')
  await expect(row).toHaveCount(0)
  await clinics.selectOption(clinic)
  await services.selectOption(service === 'ИТ' ? 'Эксплуатация' : 'ИТ')
  await expect(row).toHaveCount(0)
  await page.getByRole('button', { name: 'Сбросить фильтры' }).click()
  await expect(row).toHaveCount(1)
}
async function toggleAutoDispatcher(page: Page, enabled: boolean) {
  await login(page, 'Диспетчер', /Елена/)
  await nav(page, 'Техническая')
  const toggle = page.getByRole('switch', { name: 'Автоматический диспетчер' })
  await expect(toggle).toBeEnabled()
  if ((await toggle.getAttribute('aria-checked')) !== String(enabled)) await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', String(enabled))
}
test.beforeEach(async ({ page }) => {
  await toggleAutoDispatcher(page, false)
})
test.afterEach(async ({ page }) => {
  await toggleAutoDispatcher(page, true)
})

test('Новые диалоги в двух вкладках получают разные сохранённые номера', async ({ page, context }) => {
  await login(page, 'Администратор', /Анна/)
  const second = await context.newPage()
  await second.goto('/')
  const numbers = await Promise.all([page, second].map(async tab => {
    await nav(tab, 'Новая заявка')
    const number = tab.getByRole('heading', { level: 1 }).locator('.wb-id-tag')
    await expect(number).toHaveText(/^E\d+$/)
    return number.innerText()
  }))
  expect(numbers[0]).not.toBe(numbers[1])
  await second.reload()
  for (const number of numbers) await openTicket(second, number)
})

test('E01 · квитанция при отказе, повтор события, адресат и завершение', async ({ page }) => {
  await login(page, 'Диспетчер', /Елена/)
  await nav(page, 'Отчёт')
  const mhcPending = () =>
    page
      .getByRole('row')
      .filter({ has: page.getByRole('cell', { name: 'МХЦ', exact: true }) })
      .getByRole('cell')
      .last()
  await expect(mhcPending()).toHaveText(/^\d+$/)
  const before = Number(await mhcPending().innerText())
  await nav(page, 'Доставка')
  await page.getByRole('button', { name: /Недоступен/ }).click()
  await expect(page.getByRole('button', { name: /Недоступен/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await login(page, 'Администратор', /Анна/)
  const input = { eventKey: 'E01', text: 'Не печатает принтер регистратуры' }
  const { number: id, duplicate } = await seedRegistered(page, input)
  expect(duplicate).toBe(false)
  await page.reload()
  const repeat = await seedRegistered(page, input)
  expect(repeat.number).toBe(id)
  expect(repeat.duplicate).toBe(true)
  await nav(page, 'Все заявки')
  await expect(ticketRow(page, id)).toHaveCount(1)
  await login(page, 'Администратор', /Ирина/)
  await verifyHidden(page, id)
  await login(page, 'Диспетчер', /Елена/)
  await openTicket(page, id)
  await chooseRecommendation(page, 'ИТ')
  await expect(currentPhase(page)).toHaveText('Ждёт подтверждения маршрута')
  await send(replyForm(page)).click()
  await expect(page.getByText(/Очередь вернула HTTP 503/).first()).toBeVisible()
  await page.locator('.tk-audit > summary').click()
  await expect(event(page, 'delivery_retry').first()).toBeVisible()
  await nav(page, 'Отчёт')
  await expect(mhcPending()).toHaveText(String(before + 1))
  await nav(page, 'Доставка')
  await expect(queueTicket(page, 'Получено в очереди', id)).toHaveCount(0)
  await verifyQueueFilters(page, 'Ожидают подтверждения доставки', id, 'МХЦ', 'ИТ')
  await page.getByRole('button', { name: /Доступен Принимает/ }).click()
  await page.getByRole('button', { name: 'Повторить доставку сейчас' }).click()
  await expect(queueTicket(page, 'Получено в очереди', id)).toHaveCount(1)
  await login(page, 'Исполнитель', /Илья/)
  await verifyHidden(page, id)
  await login(page, 'Исполнитель', /Павел/)
  await openTicket(page, id)
  const service = page.getByRole('form', { name: `Ответ в диалоге ${id}`, exact: true })
  await service.getByLabel('Сообщение службы').fill('Проверяем принтер.')
  await send(service).click()
  await expect(event(page, 'service_message')).toContainText('Проверяем принтер.')
  await expect(currentPhase(page)).toHaveText('Ждёт исполнителя')
  await advanceService(page, 'Принять в работу')
  await advanceService(page, 'Завершить задачу')
  await expect(currentPhase(page)).toHaveText('Завершена')
  await expect(event(page, 'delivered')).toHaveCount(1)
  await expect(event(page, 'service_wait')).toHaveText(/Ждёт исполнителя/)
  await expect(event(page, 'in_progress')).toHaveCount(1)
  await expect(event(page, 'done')).toHaveCount(1)
  await login(page, 'Диспетчер', /Елена/)
  await openTicket(page, id)
  await replyForm(page).getByRole('button', { name: 'Взять в работу', exact: true }).click()
  await replyForm(page).getByLabel('Сообщение диспетчера').fill('Итог обслуживания проверен.')
  await send(replyForm(page)).click()
  await expect(
    page.getByRole('log').locator('[data-history-phase="dispatcher_replied"]'),
  ).toContainText('Итог обслуживания проверен.')
  await expect(currentPhase(page)).toHaveText('Завершена')
  await expect(dispatcherRecipient(page)).toHaveCount(0)
})
test('E02 и E03 · маршруты, уточнение и потеря HTTP-подтверждения', async ({ page }) => {
  await login(page, 'Администратор', /Ирина/)
  const { number: id } = await seedRegistered(page, {
    eventKey: 'E02', text: 'Протекает кран в подсобке', account: 'admin_child',
  })
  await login(page, 'Администратор', /Анна/)
  const { number: vagueNumber } = await seedRegistered(page, {
    eventKey: 'E03', text: 'В кабинете опять проблема',
  })
  await login(page, 'Диспетчер', /Елена/)
  await nav(page, 'Доставка')
  await page.getByRole('button', { name: /Потеря ответа/ }).click()
  await expect(page.getByRole('button', { name: /Потеря ответа/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await openTicket(page, id)
  await chooseRecommendation(page, 'Эксплуатация')
  await send(replyForm(page)).click()
  await expect(currentPhase(page)).toHaveText('Ждёт исполнителя')
  await expect(event(page, 'delivery_started')).toHaveCount(2)
  await expect(event(page, 'delivery_retry')).toHaveCount(1)
  await expect(event(page, 'delivered')).toHaveCount(1)
  await nav(page, 'Доставка')
  await expect(queueTicket(page, 'Получено в очереди', id)).toHaveCount(1)
  await verifyQueueFilters(page, 'Получено в очереди', id, 'Детская', 'Эксплуатация')
  await openTicket(page, vagueNumber)
  await chooseRecommendation(page, 'Уточнение')
  await expect(replyForm(page).getByLabel('Вопрос автору')).toBeVisible()
  await expect(currentPhase(page)).toHaveText('Ждёт отправки вопроса диспетчером')
  const question = 'Какое оборудование не работает?'
  await expect(event(page, 'question_sent')).toHaveCount(0)
  await replyForm(page).getByLabel('Вопрос автору').fill(question)
  await send(replyForm(page)).click()
  await expect(currentPhase(page)).toHaveText('Ждёт ответа автора')
  await expect(event(page, 'question_sent')).toContainText(question)
  await login(page, 'Администратор', /Анна/)
  await openTicket(page, vagueNumber)
  await expect(page.getByRole('log').locator('[data-history-phase="question_sent"]')).toContainText(
    'Диспетчер',
  )
  await expect(page.getByText(question, { exact: true }).first()).toBeVisible()
  await answerAsAuthor(page, 'В кабинете 12 не работает принтер', 'agent')
  await expect(event(page, 'author_replied')).toContainText('В кабинете 12 не работает принтер')
  await login(page, 'Диспетчер', /Елена/)
  await openTicket(page, vagueNumber)
  await chooseRecommendation(page, 'ИТ')
  await expect(currentPhase(page)).toHaveText('Ждёт подтверждения маршрута')
  await expect(event(page, 'author_replied')).toContainText('В кабинете 12 не работает принтер')
  await expect(event(page, 'reanalysis_wait')).toHaveCount(1)
  await expect(event(page, 'recommendation_ready')).toHaveCount(2)
  await send(replyForm(page)).click()

  // A receiver acknowledgment is not the employee's result. Finish both jobs as their services.
  await finishAs(page, id, /Илья/, /Ирина/)
  await finishAs(page, vagueNumber, /Павел/, /Анна/)
})

test('Ответ «Не знаю» и два вида работ: Елена выясняет причину, оба исполнителя закрывают свои задачи', async ({ page }) => {
  await toggleAutoDispatcher(page, true)
  await login(page, 'Администратор', /Анна/)
  const { number: vague } = await seedRegistered(page, { text: 'В кабинете опять проблема' })
  await openTicket(page, vague)
  await answerAsAuthor(page, 'Не знаю', 'agent')
  await expect(event(page, 'author_replied')).toContainText('Не знаю')
  await login(page, 'Администратор', /Ирина/)
  const { number: mixed } = await seedRegistered(page, {
    text: 'Протёк кран и не работает компьютер', account: 'admin_child',
  })
  await login(page, 'Диспетчер', /Елена/)
  for (const [number, service, finding] of [
    [vague, 'ИТ', 'Регистратура подтвердила поломку принтера.'],
    [mixed, 'Эксплуатация', 'Ирина проверила компьютер: он работает. Остался кран.'],
  ]) {
    await openTicket(page, number)
    await expect(currentPhase(page)).toHaveText('Ждёт подтверждения маршрута')
    await expect(event(page, 'route_confirmed')).toHaveCount(0)
    await dispatcherRecipient(page).selectOption(service)
    await replyForm(page).getByLabel('Комментарий к решению').fill(finding)
    await send(replyForm(page)).click()
    await expect(event(page, 'route_confirmed')).toContainText(finding)
  }
  await finishAs(page, vague, /Павел/, /Анна/)
  await finishAs(page, mixed, /Илья/, /Ирина/)
})

test('Диспетчер сразу выбирает действие по переданной заявке и ведёт переписку с автором', async ({ page }) => {
  const log = page.getByRole('log', { name: 'Переписка по заявке' })
  await page.clock.install()
  await login(page, 'Администратор', /Анна/)
  const { number } = await seedRegistered(page, { text: 'Нужны подробности по перестановке стола в кабинете.' })
  await openTicket(page, number)
  const stamp = log.locator('[data-history-phase="registered"] time')
  await expect(stamp).toHaveAttribute('datetime', /.+/)
  const submittedAt = Date.parse((await stamp.getAttribute('datetime'))!)
  // Time spent viewing the list counts too; reopening does not start another minute.
  await page.getByRole('button', { name: 'Все заявки', exact: true }).click()
  await page.clock.fastForward(45_000)
  await openTicket(page, number)
  await page.clock.pauseAt(new Date(submittedAt + 59_000))
  const author = page.getByRole('form', { name: 'Сообщение автора' })
  await expect(log.locator('[data-history-phase="registered"]')).toBeVisible()
  await expect(author.getByRole('textbox')).toHaveCount(0)
  const handoff = author.getByRole('button', { name: 'Передать сохранённую заявку диспетчеру', exact: true })
  await expect(handoff.and(page.locator(':enabled'))).toHaveCount(0)
  await page.clock.fastForward(1200)
  await expect(handoff).toBeEnabled()
  await page.clock.resume()
  await handoff.click()
  await expect(log.locator('[data-history-phase="manual_review"]')).toBeVisible()
  await expect(page.getByRole('main').getByRole('textbox')).toHaveCount(0)
  await login(page, 'Диспетчер', /Елена/)
  await openTicket(page, number)
  const decision = replyForm(page)
  const action = decision.getByLabel('Кому', { exact: true })
  await expect(decision.getByRole('button', { name: 'Взять в работу', exact: true })).toHaveCount(0)
  await expect(action).toHaveValue('agent')
  await expect(action.locator('option[value="message"]')).toHaveText('В чат заявки')
  await action.selectOption('message')
  await decision.getByRole('textbox', { name: 'Сообщение диспетчера' }).fill('Уточняю детали.')
  await send(decision).click()
  await expect(log.locator('[data-history-phase="dispatcher_replied"]')).toContainText('Уточняю детали.')
  await action.selectOption('Уточнение')
  await decision.getByRole('textbox', { name: 'Вопрос автору' }).fill('В каком кабинете стоит стол?')
  await send(decision).click()
  await expect(log.locator('[data-history-phase="question_sent"]')).toContainText(
    'В каком кабинете стоит стол?',
  )
  await expect(action.locator('option[value="Уточнение"], option[value="ИТ"], option[value="Эксплуатация"]')).toHaveCount(0)
  await login(page, 'Администратор', /Анна/)
  await openTicket(page, number)
  await answerAsAuthor(page, 'Кабинет 24, у окна.', 'dispatcher')
  await expect(log.locator('[data-history-phase="author_replied"]')).toContainText(
    'Кабинет 24, у окна.',
  )
  await expect(page.getByRole('main').getByRole('textbox')).toHaveCount(0)
  await login(page, 'Диспетчер', /Елена/)
  await openTicket(page, number)
  await action.selectOption('Эксплуатация')
  await send(decision).click()
  await expect(log.locator('[data-history-phase="route_confirmed"]')).toContainText('Эксплуатация')
})

test('Полная форма шприцев автоматически доставляется в Эксплуатацию один раз', async ({ page }) => {
  await toggleAutoDispatcher(page, true)
  await login(page, 'Администратор', /Анна/)
  const { number } = await seedRegistered(page, {
    text: 'Нужны шприцы\nК какой дате нужны — 2026-12-11\nВид шприцев — стандартные\nКоличество — 3',
  })
  await openTicket(page, number)
  await expect(currentPhase(page)).toHaveText('Ждёт исполнителя')
  await expect(event(page, 'route_confirmed')).toContainText('Эксплуатация')
  await expect(event(page, 'delivered')).toHaveCount(1)
  await expect(event(page, 'dispatcher_claimed')).toHaveCount(0)
  await login(page, 'Диспетчер', /Елена/)
  await nav(page, 'Доставка')
  const row = queueTicket(page, 'Получено в очереди', number)
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('Эксплуатация')
})
