import assert from 'node:assert/strict'
import { env } from 'node:process'
import { test } from 'node:test'
import { bounded, launchPortal } from '../portal/recovery.test.mjs'
import { accessChanges, catalogs, logoutLock } from './access.mjs'
import { creationRecovery, modelChange } from './reconcile.mjs'
import { staffBrowser, sql } from './browser.mjs'
import { isolation, readers, slug, original, updated } from './visitor.mjs'

const english = 'draft-en-only'
const privateNote = 'redakcja-test'
const body = 'Wzdłuż Wisły. ' + 'W sobotę idziemy na spacer. '.repeat(90)
const pl = 'pl'
const en = 'en'
const audit = () => sql('SELECT count(*) FROM studio.editorial_audit')

async function signIn(editor) {
  const { page } = editor
  await page.route('**/ui/login?*', (route) => route.abort(), { times: 1 })
  await editor.visit(env.STUDIO_URL)
  await editor.click('retry')
  await editor.fill('login', 'editor')
  await editor.fill('password', 'incorrect')
  await editor.click('login')
  await editor.text('Проверьте логин и пароль.')
  assert.equal(await editor.field('password').inputValue(), '')
  await editor.login()
  await editor.list()
  await editor.field('state').selectOption('ready')
  await editor.text('По этим фильтрам записей нет.')
  await editor.click('reset')
  await editor.open('archive/42')
  assert.match(page.url(), /\/edit\/~[\w-]+$/)
  await editor.click('back')
  await page.locator('article[data-id="archive/42"] button:focus').waitFor()
  await editor.open('archive/42')
  await editor.visit()
  await editor.field('slug').waitFor()
}

async function listErrors(editor) {
  const records = env.STUDIO_URL + '/records/articles'
  await editor.visit(records + '/edit/missing')
  await editor.text('Запись недоступна.')
  sql('REVOKE SELECT ON content.records FROM studio_api')
  await editor.click('back')
  await editor.text('Сервис временно недоступен.')
  sql('GRANT SELECT ON content.records TO studio_api')
  await editor.click('retry')
  await editor.action('open').first().waitFor()
}

async function pagination(actor) {
  sql(
    'INSERT INTO content.records (record_id,collection_key) ' +
      "SELECT 'zz'||n,'articles' FROM generate_series(1,15) n",
  )
  await actor.visit()
  await actor.click('next')
  const row = actor.page.locator('article').first()
  const id = await row.getAttribute('data-id')
  await actor.open(id)
  await actor.click('back')
  await actor.page.locator('article button:focus').waitFor()
  assert.equal(await row.getAttribute('data-id'), id)
  await actor.click('previous')
  await actor.page.locator('article[data-id="archive/42"]').waitFor()
}

async function addressPreview(editor) {
  const preview = editor.page.locator('#slug-path')
  const empty = editor.page.locator('#slug-empty')
  assert.equal(await empty.innerText(), 'Без адреса · /pl/articles/…')
  assert.equal(await preview.count(), 0)
  await editor.fill('slug', '.')
  assert.equal(await preview.count(), 0)
  await editor.fill('slug', '..')
  assert.equal(await preview.count(), 0)
  await editor.fill('slug', '%2e')
  await editor.text('/pl/articles/%252e')
  await editor.fill('slug', 'Spacer nad Wartą')
  await editor.text('/pl/articles/Spacer%20nad%20Wart%C4%85')
  assert.equal(await empty.count(), 0)
}

async function create(editor) {
  await editor.click('create')
  await editor.tab(en)
  await editor.field('title').waitFor()
  await editor.tab(pl)
  assert.ok(await editor.action('save').isDisabled())
  await editor.fill('slug', 'anuluj')
  await editor.click('back')
  await editor.click('stay')
  assert.equal(await editor.field('slug').inputValue(), 'anuluj')
  await editor.click('back')
  await editor.click('discard')
  await editor.click('create')
  assert.equal(await editor.field('slug').inputValue(), '')
  await addressPreview(editor)
  await editor.fill('slug', slug)
  await editor.fill('title', original)
  await editor.fill('body', body)
  await editor.fill('internal_key', privateNote)
  await editor.tab(en)
  await editor.fill('title', english)
  await editor.field('theme').selectOption('dark')
  await editor.page.route('**/ui/workspace?*', (route) => route.abort(), {
    times: 1,
  })
  await editor.field('language').selectOption('kk')
  await editor.text('Сервис временно недоступен.')
  assert.equal(await editor.page.locator('html').getAttribute('lang'), 'ru')
  assert.equal(await editor.field('title').inputValue(), english)
  await editor.click('retry')
  await editor.page.locator('html[lang=kk]').waitFor()
  assert.equal(await editor.action('save').innerText(), 'Нобайды сақтау')
  await editor.language(en)
  await editor.text('Save draft')
  await editor.language(pl)
  assert.equal(await editor.field('title').inputValue(), english)
  await editor.tab(pl)
  await editor.text('Zapisz szkic')
  await editor.language('ru')
  assert.equal(await editor.field('body').inputValue(), body)
  const id = await saveAndRestore(editor)
  assert.equal(audit(), '1')
  assert.equal(
    sql('SELECT cardinality(languages) FROM studio.editorial_audit'),
    '2',
  )
  await editor.click('back')
  await editor.field('locale').selectOption(en)
  await editor.field('state').selectOption('draft')
  await editor.open(id)
  await editor.tab(en)
  assert.equal(await editor.field('title').inputValue(), english)
  await editor.tab(pl)
  assert.equal(await editor.field('internal_key').inputValue(), privateNote)
  return id
}

async function prepare(editor) {
  await editor.command('prepare')
  await editor.page
    .locator('[data-locale=pl]')
    .filter({ hasText: 'Готов' })
    .waitFor()
  assert.equal(await editor.action('publish').count(), 0)
}

async function publish(publisher, version) {
  await publisher.click('publish')
  const check = publisher.page.locator('dialog[open]')
  await check.filter({ hasText: '/pl/articles/' + slug }).waitFor()
  assert.match(await check.innerText(), /PL/)
  const identity = check.locator('p.om-meta')
  const id = await identity.locator('bdi').innerText()
  assert.equal((await identity.innerText()).trim(), id)
  if (version > 1) {
    assert.match(await check.innerText(), /Версия на сайте №1/)
  }
  const result = await publisher.command('confirm')
  assert.equal(result.publicationVersion, version)
  assert.equal(result.locale, pl)
  await publisher.page
    .getByRole('status')
    .filter({ hasText: 'Перевод опубликован.' })
    .waitFor()
}

async function firstRelease(editor, publisher, id, read) {
  await prepare(editor)
  const feedback = editor.page.getByRole('status').filter({
    hasText: 'Готов к публикации',
  })
  await feedback.waitFor()
  await editor.tab(en)
  await feedback.waitFor({ state: 'hidden' })
  await editor.fill('summary', 'Incomplete')
  await editor.save()
  await editor.click('back')
  await editor.page.locator('article button:focus').waitFor()
  assert.equal(await editor.field('locale').inputValue(), en)
  assert.equal(await editor.field('state').inputValue(), 'draft')
  await publisher.login()
  await publisher.list()
  await publisher.field('locale').selectOption(pl)
  await publisher.field('state').selectOption('ready')
  await publisher.open(id)
  await publisher.tab(pl)
  const before = audit()
  const { page } = publisher
  await page.setViewportSize({ width: 390, height: 800 })
  await publisher.click('publish')
  await page.locator('dialog[open] h2:focus').waitFor()
  assert.equal(
    await page.locator('dialog[open]').evaluate((dialog) => dialog.scrollTop),
    0,
  )
  await page.keyboard.press('Escape')
  await page.locator('[data-action=publish]:focus').waitFor()
  await publisher.click('publish')
  await publisher.click('cancel')
  assert.equal(audit(), before)
  await publish(publisher, 1)
  await read(original, 1)
  await publisher.click('back')
  await publisher.text('По этим фильтрам записей нет.')
  await publisher.page.locator('h1:focus').waitFor()
  assert.equal(await publisher.field('state').inputValue(), 'ready')
  await publisher.click('reset')
}

async function stale(editor, other, id) {
  await editor.open(id)
  await editor.tab(pl)
  await other.login()
  await other.list()
  await other.open(id)
  await other.tab(pl)
  await other.fill('title', 'Druga redakcja')
  await other.tab(en)
  await other.fill('title', 'Second draft')
  await editor.fill('title', updated)
  await editor.save()
  const before = audit()
  assert.equal((await other.command('save', 409)).code, 'revision_conflict')
  await other.text(
    'Запись уже изменили. Скопируйте свой текст перед загрузкой новой версии.',
  )
  await other.tab(en)
  assert.equal(await other.field('title').inputValue(), 'Second draft')
  await other.tab(pl)
  assert.equal(await other.field('title').inputValue(), 'Druga redakcja')
  await other.click('reload')
  await other.page.locator('h2:focus').waitFor()
  await other.page.getByText(updated, { exact: false }).first().waitFor()
  assert.equal(await other.field('title').inputValue(), 'Druga redakcja')
  await other.click('stay')
  await other.page.locator(':focus > [role=alert]').waitFor()
  await retryLanguage(other)
  await other.click('reload')
  await other.page
    .locator('.studio-preview')
    .filter({ hasText: updated })
    .waitFor()
  await other.click('discard')
  await other.page.locator('h1:focus').waitFor()
  await other.page
    .locator('label')
    .filter({ hasText: 'Tytuł' })
    .first()
    .waitFor()
  await other.language('ru')
  assert.equal(await other.field('title').inputValue(), updated)
  assert.equal(audit(), before)
}

async function rejected(editor, publisher, id, read) {
  await prepare(editor)
  await publisher.open(id)
  await publisher.tab(pl)
  await publisher.click('publish')
  await editor.fill('summary', 'Zmiana po zatwierdzeniu')
  await editor.save()
  assert.equal(
    (await publisher.command('confirm', 409)).code,
    'revision_conflict',
  )
  await read(original, 1)
  await prepare(editor)
  await publisher.visit()
  await publisher.tab(pl)
  await publisher.click('publish')
  const label =
    "collection_key='articles' AND model_version=1 AND language_code='pl'" +
    " AND field_key='title'"
  sql("UPDATE content.field_labels SET field_label='Nagłówek' WHERE " + label)
  assert.equal((await publisher.command('confirm', 409)).code, 'not_ready')
  await publisher.text('Перевод нужно подготовить заново.')
  sql("UPDATE content.field_labels SET field_label='Tytuł' WHERE " + label)
  await read(original, 1)
  await publisher.visit()
  await publisher.tab(pl)
  await publish(publisher, 2)
  await read(updated, 2)
}

async function errors(actor) {
  await actor.click('back')
  await actor.page.setViewportSize({ width: 320, height: 800 })
  await actor.click('create')
  await actor.fill('title', 'Kopia')
  await actor.save(201)
  assert.equal(await actor.page.locator('h1').innerText(), 'Kopia')
  await actor.command('prepare', 422)
  const invalid = async (name) => {
    const control = actor.field(name)
    await actor.page
      .locator('[name=' + name + '][aria-invalid=true]:focus')
      .waitFor()
    assert.ok(await control.getAttribute('aria-describedby'))
    const message = await actor.page.getByRole('alert').boundingBox()
    assert.ok(message && message.y >= 0 && message.y + message.height <= 800)
  }
  await invalid('slug')
  assert.equal(await actor.page.locator('#slug-path').count(), 0)
  assert.equal(await actor.field('slug').getAttribute('placeholder'), null)
  assert.equal(
    await actor.field('slug').getAttribute('aria-describedby'),
    'slug-example slug-error slug-empty',
  )
  await actor.fill('slug', 'invalid/path')
  assert.ok(await actor.action('prepare').isDisabled())
  await actor.save()
  await actor.command('prepare', 422)
  await invalid('slug')
  assert.ok(
    (await actor.field('slug').getAttribute('aria-describedby')).includes(
      'slug-example',
    ),
  )
  await actor.page
    .locator('#slug-example')
    .filter({ hasText: '/pl/articles/' })
    .waitFor()
  await actor.fill('slug', 'wiosna')
  await actor.save()
  await actor.command('prepare', 422)
  await invalid('body')
  await actor.fill('body', 'Nowa treść')
  await actor.save()
  assert.equal((await actor.command('prepare', 409)).code, 'slug_conflict')
  await actor.text('Адрес занят. Выберите другой.')
  await actor.fill('slug', 'nowa')
  await actor.fill('summary', 'Usunąć')
  await actor.save()
  await actor.fill('summary', '')
  const before = Number(audit())
  await actor.page.route(
    '**/records/*',
    async (route) => {
      assert.equal(route.request().method(), 'PATCH')
      await route.fetch()
      await route.abort()
    },
    { times: 1 },
  )
  await actor.click('save')
  await actor.text(
    'Результат операции неизвестен. Проверьте запись перед повтором.',
  )
  assert.equal(Number(audit()), before + 1)
  await actor.click('reload')
  await actor.click('discard')
  assert.equal(await actor.field('summary').inputValue(), '')
}

async function disabled(actor, id, first, second) {
  await actor.visit()
  await actor.tab(first)
  await actor.fill('title', 'Zmiana ' + first)
  await actor.tab(second)
  await actor.fill('title', 'Zmiana ' + second)
  const before = audit()
  sql(
    "DELETE FROM content.locales WHERE collection_key='articles' AND language_code='en'",
  )
  const patch = actor.page.waitForRequest(
    (request) => request.method() === 'PATCH',
  )
  const result = await actor.command('save', 409)
  const batch = (await patch).postDataJSON().translations
  assert.deepEqual(
    batch.map((t) => t.locale),
    [second, first],
  )
  assert.equal(result.code, 'model_conflict')
  assert.equal(audit(), before)
  await actor.click('reload')
  await actor.click('discard')
  await actor.tab(en)
  await actor.text('Перевод доступен только для чтения.')
  await actor.visit()
  await actor.text('Перевод доступен только для чтения.')
  await actor.tab(pl)
  assert.equal(await actor.field('title').inputValue(), updated)
  await actor.fill('summary', 'Zapis tylko po polsku ' + first)
  assert.equal(await actor.save(), id)
  sql("INSERT INTO content.locales VALUES ('articles','en')")
  await actor.visit()
  await actor.tab(en)
  assert.equal(await actor.field('title').inputValue(), english)
}

// Delay an actual authorized response until the other action has completed.
async function holdCard(page) {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  await page.route(
    '**/records/*?labelLocale=*',
    async (route) => {
      const response = await route.fetch()
      assert.equal(response.status(), 200)
      started.resolve()
      await release.promise
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  return { started: started.promise, release: release.resolve }
}

async function revokedWhileLoading(actor, id) {
  const held = await holdCard(actor.page)
  await actor.page.locator('article[data-id="' + id + '"] button').click()
  await bounded(held.started, 6000, 'Expected a pending record read')
  sql("DELETE FROM studio.assignments WHERE login_name='editor'")
  try {
    await actor.page.evaluate(() =>
      globalThis.dispatchEvent(new globalThis.Event('focus')),
    )
    await actor.text('Нет доступных коллекций.')
    assert.ok(await actor.action('logout').isEnabled())
  } finally {
    held.release()
    sql("INSERT INTO studio.assignments VALUES ('editor','articles','editor')")
  }
  await actor.click('logout')
  await actor.action('login').waitFor()
  assert.equal(await actor.field('title').count(), 0)
}

async function retryLanguage(actor) {
  const { page } = actor
  await page.route('**/ui/workspace?*', (route) => route.abort(), { times: 1 })
  await actor.field('language').selectOption(pl)
  await actor.text('Сервис временно недоступен.')
  const held = await holdCard(page)
  await actor.click('reload')
  await bounded(held.started, 6000, 'Expected a pending record read')
  try {
    assert.ok(await actor.action('retry').isDisabled())
  } finally {
    held.release()
  }
  await actor.action('discard').waitFor()
  await actor.click('retry')
  await page.locator('html[lang=pl]').waitFor()
}

async function permissionChange(publisher) {
  await publisher.tab(pl)
  await publisher.fill('title', 'Moja wersja')
  await publisher.tab(en)
  await publisher.fill('title', 'My version')
  sql(
    "UPDATE studio.assignments SET role_key='editor' WHERE login_name='publisher'",
  )
  await publisher.language(en)
  assert.equal(await publisher.action('publish').count(), 0)
  assert.equal(await publisher.field('title').inputValue(), 'My version')
  await publisher.tab(pl)
  assert.equal(await publisher.field('title').inputValue(), 'Moja wersja')
  assert.ok(await publisher.action('save').isEnabled())
  await publisher.language('ru')
  await publisher.click('back')
  await publisher.click('discard')
  await publisher.action('create').waitFor()
  sql(
    "UPDATE studio.assignments SET role_key='publisher' WHERE login_name='publisher'",
  )
  await publisher.visit()
}

// Deny a real DELETE without changing the session cookie.
async function deniedLogout(actor) {
  await actor.page.route(
    '**/studio/session',
    (route) =>
      route.continue({
        headers: { ...route.request().headers(), 'x-csrf-token': 'invalid' },
      }),
    { times: 1 },
  )
  const denied = actor.page.waitForResponse(
    (r) => r.request().method() === 'DELETE',
  )
  await actor.click('logout')
  assert.equal((await denied).status(), 403)
  await actor.text('Выход не подтверждён.')
  await actor.action('logout').waitFor()
  assert.equal(await actor.action('login').count(), 0)
}

async function revoked(editor, publisher, id, staff) {
  await editor.tab(pl)
  await prepare(editor)
  await publisher.visit()
  await permissionChange(publisher)
  await publisher.open(id)
  await publisher.tab(pl)
  await publisher.click('publish')
  sql("DELETE FROM studio.assignments WHERE login_name='publisher'")
  await publisher.command('confirm', 403)
  await publisher.text('Нет доступных коллекций.')
  assert.equal(await publisher.field('title').count(), 0)
  await deniedLogout(publisher)
  await publisher.page.route('**/studio/session', (route) => route.abort(), {
    times: 1,
  })
  await publisher.click('logout')
  await publisher.text('Выход не подтверждён.')
  await publisher.click('logout')
  await publisher.action('login').waitFor()
  await publisher.page.goBack()
  assert.equal(await publisher.field('title').count(), 0)
  await editor.fill('title', 'Tylko dla redakcji')
  const peer = await staff('editor', editor)
  await peer.visit(env.STUDIO_URL)
  await peer.list()
  await peer.open(id)
  sql(`UPDATE studio.sessions SET expires_at=now()-interval '1 second'
        WHERE login_name='editor'`)
  await editor.command('save', 401)
  await peer.action('login').waitFor()
  assert.equal(await peer.field('title').count(), 0)
  await editor.action('login').waitFor()
  assert.equal(await editor.field('title').count(), 0)
}

test(
  'Studio publication through the HTTPS workspace',
  { timeout: 180000 },
  async (t) => {
    const server = launchPortal(env.API_URL)
    t.after(server.close)
    const { browser, staff, check } = await staffBrowser(t)
    const read = readers(browser, await server.ready)
    await isolation(t)
    sql(
      "INSERT INTO content.records(record_id,collection_key) VALUES ('archive/42','articles')",
    )
    const editor = await staff()
    const publisher = await staff('publisher')
    const other = await staff()
    await catalogs(editor)
    await signIn(editor)
    await logoutLock(editor)
    await listErrors(editor)
    const id = await create(editor)
    await read()
    await firstRelease(editor, publisher, id, read)
    await stale(editor, other, id)
    await rejected(editor, publisher, id, read)
    await errors(other)
    await disabled(editor, id, pl, en)
    await disabled(editor, id, en, pl)
    await other.click('back')
    await modelChange(editor)
    await accessChanges(staff, id)
    await creationRecovery(other)
    await pagination(other)
    await revokedWhileLoading(other, id)
    await revoked(editor, publisher, id, staff)
    await read(updated, 2)
    await check()
  },
)

async function saveAndRestore(editor) {
  await editor.tab(en)
  const id = await editor.save(201)
  const card = editor.page.url()
  await editor.fill('title', 'Unsaved English text')
  await editor.page.goBack()
  await editor.click('stay')
  assert.equal(await editor.field('title').inputValue(), 'Unsaved English text')
  await editor.fill('title', english)
  assert.equal(editor.page.url(), card)
  await editor.visit()
  assert.equal(editor.page.url(), card)
  await editor.field('title').waitFor()
  assert.equal(await editor.field('title').inputValue(), english)
  await editor.page.goBack()
  await editor.action('create').waitFor()
  await editor.page.goForward()
  await editor.field('title').waitFor()
  assert.equal(editor.page.url(), card)
  assert.equal(await editor.field('title').inputValue(), english)
  const bar = editor.page.locator('footer')
  assert.match(await bar.innerText(), /EN/)
  assert.match(await bar.innerText(), /Сохранятся все изменённые переводы/)
  await editor.tab(pl)
  assert.match(await bar.innerText(), /PL/)
  assert.equal(await editor.field('internal_key').inputValue(), privateNote)
  await editor.tab(en)
  await editor.visit()
  await editor.field('title').waitFor()
  assert.equal(await editor.field('title').inputValue(), english)
  return id
}
