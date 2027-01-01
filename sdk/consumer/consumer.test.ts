import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { readContent, type Publication } from '../public/dist/index.js'
import { textFields } from './public/reader.ts'

const baseUrl = process.env.API_URL
const spec = JSON.parse(readFileSync('coverage/openapi.json', 'utf8'))
const operation = spec.paths['/api/v1/content/{collection}/{slug}'].get
const responses = operation.responses
const json = 'application/json'
const validator = new Ajv2020({ strict: false, formats: { int64: true } })
const checks = new Map(
  Object.entries<{ content: Record<string, { schema: object }> }>(
    responses,
  ).map(([status, { content }]) => {
    assert.deepEqual(Object.keys(content), [json])
    return [
      Number(status),
      validator.compile({
        components: spec.components,
        ...content['application/json'].schema,
      }),
    ] as const
  }),
)

const errors = new Map([
  [400, 'invalid_request'],
  [404, 'content_not_found'],
  [503, 'storage_unavailable'],
])

function validate(status: number, data: unknown) {
  const check = checks.get(status)
  assert.ok(check)
  assert.ok(check(data), validator.errorsText(check.errors))
  if (status !== 200) assert.deepEqual(data, { code: errors.get(status) })
}

function transport(response: Response, status: number) {
  assert.equal(response.status, status)
  assert.equal(response.headers.get('content-type')?.split(';')[0], json)
  assert.equal(response.headers.get('cache-control'), 'no-store')
}

const address = { collection: 'articles', slug: 'wiosna' }
async function request(status: number, locale = 'pl', path = address) {
  const result = await readContent({
    baseUrl,
    path,
    query: { locale },
    headers: { 'Accept-Language': 'pl' },
  })
  assert.ok(result.response)
  transport(result.response, status)
  validate(status, result.data ?? result.error)
  if (result.data) assert.equal(result.data.locale, locale)
  return result.data
}

const title = { key: 'title', label: 'Tytuł', type: 'text', value: 'Wiosna' }
const summary = { key: 'summary', label: 'Opis', type: 'text', value: null }
const body = {
  key: 'body',
  label: 'Treść',
  type: 'text',
  value: 'W parku kwitną jabłonie.',
}
const spring: Publication = {
  recordId: 'r_101',
  translationId: 'tr_201',
  locale: 'pl',
  modelVersion: 1,
  publicationVersion: 7,
  fields: [title, summary, body],
}

async function initial() {
  const pl = await request(200)
  assert.deepEqual(pl, spring)
  assert.deepEqual(textFields(pl), spring.fields)
  assert.deepEqual(
    await request(200, 'pl', { ...address, collection: 'news' }),
    {
      ...spring,
      recordId: 'r_103',
      translationId: 'tr_204',
      publicationVersion: 1,
      fields: [{ ...title, value: 'Nowy park' }],
    },
  )
  const summer = await request(200, 'pl', { ...address, slug: 'lato' })
  assert.ok(summer)
  const first = { ...body, value: 'Długi dzień.' }
  const last = { ...title, value: 'Lato' }
  assert.deepEqual(summer, {
    ...spring,
    recordId: 'r_102',
    translationId: 'tr_203',
    modelVersion: 2,
    publicationVersion: 1,
    fields: [
      first,
      {
        key: 'illustration',
        label: 'Obraz',
        type: 'mediaRef',
        value: { id: 2 },
      },
      last,
    ],
  })
  assert.deepEqual(textFields(summer), [first, last])
  await request(404, 'en')
  await request(404, 'eng')
  await request(404, 'pl', { ...address, slug: 'unknown' })
  await request(400, 'PL')
  await request(400, 'pl', { ...address, slug: '/' })
  await request(400, 'pl', { ...address, collection: '/' })
  await request(400, 'pl', { ...address, slug: '..' })
  await request(404, 'pl', { ...address, slug: 'a.b' })
}

async function malformed() {
  for (const field of [
    { ...title, value: 3 },
    { key: 'title', type: 'text', label: 'Tytuł' },
  ]) {
    const sample = { ...spring, fields: [field] }
    assert.throws(() => {
      validate(200, sample)
    })
    // Feed an untyped wire sample to exercise the runtime boundary.
    assert.throws(
      () => textFields(JSON.parse(JSON.stringify(sample))),
      TypeError,
    )
  }
  assert.throws(
    () => textFields({ ...spring, fields: [title, title] }),
    TypeError,
  )
  assert.throws(() => {
    validate(200, { ...spring, modelVersion: 2 ** 53 })
  })
  assert.throws(() => {
    validate(404, { code: 'storage_unavailable' })
  })
  const queries = [
    '',
    'locale=',
    'locale=pl&locale=pl',
    'locale=pl&locale=en',
    'locale=pl-PL',
    'locale=%zz',
    'locale=pl&site=2',
  ]
  await Promise.all(
    queries.map(async (query) => {
      const response = await fetch(
        `${baseUrl}/api/v1/content/articles/wiosna?${query}`,
      )
      transport(response, 400)
      validate(400, await response.json())
    }),
  )
}

const scenarios = {
  initial: async () => {
    await initial()
    await malformed()
  },
  bilingual: async () => {
    const en = await request(200, 'en')
    assert.equal(en?.recordId, spring.recordId)
    assert.equal(en?.translationId, 'tr_202')
    assert.deepEqual(await request(200), spring)
  },
  withdrawn: async () => {
    await request(404, 'en')
    assert.deepEqual(await request(200), spring)
  },
  hidden: async () => {
    assert.deepEqual(await request(200), { ...spring, fields: [title, body] })
  },
  closed: async () => {
    await request(404)
  },
  outage: async () => {
    await request(503)
  },
  switched: async () => {
    assert.deepEqual(await request(200), {
      ...spring,
      modelVersion: 2,
      publicationVersion: 8,
      fields: [
        { ...body, value: 'Zielony sad.' },
        { ...title, value: 'Maj' },
      ],
    })
  },
}
const scenario = process.env.SCENARIO ?? 'initial'
await test(scenario, async () => {
  assert.deepEqual(Object.keys(responses).sort(), ['200', '400', '404', '503'])
  const run = new Map(Object.entries(scenarios)).get(scenario)
  assert.ok(run)
  await run()
})
