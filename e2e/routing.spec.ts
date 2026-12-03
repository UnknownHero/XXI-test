import { test, expect } from '@playwright/test'
import { matchingCard } from '../src/typed-turn'
import { suggest } from '../src/engine/routing'

test('Изменение условий · ИТ обслуживает ИБП у стойки; смешанный запрос требует уточнения', () => {
  expect(suggest('ИБП пищит у стойки').route).toBe('ИТ')
  expect(suggest('У стойки пищит ИБП и протекает кран').route).toBe('Уточнение')
  expect(suggest('Не печатает принтер регистратуры').route).toBe('ИТ')
  expect(suggest('Протекает кран в подсобке').route).toBe('Эксплуатация')
  expect(suggest('В кабинете опять проблема').route).toBe('Уточнение')
})

test('Общее слово не привязывает сбой принтера к форме поставки; предметные совпадения сохраняются', () => {
  const supply = { id: 'supply', title: 'Проверка поставки учебных форм' }
  const printer = { id: 'printer', title: 'Принтер' }
  const toner = { id: 'toner', title: 'Заказ картриджей' }
  const ups = { id: 'ups', title: 'ИБП' }
  const fault = 'Не работает принтер у стойки. Техническая проверка.'
  expect(matchingCard([supply], fault)).toBeUndefined()
  expect(
    suggest(fault, undefined, [{ ...supply, fields: ['Кабинет', 'Количество'] }]),
  ).toMatchObject({ route: 'ИТ', responder: 'service' })
  expect(matchingCard([supply], 'Нужны учебные формы')).toBe(supply)
  expect(matchingCard([supply, printer], fault)).toBe(printer)
  expect(matchingCard([ups], 'У стойки пищит ИБП')).toBe(ups)
  expect(matchingCard([toner], 'Нужна партия картриджей')).toBe(toner)
  expect(matchingCard([supply], fault, 'supply')).toBe(supply)
  expect(matchingCard([printer, { ...printer, id: 'another' }], fault)).toBeUndefined()
})

test('Известные службы получают обычные заявки без карточки знаний', () => {
  for (const [text, route] of [
    ['Закончился тонер у принтера регистратуры', 'ИТ'],
    ['Не открывается МИС на стойке', 'ИТ'],
    ['Нужно пополнить запас бахил на входе', 'Эксплуатация'],
    ['В подсобку нужны перчатки и салфетки', 'Эксплуатация'],
  ]) {
    expect(suggest(text)).toMatchObject({ route, responder: 'service', needsReview: false })
  }
  expect(suggest('Кто согласует оплату счёта?')).toMatchObject({ responder: 'dispatcher', needsReview: true })
})
