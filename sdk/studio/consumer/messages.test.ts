import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  getLoginMessages,
  getWorkspaceMessages,
  type GetLoginMessagesErrors,
  type GetWorkspaceMessagesErrors,
  type StudioMessages,
} from '../dist/index.js'
import {
  check,
  client,
  localFetch,
  loginMessagesPath,
  operationFor,
  schema,
  workspaceMessagesPath,
  type Exchange,
} from './transport.test.ts'

const loginErrors = {
  400: { code: 'invalid_request' },
  503: { code: 'storage_unavailable' },
} satisfies GetLoginMessagesErrors
const workspaceErrors = {
  ...loginErrors,
  401: { code: 'unauthenticated' },
} satisfies GetWorkspaceMessagesErrors

await test('Studio message catalogs declare locale, access and statuses', () => {
  const locales = ['en', 'kk', 'pl', 'ru']
  const catalog = schema.components.schemas.StudioMessages
  assert.deepEqual(catalog.required.toSorted(), ['locale', 'messages'])
  assert.deepEqual(catalog.properties.locale.enum.toSorted(), locales)
  assert.equal(catalog.properties.messages.type, 'object')
  assert.equal(catalog.properties.messages.additionalProperties.type, 'string')
  const operations = [
    [loginMessagesPath, 'getLoginMessages', [], loginErrors],
    [
      workspaceMessagesPath,
      'getWorkspaceMessages',
      [{ session: [] }],
      workspaceErrors,
    ],
  ] as const
  for (const [path, id, security, errors] of operations) {
    const operation = operationFor(path, 'get')
    assert.equal(operation.operationId, id)
    assert.deepEqual(operation.security ?? schema.security ?? [], security)
    assert.deepEqual(Object.keys(operation.responses), [
      '200',
      ...Object.keys(errors),
    ])
    const content = operation.responses[200].content['application/json']
    assert.equal(content.schema.$ref, '#/components/schemas/StudioMessages')
    assert.equal(operation.parameters.length, 1)
    const [locale] = operation.parameters
    assert.equal(locale.in, 'query')
    assert.equal(locale.name, 'locale')
    assert.equal(locale.required, true)
    assert.deepEqual(locale.schema.enum.toSorted(), locales)
  }
})

const options = { ...client, query: { locale: 'pl' } } as const

// Send an invalid locale only after the SDK has serialized the typed query.
const uppercaseLocale: typeof fetch = (input, init) => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  url.searchParams.set('locale', 'PL')
  return localFetch(url, request)
}

function messages(
  result: Exchange & { data?: StudioMessages },
): Record<string, string> {
  const response = check(result, 200)
  assert.equal(response.headers.getSetCookie().length, 0)
  assert.ok(result.data)
  assert.equal(result.data.locale, options.query.locale)
  return result.data.messages
}

export async function guestMessages() {
  const login = messages(await getLoginMessages(options))
  assert.equal(login['admin.login.submit'], 'Zaloguj się')
  assert.ok(!Object.hasOwn(login, 'admin.logout'))
  check(await getWorkspaceMessages(options), 401, workspaceErrors[401])
  check(
    await getLoginMessages({ ...options, fetch: uppercaseLocale }),
    400,
    loginErrors[400],
  )
}

export async function workspaceMessages(Cookie: string, canPublish: boolean) {
  const authenticated = { ...options, headers: { Cookie } }
  const workspace = messages(await getWorkspaceMessages(authenticated))
  assert.equal(workspace['admin.logout'], 'Wyloguj się')
  assert.equal(
    workspace['admin.publish.action'],
    canPublish ? 'Opublikuj tłumaczenie' : undefined,
  )
  check(
    await getWorkspaceMessages({ ...authenticated, fetch: uppercaseLocale }),
    400,
    workspaceErrors[400],
  )
}

export async function messageOutage(Cookie: string) {
  check(await getLoginMessages(options), 503, loginErrors[503])
  check(
    await getWorkspaceMessages({ ...options, headers: { Cookie } }),
    503,
    workspaceErrors[503],
  )
}
