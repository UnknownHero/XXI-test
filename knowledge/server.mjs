import { normalizeFieldSpecs } from '../src/field-schema.ts'
import http from 'node:http'
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  unlinkSync,
  existsSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID, createHash, timingSafeEqual } from 'node:crypto'

const seed = new URL('./seeds/syringes.md', import.meta.url)
const fail = (status, message) => Object.assign(new Error(message), { status })
const keys = [
  'id',
  'title',
  'description',
  'fields',
  'fieldSpecs',
  'status',
  'source',
  'version',
  'updatedAt',
]
const unsafe = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u
const isLine = (s, max) =>
  typeof s === 'string' && !unsafe.test(s) && s.trim().length > 0 && s.length <= max

function input(value, previous = []) {
  if (
    !isLine(value?.title, 100) ||
    !isLine(value.description, 600) ||
    !Array.isArray(value.fields) ||
    !value.fields.length ||
    value.fields.length > 12 ||
    !value.fields.every((s) => isLine(s, 100))
  ) {
    throw fail(400, 'Проверьте название, описание и список обязательных полей.')
  }
  const fields = value.fields.map((s) => s.trim())
  if (new Set(fields.map((s) => s.toLocaleLowerCase('ru'))).size !== fields.length)
    throw fail(400, 'Поля должны различаться.')
  let fieldSpecs
  try {
    fieldSpecs = normalizeFieldSpecs(fields, value.fieldSpecs, previous)
  } catch (e) {
    throw fail(400, e.message)
  }
  return { title: value.title.trim(), description: value.description.trim(), fields, fieldSpecs }
}
function encode(card) {
  return [
    '---',
    ...keys.map((k) => k + ': ' + JSON.stringify(card[k])),
    '---',
    '# ' + card.title,
    '',
    card.description,
    '',
    '## Необходимые сведения',
    '',
    ...card.fields.map((f) => '- ' + f),
    '',
  ].join('\n')
}
function decode(raw) {
  const block = /^---\n([\s\S]*?)\n---\n/u.exec(raw)
  if (!block) throw Error('Invalid knowledge card')
  const card = Object.fromEntries(
    block[1].split('\n').map((line) => {
      const i = line.indexOf(': ')
      return [line.slice(0, i), JSON.parse(line.slice(i + 2))]
    }),
  )
  card.fieldSpecs = normalizeFieldSpecs(card.fields, card.fieldSpecs)
  return card
}
function save(file, text) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  writeFileSync(tmp, text, { mode: 0o600 })
  try {
    renameSync(tmp, file)
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp)
  }
}
const digest = (s) => createHash('sha256').update(s).digest()
export function createKnowledgeServer({ dir, key = '' }) {
  const cardsDir = join(dir, 'cards')
  const publishedDir = join(dir, 'published')
  mkdirSync(cardsDir, { recursive: true })
  mkdirSync(publishedDir, { recursive: true })
  const safeId = /^[a-z0-9][a-z0-9-]{0,80}$/u
  const path = (id) => join(cardsDir, id + '.md')
  const publishedPath = (id) => join(publishedDir, id + '.md')
  function published(card) {
    if (card.status === 'verified') return card
    const file = publishedPath(card.id)
    return existsSync(file) ? decode(readFileSync(file, 'utf8')) : null
  }
  const view = (card) => ({ ...card, publishedVersion: published(card)?.version ?? null })
  function all() {
    return readdirSync(cardsDir)
      .filter((f) => f.endsWith('.md'))
      .sort()
      .map((f) => decode(readFileSync(join(cardsDir, f), 'utf8')))
  }
  function index() {
    const rows = ['# Навигация по базе знаний', '']
    const cards = all()
    for (const [status, title] of [
      ['verified', 'Проверенные шаблоны'],
      ['proposed', 'На проверке'],
    ]) {
      rows.push('## ' + title, '')
      for (const card of cards) {
        const c = status === 'verified' ? published(card) : card.status === 'proposed' ? card : null
        if (!c) continue
        const folder = status === 'verified' && card.status === 'proposed' ? 'published' : 'cards'
        rows.push(
          '- [' + c.title.replace(/[\\\[\]]/gu, '\\$&') + '](' + folder + '/' + c.id + '.md)',
        )
      }
      rows.push('')
    }
    save(join(dir, 'INDEX.md'), rows.join('\n'))
  }
  // The checked links in INDEX.md define which full Markdown cards Pi may read.
  function navigation() {
    const lines = readFileSync(join(dir, 'INDEX.md'), 'utf8').split('\n')
    let verified = false
    const result = []
    const seen = new Set()
    for (const line of lines) {
      if (line.startsWith('## ')) {
        verified = line === '## Проверенные шаблоны'
        continue
      }
      if (!verified) continue
      const link = /^[-] \[.*\]\((cards|published)\/([a-z0-9][a-z0-9-]{0,80})\.md\)$/u.exec(line)
      if (!link || seen.has(link[2]) || !existsSync(path(link[2]))) continue
      const canonical = get(link[2])
      const current = published(canonical)
      const allowed = canonical.status === 'verified' ? 'cards' : 'published'
      if (!current || link[1] !== allowed) continue
      seen.add(current.id)
      result.push(current)
    }
    return result
  }
  const oldMarker = join(dir, '.initialized')
  if (
    !existsSync(join(dir, 'INDEX.md')) &&
    !existsSync(oldMarker) &&
    !existsSync(path('syringes'))
  ) {
    save(path('syringes'), readFileSync(seed, 'utf8'))
  }
  // Upgrade only the exact bundled v1 file. A human edit to the Markdown
  // (including its prose), an unpublished revision, and deleted cards survive.
  const bundled = readFileSync(seed, 'utf8')
  const former = bundled.replace(/^fieldSpecs:.*\n/mu, '')
  for (const file of [path('syringes'), publishedPath('syringes')])
    if (existsSync(file) && readFileSync(file, 'utf8') === former) save(file, bundled)
  index()
  if (existsSync(oldMarker)) unlinkSync(oldMarker)
  function get(id) {
    if (!safeId.test(id) || !existsSync(path(id))) throw fail(404, 'Шаблон не найден.')
    return decode(readFileSync(path(id), 'utf8'))
  }
  function persist(card) {
    save(path(card.id), encode(card))
    index()
    return view(card)
  }
  const version = (body, card) => {
    if (body.version !== card.version) throw fail(409, 'Шаблон изменился. Обновите страницу.')
  }
  return http.createServer(async (req, res) => {
    const send = (status, value) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end(JSON.stringify(value))
    }
    try {
      const url = new URL(req.url, 'http://knowledge')
      if (req.method === 'GET' && url.pathname === '/health') return send(200, { ok: true })
      if (
        key &&
        !timingSafeEqual(digest(String(req.headers['x-knowledge-key'] ?? '')), digest(key))
      )
        throw fail(401, 'Требуется сервисный ключ.')
      if (req.method === 'GET' && url.pathname === '/navigation') return send(200, navigation())
      const [, base, id, action, ...extra] = url.pathname.split('/')
      if (base !== 'cards' || extra.length) throw fail(404, 'Маршрут не найден.')
      if (req.method === 'GET' && !action) return send(200, id ? view(get(id)) : all().map(view))
      if (!req.headers['content-type']?.startsWith('application/json'))
        throw fail(415, 'Требуется JSON.')
      let n = 0
      const chunks = []
      for await (const chunk of req) {
        n += chunk.length
        if (n > 32768) throw fail(413, 'Запрос слишком длинный.')
        chunks.push(chunk)
      }
      let body
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        throw fail(400, 'Некорректный JSON.')
      }
      if (!body || typeof body !== 'object' || Array.isArray(body))
        throw fail(400, 'Требуется объект.')
      if (!id && req.method === 'POST') {
        const data = input(body)
        const source = body.source === 'agent' ? 'agent' : 'human'
        const normalize = (s) => s.toLocaleLowerCase('ru').replace(/\s+/gu, ' ').trim()
        const existent = all().find((c) => normalize(c.title) === normalize(data.title))
        if (existent) {
          if (source === 'agent') return send(200, view(existent))
          throw fail(409, 'Шаблон с таким названием уже существует.')
        }
        return send(
          201,
          persist({
            ...data,
            id: randomUUID(),
            source,
            status: 'proposed',
            version: 1,
            updatedAt: new Date().toISOString(),
          }),
        )
      }
      const card = get(id ?? '')
      version(body, card)
      if (req.method === 'DELETE' && !action) {
        unlinkSync(path(id))
        if (existsSync(publishedPath(id))) unlinkSync(publishedPath(id))
        index()
        return send(200, { ok: true })
      }
      let changes
      if (req.method === 'PATCH' && !action) {
        changes = { ...input(body, card.fieldSpecs), status: 'proposed' }
        if (
          all().some(
            (c) =>
              c.id !== id &&
              c.title.toLocaleLowerCase('ru') === changes.title.toLocaleLowerCase('ru'),
          )
        )
          throw fail(409, 'Шаблон с таким названием уже существует.')
        if (card.status === 'verified') save(publishedPath(id), encode(card))
      } else if (req.method === 'POST' && action === 'verify') changes = { status: 'verified' }
      else throw fail(404, 'Маршрут не найден.')
      const saved = persist({
        ...card,
        ...changes,
        version: card.version + 1,
        updatedAt: new Date().toISOString(),
      })
      if (saved.status === 'verified' && existsSync(publishedPath(id)))
        unlinkSync(publishedPath(id))
      return send(200, saved)
    } catch (e) {
      send(e.status || 500, { error: e.status ? e.message : 'Сервис базы знаний недоступен.' })
    }
  })
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createKnowledgeServer({
    dir: process.env.KNOWLEDGE_DIR || '/data/knowledge',
    key: process.env.KNOWLEDGE_KEY,
  }).listen(Number(process.env.KNOWLEDGE_PORT || 4191), '0.0.0.0')
}
