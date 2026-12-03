import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeFieldSpecs,
  fieldSpecsFor,
  validateFormFields,
  extractFormFields,
  fieldAnswersText,
} from '../src/field-schema.ts'
import { createKnowledgeServer } from './server.mjs'
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const seed = { id: 'syringes', fields: ['К какой дате нужны', 'Вид шприцев', 'Количество'] }
const now = new Date('2026-12-03T08:00:00Z')
test('Поля шприцев нормализуются независимо: верные сведения сохранены, неверные получают причину', () => {
  const text = 'Нужны шприцы. К пятнице, 25 стандартных шприцев'
  const a = extractFormFields(seed, text, now)
  assert.deepEqual(
    { ...a.answers },
    { 'К какой дате нужны': '2026-12-04', Количество: '25', 'Вид шприцев': 'стандартных' },
  )
  assert.deepEqual(a.missingFields, [])
  assert.match(extractFormFields(seed, 'Количество -5', now).errors.Количество, /Минимальное/)
  assert.match(extractFormFields(seed, 'Нужно −5 шприцев', now).errors.Количество, /Минимальное/)
  const bad = extractFormFields(
    seed,
    'К какой дате нужны — 31.02.2027\nВид шприцев — 5 мл\nКоличество — -2',
    now,
  )
  assert.deepEqual({ ...bad.answers }, { 'Вид шприцев': '5 мл' })
  assert.deepEqual(bad.missingFields, ['К какой дате нужны', 'Количество'])
  assert.match(bad.errors.Количество, /Минимальное/)
  assert.match(bad.errors['К какой дате нужны'], /дату/)
  assert.deepEqual({ ...extractFormFields(seed, 'Нужны 2.5 мл', now).errors }, {})
  assert.equal(
    validateFormFields(seed, { Количество: '0,5' }, now).errors.Количество,
    'Введите целое число.',
  )
  assert.equal(
    validateFormFields(seed, { 'К какой дате нужны': '29.02.2028' }, now).answers[
      'К какой дате нужны'
    ],
    '2028-02-29',
  )
  assert.equal(
    extractFormFields(seed, 'Количество — 20 шт\nКоличество — -5 шт', now).answers.Количество,
    undefined,
  )
})
const fields = ['Описание', 'Подробности', 'Размер', 'Цвет', 'Назначение', 'День']
const form = {
  fields,
  fieldSpecs: [
    { label: 'Описание', type: 'text', required: false },
    { label: 'Подробности', type: 'textarea' },
    { label: 'Размер', type: 'number', min: 0, max: 10 },
    { label: 'Цвет', type: 'select', options: ['Белый', 'Синий'] },
    { label: 'Назначение', type: 'multiselect', options: ['А; Б', 'С'] },
    { label: 'День', type: 'date' },
  ],
}
test('Все типы, проверка выбора, границы и воспроизводимый многострочный ответ', () => {
  const v = validateFormFields(
    form,
    {
      Подробности: 'Один\nДва',
      Размер: '02,5',
      Цвет: 'Белый',
      Назначение: ['С', 'А; Б', 'С'],
      День: 'завтра',
    },
    now,
  )
  assert.deepEqual(v.missingFields, [])
  assert.equal(v.answers.Размер, '2.5')
  assert.equal(v.answers.День, '2026-12-04')
  assert.equal(v.answers.Назначение, '["А; Б","С"]')
  const restored = extractFormFields(form, fieldAnswersText(form, v.answers), now)
  assert.deepEqual({ ...restored.answers }, { ...v.answers })
  const bad = validateFormFields(
    form,
    { Подробности: 'есть', Размер: 11, Цвет: 'Чёрный', Назначение: ['Д'], Лишнее: 'x' },
    now,
  )
  assert.match(bad.errors.Размер, /Максимальное/)
  assert.ok(bad.errors.Цвет && bad.errors.Назначение && bad.errors.Лишнее)
  assert.equal(bad.errors.День, undefined)
  assert.ok(bad.missingFields.includes('День'))
  assert.deepEqual(fieldSpecsFor({ fields: ['Старое'] }), [{ label: 'Старое', type: 'text' }])
  assert.throws(
    () => normalizeFieldSpecs(['x'], [{ label: 'x', type: 'select', options: ['Да', 'да'] }]),
    /повторяются/,
  )
  assert.throws(
    () => normalizeFieldSpecs(['x'], [{ label: 'x', type: 'number', min: 2, max: 1 }]),
    /минимум/,
  )
})
test('Существующий v1 seed получает типы один раз; ручная правка файла не переписывается', async () => {
  const bundled = await readFile(new URL('./seeds/syringes.md', import.meta.url), 'utf8')
  const old = bundled.replace(/^fieldSpecs:.*\n/mu, '')
  for (const edited of [false, true]) {
    const dir = await mkdtemp(join(tmpdir(), 'clinic-typed-seed-'))
    try {
      await mkdir(join(dir, 'cards'))
      const file = join(dir, 'cards', 'syringes.md')
      const original = old + (edited ? '\nАвторское пояснение.\n' : '')
      await writeFile(file, original)
      createKnowledgeServer({ dir })
      assert.equal(await readFile(file, 'utf8'), edited ? original : bundled)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
})
