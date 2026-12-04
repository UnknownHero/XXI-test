import { expect, test, type Page } from '@playwright/test'

const exact = (name: string) => ({ name, exact: true })
const button = (page: Page, name: string) => page.getByRole('button', exact(name))

// Stop the next poll before it reaches the server. An earlier in-flight response
// cannot overtake it: useResource schedules its next poll only after completion.
function gate() {
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  return { held: false, wait, release }
}

for (const formDraft of [false, true]) {
  test(`Опции нового вопроса не отправляют ${formDraft ? 'скрытый текст прежней формы' : 'черновик прежнего вопроса'}`, async ({
    page,
    browser,
  }) => {
    const desk = await browser.newPage()
    const detail = gate(),
      options = gate()
    try {
      await page.goto('/')
      await page.getByRole('button', { name: /Анна.*МХЦ/ }).click()
      await button(page, 'Новая заявка').click()
      const number = (await page.locator('.wb-thread .wb-id-tag').innerText()).trim()
      const author = page.getByRole('form', exact('Сообщение автора'))
      const to = author.getByRole('combobox', exact('Кому'))
      const text = author.getByRole('textbox', exact('Описание или дополнение'))
      const mode = author.getByRole('combobox', exact('Способ ответа'))
      const send = author.getByRole('button', exact('Отправить'))
      await to.selectOption('dispatcher')
      await text.fill('Нужны материалы для отделения')
      await send.click()
      await expect(page.locator('main [data-current-phase]')).toHaveAttribute(
        'data-current-phase',
        'manual_review',
      )

      await desk.goto('/')
      await button(desk, 'Диспетчер').click()
      await desk.getByRole('button', { name: /Елена/ }).click()
      await desk.getByRole('navigation').locator(`button[data-number="${number}"]`).click()
      const decision = desk.getByRole('form', exact(`Ответ в диалоге ${number}`))
      const action = decision.getByRole('combobox', exact('Кому'))
      const issue = decision.getByRole('button', exact('Отправить'))
      const log = desk.getByRole('log', exact('Переписка по заявке'))
      const answers = log.locator('[data-history-phase="author_replied"]')
      const a = 'Заполните форму «Заказ шприцев»',
        b = 'Куда доставить материалы?'
      await action.selectOption('Уточнение')
      await decision.getByRole('combobox', exact('Способ ответа')).selectOption('form')
      await decision.getByRole('combobox', exact('Шаблон формы')).selectOption('syringes')
      await issue.click()
      await expect(author).toContainText(a)
      await to.selectOption('dispatcher')
      await expect(mode).toHaveValue('form')
      await mode.selectOption('text')
      const stale = 'Описание для первого вопроса',
        fresh = 'Для второго вопроса: в кабинет 12.'
      await text.fill(stale)
      if (formDraft) {
        await mode.selectOption('form')
        await author.getByLabel('К какой дате нужны', { exact: true }).fill('2030-12-15')
        await author
          .getByRole('textbox', exact('Вид шприцев'))
          .fill('Черновик полей первого вопроса')
        await author.getByRole('spinbutton', exact('Количество')).fill('4')
        await expect(text).toHaveCount(0)
      }
      await expect(send).toBeEnabled()

      const writes: string[] = []
      page.on('request', (r) => {
        const body = r.postData() ?? ''
        if (/\b(manualFormSubmit|clarify|manual|confirmChat)\b/.test(body)) writes.push(body)
      })
      await page.route('**/*', async (route) => {
        const body = route.request().postData() ?? ''
        const poll = /\bmanualFormOptions\b/.test(body)
          ? options
          : /\bdetail\b/.test(body)
            ? detail
            : null
        if (poll) {
          poll.held = true
          await poll.wait
        }
        await route.continue()
      })
      await expect.poll(() => options.held && detail.held).toBe(true)
      await action.selectOption('take')
      await decision.getByRole('button', exact('Взять в работу')).click()
      await action.selectOption('Уточнение')
      await decision.getByRole('textbox', exact('Вопрос автору')).fill(b)
      await issue.click()
      const questions = log.locator('[data-history-phase="question_sent"]')
      await expect(questions).toHaveCount(2)
      await expect(questions.first()).toContainText(a)
      await expect(questions.last()).toContainText(b)

      // Only B's real options reach the author. A's question is still displayed.
      const nextOptions = page.waitForResponse((r) =>
        /\bmanualFormOptions\b/.test(r.request().postData() ?? ''),
      )
      options.release()
      const revisionB = (await (await nextOptions).text()).match(/requested_info:\d+(?=")/)?.[0]
      expect(revisionB).toBeTruthy() // B has no form/hash, unlike A.
      if (formDraft) await expect(mode).toHaveValue('')
      else await expect(mode).toHaveCount(0)
      await expect(author).toContainText(a)
      await expect(author).not.toContainText(b)
      await author.evaluate((el) => (el as HTMLFormElement).requestSubmit())
      await expect(send).toBeDisabled()
      await expect(answers).toHaveCount(0)

      detail.release()
      await expect(author).toContainText(b)
      await expect(to).toHaveValue('')
      await to.selectOption('dispatcher')
      if (formDraft) {
        await expect(author).toContainText('Черновик полей первого вопроса')
        await expect(text).toHaveCount(0)
        await expect(send).toBeDisabled()
        await mode.selectOption('text')
      }
      await expect(text).toHaveValue(stale)
      await text.fill(fresh)
      expect(writes).toEqual([])
      await send.click()
      await expect(answers).toHaveCount(1)
      await expect(answers).toContainText('→ Диспетчер')
      await expect(answers.getByText(fresh, { exact: true })).toBeVisible()
      expect(writes).toHaveLength(1)
      expect(writes[0]).toContain(JSON.stringify(revisionB))
      expect(writes[0]).not.toContain(stale)
    } finally {
      options.release()
      detail.release()
      await desk.close()
    }
  })
}
