import assert from 'node:assert/strict'
import { env } from 'node:process'
import { recovery } from '../../web/studio/recovery.ts'
import { sql } from './browser.mjs'

const articles = '[data-collection="articles"]'
const other = '[data-collection="events"]'
const grants = 'studio.assignments'
const editor = "login_name='editor'"

export async function catalogs(actor) {
  const pairs = sql(`SELECT json_object_agg(language_code, labels) FROM (
    SELECT language_code, json_agg(message_text ORDER BY message_key DESC) AS labels
    FROM studio.ui_messages WHERE message_key IN ('ui.retry','ui.unavailable')
    GROUP BY language_code) AS fallback`)
  assert.deepEqual(recovery, JSON.parse(pairs))
  const key = "message_key='admin.logout' AND language_code='en'"
  sql(`UPDATE studio.ui_messages SET message_text='Exit Studio' WHERE ${key}`)
  try {
    await actor.login()
    const response = actor.page.waitForResponse('**/ui/workspace?locale=en')
    await actor.language('en')
    assert.equal((await response).status(), 200)
    assert.equal(await actor.action('logout').innerText(), 'Exit Studio')
    await actor.click('logout')
    await actor.action('login').waitFor()
  } finally {
    sql(`UPDATE studio.ui_messages SET message_text='Sign out' WHERE ${key}`)
  }
}

export async function logoutLock(actor) {
  const { page } = actor
  const before = await actor.field('slug').inputValue()
  const release = Promise.withResolvers()
  await page.route(
    '**/studio/session',
    async (route) => {
      const request = route.request()
      assert.equal(request.method(), 'DELETE')
      await release.promise
      await route.continue({
        headers: { ...request.headers(), 'x-csrf-token': 'invalid' },
      })
    },
    { times: 1 },
  )
  const started = page.waitForRequest((r) => r.method() === 'DELETE')
  await actor.click('logout')
  await started
  try {
    const controls = [
      '[name=title]',
      '[name=slug]',
      '[data-locale=en]',
      '[data-action=save]',
    ]
    await Promise.all(
      controls.map(async (selector) => {
        assert.ok(await page.locator(selector).isDisabled(), selector)
      }),
    )
  } finally {
    release.resolve()
  }
  await actor.text('Выход не подтверждён.')
  assert.ok(await actor.field('slug').isEnabled())
  assert.equal(await actor.field('slug').inputValue(), before)
}

async function restore(actor) {
  const { page } = actor
  const session = page.waitForResponse('**/studio/session')
  const workspace = page.waitForResponse('**/ui/workspace?*')
  sql(`DELETE FROM studio.ui_messages
        WHERE message_key='admin.logout' AND language_code='ru'`)
  try {
    await actor.visit()
    assert.equal((await session).status(), 200)
    assert.equal((await workspace).status(), 503)
    await actor.action('retry').waitFor()
  } finally {
    sql("INSERT INTO studio.ui_messages VALUES ('admin.logout','ru','Выйти')")
  }
  await actor.language('pl')
  await page.locator(articles).waitFor()
  assert.equal(await actor.field('password').count(), 0)
  await actor.language('ru')
}

async function lostList(actor) {
  const { page } = actor
  await actor.list()
  await actor.action('open').first().waitFor()
  sql(`DELETE FROM ${grants} WHERE ${editor} AND collection_key='articles'`)
  await actor.language('en')
  await page.locator(other).waitFor()
  assert.equal(await page.locator(articles).count(), 0)
  assert.equal(await page.locator('article').count(), 0)
  assert.equal(await actor.action('create').count(), 0)
  sql("INSERT INTO studio.assignments VALUES ('editor','articles','editor')")
  await actor.language('ru')
}

async function revokeDuringRead(peer, hold) {
  // Lose just this collection between the rights probe and the model read.
  const model = '**/events/model?*'
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const catalog = '**/ui/workspace?locale=en'
  const handled = Promise.withResolvers()
  let intercepted = false
  // Keep interception active until both concurrent routes have settled.
  async function intercept(route) {
    if (intercepted) return route.continue()
    intercepted = true
    if (!hold) {
      handled.resolve(route.abort())
      started.resolve()
      return
    }
    started.resolve()
    await release.promise
    handled.resolve(route.continue())
  }
  await peer.page.route(catalog, intercept)
  await peer.page.route(
    model,
    async (route) => {
      sql(`DELETE FROM ${grants} WHERE ${editor} AND collection_key='events'`)
      await started.promise
      await route.continue()
    },
    { times: 1 },
  )
  const denied = peer.page.waitForResponse(model)
  try {
    await peer.field('language').selectOption('en')
    assert.equal((await denied).status(), 403)
    // The protected form must disappear before a new catalog can load.
    await peer.field('slug').waitFor({ state: 'detached' })
  } finally {
    release.resolve()
    await handled.promise
    await peer.page.unroute(catalog, intercept)
  }
  await peer.page.locator(articles).waitFor()
  assert.equal(await peer.page.locator(other).count(), 0)
}

async function twoTabs(actor, peer, id) {
  await peer.visit(env.STUDIO_URL)
  await peer.page.locator(other).click()
  await peer.click('create')
  await peer.field('slug').waitFor()
  await actor.list()
  await actor.open(id)
  await actor.tab('pl')
  await actor.fill('title', 'Notatki')
  await actor.tab('en')
  await actor.fill('title', 'Notes')
  const caret = await actor.field('title').evaluate((input) => {
    input.setSelectionRange(1, 4)
    return [input.selectionStart, input.selectionEnd, globalThis.scrollY]
  })
  await revokeDuringRead(peer, false)
  sql("INSERT INTO studio.assignments VALUES ('editor','events','editor')")
  await peer.visit(env.STUDIO_URL)
  await peer.page.locator(other).click()
  await peer.click('create')
  await peer.field('slug').waitFor()
  await revokeDuringRead(peer, true)
  assert.equal(await actor.field('title').inputValue(), 'Notes')
  assert.deepEqual(
    await actor
      .field('title')
      .evaluate((input) => [
        input.selectionStart,
        input.selectionEnd,
        globalThis.scrollY,
      ]),
    caret,
  )
  await actor.tab('pl')
  assert.equal(await actor.field('title').inputValue(), 'Notatki')
}

async function changeEmployee(actor, peer) {
  const { page } = actor
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const catalog = '**/ui/workspace?locale=kk'
  await page.route(
    catalog,
    async (route) => {
      const response = await route.fetch()
      assert.equal(response.status(), 200)
      started.resolve()
      await release.promise
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  const late = page.waitForResponse(catalog)
  await actor.field('language').selectOption('kk')
  await started.promise
  try {
    await peer.click('logout')
    await peer.action('login').waitFor()
    await actor.action('login').waitFor()
    assert.equal(await actor.field('title').count(), 0)
    peer.role = 'publisher'
    await peer.authenticate()
    await peer.page.locator(articles).waitFor()
    await page.getByRole('heading', { name: 'publisher' }).waitFor()
  } finally {
    release.resolve()
  }
  await (await late).finished()
  await page.goBack()
  await actor.action('open').first().waitFor()
  await page.locator('.studio-brand').click()
  await page.getByRole('heading', { name: 'publisher' }).waitFor()
  assert.equal(await page.locator('html').getAttribute('lang'), 'ru')
  assert.equal(await actor.field('title').count(), 0)
  assert.doesNotMatch(
    await actor.page.locator('body').innerText(),
    /Notes|Notatki/,
  )
}

export async function accessChanges(staff, id) {
  const actor = await staff()
  const before = sql('SELECT count(*) FROM studio.editorial_audit')
  sql(`INSERT INTO content.collections VALUES ('events',true);
       INSERT INTO content.models VALUES ('events',1,true);
       INSERT INTO content.locales VALUES ('events','pl');
       INSERT INTO studio.assignments VALUES ('editor','events','editor')`)
  await actor.login()
  await restore(actor)
  await lostList(actor)
  const peer = await staff('editor', actor)
  await twoTabs(actor, peer, id)
  await changeEmployee(actor, peer)
  assert.equal(sql('SELECT count(*) FROM studio.editorial_audit'), before)
}
