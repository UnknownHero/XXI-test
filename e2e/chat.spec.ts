import { expect, test } from '@playwright/test'

test('Диалог резервирует номер, появляется в меню один раз и после регистрации остаётся доступен', async ({
  page,
}) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const form = page.locator('.wb-thread ~ form.reply-card[data-composer-for][aria-label="Сообщение автора"]')
  const recipient = form.getByRole('combobox', { name: 'Кому', exact: true })
  const composer = form.getByRole('textbox', { name: 'Описание или дополнение' })
  await page.goto('/')
  await page.getByRole('button', { name: /Олег.*Реабилитация/ }).click()
  await button('Начать диалог').click()
  const draft = page.locator('button[data-inbox-kind="chat"]').first()
  await expect(draft).toBeVisible()
  const number = await draft.getAttribute('data-number')
  expect(number).toMatch(/^E\d+$/)
  await expect(form).toHaveAttribute('data-composer-for', number!)
  const row = page.locator('button[data-number="' + number + '"]')
  const issue = 'В кабинете опять проблема.'
  await expect(recipient).toHaveValue('agent')
  for (const [department, label] of [
    ['ИТ', 'Запросить ИТ'],
    ['Эксплуатация', 'Запросить Эксплуатацию'],
  ]) {
    await recipient.selectOption(department)
    await expect(form.getByRole('button', { name: label, exact: true })).toBeVisible()
  }
  await recipient.selectOption('agent')
  await composer.fill(issue)
  await form.getByRole('button', { name: 'Отправить помощнику', exact: true }).click()
  await expect(page.getByRole('log')).toContainText('Что именно произошло?')
  await expect(
    form.getByRole('button', { name: 'Отправить помощнику', exact: true }),
  ).toBeDisabled()
  const more = 'В кабинете 12 монитор погас при включении.'
  await composer.fill(more)
  await form.getByRole('button', { name: 'Отправить помощнику', exact: true }).click()
  const register = form.getByRole('button', { name: 'Зарегистрировать заявку', exact: true })
  await expect(register).toBeEnabled()
  await expect(form.locator('[type="submit"]')).toHaveCount(1)
  await register.click()
  await expect(page.getByRole('heading', { name: 'Карточка заявки' })).toBeVisible()
  const transcript = page.getByRole('log', { name: 'Переписка по заявке' })
  await expect(transcript).toContainText('Что именно произошло?')
  await expect(transcript.getByText(more, { exact: true })).toBeVisible()
  await expect(transcript.getByText(`${issue}\n${more}`, { exact: true })).toBeVisible()
  await expect(transcript).toContainText('Квитанция ' + number)
  await expect(transcript).not.toContainText('Её статус доступен в списке заявок.')
  await expect(composer).toHaveCount(0)
  await expect(row).toHaveAttribute('data-inbox-kind', 'ticket')
  await expect(row).toHaveCount(1)
  await page.reload()
  await row.click()
  await expect(transcript).toContainText(more)
  await expect(page.getByRole('heading', { name: 'Карточка заявки' })).toBeVisible()
  await expect(page.getByRole('form', { name: 'Сообщение автора' })).toHaveCount(0)
  await expect(page.locator(`.tk-thread ~ .reply-card[data-composer-for="${number}"]`)).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Отправить в службу · / })).toHaveCount(0)
  await page.getByText('Техническая диагностика', { exact: true }).click()
  await expect(page.locator('.tc-diag-body')).toBeVisible()
  await button('Сменить сотрудника').click()
  await page.getByRole('button', { name: /Лев.*Диагностика/ }).click()
  await expect(row).toHaveCount(0)
})
