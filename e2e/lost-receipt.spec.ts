import { expect, test } from '@playwright/test'
import { openTicket, registration, seedRegistered } from './registered-fixture'

test('После потери HTTP-квитанции повтор внешнего события открывает единственную заявку', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /Анна.*МХЦ/ }).click()
  const text = 'Проверка квитанции: принтер 472'
  const { headers, data } = registration({ text })
  let committedNumber = ''
  // Forward the real request under the clinic's integration key. Drop only the response.
  await page.route('**/api/v1/requests', async route => {
    const response = await route.fetch({ headers: { ...route.request().headers(), ...headers } })
    expect(response.status()).toBe(201)
    const { receipt, duplicate } = await response.json()
    expect(duplicate).toBe(false)
    committedNumber = receipt.number
    await route.abort('connectionreset')
  }, { times: 1 })
  await expect(page.evaluate(async payload => {
    await fetch('/api/v1/requests', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })
  }, data)).rejects.toThrow(/fetch/i)
  await page.reload()
  const replay = await seedRegistered(page, { eventKey: data.eventId, text })
  expect(replay).toEqual({ duplicate: true, number: committedNumber })
  await openTicket(page, replay.number)
  const registered = page.getByRole('log').locator('[data-history-phase="registered"]')
  await expect(registered).toHaveCount(1)
  await expect(page.getByRole('log').getByText(text, { exact: true })).toHaveCount(1)
})
