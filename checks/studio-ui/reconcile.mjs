import assert from 'node:assert/strict'
import { URL } from 'node:url'
import { sql } from './browser.mjs'

const missing = 'Запись недоступна.'
const unavailable = 'Сервис временно недоступен.'
const saved = 'Черновик сохранён.'
const card = '**/records/*?labelLocale=*'
const list = '**/articles/records'
const title = 'Drugi spacer'

function audit() {
  return JSON.parse(
    sql(`SELECT json_agg(json_build_array(
    record_id, command_name, previous_revision, new_revision, languages)
    ORDER BY occurred_at) FROM studio.editorial_audit`),
  )
}

function failRead(page, status) {
  return page.route(
    card,
    (route) =>
      status
        ? route.fulfill({
            status,
            json: {
              code: status === 404 ? 'not_found' : 'storage_unavailable',
            },
          })
        : route.abort(),
    { times: 1 },
  )
}

async function amend(actor, id, before) {
  await actor.fill('title', 'Spacer w parku')
  const patch = actor.page.waitForRequest(
    (request) => request.method() === 'PATCH',
  )
  assert.equal(await actor.save(), id)
  assert.equal((await patch).postDataJSON().expectedRevision, 1)
  assert.deepEqual(audit().slice(before), [
    [id, 'create', 0, 1, ['pl']],
    [id, 'update', 1, 2, ['pl']],
  ])
  await actor.click('back')
  await actor.action('create').waitFor()
}

async function knownRecord(actor) {
  const { page } = actor
  await actor.click('create')
  await actor.fill('title', 'Pierwszy spacer')
  const before = audit().length
  await failRead(page, 404)
  const result = await actor.command('save', 201)
  await actor.text(missing)
  const path = result.pathId ?? result.id
  assert.ok(page.url().endsWith('/edit/' + path))
  async function verifyRead(status) {
    assert.ok(await actor.action('save').isDisabled())
    assert.equal(await actor.field('title').inputValue(), 'Pierwszy spacer')
    assert.ok(await actor.field('title').evaluate((input) => input.readOnly))
    if (status !== 200) await failRead(page, status)
    const get = page.waitForRequest(card)
    await actor.click('retry')
    assert.ok(new URL((await get).url()).pathname.endsWith('/records/' + path))
    await actor.text(status === 200 ? saved : unavailable)
  }
  await verifyRead(503)
  await verifyRead(0)
  await verifyRead(200)
  const en = page.locator('[data-locale=en]')
  await actor.tab('en')
  await actor.tab('pl')
  assert.match(await en.innerText(), /Добавить перевод/)
  assert.ok(await actor.action('save').isDisabled())
  await amend(actor, result.id, before)
}

async function lateResponse(page, select, second, result) {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  await page.route(
    card,
    async (route) => {
      const response = await route.fetch()
      started.resolve(response.url())
      await release.promise
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  await select.click()
  const first = await started.promise
  const late = page.waitForResponse(first)
  try {
    await second.click()
    await result.waitFor()
    assert.doesNotMatch(await result.innerText(), /Drugi spacer/)
  } finally {
    release.resolve()
  }
  await (await late).finished()
  await page.evaluate(
    () => new Promise((resolve) => globalThis.requestAnimationFrame(resolve)),
  )
  assert.doesNotMatch(await result.innerText(), /Drugi spacer/)
}

async function inspectChoices(actor) {
  const { page } = actor
  const row = page.locator('article').filter({ hasText: 'spacer' })
  const select = row.locator('button')
  const second = page.locator('article[data-id="archive/42"] button')
  const result = page.locator('[data-comparison-result]:focus')
  async function rejected(status) {
    await select.click()
    await result.filter({ hasText: title }).waitFor()
    await failRead(page, status)
    await second.click()
    await result
      .filter({ hasText: status === 404 ? missing : unavailable })
      .waitFor()
    assert.match(await result.innerText(), /archive\/42/)
    assert.equal(await actor.action('accept').count(), 0)
    assert.equal(await page.locator('.studio-preview').count(), 0)
    assert.equal(await actor.field('title').inputValue(), title)
  }
  await rejected(404)
  await rejected(503)
  await lateResponse(page, select, second, result)
  await select.click()
  await result.filter({ hasText: title }).waitFor()
  await actor.click('stay')
  assert.equal(await actor.field('title').inputValue(), title)
  assert.ok(await actor.action('save').isDisabled())
  await actor.click('reload')
  await select.click()
  await result.filter({ hasText: title }).waitFor()
  await actor.click('accept')
  await page.locator('h1:focus').waitFor()
}

async function lostResponse(actor) {
  const { page } = actor
  await actor.click('create')
  await actor.fill('title', title)
  await actor.fill('slug', 'spacer')
  const before = audit().length
  await page.route(
    list,
    async (route) => {
      assert.equal(route.request().method(), 'POST')
      const response = await route.fetch()
      assert.equal(response.status(), 201)
      await route.abort()
    },
    { times: 1 },
  )
  await actor.click('save')
  await actor.action('reload').waitFor()
  sql('REVOKE SELECT ON content.records FROM studio_api')
  await actor.click('reload')
  await actor.text(unavailable)
  assert.ok(await actor.action('stay').isDisabled())
  assert.ok(await actor.action('save').isDisabled())
  sql('GRANT SELECT ON content.records TO studio_api')
  await actor.click('retry')
  await inspectChoices(actor)
  const [id] = audit().at(before)
  assert.ok(page.url().endsWith('/edit/' + id))
  await amend(actor, id, before)
}

async function lostRequest(actor) {
  const { page } = actor
  const before = audit().length
  await actor.click('create')
  await actor.fill('title', 'Trzeci spacer')
  await actor.tab('en')
  await actor.fill('title', 'Third walk')
  await page.route(list, (route) => route.abort(), { times: 1 })
  await actor.click('save')
  await actor.action('reload').waitFor()
  sql(
    "DELETE FROM content.locales WHERE collection_key='articles' AND language_code='en'",
  )
  await actor.click('reload')
  await actor.action('open').first().waitFor()
  assert.ok(await actor.action('save').isDisabled())
  assert.equal(await actor.field('title').inputValue(), 'Third walk')
  await actor.click('accept-model')
  await page.locator('[data-action=recreate]:focus').waitFor()
  assert.ok(await actor.action('save').isDisabled())
  assert.equal(await page.locator('[data-locale=en]').count(), 0)
  await actor.click('recreate')
  assert.equal(audit().length, before)
  assert.equal(await actor.field('title').inputValue(), 'Trzeci spacer')
  const id = await actor.save(201)
  assert.deepEqual(audit().slice(before), [[id, 'create', 0, 1, ['pl']]])
  sql("INSERT INTO content.locales VALUES ('articles','en')")
  await actor.click('back')
}

export async function creationRecovery(actor) {
  let creates = 0
  function count(request) {
    if (
      request.method() === 'POST' &&
      request.url().endsWith('/articles/records')
    )
      creates++
  }
  actor.page.on('request', count)
  await knownRecord(actor)
  assert.equal(creates, 1)
  await lostResponse(actor)
  assert.equal(creates, 2)
  await lostRequest(actor)
  assert.equal(creates, 4)
  actor.page.off('request', count)
}

export async function modelChange(actor) {
  const before = audit().length
  await actor.tab('pl')
  await actor.fill('title', 'Tekst')
  await actor.tab('en')
  await actor.fill('title', 'English text')
  sql(
    "DELETE FROM content.locales WHERE collection_key='articles' AND language_code='en'",
  )
  try {
    await actor.language('en')
    await actor.action('reload').waitFor()
    assert.ok(await actor.action('save').isDisabled())
    assert.equal(await actor.field('title').inputValue(), 'English text')
    assert.ok(await actor.field('title').evaluate((input) => input.readOnly))
    await actor.tab('pl')
    assert.equal(await actor.field('title').inputValue(), 'Tekst')
    await actor.click('reload')
    await actor.click('discard')
    await actor.language('ru')
    await actor.tab('en')
    await actor.text('Перевод доступен только для чтения.')
    await actor.tab('pl')
    await actor.fill('summary', 'Tylko PL')
    const id = await actor.save()
    const entries = audit().slice(before)
    assert.equal(entries.length, 1)
    assert.equal(entries[0][0], id)
    assert.deepEqual(entries[0][4], ['pl'])
  } finally {
    sql("INSERT INTO content.locales VALUES ('articles','en')")
  }
  await actor.visit()
  await actor.field('title').waitFor()
}
