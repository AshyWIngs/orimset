import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { log } from 'node:console'
import { once } from 'node:events'
import { readdirSync, writeFileSync } from 'node:fs'
import process from 'node:process'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { clearTimeout, setTimeout } from 'node:timers'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import bundle from 'playwright-core/lib/coreBundle'

export const spring = '/pl/articles/wiosna'
export const summer = '/pl/articles/lato'
export const english = '/en/articles/wiosna'
export const missing = {
  pl: { lang: 'pl', message: 'Ten artykuł nie jest dostępny po polsku.' },
  ru: { lang: 'ru', message: 'Статья недоступна на русском языке.' },
  kk: { lang: 'kk', message: 'Бұл мақала қазақ тілінде қолжетімсіз.' },
  en: { lang: 'en', message: 'This article is unavailable in English.' },
  unknown: {
    lang: 'en',
    message: 'This article is unavailable in the requested language.',
  },
}
export const body = 'W parku kwitną jabłonie.'
const privateData =
  /PRIVATE_|DRAFT_|internal_key|admin\.|\/studio\/|127\.0\.0\.1|probe-credential/

// setup installs only the headless shell. chromium.executablePath() resolves
// the full browser, so use the registry shipped with the locked Playwright.
export function chromiumShell() {
  return bundle.registry.registry
    .findExecutable('chromium-headless-shell')
    .executablePathOrDie('javascript')
}

export function launchPortal(origin, cwd) {
  const child = spawn(process.execPath, ['web/.output/server/index.mjs'], {
    cwd,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      NODE_ENV: 'production',
      NUXT_API_URL: origin,
      NITRO_HOST: '127.0.0.1',
      NITRO_PORT: '0',
      NODE_V8_COVERAGE: cwd ? undefined : process.env.NODE_V8_COVERAGE,
    },
  })
  const exit = once(child, 'exit')
  const lines = createInterface({ input: child.stdout })
  const signal = globalThis.AbortSignal.timeout(15000)
  const ready = Promise.race([once(lines, 'line', { signal }), exit]).then(
    ([line]) => {
      const match = String(line).match(
        /Listening on (http:\/\/127\.0\.0\.1:\d+)/,
      )
      assert.ok(match, 'Nuxt must start on its own loopback port')
      return match[1]
    },
  )
  async function close() {
    const requested = child.kill('SIGTERM')
    const timeout = setTimeout(() => child.kill('SIGKILL'), 5000)
    const status = await exit.finally(() => clearTimeout(timeout))
    assert.ok(requested, 'Nuxt exited before shutdown was requested')
    assert.deepEqual(status, [0, null], 'Nuxt failed to stop gracefully')
  }
  return { child, ready, close }
}

export async function html(base, path, status) {
  const response = await globalThis.fetch(base + path, {
    headers: {
      cookie: 'session=probe-credential',
      authorization: 'Bearer probe-credential',
      'x-forwarded-host': 'example.invalid',
    },
    redirect: 'error',
    signal: globalThis.AbortSignal.timeout(10000),
  })
  assert.equal(response.status, status, path)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const text = await response.text()
  assert.ok(!privateData.test(text), 'Private data in SSR response')
  return text
}

export function assertSpring(page) {
  assert.match(page, /data-publication-version="7"/)
  assert.match(page, /<h1[^>]*>Wiosna<\/h1>/)
  assert.match(page, /<p>W parku kwitną jabłonie\.<\/p>/)
  assert.doesNotMatch(page, /Opis|article-lead"|Zielony sad/)
}

export async function missingHtml(base, path, { lang, message }) {
  const text = await html(base, path, 404)
  assert.doesNotMatch(text, /Wiosna|jabłonie|<article|<main[^>]*>.*<a /)
  assert.equal(text.match(/<html[^>]* lang="([^"]+)"/)?.[1], lang, path)
  assert.equal(text.match(/<title>(.*?)<\/title>/)?.[1], message, path)
  const headings = [...text.matchAll(/<h1[^>]*>(.*?)<\/h1>/g)]
  assert.deepEqual(
    headings.map((match) => match[1]),
    [message],
    path,
  )
}

export async function navigate(page, path, lang) {
  await page.evaluate((target) => {
    const app = globalThis.document.querySelector('#__nuxt').__vue_app__
    return app.config.globalProperties.$router.push(target)
  }, path)
  await page.waitForSelector('h1:focus')
  assert.equal(await page.locator('html').getAttribute('lang'), lang)
  assert.equal(await page.title(), await page.locator('h1').innerText())
}

export async function hydrated(page) {
  await page.waitForFunction(
    () =>
      globalThis.document.querySelector('#__nuxt').__vue_app__?.$nuxt
        ?.isHydrating === false,
  )
}

export function watchHydration(page) {
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (/hydrat|mismatch/i.test(message.text())) errors.push(message.text())
  })
  return errors
}

const unavailable = 'Ten artykuł jest chwilowo niedostępny.'
const initial = {
  version: '7',
  title: 'Wiosna',
  text: body,
  check: assertSpring,
}
const updated = {
  version: '8',
  title: 'Maj',
  text: 'Zielony sad.',
  check: assertUpdated,
}
const controller = new globalThis.AbortController()
const { signal } = controller

// Bash owns all database changes. Acknowledge only fully checked phases.
function waitForPhase(phase) {
  const deadline = Date.now() + 90000
  function poll() {
    signal.throwIfAborted()
    if (readdirSync('.').includes(phase)) return
    assert.ok(Date.now() < deadline, 'Timed out waiting for ' + phase)
    return delay(100, undefined, { signal }).then(poll)
  }
  return poll()
}

function logResult(phase, result) {
  signal.throwIfAborted()
  log(`Portal recovery ${phase} SSR, JS on/off: ${result}`)
}

function assertUpdated(text) {
  assert.match(text, /data-publication-version="8"/)
  assert.match(text, />Maj<\/h1>/)
  assert.match(text, />Zielony sad\.<\/p>/)
  assert.doesNotMatch(text, /Wiosna|jabłonie|Opis|article-lead"/)
}

function assertUnavailable(text) {
  assert.ok(text.includes(unavailable))
  assert.doesNotMatch(text, /<article|Wiosna|jabłonie|\bMaj\b|Zielony sad/)
}

function retryLink(page) {
  return page.getByRole('link', { name: 'Spróbuj ponownie', exact: true })
}

async function retry(page, url) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url() === url &&
        res.frame() === page.mainFrame() &&
        res.request().isNavigationRequest(),
    ),
    retryLink(page).click(),
  ])
  return response
}

async function checkFailure(page) {
  assert.equal(await page.locator('article').count(), 0)
  assert.equal(await page.locator('h1').innerText(), unavailable)
  assert.ok(await page.locator('h1').isVisible())
  assert.ok(await retryLink(page).isVisible())
  assert.doesNotMatch(
    await page.locator('main').innerText(),
    /Wiosna|jabłonie|\bMaj\b|Zielony sad/,
  )
}

// Exercise client-side navigation from the open publication before the
// document request. A client transport error alone must not pass as HTTP 503.
async function navigateDuringOutage(page, base) {
  const [response] = await Promise.all([
    page.waitForResponse((res) => {
      const url = new globalThis.URL(res.url())
      return (
        url.origin === base &&
        url.pathname === '/api/article' &&
        url.searchParams.get('slug') === 'lato' &&
        url.searchParams.get('locale') === 'pl'
      )
    }),
    navigate(page, summer, 'pl'),
  ])
  assert.equal(response.status(), 503)
  assert.deepEqual(await response.json(), { status: 503 })
  await checkFailure(page)
}

async function checkArticle(page, publication) {
  const article = page.locator('article')
  assert.equal(
    await article.getAttribute('data-publication-version'),
    publication.version,
  )
  assert.equal(await page.locator('h1').innerText(), publication.title)
  assert.ok(await page.locator('h1').isVisible())
  assert.equal(await article.locator('p').innerText(), publication.text)
  assert.ok(await article.locator('p').isVisible())
  assert.equal(await page.locator('main a').count(), 0)
}

async function openReader(browser, javaScriptEnabled) {
  const page = await browser.newPage({ javaScriptEnabled })
  page.setDefaultTimeout(15000)
  const errors = watchHydration(page)
  return { page, javaScriptEnabled, errors }
}

async function checkPage(base, reader, publication, action) {
  const { page, javaScriptEnabled, errors } = reader
  const url = base + spring
  const response = await action(page, url)
  assert.equal(response.url(), url)
  assert.equal(response.request().redirectedFrom(), null)
  assert.equal(response.status(), publication ? 200 : 503)
  assert.equal(response.headers()['cache-control'], 'no-store')
  const source = await response.text()
  assert.ok(!privateData.test(source), 'Private data in document response')
  if (javaScriptEnabled) await hydrated(page)
  assert.equal(page.url(), url)
  assert.equal(await page.locator('html').getAttribute('lang'), 'pl')
  assert.equal(await page.title(), publication?.title ?? unavailable)
  const dom = await page.content()
  assert.ok(!privateData.test(dom), 'Private data in rendered document')
  const check = publication ? publication.check : assertUnavailable
  check(source)
  check(dom)
  if (publication) await checkArticle(page, publication)
  else await checkFailure(page)
  assert.deepEqual(errors, [])
}

async function verify(browser, base) {
  const [interactive, plain] = await Promise.all([
    openReader(browser, true),
    openReader(browser, false),
  ])
  async function checkBoth(publication, action) {
    await Promise.all(
      [interactive, plain].map((reader) =>
        checkPage(base, reader, publication, action),
      ),
    )
  }
  const open = (page, url) => page.goto(url)
  assertSpring(await html(base, spring, 200))
  await missingHtml(base, english, missing.en)
  await checkBoth(initial, open)
  logResult('initial', 'HTTP 200 Wiosna v7, EN SSR 404')
  writeFileSync('initial.ok', '', { flag: 'wx' })

  await waitForPhase('switched')
  assertUpdated(await html(base, spring, 200))
  await checkBoth(updated, (page) => page.reload())
  logResult('switched', 'HTTP 200 Maj v8')
  writeFileSync('switched.ok', '', { flag: 'wx' })

  await waitForPhase('outage')
  assertUnavailable(await html(base, spring, 503))
  await navigateDuringOutage(interactive.page, base)
  await checkBoth(null, open)
  logResult('outage', 'HTTP 503, retry links visible')
  writeFileSync('outage.ok', '', { flag: 'wx' })

  await waitForPhase('recovered')
  assertUpdated(await html(base, spring, 200))
  await checkBoth(updated, retry)
  logResult('recovered', 'retry HTTP 200 Maj v8')
  writeFileSync('recovered.ok', '', { flag: 'wx' })
}

function abort(reason) {
  controller.abort(new Error(`Portal recovery interrupted: ${reason}`))
}

export function bounded(operation, timeout, message) {
  const expired = delay(timeout, undefined, { ref: false }).then(() =>
    assert.fail(message),
  )
  return Promise.race([operation, expired])
}

async function closeBrowser(browser, session) {
  if (!browser) return
  assert.ok(browser.isConnected(), 'Chromium disconnected before shutdown')
  // With connectOverCDP, browser.close() disconnects only the transport.
  // Ask the browser itself to exit. Bash owns its process and confirms exit.
  if (session) {
    const closed = once(browser, 'disconnected')
    const requested = session.send('Browser.close')
    log('Portal recovery closing Chromium')
    await bounded(
      Promise.all([requested, closed]),
      5000,
      'Timed out closing Chromium',
    ).catch((error) => controller.abort(error))
  }
  if (browser.isConnected()) {
    await bounded(browser.close(), 2000, 'Timed out disconnecting Chromium')
  }
}

async function main(t) {
  t.signal.addEventListener('abort', () => abort('test timeout'), {
    once: true,
  })
  assert.ok(
    /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.API_URL),
    'Expected a loopback API URL',
  )
  const endpoint = process.env.PORTAL_CDP_URL
  assert.match(endpoint, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/)
  assert.equal(new globalThis.URL(endpoint).origin, endpoint)
  const directory = process.argv[2]
  assert.match(directory, /^\/tmp\/orimset-pg\.[a-zA-Z0-9]{8}\/recovery$/)
  const originalCwd = process.cwd()
  process.chdir(directory)
  assert.deepEqual(readdirSync('.'), [])
  process.on('SIGTERM', abort)
  process.on('SIGINT', abort)
  const server = launchPortal(process.env.API_URL, originalCwd)
  const nuxtExited = (code, reason) => abort(`Nuxt exited (${reason ?? code})`)
  const disconnected = () => abort('Chromium disconnected')
  server.child.once('exit', nuxtExited)
  const interrupted = once(signal, 'abort').then(() => signal.throwIfAborted())
  let browser
  let session
  try {
    const base = await Promise.race([server.ready, interrupted])
    log(`Portal recovery run=${directory} pid=${server.child.pid} url=${base}`)
    browser = await chromium.connectOverCDP(endpoint, { timeout: 5000 })
    browser.once('disconnected', disconnected)
    session = await bounded(
      browser.newBrowserCDPSession(),
      5000,
      'Timed out creating Chromium session',
    )
    signal.throwIfAborted()
    await Promise.race([verify(browser, base), interrupted])
  } catch (error) {
    controller.abort(error)
  } finally {
    server.child.off('exit', nuxtExited)
    browser?.off('disconnected', disconnected)
    // Wait for both shutdowns. AbortController retains only the first failure.
    const results = await Promise.allSettled([
      closeBrowser(browser, session),
      server.close(),
    ])
    for (const result of results) {
      if (result.status === 'rejected') controller.abort(result.reason)
    }
  }
  signal.throwIfAborted()
}

// The relay suite imports the helpers without entering the database handshake.
if (import.meta.main) {
  test(
    'portal publication switch, storage outage and retry',
    { timeout: 660000 },
    main,
  )
}
