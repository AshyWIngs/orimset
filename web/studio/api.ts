import type { CreateRecordErrors, Session } from '../../sdk/studio/generated'
import { client } from '../../sdk/studio/generated/client.gen'

export class Failure extends Error {
  readonly status: number
  readonly detail: unknown

  constructor(status: number, detail?: unknown) {
    super('Studio request failed')
    this.status = status
    this.detail = detail
  }

  get code() {
    const value = this.detail
    if (value && typeof value === 'object' && 'code' in value) return value.code
    return undefined
  }

  get field(): CreateRecordErrors[422] | undefined {
    const value = this.detail
    if (
      this.code === 'invalid_field' &&
      value &&
      typeof value === 'object' &&
      'locale' in value &&
      typeof value.locale === 'string' &&
      'key' in value &&
      typeof value.key === 'string'
    ) {
      return { code: 'invalid_field', locale: value.locale, key: value.key }
    }
    return undefined
  }
}

export async function read<T>(
  request: Promise<{
    response?: Response
    data: T | undefined
    error?: unknown
  }>,
) {
  const { response, data, error } = await request
  if (!response?.ok || data === undefined || error !== undefined) {
    throw new Failure(response?.status ?? 0, error)
  }
  return data
}

export function statusOf(error: unknown) {
  return error instanceof Failure ? error.status : 0
}

export function csrf(token: string) {
  return { 'X-CSRF-Token': token }
}

export function commandHeaders(session: Session) {
  return { ...csrf(session.csrfToken), Origin: window.location.origin }
}

function validMessages(value: unknown): value is Record<string, string> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value).every(
      (item) => typeof item === 'string' && item.trim(),
    )
  )
}

// Use the generated transport until the message operations enter the SDK.
export async function catalog(area: 'login' | 'workspace', locale: string) {
  const result: unknown = await read(
    client.get({
      url: '/api/v1/studio/ui/' + area,
      query: { locale },
    }),
  )
  if (
    result &&
    typeof result === 'object' &&
    'locale' in result &&
    result.locale === locale &&
    'messages' in result &&
    validMessages(result.messages)
  ) {
    return new Map(Object.entries(result.messages))
  }
  throw new Failure(503)
}
