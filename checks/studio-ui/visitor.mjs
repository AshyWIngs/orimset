import assert from 'node:assert/strict'
import { globSync, openAsBlob } from 'node:fs'
import { env } from 'node:process'
import { readContent } from '../../sdk/public/dist/index.js'
import { hydrated, watchHydration } from '../portal/recovery.test.mjs'

const privateData =
  /redakcja-test|draft-en-only|admin\.|_studio\/|\/api\/v1\/studio|internal_key|csrfToken/
export const slug = 'krakow'
export const original = 'Spacer po Krakowie'
export const updated = 'Kraków wieczorem'

export async function isolation(browser) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true })
  try {
    const get = (host, path) =>
      context.request.get(host + path, { maxRedirects: 0 })
    const studio = await get(env.STUDIO_URL, '/')
    assert.equal(studio.status(), 200)
    const html = await studio.text()
    assert.ok(
      !/admin\.|DRAFT_|editor|publisher/.test(html),
      'Private content before login',
    )
    const asset = html.match(/src="(\/_studio\/[^"]+\.js)"/)[1]
    const invalid = [
      '/unknown',
      '/api/v1/content/other',
      '/_studio/missing.js',
      '/records/articles/new/extra',
      asset + '.map',
    ]
    const hidden = ['/', '/records/articles', '/api/v1/studio/session', asset]
    await Promise.all(
      [
        ...invalid.map((path) => get(env.STUDIO_URL, path)),
        ...hidden.map((path) => get(env.PUBLIC_URL, path)),
      ].map(async (request) => {
        const result = await request
        assert.equal(result.status(), 404, result.url())
        assert.ok(!(await result.text()).includes('id="__nuxt"'), result.url())
      }),
    )
    const assets = globSync('web/.output/public/**/*.{js,json,html,css}', {
      withFileTypes: true,
    })
    assert.ok(assets.some((file) => file.name.endsWith('.js')))
    await Promise.all(
      assets.map(async (file) => {
        assert.ok(file.isFile())
        const blob = await openAsBlob(file.parentPath + '/' + file.name)
        assert.ok(!privateData.test(await blob.text()), file.name)
      }),
    )
  } finally {
    await context.close()
  }
}

async function published(locale, title, version) {
  const { data, response } = await readContent({
    baseUrl: env.API_URL,
    path: { collection: 'articles', slug },
    query: { locale },
  })
  assert.equal(response.status, version ? 200 : 404)
  if (!version) return
  assert.equal(data.publicationVersion, version)
  assert.equal(data.locale, locale)
  assert.equal(data.fields.find((field) => field.key === 'title').value, title)
  assert.doesNotMatch(JSON.stringify(data), privateData)
}

async function visitor(browser, base, title, version, javaScriptEnabled) {
  const page = await browser.newPage({
    javaScriptEnabled,
    viewport: { width: 390, height: 844 },
  })
  const errors = watchHydration(page)
  const paths = []
  page.on('request', (request) => paths.push(request.url()))
  try {
    const response = await page.goto(base + '/pl/articles/' + slug)
    assert.equal(response.status(), version ? 200 : 404)
    assert.doesNotMatch(await response.text(), privateData)
    if (javaScriptEnabled) await hydrated(page)
    if (version) {
      assert.equal(await page.locator('h1').innerText(), title)
      await page
        .locator('[data-publication-version="' + version + '"]')
        .waitFor()
      assert.match(await page.locator('article').innerText(), /Wzdłuż Wisły/)
    }
    const english = await page.goto(base + '/en/articles/' + slug)
    assert.equal(english.status(), 404)
    assert.doesNotMatch(await english.text(), privateData)
    assert.doesNotMatch(paths.join(' '), privateData)
    assert.deepEqual(errors, [])
  } finally {
    await page.close()
  }
}

export function readers(browser, base) {
  return (title, version) =>
    Promise.all([
      published('pl', title, version),
      published('en'),
      visitor(browser, base, title, version, false),
      visitor(browser, base, title, version, true),
    ])
}
