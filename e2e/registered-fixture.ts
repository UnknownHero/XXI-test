import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'

const clinics = { admin_mhc: 'МХЦ', admin_child: 'Детская' } as const

export function registration({ text, eventKey = randomUUID(), account = 'admin_mhc' }: {
  text: string
  eventKey?: string
  account?: keyof typeof clinics
}) {
  const keyFile = join(tmpdir(), `clinic-browser-keys-${process.env.E2E_PORT || '48271'}.json`)
  const keys = JSON.parse(readFileSync(keyFile, 'utf8'))
  return {
    headers: { 'X-API-Key': String(keys[account]), 'Content-Type': 'application/json' },
    data: { clinic: clinics[account], eventId: eventKey, text },
  }
}

export async function seedRegistered(page: Page, input: Parameters<typeof registration>[0]) {
  const request = registration(input)
  const response = await page.request.post('/api/v1/requests', request)
  expect([200, 201]).toContain(response.status())
  const { receipt, duplicate } = await response.json()
  expect(receipt).toMatchObject({ clinic: request.data.clinic, eventId: request.data.eventId, number: expect.stringMatching(/^E\d+$/) })
  expect(duplicate).toBe(response.status() === 200)
  return { number: receipt.number as string, duplicate: duplicate as boolean }
}

export async function openTicket(page: Page, number: string) {
  const nav = page.getByRole('navigation', { name: 'Разделы' })
  const recent = nav.locator(`button[data-number="${number}"]`)
  if (await recent.isVisible()) await recent.click()
  else {
    await nav.getByRole('button', { name: 'Все заявки', exact: true }).click()
    await page.getByRole('searchbox', { name: 'Поиск заявок' }).fill(number)
    await page.getByRole('region', { name: 'Список заявок' }).locator(`button[data-number="${number}"]`).click()
  }
  await expect(page.getByRole('heading', { level: 1 }).locator('.wb-id-tag')).toHaveText(number)
}
