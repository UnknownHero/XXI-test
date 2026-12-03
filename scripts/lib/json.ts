// Standalone operator tools run with Node's native TypeScript support (no npm install on the host).
export function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error(`Expected object: ${label}`)
  return value as Record<string, unknown>
}
export function array(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw Error(`Expected array: ${label}`)
  return value
}
export function string(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw Error(`Expected non-empty string: ${label}`)
  return value
}
export async function stdinJson(limit: number): Promise<unknown> {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk)
    length += bytes.length
    if (length > limit) throw Error('Input exceeds size limit')
    chunks.push(bytes)
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    throw Error('Expected UTF-8 JSON on stdin')
  }
}
