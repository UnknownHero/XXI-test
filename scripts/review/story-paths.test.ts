import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'
import { join } from 'node:path'
import { test } from 'node:test'
import { chromium, expect, type Page } from '@playwright/test'
import { localWeb } from '../tests/local-web.ts'
import { localReceiver, until } from '../tests/receiver.ts'
import { scissors, storyAgent } from './story-agent.ts'

// Black box: public REST, ordinary employee sessions, the catalogue and the receiving queue over HTTP.
// This review needs Chromium; unlike npm test it runs explicitly with npm run test:stories.
test('От сообщения сотрудника до «Завершена»', { timeout: 180_000 }, async (t) => {
  const agent = await storyAgent(t)
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const port = (socket.address() as AddressInfo).port
  await new Promise<void>((resolve) => socket.close(() => resolve()))
  const catalogue = 'http://127.0.0.1:' + port
  const { base, temp, start, keyCommand } = await localWeb(t, {
    AGENT_MODE: 'pi',
    AGENT_URL: agent.url,
    AGENT_KEY: 'story-agent',
    PI_MODEL: agent.model,
    AUTO_DISPATCH: 'true',
    KNOWLEDGE_URL: catalogue,
    KNOWLEDGE_KEY: 'story-catalogue',
  })
  start(['knowledge/server.mjs'], {
    KNOWLEDGE_DIR: join(temp, 'knowledge'),
    KNOWLEDGE_PORT: String(port),
  })
  await until('каталог запущен', () =>
    fetch(catalogue + '/health').then(
      (r) => r.ok,
      () => false,
    ),
  )
  async function cards(path: '/cards' | '/navigation') {
    const res = await fetch(catalogue + path, { headers: { 'X-Knowledge-Key': 'story-catalogue' } })
    assert.equal(res.status, 200)
    return (await res.json()) as { id: string; title: string; source: string; status: string }[]
  }
  const receiver = await localReceiver(start, temp)
  start(['--import', 'tsx', 'scripts/worker.ts'], {
    QUEUE_URL: receiver.url,
    QUEUE_KEY: receiver.key,
  })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
  async function login(role: string, name: RegExp, timed = false) {
    const p = await browser.newPage()
    if (timed) await p.clock.install()
    p.setDefaultTimeout(12_000)
    await p.goto(base)
    await button(p, role).click()
    await p.getByRole('button', { name }).click()
    return p
  }
  const [anna, elena, pavel, ilya] = await Promise.all([
    login('Администратор', /Анна/, true),
    login('Диспетчер', /Елена/),
    login('Исполнитель', /Павел/),
    login('Исполнитель', /Илья/),
  ])
  const mhc = keyCommand('create', 'admin_mhc').apiKey,
    child = keyCommand('create', 'admin_child').apiKey
  const rehab = keyCommand('create', 'admin_rehab').apiKey,
    dispatcher = keyCommand('create', 'dispatcher').apiKey
  const api = base + '/api/v1/requests'
  async function request(key: string, path: string, data?: object, status = 200) {
    const r = await fetch(api + path, {
      method: data ? 'POST' : 'GET',
      headers: { 'X-API-Key': key, 'Content-Type': 'application/json' },
      body: data && JSON.stringify(data),
    })
    assert.equal(r.status, status, path)
    return (await r.json()).receipt
  }
  const submit = (key: string, clinic: string, eventId: string, text: string) =>
    request(key, '', { clinic, eventId, text }, 201)
  const receipt = (key: string, n: string) => request(key, '/' + n)
  async function open(p: Page, n: string) {
    const row = `button[data-number="${n}"]`
    const recent = p.getByRole('group', { name: 'Последние заявки' }).locator(row)
    if (await recent.isVisible()) return recent.click()
    await button(p, 'Все заявки').click()
    await p.getByRole('searchbox', { name: 'Поиск заявок' }).fill(n)
    await p.getByRole('region', { name: 'Список заявок' }).locator(row).click()
  }
  const thread = (p: Page, n: string) =>
    p.locator('.wb-thread, .tk-thread').filter({ has: p.getByRole('heading', { level: 1 }).locator('.wb-id-tag').filter({ hasText: new RegExp(`^${n}$`) }) })
  const composer = (p: Page, n: string) =>
    p.locator(`:is(.wb-thread, .tk-thread) ~ .reply-card[data-composer-for="${n}"]`)
  const transcript = (p: Page, n: string) => thread(p, n).getByRole('log')
  const handoffLabel = 'Передать сохранённую заявку диспетчеру'
  async function waitForHandoff(p: Page, n: string, at: string) {
    const action = composer(p, n).getByRole('button', { name: handoffLabel, exact: true })
    await p.clock.pauseAt(new Date(Date.parse(at) + 59_000))
    await expect(action).toHaveCount(0)
    // Allow for the time it took the timestamped response to reach the browser.
    await p.clock.fastForward(1200)
    await expect(action).toBeEnabled()
    await p.clock.resume()
    return action
  }
  const dispatch = async (n: string, to: string, text?: string) => {
    const card = composer(elena, n)
    await card.getByRole('combobox', { name: 'Кому', exact: true }).selectOption(to)
    if (text) await card.getByRole('textbox').fill(text)
    await card.getByRole('button', { name: 'Отправить', exact: true }).click()
  }
  async function close(p: Page, key: string, n: string) {
    const read = () => receipt(key, n)
    await expect.poll(async () => (await read()).status, { timeout: 60_000 }).toBe('delivered')
    await open(p, n)
    const service = composer(p, n)
    const advance = async (step: string) => {
      await service.getByRole('combobox', { name: 'Действие' }).selectOption({ label: step })
      await expect(service.getByRole('button')).toHaveCount(1)
      await service.getByRole('button', { name: step, exact: true }).click()
    }
    await advance('Принять в работу')
    await expect.poll(async () => (await read()).status).toBe('in_progress')
    await advance('Завершить задачу')
    await expect.poll(async () => (await read()).status).toBe('done')
    const final = await read()
    assert.equal(final.number, n)
    assert.ok(final.acknowledgedAt)
    assert.equal((await receiver.tasks()).filter((task) => task.ticket_id === n).length, 1)
    return final
  }

  await t.test(
    '503 агента: ручной ремонт без Pi и автоматическое продолжение после восстановления',
    async (t) => {
      const first = await submit(mhc, 'МХЦ', 'wait', 'Не печатает принтер у стойки')
      const urgent = await submit(mhc, 'МХЦ', 'manual', 'Не печатает принтер в другом кабинете')
      for (const n of [first.number, urgent.number]) {
        await until(
          'отказ агента до назначения',
          async () => (await receipt(mhc, n)).phase === 'analysis_retry',
        )
        assert.equal((await receipt(mhc, n)).route, null)
      }
      assert.ok(agent.state.routeFailures >= 2)
      assert.equal((await receiver.tasks()).length, 0)
      await open(anna, urgent.number)
      const form = composer(anna, urgent.number)
      await expect(thread(anna, urgent.number).locator('.wb-status')).toHaveText('Агент недоступен')
      const handoff = await waitForHandoff(anna, urgent.number, urgent.registeredAt)
      // The 503 leaves a saved ticket. An addition is optional and the author sees no catalogue.
      await expect(form.getByRole('combobox', { name: 'Кому', exact: true })).toHaveValue('dispatcher')
      await expect(form.getByRole('textbox', { name: 'Описание или дополнение' })).toHaveValue('')
      await expect(form.getByRole('combobox', { name: 'Шаблон формы' })).toHaveCount(0)
      await handoff.click()
      await until(
        'ручной разбор',
        async () => (await receipt(dispatcher, urgent.number)).phase === 'manual_review',
      )
      const held = await receipt(dispatcher, urgent.number)
      assert.equal(held.phase, 'manual_review')
      await open(elena, held.number)
      await dispatch(held.number, 'ИТ')
      assert.equal((await close(pavel, mhc, held.number)).decidedBy, 'dispatcher')
      agent.state.available = true // No new submission, no restart and no operator-triggered analysis.
      const recovered = await close(pavel, mhc, first.number)
      assert.equal(recovered.registeredAt, first.registeredAt)
      assert.equal(recovered.decidedBy, 'auto')
      assert.equal((await receiver.tasks()).length, 2)
      t.diagnostic(
        `${held.number}: закрыта вручную при 503. ${first.number}: повтор разбора → ИТ → в работе → закрыта. По одной задаче.`,
      )
    },
  )

  await t.test(
    'Два вопроса, черновик материала, публикация и второй выполненный заказ',
    async (t) => {
      assert.deepEqual(
        (await cards('/navigation')).map((c) => c.id),
        ['syringes'],
      )
      const n = (await submit(mhc, 'МХЦ', 'scissors', 'Нужны новые ножницы')).number
      const read = () => receipt(mhc, n)
      const answer = async (text: string) =>
        request(mhc, '/' + n + '/clarifications', {
          expectedVersion: (await read()).decisionVersion,
          text,
        })
      await until('первый вопрос', async () => (await read()).status === 'requested_info')
      const q1 = (await read()).currentQuestion
      assert.match(q1, /количество/iu)
      await answer('Количество — 3')
      await until('следующий вопрос', async () => {
        const r = await read()
        return r.status === 'requested_info' && r.currentQuestion !== q1
      })
      const q2 = (await read()).currentQuestion
      assert.match(q2, /вид/iu)
      assert.match(q2, /дат/iu)
      assert.doesNotMatch(q2, /колич/iu)
      assert.equal(agent.state.followingQuestion, q1)
      assert.equal((await read()).route, null)
      assert.ok(!(await receiver.tasks()).some((task) => task.ticket_id === n))
      await answer('Вид или характеристики — канцелярские\nК какой дате нужны — 2030-10-25')
      assert.equal((await close(ilya, mhc, n)).route, 'Эксплуатация')
      assert.equal(agent.state.followingQuestion, q2)
      const pending = (await cards('/cards')).filter((c) => c.title === scissors.title)
      assert.equal(pending.length, 1)
      assert.equal(pending[0].source, 'agent')
      assert.equal(pending[0].status, 'proposed')
      assert.ok(!(await cards('/navigation')).some((c) => c.id === pending[0].id))

      // No shared template yet. Another clinic can still finish its own order with Elena.
      const irina = await login('Администратор', /Ирина/, true)
      await button(irina, 'Новая заявка').click()
      const heading = irina.getByRole('heading', { level: 1 })
      const handoff = (await heading.locator('.wb-id-tag').innerText()).trim()
      assert.match(handoff, /^E\d+$/u)
      await expect(heading).toHaveText(`${handoff} Новая заявка`)
      const failures = agent.state.chatFailures
      agent.state.available = false
      try {
        const form = composer(irina, handoff)
        await form.getByRole('textbox', { name: 'Описание или дополнение' }).fill('Нужны ножницы')
        await form.getByRole('button', { name: 'Отправить', exact: true }).click()
        await until('чат сохранён при сбое', () => agent.state.chatFailures > failures)
        const saved = transcript(irina, handoff).locator('.tk-row.tk-mine .tk-balloon').filter({ hasText: 'Нужны ножницы' })
        await expect(saved.locator('header strong')).toHaveText('Автор заявки · Ирина · Вы → ИИ-помощник')
        const sentAt = (await saved.locator('time').getAttribute('datetime'))!
        await form.getByRole('combobox', { name: 'Кому' }).selectOption('dispatcher')
        // A new manual message can be sent immediately; only forwarding saved text waits.
        const addition = form.getByRole('textbox', { name: 'Описание или дополнение' })
        await addition.fill('Дополнение к заказу')
        await expect(form.getByRole('button', { name: 'Отправить', exact: true })).toBeEnabled()
        await addition.clear()
        const forward = await waitForHandoff(irina, handoff, sentAt)
        await forward.click()
        await expect(heading).toHaveText(`${handoff} Нужны ножницы`)
        await expect(thread(irina, handoff).locator('.wb-status')).toHaveText('У диспетчера на ручной обработке')
        await expect(transcript(irina, handoff).getByText('Нужны ножницы', { exact: true })).toHaveCount(1)
        await open(elena, handoff)
        const recipient = composer(elena, handoff).getByRole('combobox', {
          name: 'Кому',
          exact: true,
        })
        await recipient.selectOption('agent')
        await expect(
          composer(elena, handoff).getByRole('button', { name: 'Отправить', exact: true }),
        ).toBeVisible()
        await dispatch(handoff, 'message', 'Уточняю заказ.')
        const log = transcript(elena, handoff)
        const message = log.locator('.tk-row.tk-mine[data-history-phase="dispatcher_replied"] .tk-balloon')
        await expect(message).toContainText('Уточняю заказ.')
        await expect(message.locator('header strong')).toHaveText('Диспетчер · Елена · Вы')
        await dispatch(handoff, 'Уточнение', 'Какие ножницы, сколько и к какой дате?')
        await expect(log.locator('.tk-mine[data-history-phase="question_sent"] header strong')).toHaveText('Диспетчер · Елена · Вы → Автор заявки · Ирина')
        await expect
          .poll(async () => (await receipt(dispatcher, handoff)).status)
          .toBe('requested_info')
        const q = await receipt(dispatcher, handoff)
        const reply = await request(child, '/' + handoff + '/clarifications', {
          text: 'Офисные, две пары к 25 октября.',
          expectedVersion: q.decisionVersion,
        })
        assert.equal(reply.phase, 'manual_review')
        await expect(log.locator('.tk-row:not(.tk-mine)[data-history-phase="author_replied"] header strong')).toHaveText('Автор заявки · Ирина → Диспетчер')
        await dispatch(handoff, 'Эксплуатация', 'Заказ уточнён с Ириной.')
        assert.equal((await close(ilya, child, handoff)).decidedBy, 'dispatcher')
      } finally {
        agent.state.available = true
      }
      await button(elena, 'База знаний').click()
      const card = elena
        .getByRole('article')
        .filter({ has: elena.getByRole('heading', { name: scissors.title, exact: true }) })
      await expect(card).toContainText('Предложение помощника')
      await card.getByRole('button', { name: 'Проверить и опубликовать' }).click()
      await expect(card).toContainText('Опубликован')
      assert.ok((await cards('/navigation')).some((c) => c.id === pending[0].id))
      const next = await submit(
        child,
        'Детская',
        'again',
        'Нужны канцелярские ножницы\nВид или характеристики — офисные\nКоличество — 5\nК какой дате нужны — 2030-10-25',
      )
      assert.notEqual(next.number, n)
      assert.equal((await close(ilya, child, next.number)).route, 'Эксплуатация')
      assert.equal(agent.state.usedCard, pending[0].id)
      assert.equal((await cards('/cards')).filter((c) => c.title === scissors.title).length, 1)
      t.diagnostic(
        `${n}: «${q1}» → «${q2}» → заказ закрыт до публикации. ${handoff}: без общей формы — ручной заказ закрыт. ${next.number}: опубликованный шаблон → новый заказ закрыт.`,
      )
    },
  )

  await t.test(
    'Сохранённая реплика переживает 503; Олег подтверждает черновик, Илья закрывает заказ',
    async (t) => {
      const oleg = await login('Администратор', /Олег/)
      await button(oleg, 'Новая заявка').click()
      const heading = oleg.getByRole('heading', { level: 1 })
      const n = (await heading.locator('.wb-id-tag').innerText()).trim()
      await expect(heading).toHaveText(`${n} Новая заявка`)
      const form = composer(oleg, n)
      const input = form.getByRole('textbox', { name: 'Описание или дополнение' })
      const send = form.getByRole('button', { name: 'Отправить', exact: true })
      const failures = agent.state.chatFailures
      agent.state.available = false
      await input.fill('Нужны шприцы')
      await send.click()
      await until('503 в чате', () => agent.state.chatFailures > failures)
      await expect(form.getByRole('button', { name: 'Повторить запрос', exact: true })).toBeVisible()
      assert.equal((await fetch(api + '/' + n, { headers: { 'X-API-Key': rehab } })).status, 404)
      agent.state.available = true
      const log = transcript(oleg, n)
      await expect(log.locator('.tk-row.tk-mine .tk-balloon header strong')).toHaveText('Автор заявки · Олег · Вы → ИИ-помощник')
      await expect(log).toContainText('Какой вид, сколько штук и к какой дате?', {
        timeout: 30_000,
      })
      await expect(log.locator('.tk-row:not(.tk-mine) .tk-balloon').filter({ hasText: 'Какой вид, сколько штук и к какой дате?' }).locator('header strong')).toHaveText(`ИИ-помощник · Pi · ${agent.model} · medium → Автор заявки · Олег`)
      await expect(log.getByText('Нужны шприцы', { exact: true })).toHaveCount(1)
      await input.fill(
        'Вид шприцев — стандартные\nКоличество — 50\nК какой дате нужны — 2030-10-25',
      )
      await send.click()
      await expect(log).toContainText('Проверьте черновик.')
      await form.getByRole('button', { name: 'Зарегистрировать заявку', exact: true }).click()
      assert.equal((await close(ilya, rehab, n)).route, 'Эксплуатация')
      t.diagnostic(
        `${n}: сохранённая реплика → вопрос → черновик → зарегистрирована под тем же номером → заказ закрыт.`,
      )
    },
  )
})
