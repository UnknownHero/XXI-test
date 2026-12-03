import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { TestContext } from 'node:test'

// Stand-in only for the Pi HTTP service. Never contacts a model, queue or catalogue.
export const scissors = {
  title: 'Заказ канцелярских ножниц',
  description: 'Снабжение клиники канцелярскими ножницами.',
  fields: ['Вид или характеристики', 'Количество', 'К какой дате нужны'],
  fieldSpecs: [
    { label: 'Вид или характеристики', type: 'text', required: true },
    { label: 'Количество', type: 'number', required: true, min: 1, integer: true },
    { label: 'К какой дате нужны', type: 'date', required: true },
  ],
}

export async function storyAgent(t: TestContext) {
  const state = {
    available: false,
    routeFailures: 0,
    chatFailures: 0,
    usedCard: '',
    followingQuestion: '',
  }
  const model = 'story-double'
  const server = createServer(async (req, res) => {
    const send = (status: number, body: object) => {
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    }
    if (req.url === '/health') return send(200, { ok: true, ready: true })
    if (req.method !== 'POST' || !['/route', '/chat'].includes(req.url ?? '')) return send(404, {})
    if (req.headers['x-agent-key'] !== 'story-agent') return send(401, {})
    if (!state.available) {
      if (req.url === '/chat') state.chatFailures++
      else state.routeFailures++
      return send(503, { code: 'PROVIDER_UNAVAILABLE' })
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    const metadata = { provider: 'openai-codex', model, thinking: 'medium' }
    if (req.url === '/chat') {
      const messages = body.messages.filter((m: { role: string }) => m.role === 'user')
      const complete = messages.length > 1
      return send(200, {
        ...metadata,
        title: 'Заказ шприцев',
        draft: complete ? messages.map((m: { text: string }) => m.text).join('\n') : null,
        reply: complete ? 'Проверьте черновик.' : 'Какой вид, сколько штук и к какой дате?',
        templateId: null,
        proposal: null,
        missingFields: [],
      })
    }
    const order = /ножниц/u.test(body.text)
    const published =
      order && body.knowledge?.cards.find((c: { title: string }) => c.title === scissors.title)
    if (published) state.usedCard = published.id
    if (order && body.lastQuestion) state.followingQuestion = body.lastQuestion
    const ask = order && !body.text.includes('2030-10-25')
    const service = order || /шприц/u.test(body.text) ? 'Эксплуатация' : 'ИТ'
    send(200, {
      ...metadata,
      route: ask ? 'Уточнение' : service,
      responder: ask ? 'applicant' : 'service',
      reply: ask
        ? body.lastQuestion
          ? 'Какой вид и к какой дате?'
          : 'Какой вид, сколько штук и к какой дате?'
        : 'Передайте заказ или ремонт в службу.',
      reason: ask ? 'Для заказа не хватает сведений.' : 'Адресат известен.',
      needsReview: ask,
      templateId: published?.id ?? null,
      proposal: order && !published && !body.knowledge?.ownProposal ? scissors : null,
      fieldAnswers: {},
      fieldErrors: {},
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(
    () =>
      new Promise<void>((done) => {
        server.close(() => done())
        server.closeAllConnections()
      }),
  )
  return { state, model, url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port }
}
