import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { env, execPath } from 'node:process'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { createRegistry } from '../../web/portal/registry.ts'

const spring = '/pl/articles/wiosna'
const summer = '/pl/articles/lato'
const english = '/en/articles/wiosna'
const polish = '/pl/articles/a%2Fb'
const russian = '/ru/articles/a%00b'
const missing = {
  pl: 'Ten artykuł nie jest dostępny po polsku.',
  ru: 'Статья недоступна на русском языке.',
  kk: 'Бұл мақала қазақ тілінде қолжетімсіз.',
  en: 'This article is unavailable in English.',
  unknown: 'This article is unavailable in the requested language.',
}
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
    if (state.summary) {
      const data = await upstream.json()
      data.fields.find(({ key }) => key === 'summary').value = state.summary
      res.end(JSON.stringify(data))
    } else {
      res.end(await upstream.text())
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return { state, origin: 'http://127.0.0.1:' + server.address().port }
}

async function portal(t, origin, cwd) {
  const child = spawn(execPath, ['web/.output/server/index.mjs'], {
    cwd,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      NUXT_API_URL: origin,
      NITRO_HOST: '127.0.0.1',
      NITRO_PORT: '0',
      NODE_V8_COVERAGE: cwd ? undefined : env.NODE_V8_COVERAGE,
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

function assertSpring(page) {
  assert.match(page, /data-publication-version="7"/)
  assert.match(page, /<h1[^>]*>Wiosna<\/h1>/)
  assert.ok(page.includes('<p>' + body + '</p>'))
  assert.doesNotMatch(page, /Opis|article-lead"|Zielony sad/)
}

async function directReads(base) {
  assertSpring(await html(base, spring, 200))
  const second = await html(base, summer, 200)
  assert.match(second, />Lato<\/h1>/)
  assert.match(second, />Długi dzień\.<\/p>/)
  assert.doesNotMatch(second, /mediaRef|illustration|Wiosna/)
  await Promise.all([
    missingHtml(base, english, 'en'),
    missingHtml(base, '/pl/articles/missing', 'pl'),
    missingHtml(base, '/eng/articles/wiosna', 'en', missing.unknown),
  ])
  await html(base, '/api/article?slug=wiosna&locale=en&locale=pl', 404)
}

async function missingHtml(base, path, lang, message = missing[lang]) {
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

async function invalidAddresses(base, state) {
  const first = state.requests.length
  await Promise.all([
    missingHtml(base, russian, 'ru'),
    missingHtml(base, polish, 'pl'),
    missingHtml(base, '/kk/articles/a%2Fb', 'kk'),
    missingHtml(base, '/en/articles/a%00b', 'en'),
    missingHtml(base, '/eng/articles/a%2Fb', 'en', missing.unknown),
  ])
  assert.deepEqual(state.requests.slice(first), [])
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

async function hydrated(page) {
  await page.waitForFunction(
    () =>
      globalThis.document.querySelector('#__nuxt').__vue_app__?.$nuxt
        ?.isHydrating === false,
  )
}

async function missingInBrowser(page, lang) {
  assert.equal(await page.locator('html').getAttribute('lang'), lang)
  assert.equal(await page.title(), missing[lang])
  assert.equal(await page.locator('h1').innerText(), missing[lang])
  assert.equal(await page.locator('main').innerText(), missing[lang])
  assert.equal(await page.locator('article, main a').count(), 0)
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
  await hydrated(page)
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
  await hydrated(page)
  const first = state.requests.length
  await navigate(page, russian, 'ru')
  await missingInBrowser(page, 'ru')
  await navigate(page, polish, 'pl')
  await missingInBrowser(page, 'pl')
  await page.reload()
  await hydrated(page)
  await missingInBrowser(page, 'pl')
  assert.deepEqual(state.requests.slice(first), [])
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
    await invalidAddresses(base, state)
    await html(base, '/%70l/Articles/wiosna%3Fb', 404)
    const encoded = ['a%5Cb', 'wiosna%3Fb', 'a%25b', 'a%252Fb']
    const first = state.requests.length
    await Promise.all(
      encoded.map((slug) => missingHtml(base, '/pl/articles/' + slug, 'pl')),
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
    await t.test('HTML without registered renderers', (child) =>
      checkFallback(child, origin, state, base),
    )
  }
  assert.ok(state.requests.length)
  for (const { headers } of state.requests) {
    assert.equal(headers.cookie, undefined)
    assert.equal(headers.authorization, undefined)
    assert.equal(headers['x-forwarded-host'], undefined)
    assert.equal(headers.host, origin.slice('http://'.length))
  }
})

async function buildWithoutRenderers(root) {
  const source = join(root, 'web/portal')
  await cp('web/portal', source, { recursive: true })
  await Promise.all([
    ...['node_modules', 'sdk', 'ui'].map((dir) =>
      symlink(resolve(dir), join(root, dir), 'dir'),
    ),
    cp('web/nuxt.config.ts', join(root, 'web/nuxt.config.ts')),
    cp('web/package.json', join(root, 'web/package.json')),
  ])
  // Keep the production manifest and renderer selection, but register no entries.
  const registry = join(source, 'registry.ts')
  await rename(registry, join(source, 'factory.ts'))
  await writeFile(
    registry,
    `import { createRegistry as create } from './factory'
export const createRegistry = (_, fallback) => create([], fallback)
`,
  )
  await promisify(execFile)(
    resolve('node_modules/.bin/nuxt'),
    ['build', 'web'],
    {
      cwd: root,
      env: {
        ...env,
        NUXT_TELEMETRY_DISABLED: '1',
        NODE_V8_COVERAGE: undefined,
        PORTAL_COVERAGE: undefined,
      },
    },
  )
}

async function checkFallback(t, origin, state, base) {
  const root = await mkdtemp(join(tmpdir(), 'orimset-portal-'))
  try {
    await buildWithoutRenderers(root)
    const fallback = await portal(t, origin, root)
    state.summary = 'Pierwsze kwiaty.'
    const regular = await html(base, spring, 200)
    assert.ok(regular.includes('>' + state.summary + '</p>'))
    const page = await html(fallback, spring, 200)
    const article = page.match(/<article[^>]*>.*?<\/article>/s)?.[0]
    assert.ok(article)
    assertSpring(article)
    assert.ok(!article.includes(state.summary))
  } finally {
    // Register cleanup after the server exit hook, including on failure.
    t.after(() => rm(root, { recursive: true, force: true }))
  }
}
