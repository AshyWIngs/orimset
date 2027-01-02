import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { isDeepStrictEqual } from 'node:util'
import {
  getCsrf,
  getRecord,
  getSession,
  login,
  logout,
  type LoginData,
} from '../dist/index.js'
import {
  guestMessages,
  messageOutage,
  workspaceMessages,
} from './messages.test.ts'

import {
  baseUrl,
  challenge,
  check,
  client,
  cookie,
  csrfPath,
  dispatcher,
  editor,
  isSession,
  localFetch,
  loginMessagesPath,
  port,
  required,
  requiredWriteHeaders,
  operationFor,
  schema,
  sessionCookie,
  sessionPath,
  withoutHeader,
  modelPath,
  recordsPath,
  recordPath,
  readyPath,
  publishPath,
  workspaceMessagesPath,
} from './transport.test.ts'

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
  await workspaceMessages(Cookie, actions.includes('publish'))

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

async function outage() {
  const session = required('session cookie', process.env.STUDIO_SESSION_COOKIE)
  assert.ok(isSession(session))
  await messageOutage(session)
  check(
    await getRecord({
      ...client,
      headers: { Cookie: session },
      path: { collection: 'articles', id: 'r_101' },
    }),
    503,
    'storage_unavailable',
  )
  const headers = await challenge()
  check(
    await login({ ...client, headers, body: editor }),
    503,
    'storage_unavailable',
  )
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
  assert.deepEqual(
    Object.keys(paths).sort(),
    [
      csrfPath,
      sessionPath,
      loginMessagesPath,
      workspaceMessagesPath,
      modelPath,
      recordsPath,
      recordPath,
      readyPath,
      publishPath,
    ].sort(),
  )
  assert.deepEqual(Object.keys(operationFor(csrfPath, 'get').responses), [
    '200',
    '400',
  ])
  assert.deepEqual(Object.keys(operationFor(sessionPath, 'post').responses), [
    '200',
    '400',
    '401',
    '403',
    '503',
  ])
  assert.deepEqual(Object.keys(operationFor(sessionPath, 'get').responses), [
    '200',
    '401',
    '503',
  ])
  assert.deepEqual(Object.keys(operationFor(sessionPath, 'delete').responses), [
    '204',
    '401',
    '403',
    '503',
  ])

  if (scenario === 'outage') {
    return outage()
  }
  assert.equal(scenario, 'initial')
  await guestMessages()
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
