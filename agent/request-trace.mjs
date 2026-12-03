// The Responses SDK calls onPayload after constructing the provider request.
// Select visible messages only. The transport also contains private reasoning
// records, session identifiers and cache keys, which don't belong to the case.
export function visibleRequest(body) {
  if (!body || typeof body !== 'object') return null
  const messages = []
  const add = (role, text) => {
    if (typeof text === 'string' && text) messages.push({ role, text })
  }
  add('system', body.instructions)
  if (typeof body.input === 'string') add('user', body.input)
  for (const item of Array.isArray(body.input) ? body.input : []) {
    if (!['system', 'developer', 'user', 'assistant'].includes(item?.role)) continue
    const text =
      typeof item.content === 'string'
        ? item.content
        : Array.isArray(item.content)
          ? item.content
              .filter((p) => ['text', 'input_text', 'output_text'].includes(p?.type))
              .map((p) => p.text)
              .join('\n')
          : ''
    add(item.role, text)
  }
  return {
    messages,
    tools: (Array.isArray(body.tools) ? body.tools : [])
      .map((t) => t?.name || t?.type)
      .filter((t) => typeof t === 'string'),
    effort: typeof body.reasoning?.effort === 'string' ? body.reasoning.effort : null,
  }
}
