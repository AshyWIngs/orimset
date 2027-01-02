import {
  getLoginMessages,
  getWorkspaceMessages,
  type CreateRecordErrors,
  type Session,
  type StudioMessages,
} from '../../sdk/studio/generated'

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

// Denials take effect immediately. Other failures wait for the remaining checks.
export async function readTogether<const T extends readonly unknown[]>(
  reads: T,
) {
  let deferred: { reason: unknown } | undefined
  const results = await Promise.all(
    reads.map(async (request) => {
      try {
        return await request
      } catch (reason) {
        const status = statusOf(reason)
        if (status === 401 || status === 403) throw reason
        deferred ??= { reason }
        return undefined
      }
    }),
  )
  if (deferred) throw deferred.reason
  // Array.map loses the tuple indices, but Promise.all preserves their order.
  return results as { -readonly [K in keyof T]: Awaited<T[K]> }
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

export async function catalog(
  area: 'login' | 'workspace',
  locale: StudioMessages['locale'],
) {
  const load = area === 'login' ? getLoginMessages : getWorkspaceMessages
  const result = await read(load({ query: { locale } }))
  if (result?.locale !== locale || !validMessages(result.messages)) {
    throw new Failure(503)
  }
  return new Map(Object.entries(result.messages))
}
