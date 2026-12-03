export class EngineError extends Error {
  readonly status: number
  readonly statusCode: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
    this.statusCode = status
  }
}

export function requireText(value: unknown, label: string, max: number) {
  const clean = typeof value === 'string' ? value.trim() : ''
  if (!clean || clean.length > max)
    throw new EngineError(400, label + ': требуется от 1 до ' + max + ' символов.')
  // node:sqlite reads a TEXT value up to NUL. UTF-8 encoding replaces lone surrogates.
  // Either transformation would break comparing the original event on a later retry.
  if (/[\u0000\p{Surrogate}]/u.test(clean))
    throw new EngineError(400, label + ': текст содержит недопустимый символ.')
  return clean
}
