import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { Pool } from 'undici'
import { getCsrf } from '../dist/index.js'

export function required(name: string, value: string | undefined) {
  if (!value) throw new Error(`Missing ${name}`)
  return value
}

const configured = required('STUDIO_URL', process.env.STUDIO_URL)
export const port = Number(new URL(configured).port)
export const baseUrl = `https://studio.localhost:${port}`
if (!port || configured !== baseUrl) throw new Error('Unexpected Studio URL')
export const csrfPath = '/api/v1/studio/csrf'
export const sessionPath = '/api/v1/studio/session'
export const loginMessagesPath = '/api/v1/studio/ui/login'
export const workspaceMessagesPath = '/api/v1/studio/ui/workspace'
const collectionPath = '/api/v1/studio/collections/{collection}'
export const recordsPath = collectionPath + '/records'
export const recordPath = recordsPath + '/{id}'
const translationPath = recordPath + '/translations/{locale}'
export const modelPath = collectionPath + '/model'
export const readyPath = translationPath + '/ready'
export const publishPath = translationPath + '/publish'

const targets = [
  ['GET', csrfPath],
  ['GET', csrfPath + '?unexpected=1'],
  ['GET', sessionPath],
  ['POST', sessionPath],
  ['DELETE', sessionPath],
  ['GET', loginMessagesPath + '?locale=pl'],
  ['GET', loginMessagesPath + '?locale=PL'],
  ['GET', workspaceMessagesPath + '?locale=pl'],
  ['GET', workspaceMessagesPath + '?locale=PL'],
  ['GET', modelPath],
  ['GET', recordsPath],
  ['GET', recordPath],
  ['POST', recordsPath],
  ['PATCH', recordPath],
  ['POST', readyPath],
  ['POST', publishPath],
] as const

function route(request: Request) {
  const url = new URL(request.url)
  const path = url.pathname
    .replace(/\/collections\/(articles|news)\//, '/collections/{collection}/')
    .replace(/\/records\/~?[a-zA-Z0-9_-]+/, '/records/{id}')
    .replace(/\/translations\/[a-z]+\//, '/translations/{locale}/')
  const target = path.startsWith(collectionPath) ? path : path + url.search
  const allowed = targets.find(
    ([method, template]) => request.method === method && target === template,
  )
  if (url.origin !== baseUrl || !allowed)
    throw new Error('Unexpected Studio request')
  return { path, method: allowed[0], resource: url.pathname + url.search }
}

await test('Reject unexpected Studio origins, routes and methods', () => {
  const publicHost = 'https://public.localhost:' + port
  for (const request of [
    new Request(publicHost + sessionPath),
    new Request(baseUrl + '/api/v1/content/articles/sad?locale=pl'),
    new Request(baseUrl + sessionPath, { method: 'PATCH' }),
    new Request(baseUrl + loginMessagesPath + '?locale=pl&extra=1'),
    new Request(baseUrl + workspaceMessagesPath + '?locale=pl', {
      method: 'POST',
    }),
  ]) {
    assert.throws(() => route(request), /Unexpected Studio request/)
  }
})

// Keep the real TLS host and verify its certificate even without local DNS.
export const dispatcher = new Pool(baseUrl, {
  connect: {
    family: 4,
    lookup(host, _, callback) {
      if (host === 'studio.localhost') {
        callback(null, '127.0.0.1', 4)
      } else {
        callback(new Error('Unexpected host'), '')
      }
    },
  },
})
export const localFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init)
  const { method, resource } = route(request)
  // Pool.request accepts a path on the fixed TLS origin and does not
  // follow redirects. Never forward credentials to a URL from the caller.
  const { statusCode, headers, body } = await dispatcher.request({
    method,
    path: resource,
    headers: Object.fromEntries(request.headers),
    signal: request.signal,
    body: request.body ? Buffer.from(await request.arrayBuffer()) : undefined,
  })
  const bytes = await body.arrayBuffer()
  assert.ok(statusCode < 300 || statusCode >= 400, 'Unexpected redirect')
  const responseHeaders = new Headers()
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue
    // In particular, keep each Set-Cookie value separate.
    for (const entry of Array.isArray(value) ? value : [value]) {
      responseHeaders.append(key, entry)
    }
  }
  if (statusCode === 204) assert.equal(bytes.byteLength, 0)
  return new Response(statusCode === 204 ? null : bytes, {
    status: statusCode,
    headers: responseHeaders,
  })
}
export const client = { baseUrl, fetch: localFetch }
export const editor = {
  login: 'editor',
  password: required('editor password', process.env.STUDIO_EDITOR_PASSWORD),
}
export const schema = JSON.parse(
  readFileSync('coverage/studio-openapi.json', 'utf8'),
)
// Resolve only own OpenAPI entries, never inherited object members.
export function operationFor(path: string, method: string) {
  assert.ok(Object.hasOwn(schema.paths, path))
  const item = Reflect.get(schema.paths, path)
  assert.ok(Object.hasOwn(item, method))
  return Reflect.get(item, method)
}

const validator = new Ajv2020({
  strict: false,
  formats: {
    int64: true,
    'date-time': (value: string) => Number.isFinite(Date.parse(value)),
  },
})
const csrfCookie = '__Host-studio-csrf'
export const sessionCookie = '__Host-studio-session'
const json = 'application/json'

type Studio = typeof import('../dist/index.js')
export type Exchange = Awaited<ReturnType<Studio[keyof Studio]>>

export function check(
  result: Exchange,
  status: number,
  expected?: string | object,
) {
  const { request, response, data } = result
  const error = 'error' in result ? result.error : undefined
  assert.ok(request && response, 'Studio request failed')
  assert.equal(response.status, status)
  assert.ok(response.headers.get('cache-control') === 'no-store')
  const operation = operationFor(
    route(request).path,
    request.method.toLowerCase(),
  )
  const responses = new Map(
    Object.entries<{ content?: { 'application/json': { schema: object } } }>(
      operation.responses,
    ),
  )
  const declared = responses.get(String(status))
  assert.ok(declared)
  const { content } = declared
  if (status === 204) {
    assert.equal(content, undefined)
    assert.ok(response.body === null)
  } else {
    assert.equal(response.headers.get('content-type')?.split(';')[0], json)
    assert.ok(content)
    const valid = validator.validate(
      { components: schema.components, ...content['application/json'].schema },
      data ?? error,
    )
    // Avoid printing the actual response, including on validation failures.
    assert.ok(valid, validator.errorsText())
  }
  if (expected) {
    const body = typeof expected === 'string' ? { code: expected } : expected
    assert.ok(isDeepStrictEqual(error, body))
    assert.ok(!response.headers.getSetCookie().some(isSession))
  }
  return response
}

export function isSession(cookie: string) {
  return cookie.startsWith(sessionCookie + '=')
}

export function cookie(response: Response, name: string) {
  const matches = response.headers
    .getSetCookie()
    .filter((header) => header.startsWith(name + '='))
  assert.equal(matches.length, 1)
  const [pair, ...attributes] = matches[0].toLowerCase().split(/;\s*/)
  assert.ok(pair.length > name.length + 1)
  assert.ok(attributes.includes('secure'))
  assert.ok(attributes.includes('httponly'))
  assert.ok(attributes.includes('path=/'))
  assert.ok(attributes.includes('samesite=strict'))
  assert.ok(!attributes.some((item) => item.startsWith('domain=')))
  return matches[0].split(';')[0]
}

export async function challenge() {
  const result = await getCsrf(client)
  const response = check(result, 200)
  assert.ok(!response.headers.getSetCookie().some(isSession))
  assert.ok(result.data?.csrfToken)
  return {
    Origin: baseUrl,
    Cookie: cookie(response, csrfCookie),
    'X-CSRF-Token': result.data.csrfToken,
  }
}

// Drop one header at a time after the SDK has constructed the request.
export const requiredWriteHeaders = ['X-CSRF-Token', 'Origin']

export function withoutHeader(name: string): typeof fetch {
  return (input, init) => {
    const request = new Request(input, init)
    request.headers.delete(name)
    return localFetch(request)
  }
}
