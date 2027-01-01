import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { Pool } from 'undici'
import {
  getCsrf,
  getSession,
  login,
  logout,
  type LoginData,
} from '../dist/index.js'

function required(name: string, value: string | undefined) {
  if (!value) throw new Error(`Missing ${name}`)
  return value
}

const configured = required('STUDIO_URL', process.env.STUDIO_URL)
const port = Number(new URL(configured).port)
const baseUrl = `https://studio.localhost:${port}`
if (!port || configured !== baseUrl) throw new Error('Unexpected Studio URL')
const csrfPath = '/api/v1/studio/csrf'
const sessionPath = '/api/v1/studio/session'
const targets = [
  ['GET', csrfPath],
  ['GET', csrfPath + '?unexpected=1'],
  ['GET', sessionPath],
  ['POST', sessionPath],
  ['DELETE', sessionPath],
].map(([method, path]) => ({ method, path, url: baseUrl + path }))

// Keep the real TLS host and verify its certificate even without local DNS.
const dispatcher = new Pool(baseUrl, {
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
const localFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init)
  const target = targets.find(
    ({ method, url }) => request.method === method && request.url === url,
  )
  if (!target) throw new Error('Unexpected Studio request')
  const options = {
    dispatcher,
    redirect: 'error',
    method: target.method,
    headers: request.headers,
    signal: request.signal,
    body: request.body ? await request.arrayBuffer() : undefined,
  } as const
  return fetch(`https://studio.localhost:${port}${target.path}`, options)
}
const client = { baseUrl, fetch: localFetch }
const editor = {
  login: 'editor',
  password: required('editor password', process.env.STUDIO_EDITOR_PASSWORD),
}
const schema = JSON.parse(readFileSync('coverage/studio-openapi.json', 'utf8'))
const validator = new Ajv2020({
  strict: false,
  formats: {
    'date-time': (value: string) => Number.isFinite(Date.parse(value)),
  },
})
const { '/api/v1/studio/csrf': csrf, '/api/v1/studio/session': sessionApi } =
  schema.paths
const operations = new Map([
  [`GET ${csrfPath}`, csrf.get],
  [`POST ${sessionPath}`, sessionApi.post],
  [`GET ${sessionPath}`, sessionApi.get],
  [`DELETE ${sessionPath}`, sessionApi.delete],
])
const csrfCookie = '__Host-studio-csrf'
const sessionCookie = '__Host-studio-session'
const json = 'application/json'

type Exchange = Awaited<
  ReturnType<typeof getCsrf | typeof getSession | typeof login | typeof logout>
>

function check(result: Exchange, status: number, code?: string) {
  const { request, response, data } = result
  const error = 'error' in result ? result.error : undefined
  assert.ok(request && response, 'Studio request failed')
  assert.equal(response.status, status)
  assert.ok(response.headers.get('cache-control') === 'no-store')
  const path = new URL(request.url).pathname
  const operation = operations.get(`${request.method} ${path}`)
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
  if (code) {
    assert.ok(isDeepStrictEqual(error, { code }))
    assert.ok(!response.headers.getSetCookie().some(isSession))
  }
  return response
}

function isSession(cookie: string) {
  return cookie.startsWith(sessionCookie + '=')
}

function cookie(response: Response, name: string) {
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

async function challenge() {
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
const requiredWriteHeaders = ['X-CSRF-Token', 'Origin']

function withoutHeader(name: string): typeof fetch {
  return (input, init) => {
    const request = new Request(input, init)
    request.headers.delete(name)
    return localFetch(request)
  }
}

async function rejectedLogins() {
  const body = editor
  await Promise.all(
    requiredWriteHeaders.map(async (name) => {
      const fetch = withoutHeader(name)
      const headers = await challenge()
      check(await login({ ...client, headers, body, fetch }), 403, 'forbidden')
    }),
  )
  const foreign = await challenge()
  foreign.Origin = 'https://public.localhost'
  check(await login({ ...client, headers: foreign, body }), 403, 'forbidden')
  const mismatched = await challenge()
  mismatched.Cookie = (await challenge()).Cookie
  check(await login({ ...client, headers: mismatched, body }), 403, 'forbidden')
  const invalid = { ...body, login: '' }
  check(
    await login({ ...client, headers: await challenge(), body: invalid }),
    400,
    'invalid_request',
  )
  await Promise.all(
    ['editor', 'absent'].map(async (name) => {
      const result = await login({
        ...client,
        headers: await challenge(),
        body: { login: name, password: randomUUID() },
      })
      check(result, 401, 'invalid_credentials')
    }),
  )
}

async function lifecycle(body: LoginData['body'], actions: string[]) {
  const headers = await challenge()
  const result = await login({ ...client, headers, body })
  const response = check(result, 200)
  const session = result.data
  assert.ok(session?.csrfToken)
  assert.ok(session.csrfToken !== headers['X-CSRF-Token'])
  assert.ok(session.login === body.login)
  assert.ok(Date.parse(session.expiresAt) > Date.now())
  assert.ok(session.permissions.every((p) => p.collection === 'articles'))
  assert.ok(
    isDeepStrictEqual(session.permissions.map((p) => p.action).sort(), actions),
  )

  const Cookie = cookie(response, sessionCookie)
  const read = () => getSession({ ...client, headers: { Cookie } })
  const current = await read()
  check(current, 200)
  assert.ok(current.data?.csrfToken === session.csrfToken)
  assert.ok(current.data.login === body.login)
  assert.ok(current.data.expiresAt === session.expiresAt)
  assert.ok(isDeepStrictEqual(current.data.permissions, session.permissions))

  const end = {
    ...client,
    headers: { Cookie, Origin: baseUrl, 'X-CSRF-Token': session.csrfToken },
  }
  await Promise.all(
    requiredWriteHeaders.map(async (name) => {
      const fetch = withoutHeader(name)
      check(await logout({ ...end, fetch }), 403, 'forbidden')
    }),
  )
  check(
    await logout({ ...client, headers: { ...headers, Cookie } }),
    403,
    'forbidden',
  )
  check(await read(), 200)
  const ended = check(await logout(end), 204)
  const cleared = ended.headers.getSetCookie().find(isSession)
  assert.ok(cleared?.startsWith(sessionCookie + '=;'))
  assert.ok(cleared?.toLowerCase().includes('max-age=0'))
  check(await read(), 401, 'unauthenticated')
  check(await logout(end), 401, 'unauthenticated')
}

const scenario = process.env.SCENARIO ?? 'initial'
await test(scenario, async (t) => {
  t.after(() => dispatcher.close())
  await assert.rejects(
    localFetch(`https://public.localhost:${port}${sessionPath}`),
    /Unexpected Studio request/,
  )
  await assert.rejects(
    localFetch(baseUrl + csrfPath, { method: 'POST' }),
    /Unexpected Studio request/,
  )
  const paths = schema.paths
  assert.deepEqual(Object.keys(paths).sort(), [csrfPath, sessionPath])
  assert.deepEqual(Object.keys(csrf.get.responses), ['200', '400'])
  assert.deepEqual(Object.keys(sessionApi.post.responses), [
    '200',
    '400',
    '401',
    '403',
    '503',
  ])
  assert.deepEqual(Object.keys(sessionApi.get.responses), ['200', '401', '503'])
  assert.deepEqual(Object.keys(sessionApi.delete.responses), [
    '204',
    '401',
    '403',
    '503',
  ])

  if (scenario === 'outage') {
    const headers = await challenge()
    check(
      await login({ ...client, headers, body: editor }),
      503,
      'storage_unavailable',
    )
    return
  }
  assert.equal(scenario, 'initial')
  const malformed = await getCsrf({
    ...client,
    fetch(input, init) {
      const url = new URL(new Request(input, init).url)
      url.search = '?unexpected=1'
      return localFetch(url)
    },
  })
  check(malformed, 400, 'invalid_request')
  check(await getSession(client), 401, 'unauthenticated')
  await rejectedLogins()
  await lifecycle(editor, ['edit'])
  const publisher = {
    login: 'publisher',
    password: required(
      'publisher password',
      process.env.STUDIO_PUBLISHER_PASSWORD,
    ),
  }
  await lifecycle(publisher, ['edit', 'publish'])
})
