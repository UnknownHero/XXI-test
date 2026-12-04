import { test, expect, type Locator } from '@playwright/test'

test('Подписка ChatGPT · реальный диалог Pi, уточнение, квитанция и разбор заявки', async ({
  page,
}, testInfo) => {
  test.setTimeout(300_000)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const form = page.getByRole('form', { name: 'Сообщение автора' })
  const composer = form.getByRole('textbox', { name: 'Описание или дополнение' })
  async function awaitTurn(target: Locator) {
    const retry = form.getByRole('button', { name: 'Повторить запрос', disabled: false })
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(target.or(retry).first()).toBeVisible({ timeout: 100_000 })
      if (await target.isVisible()) return
      if (attempt === 2) throw Error('Pi не ответил на сохранённую реплику после двух повторов.')
      await retry.click()
      await expect(retry).toHaveCount(0)
    }
  }
  await page.goto('/')
  await page.getByRole('button', { name: /Анна.*МХЦ/ }).click()
  await button('Новая заявка').click()
  const transcript = page.getByRole('log')
  const replies = transcript.getByText(/^ИИ-помощник[^→]*gpt-6-luna[^→]*→\s*Автор заявки/iu)
  const confirm = form.getByRole('button', { name: 'Зарегистрировать заявку', exact: true })
  async function sendTurn(text: string) {
    const next = await replies.count()
    const mode = form.getByLabel('Способ ответа', { exact: true })
    if (await mode.isVisible()) await mode.selectOption('text')
    await composer.fill(text)
    await form.getByRole('button', { name: 'Отправить', exact: true }).click()
    await awaitTurn(replies.nth(next))
  }
  await sendTurn('У нас что-то случилось.')
  await expect(confirm).toHaveCount(0)
  await sendTurn(
    'На стойке выдачи справок в МХЦ устройство для вывода документов на бумагу берёт лист, но оставляет его чистым. Нужен специалист.',
  )
  if (!(await confirm.isVisible())) {
    await sendTurn(
      'Да, принтер на стойке выдачи справок в МХЦ печатает пустые листы. Нужна проверка и восстановление печати. Марка и инвентарный номер мне неизвестны, других сведений нет. Подготовьте заявку с этими фактами.',
    )
  }
  await expect(
    confirm,
    'После уточнения симптома, места и нужной помощи должен появиться черновик.',
  ).toBeVisible({ timeout: 5000 })
  await testInfo.attach('Диалог с Pi и подготовленный черновик', {
    body: await page.screenshot(),
    contentType: 'image/png',
  })
  const conversation = await transcript.innerText()
  await confirm.click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/^E\d+ (?!Новая заявка$).+/u)
  await expect(page.locator('[data-history-phase="recommendation_ready"]')).toContainText('ИТ', {
    timeout: 120_000,
  })
  await page.getByText('Техническая диагностика', { exact: true }).click()
  await expect(page.locator('.tc-call').first()).toBeVisible()
  await expect(page.locator('.tc-diag-body')).toContainText('gpt-6-luna')
  await expect(
    page.locator('.tc-diag-body .tc-metric').filter({ hasText: 'Стоимость агента' }).locator('dd'),
  ).toContainText('₽')
  await testInfo.attach('Ответы Pi на учебной переписке', {
    body: conversation,
    contentType: 'text/plain',
  })
  await testInfo.attach('Диагностика модели и стоимость', {
    body: await page.screenshot(),
    contentType: 'image/png',
  })
})
