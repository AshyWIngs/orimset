import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { env, execPath } from 'node:process'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { createRegistry } from '../../web/portal/registry.ts'

const spring = '/pl/articles/wiosna'
const summer = '/pl/articles/lato'
const english = '/en/articles/wiosna'
const body = 'W parku kwitną jabłonie.'
const privateData =
  /PRIVATE_|DRAFT_|internal_key|admin\.|\/studio\/|127\.0\.0\.1|probe-credential/

test('renderer selection requires one exact match and a fallback', () => {
  const key = { type: 'article', contractVersion: 1, implementationId: 'a' }
  const entry = { ...key, component: 'reader' }
  const resolve = createRegistry([entry], 'fallback')
  assert.equal(resolve(key), 'reader')
  for (const change of [
    { type: 'other' },
    { contractVersion: 2 },
    { implementationId: 'b' },
  ]) {
    assert.equal(resolve({ ...key, ...change }), 'fallback')
  }
  assert.throws(() => createRegistry([entry, entry], 'fallback'), TypeError)
  assert.throws(() => createRegistry([entry], null), TypeError)
})

// Relay only the Content API for this disposable installation. Capture what
// Nuxt sends before forwarding, and allow controlled failures during navigation.
async function relay(t) {
  const state = { requests: [], offline: false }
  const server = createServer(async (req, res) => {
    state.requests.push({ headers: req.headers, url: req.url })
    if (state.offline) {
      res.writeHead(503, { 'Content-Type': 'application/json' })
      res.end('{"code":"storage_unavailable"}')
      return
    }
    const upstream = await globalThis.fetch(env.API_URL + req.url)
    res.writeHead(upstream.status, { 'Content-Type': 'application/json' })
    res.end(await upstream.text())
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return { state, origin: 'http://127.0.0.1:' + server.address().port }
}

async function portal(t, origin) {
  const child = spawn(execPath, ['web/.output/server/index.mjs'], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      NUXT_API_URL: origin,
      NITRO_HOST: '127.0.0.1',
      NITRO_PORT: '0',
      NODE_V8_COVERAGE: env.NODE_V8_COVERAGE,
    },
  })
  const exit = once(child, 'exit')
  t.after(async () => {
    child.kill()
    await exit
  })
  const [line] = await Promise.race([once(child.stdout, 'data'), exit])
  const match = String(line).match(/Listening on (http:\/\/127\.0\.0\.1:\d+)/)
  assert.ok(match, 'Nuxt must start on its own loopback port')
  return match[1]
}

async function html(base, path, status) {
  const response = await globalThis.fetch(base + path, {
    headers: {
      cookie: 'session=probe-credential',
      authorization: 'Bearer probe-credential',
      'x-forwarded-host': 'example.invalid',
    },
    redirect: 'error',
  })
  assert.equal(response.status, status, path)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const text = await response.text()
  assert.doesNotMatch(text, privateData)
  return text
}

async function directReads(base) {
  const page = await html(base, spring, 200)
  assert.match(page, /data-publication-version="7"/)
  assert.match(page, /<h1[^>]*>Wiosna<\/h1>/)
  assert.ok(page.includes(body))
  assert.doesNotMatch(page, /Opis|article-lead"|Zielony sad/)
  const second = await html(base, summer, 200)
  assert.match(second, />Lato<\/h1>/)
  assert.match(second, />Długi dzień\.<\/p>/)
  assert.doesNotMatch(second, /mediaRef|illustration|Wiosna/)
  const missing = [english, '/pl/articles/unknown', '/eng/articles/wiosna']
  await Promise.all(
    missing.map(async (path) => {
      assert.doesNotMatch(await html(base, path, 404), /Wiosna|jabłonie/)
    }),
  )
  await html(base, '/api/article?slug=wiosna&locale=en&locale=pl', 404)
}

async function navigate(page, path, lang) {
  await page.evaluate((target) => {
    const app = globalThis.document.querySelector('#__nuxt').__vue_app__
    return app.config.globalProperties.$router.push(target)
  }, path)
  await page.waitForSelector('h1:focus')
  assert.equal(await page.locator('html').getAttribute('lang'), lang)
  assert.equal(await page.title(), await page.locator('h1').innerText())
}

async function readInBrowser(t, base, state) {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const options = { baseURL: base, viewport: { width: 320, height: 640 } }
  const plain = await browser.newPage({ ...options, javaScriptEnabled: false })
  await plain.goto(spring)
  const original = await plain.locator('article').innerText()
  assert.ok(original.includes(body))
  const page = await browser.newPage(options)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (/hydrat|mismatch/i.test(message.text())) errors.push(message.text())
  })
  await page.goto(spring)
  await page.waitForFunction(
    () =>
      globalThis.document.querySelector('#__nuxt').__vue_app__?.$nuxt
        ?.isHydrating === false,
  )
  const article = page.locator('article')
  assert.equal(await article.innerText(), original)
  assert.equal(await article.locator('p').count(), 1)
  await navigate(page, summer, 'pl')
  assert.match(await article.innerText(), /Długi dzień/)
  await navigate(page, english, 'en')
  assert.equal(await article.count(), 0)
  await page.goBack()
  await page.getByText('Długi dzień.').waitFor()
  state.offline = true
  const outage = await html(base, spring, 503)
  assert.doesNotMatch(outage, /Wiosna|jabłonie/)
  await navigate(page, spring, 'pl')
  assert.equal(await article.count(), 0)
  state.offline = false
  await page.getByRole('link').click()
  await article.waitFor()
  assert.equal(await article.innerText(), original)
  await page.reload()
  assert.equal(await article.innerText(), original)
  assert.deepEqual(errors, [])
}

test('article SSR and hydration', { timeout: 60000 }, async (t) => {
  const { origin, state } = await relay(t)
  const base = await portal(t, origin)
  if (env.SCENARIO === 'switched') {
    const updated = await html(base, spring, 200)
    assert.match(updated, /data-publication-version="8"/)
    assert.match(updated, />Maj<\/h1>/)
    assert.match(updated, />Zielony sad\.<\/p>/)
    assert.doesNotMatch(updated, /Wiosna|jabłonie/)
  } else {
    await directReads(base)
    await html(base, '/%70l/Articles/wiosna%3Fb', 404)
    const encoded = ['a%5Cb', 'wiosna%3Fb', 'a%25b', 'a%252Fb']
    const first = state.requests.length
    await Promise.all(
      encoded.map((slug) => html(base, '/pl/articles/' + slug, 404)),
    )
    assert.deepEqual(
      state.requests
        .slice(first)
        .map(({ url }) => url)
        .sort(),
      encoded
        .map((slug) => '/api/v1/content/articles/' + slug + '?locale=pl')
        .sort(),
    )
    await readInBrowser(t, base, state)
  }
  assert.ok(state.requests.length)
  for (const { headers } of state.requests) {
    assert.equal(headers.cookie, undefined)
    assert.equal(headers.authorization, undefined)
    assert.equal(headers['x-forwarded-host'], undefined)
    assert.equal(headers.host, origin.slice('http://'.length))
  }
})
