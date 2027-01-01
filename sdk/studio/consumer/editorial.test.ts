import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readContent } from '../../public/dist/index.js'
import {
  createRecord,
  getModel,
  getRecord,
  listRecords,
  login,
  logout,
  publishTranslation,
  readyTranslation,
  updateRecord,
  type CreateRecordErrors,
  type UpdateRecordErrors,
  type ReadyTranslationErrors,
  type PublishTranslationErrors,
  type LoginData,
  type UpdateRecordData,
  type Summary,
} from '../dist/index.js'
import {
  baseUrl,
  challenge,
  check,
  client,
  cookie,
  dispatcher,
  editor,
  modelPath,
  publishPath,
  readyPath,
  recordPath,
  recordsPath,
  required,
  requiredWriteHeaders,
  schema,
  sessionCookie,
  withoutHeader,
  type Exchange,
} from './transport.test.ts'

const path = { collection: 'articles' }
const modelVersion = 1
const slug = 'most-na-wisle'
const title = 'Nowy most na Wiśle'
const body = 'W sobotę otwarcie przeprawy.'
const note = 'Potwierdzić godzinę otwarcia.'
const polish = {
  locale: 'pl',
  slug,
  fields: { title, body, internal_key: note },
}
const english = {
  locale: 'en',
  slug: 'bridge-on-the-vistula',
  fields: { title: 'New bridge' },
}
const draft = { modelVersion, translations: [polish, english] }

function contracts() {
  const read = [200, 400, 401, 403, 404, 503]
  const write = [200, 400, 401, 403, 404, 409, 422, 503]
  const model = ['model_conflict'] satisfies CreateRecordErrors[409]['code'][]
  const edit = [
    ...model,
    'revision_conflict',
  ] satisfies UpdateRecordErrors[409]['code'][]
  const ready = [
    ...edit,
    'slug_conflict',
  ] satisfies ReadyTranslationErrors[409]['code'][]
  const publish = [
    ...ready,
    'not_ready',
  ] satisfies PublishTranslationErrors[409]['code'][]
  const paths = schema.paths
  const operations: [string, string, number[], string[]?][] = [
    [modelPath, 'get', read],
    [recordsPath, 'get', read.filter((status) => status !== 404)],
    [recordPath, 'get', read],
    [recordsPath, 'post', [201, ...write.slice(1)], model],
    [recordPath, 'patch', write, edit],
    [readyPath, 'post', write, ready],
    [publishPath, 'post', write.filter((status) => status !== 422), publish],
  ]
  for (const [route, method, statuses, conflicts] of operations) {
    const operation = paths[route][method]
    assert.deepEqual(operation.security, [{ session: [] }])
    assert.deepEqual(Object.keys(operation.responses).map(Number), statuses)
    if (!conflicts) continue
    const content = operation.responses['409'].content['application/json']
    assert.deepEqual(
      content.schema.properties.code.enum.toSorted(),
      conflicts.toSorted(),
    )
    const headers = operation.parameters.filter(
      (p: { in: string }) => p.in === 'header',
    )
    for (const name of requiredWriteHeaders) {
      assert.ok(
        headers.some(
          (p: { name: string; required: boolean }) =>
            p.required && p.name.toLowerCase() === name.toLowerCase(),
        ),
      )
    }
  }
}

function ok<T>(result: Exchange & { data?: T }, status = 200) {
  check(result, status)
  assert.ok(result.data)
  return result.data
}

async function signIn(body: LoginData['body']) {
  const headers = await challenge()
  const result = await login({ ...client, headers, body })
  const session = ok(result)
  assert.ok(result.response)
  return {
    ...client,
    headers: {
      Cookie: cookie(result.response, sessionCookie),
      Origin: baseUrl,
      'X-CSRF-Token': session.csrfToken,
    },
  }
}

type Actor = Awaited<ReturnType<typeof signIn>>
type Changes = UpdateRecordData['body']['translations']

function version(expectedRevision: number) {
  return { expectedRevision, modelVersion }
}

function article(id: string) {
  return { ...path, id }
}

async function open(actor: Actor, id: string) {
  return ok(await getRecord({ ...actor, path: article(id) }))
}

function translation<T extends { locale: string }>(
  record: { translations: T[] },
  locale = 'pl',
) {
  const item = record.translations.find((t) => t.locale === locale)
  assert.ok(item)
  return item
}

async function save(
  actor: Actor,
  id: string,
  expected: number,
  translations: Changes,
) {
  const result = ok(
    await updateRecord({
      ...actor,
      path: article(id),
      body: { ...version(expected), translations },
    }),
  )
  assert.equal(result.id, id)
  assert.equal(result.revision, expected + 1)
  return result
}

async function prepare(actor: Actor, id: string, expected: number) {
  const result = ok(
    await readyTranslation({
      ...actor,
      path: { ...article(id), locale: 'pl' },
      body: version(expected),
    }),
  )
  assert.equal(result.id, id)
  assert.equal(result.revision, expected + 1)
  assert.equal(translation(result).state, 'ready')
  return result
}

async function guards(author: Actor, publisher: Actor, id: string) {
  const token = 'X-CSRF-Token'
  const { Cookie } = author.headers
  const post = (actor: Actor) => createRecord({ ...actor, path, body: draft })
  const patch = (actor: Actor) =>
    updateRecord({
      ...actor,
      path: article(id),
      body: { ...draft, expectedRevision: 1 },
    })
  const challengeToken = (await challenge())[token]
  const invalid = [
    { Origin: 'https://public.localhost' },
    { Origin: baseUrl + ', ' + baseUrl },
    { [token]: publisher.headers[token] },
    { [token]: challengeToken },
    { [token]: author.headers[token] + ', ' + author.headers[token] },
  ]
  const requests = [post, patch]
  await Promise.all(
    requests.map(async (write) => {
      check(
        await write({ ...author, fetch: withoutHeader('Cookie') }),
        401,
        'unauthenticated',
      )
      const duplicate = { ...author.headers, Cookie: Cookie + '; ' + Cookie }
      check(
        await write({ ...author, headers: duplicate }),
        401,
        'unauthenticated',
      )
      await Promise.all(
        requiredWriteHeaders.map(async (header) => {
          check(
            await write({ ...author, fetch: withoutHeader(header) }),
            403,
            'forbidden',
          )
        }),
      )
      await Promise.all(
        invalid.map(async (extra) => {
          const headers = { ...author.headers, ...extra }
          check(await write({ ...author, headers }), 403, 'forbidden')
        }),
      )
    }),
  )
  check(await getModel({ ...client, path }), 401, 'unauthenticated')
  check(await listRecords({ ...client, path }), 401, 'unauthenticated')
  check(
    await getRecord({ ...client, path: article(id) }),
    401,
    'unauthenticated',
  )
  const other = { collection: 'news' }
  check(await getModel({ ...author, path: other }), 403, 'forbidden')
  check(await listRecords({ ...author, path: other }), 403, 'forbidden')
  check(
    await getRecord({ ...author, path: { ...other, id } }),
    403,
    'forbidden',
  )
  check(
    await createRecord({ ...author, path: other, body: draft }),
    403,
    'forbidden',
  )
  await Promise.all(
    ['r_103', 'r_missing'].map(async (foreign) => {
      const result = await getRecord({ ...author, path: article(foreign) })
      check(result, 404, 'not_found')
    }),
  )
}

async function existingRecords(actor: Actor) {
  const spring = translation(await open(actor, 'r_101'))
  assert.equal(spring.hasDraft, true)
  assert.equal(spring.fields.title, 'DRAFT_PL')
  assert.equal(spring.fields.body, 'W parku kwitną jabłonie.')
  assert.equal(spring.fields.summary, null)
  assert.equal(spring.slug, 'wiosna')
  assert.equal(spring.live?.publicationVersion, 7)
  const summer = translation(await open(actor, 'r_102'))
  assert.equal(summer.hasDraft, false)
  assert.equal(summer.live?.modelVersion, 2)
  assert.equal(summer.live?.slug, 'lato')
}

async function modelChecks(actor: Actor) {
  const model = ok(await getModel({ ...actor, path }))
  assert.equal(model.modelVersion, modelVersion)
  assert.deepEqual(model.locales.toSorted(), ['en', 'pl'])
  assert.deepEqual(
    model.fields.map((f) => [f.key, f.type, f.label, f.required, f.public]),
    [
      ['title', 'text', 'Заголовок', true, true],
      ['summary', 'text', 'Краткое описание', false, true],
      ['body', 'text', 'Текст', true, true],
      ['internal_key', 'text', 'Внутренняя заметка', false, false],
    ],
  )
  const en = ok(
    await getModel({ ...actor, path, query: { labelLocale: 'en' } }),
  )
  assert.deepEqual(
    en.fields.map((f) => f.label),
    ['Title', 'Summary', 'Body', 'Internal note'],
  )
  assert.deepEqual(en.locales, model.locales)
  return model
}

async function invalidChanges(actor: Actor, id: string) {
  const before = await open(actor, id)
  const create = (translations: Changes, modelVersion = 1) =>
    createRecord({ ...actor, path, body: { translations, modelVersion } })
  const update = (translations: Changes, modelVersion = 1) =>
    updateRecord({
      ...actor,
      path: article(id),
      body: { translations, modelVersion, expectedRevision: 1 },
    })
  const unknown = { locale: 'en', fields: { author: note } }
  await Promise.all(
    [create, update].map(async (write) => {
      check(await write([]), 400, 'invalid_request')
      check(await write([polish, polish]), 400, 'invalid_request')
      check(await write([polish, { locale: 'ru' }]), 400, 'invalid_request')
      check(await write([polish, unknown]), 422, {
        code: 'invalid_field',
        locale: 'en',
        key: 'author',
      })
      check(await write([polish], 2), 409, 'model_conflict')
    }),
  )
  assert.deepEqual(await open(actor, id), before)
}

async function staleWrite(actor: Actor, id: string) {
  const body = {
    ...version(1),
    translations: [{ locale: 'pl', fields: { title: 'Local title' } }],
  }
  const local = structuredClone(body)
  check(
    await updateRecord({ ...actor, path: article(id), body }),
    409,
    'revision_conflict',
  )
  const current = await open(actor, id)
  assert.equal(current.revision, 2)
  assert.equal(translation(current).fields.title, title)
  assert.deepEqual(body, local)
}

async function draftChecks(author: Actor, publisher: Actor) {
  const model = await modelChecks(author)
  const initial = {
    modelVersion,
    translations: [{ locale: 'pl', fields: { summary: 'Otwarcie mostu' } }],
  }
  const { id, revision } = ok(
    await createRecord({ ...author, path, body: initial }),
    201,
  )
  assert.equal(revision, 1)
  const before = ok(await listRecords({ ...author, path }))
  await guards(author, publisher, id)
  await invalidChanges(author, id)
  assert.deepEqual(ok(await listRecords({ ...author, path })), before)
  const result = await save(author, id, revision, draft.translations)
  assert.equal(translation(result).state, 'draft')
  assert.equal(translation(result, 'en').state, 'draft')
  const current = await open(author, id)
  assert.deepEqual(current.model, model)
  assert.equal(current.translations.length, 2)
  const pl = translation(current)
  assert.equal(pl.hasDraft, true)
  assert.equal(pl.live, null)
  assert.equal(pl.slug, slug)
  assert.deepEqual(pl.fields, { ...polish.fields, summary: 'Otwarcie mostu' })
  const en = translation(current, 'en')
  assert.equal(en.slug, english.slug)
  assert.deepEqual(en.fields, english.fields)
  await staleWrite(author, id)
  const enPath = { ...article(id), locale: 'en' }
  check(
    await readyTranslation({ ...author, path: enPath, body: version(2) }),
    422,
    {
      code: 'invalid_field',
      locale: 'en',
      key: 'body',
    },
  )
  return id
}

async function validation(author: Actor, publisher: Actor, id: string) {
  const path = { ...article(id), locale: 'pl' }
  const ready = (expected: number, modelVersion = 1) =>
    readyTranslation({
      ...author,
      path,
      body: { expectedRevision: expected, modelVersion },
    })
  const publish = (expected: number, modelVersion = 1) =>
    publishTranslation({
      ...publisher,
      path,
      body: { expectedRevision: expected, modelVersion, slug },
    })
  check(await ready(1), 409, 'revision_conflict')
  check(await publish(1), 409, 'revision_conflict')
  check(await ready(2, 2), 409, 'model_conflict')
  check(await publish(2, 2), 409, 'model_conflict')
  check(await publish(2), 409, 'not_ready')
  await prepare(author, id, 2)
  const cleared = await save(author, id, 3, [
    { locale: 'pl', fields: { title: '   ', summary: null } },
  ])
  assert.equal(translation(cleared).state, 'draft')
  check(await publish(4), 409, 'not_ready')
  check(await ready(4), 422, {
    code: 'invalid_field',
    locale: 'pl',
    key: 'title',
  })
  const badAddress = { locale: 'pl', slug: '../other', fields: { title } }
  await save(author, id, 4, [badAddress])
  check(await ready(5), 422, {
    code: 'invalid_field',
    locale: 'pl',
    key: 'slug',
  })
  await save(author, id, 5, [{ locale: 'pl', slug }])
  await prepare(author, id, 6)
  const reset = await save(author, id, 7, [{ locale: 'pl', slug: null }])
  assert.equal(translation(reset).state, 'draft')
  check(await publish(8), 409, 'not_ready')
  const pl = translation(await open(author, id))
  assert.equal(pl.slug, null)
  assert.deepEqual(pl.fields, { ...polish.fields, summary: null })
  await save(author, id, 8, [{ locale: 'pl', slug }])
  await prepare(author, id, 9)
  const edited = await save(author, id, 10, [
    { locale: 'en', fields: { title: 'New crossing' } },
  ])
  assert.equal(translation(edited).state, 'ready')
  assert.equal(translation(edited, 'en').state, 'draft')
  return edited
}

async function listChecks(actor: Actor, expected: Summary) {
  const list = (query: {
    locale?: string
    state?: 'ready' | 'draft'
    limit?: number
    offset?: number
  }) => listRecords({ ...actor, path, query })
  for (const result of await Promise.all([
    list({ limit: 101 }),
    list({ offset: -1 }),
  ])) {
    check(result, 400, 'invalid_request')
  }
  const pl = ok(await list({ locale: 'pl', state: 'ready' }))
  const en = ok(await list({ locale: 'en', state: 'ready' }))
  const draft = ok(await list({ locale: 'en', state: 'draft' }))
  assert.deepEqual(
    pl.items.find((item) => item.id === expected.id),
    expected,
  )
  assert.ok(!en.items.some((item) => item.id === expected.id))
  assert.ok(draft.items.some((item) => item.id === expected.id))
  const all = ok(await list({ limit: 100 }))
  assert.equal(all.total, all.items.length)
  const ids = all.items.map((item) => item.id)
  assert.deepEqual(ids, ids.toSorted())
  assert.ok(!ids.includes('r_103'))
  const page = ok(await list({ limit: 1, offset: 1 }))
  assert.equal(page.total, all.total)
  assert.deepEqual(page.items, all.items.slice(1, 2))
}

async function importedRecords(actor: Actor) {
  const { items } = ok(await listRecords({ ...actor, path }))
  await Promise.all(
    ['archive/42', '..', '~Li4'].map(async (id) => {
      const item = items.find((entry) => entry.id === id)
      assert.ok(item?.pathId)
      const record = await open(actor, item.pathId)
      assert.equal(record.id, id)
      const updated = ok(
        await updateRecord({
          ...actor,
          path: article(item.pathId),
          body: {
            ...version(record.revision),
            translations: [{ locale: 'pl', fields: { title: id } }],
          },
        }),
      )
      assert.equal(updated.id, id)
      assert.equal(updated.pathId, item.pathId)
      const reopened = await open(actor, item.pathId)
      assert.equal(translation(reopened).fields.title, id)
    }),
  )
}

async function publicRead(locale: string, slug: string, status: number) {
  const result = await readContent({
    baseUrl: required('API_URL', process.env.API_URL),
    path: { ...path, slug },
    query: { locale },
  })
  assert.equal(result.response?.status, status)
  if (status === 404)
    assert.deepEqual(result.error, { code: 'content_not_found' })
  return result.data
}

async function live(id: string, publicationVersion: number, value: string) {
  const result = await publicRead('pl', slug, 200)
  assert.ok(result?.translationId)
  assert.deepEqual(result, {
    recordId: id,
    translationId: result.translationId,
    locale: 'pl',
    modelVersion,
    publicationVersion,
    fields: [
      { key: 'title', type: 'text', label: 'Tytuł', value },
      { key: 'summary', type: 'text', label: 'Opis', value: null },
      { key: 'body', type: 'text', label: 'Treść', value: body },
    ],
  })
  await publicRead('en', english.slug, 404)
}

async function publish(actor: Actor, id: string, publicationVersion: number) {
  const record = await open(actor, id)
  const translationPl = translation(record)
  assert.equal(translationPl.state, 'ready')
  assert.equal(translationPl.slug, slug)
  const path = { ...article(record.id), locale: translationPl.locale }
  const body = { ...version(record.revision), slug: translationPl.slug }
  const command = { ...actor, path, body }
  const result = ok(await publishTranslation(command))
  assert.deepEqual(result, {
    id,
    locale: 'pl',
    slug,
    revision: record.revision + 1,
    publicationVersion,
  })
  check(await publishTranslation(command), 409, 'revision_conflict')
  const repeat = {
    ...command,
    body: { ...body, expectedRevision: result.revision },
  }
  check(await publishTranslation(repeat), 409, 'not_ready')
  const current = await open(actor, id)
  assert.equal(current.revision, result.revision)
  const pl = translation(current)
  assert.equal(pl.state, 'published')
  assert.equal(pl.hasDraft, false)
  assert.equal(pl.fields.internal_key, note)
  assert.deepEqual(pl.live, { modelVersion, publicationVersion, slug })
  assert.equal(translation(current, 'en').state, 'draft')
  return result.revision
}

async function firstRelease(
  author: Actor,
  publisher: Actor,
  prepared: Summary,
) {
  const { id, revision } = prepared
  const path = { ...article(id), locale: 'pl' }
  const body = { ...version(revision), slug }
  const forbidden = await publishTranslation({ ...author, path, body })
  check(forbidden, 403, 'forbidden')
  const mismatch = await publishTranslation({
    ...publisher,
    path,
    body: { ...body, slug: 'drugi-most' },
  })
  check(mismatch, 409, 'not_ready')
  const english = await publishTranslation({
    ...publisher,
    path: { ...path, locale: 'en' },
    body,
  })
  check(english, 409, 'not_ready')
  const rival = ok(
    await createRecord({
      ...author,
      path: { collection: 'articles' },
      body: draft,
    }),
    201,
  )
  const ready = await prepare(author, rival.id, rival.revision)
  await publicRead('pl', slug, 404)
  const published = await publish(publisher, id, 1)
  const other = { ...article(rival.id), locale: 'pl' }
  const conflict = await publishTranslation({
    ...publisher,
    path: other,
    body: { ...version(ready.revision), slug },
  })
  check(conflict, 409, 'slug_conflict')
  const changed = await save(author, rival.id, ready.revision, [
    { locale: 'pl', fields: { title: 'Inny most' } },
  ])
  check(
    await readyTranslation({
      ...author,
      path: other,
      body: version(changed.revision),
    }),
    409,
    'slug_conflict',
  )
  await live(id, 1, title)
  return published
}

async function republish(
  author: Actor,
  publisher: Actor,
  id: string,
  revision: number,
) {
  const changed = 'Przeprawa już otwarta'
  const edited = await save(author, id, revision, [
    { locale: 'pl', fields: { title: changed } },
  ])
  const pl = translation(await open(publisher, id))
  assert.equal(pl.fields.title, changed)
  assert.equal(pl.state, 'draft')
  assert.equal(pl.live?.publicationVersion, 1)
  const path = { ...article(id), locale: 'pl' }
  check(
    await publishTranslation({
      ...publisher,
      path,
      body: { ...version(edited.revision), slug },
    }),
    409,
    'not_ready',
  )
  await live(id, 1, title)
  await prepare(author, id, edited.revision)
  await live(id, 1, title)
  await publish(publisher, id, 2)
  await live(id, 2, changed)
}

await test('Edit two translations and publish only Polish', async (t) => {
  t.after(() => dispatcher.close())
  contracts()
  const author = await signIn(editor)
  const publisher = await signIn({
    login: 'publisher',
    password: required(
      'publisher password',
      process.env.STUDIO_PUBLISHER_PASSWORD,
    ),
  })
  assert.ok(author.headers.Cookie !== publisher.headers.Cookie)
  await existingRecords(author)
  await importedRecords(author)
  const id = await draftChecks(author, publisher)
  const prepared = await validation(author, publisher, id)
  await listChecks(author, prepared)
  await publicRead('en', english.slug, 404)
  const revision = await firstRelease(author, publisher, prepared)
  await republish(author, publisher, id, revision)
  check(await logout(author), 204)
  check(await logout(publisher), 204)
})
