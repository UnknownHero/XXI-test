export const pricing = {
  date: '03.12.2026',
  model: 'gpt-6-luna',
  input: 0.1,
  cachedInput: 0.01,
  cacheWrite: 0.125,
  output: 0.5,
  usdRub: 83.0426,
  source: 'https://developers.openai.com/api/docs/models/gpt-6-luna',
  exchangeSource:
    'https://www.cbr.ru/currency_base/daily/?UniDbQuery.Posted=True&UniDbQuery.To=03.12.2026',
} as const

// Pi SDK counters are disjoint. A cached token must not also pay the regular input rate.
export function tokenCostUsd(
  model: string,
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number },
) {
  if (!/^gpt-6-luna(?:-\d{4}-\d{2}-\d{2})?$/.test(model)) return null
  const { input, output, cacheRead, cacheWrite } = usage
  if (![input, output, cacheRead, cacheWrite].every((n) => Number.isSafeInteger(n) && n >= 0))
    return null
  const long = input + cacheRead + cacheWrite > 272_000
  const inputCost =
    input * pricing.input + cacheRead * pricing.cachedInput + cacheWrite * pricing.cacheWrite
  return ((long ? 2 : 1) * inputCost + (long ? 1.5 : 1) * output * pricing.output) / 1_000_000
}
