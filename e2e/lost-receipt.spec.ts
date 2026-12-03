import { test, expect } from '@playwright/test'

test('Обычная форма восстанавливает исходное событие после коммита без HTTP-квитанции', async ({
  page,
}) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Анна.*МХЦ/ }).click()
  const text = 'Проверка квитанции: принтер 472'
  await page.getByText('Внешнее событие', { exact: true }).click()
  const key = page.getByRole('textbox', { name: 'Идентификатор события' })
  await expect(key).toHaveValue(/^E\d+$/)
  const original = await key.inputValue()
  // The actual server commits. Only the return leg to the browser is lost.
  let committed = false
  await page.route('**/*', async (route) => {
    if (
      !committed &&
      route.request().method() === 'POST' &&
      route.request().postData()?.includes('472')
    ) {
      const answer = await route.fetch()
      expect(answer.ok()).toBe(true)
      committed = true
      return route.abort('connectionreset')
    }
    return route.continue()
  })
  await page.getByLabel('Что произошло?').fill(text)
  await page.getByRole('button', { name: 'Зарегистрировать заявку' }).click()
  await expect.poll(() => committed).toBe(true)
  await page.reload()
  await expect(page.getByLabel('Что произошло?')).toHaveValue(text, { timeout: 5000 })
  await page.getByText('Внешнее событие', { exact: true }).click()
  await expect(key).toHaveValue(original)
  await page.getByRole('button', { name: 'Зарегистрировать заявку' }).click()
  await expect(page.getByRole('heading', { name: 'Заявка была принята ранее' })).toBeVisible()
  await expect(key).not.toHaveValue(original)
  await expect(page.getByLabel('Что произошло?')).toHaveValue('')
})
