import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { env } from 'node:process'
import { pathToFileURL, URL } from 'node:url'
import MCR from 'monocart-coverage-reports'
import { chromium } from 'playwright'
import { fixtureMessages } from './messages.mjs'

// Only the fixture harness may exercise access changes and incompatible data.
// Use a private socket and a fixed database. Do not inherit a connection string.
export function sql(query) {
  assert.match(env.STUDIO_FIXTURES, /^\/tmp\/orimset-pg\.[a-zA-Z0-9]+$/)
  return execFileSync(
    env.PSQL,
    [
      '-XqAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'postgres',
      '-h',
      env.STUDIO_FIXTURES,
      '-d',
      'publications',
    ],
    { input: query, encoding: 'utf8', env: {} },
  ).trim()
}

const read = (file) => readFileSync(file, 'utf8')
const assets = 'web/studio/.nuxt/dist/client/_studio/'
const include = /web\/studio\/(?!\.)[^?]+\.(vue|ts)$/

async function collect(report, entries) {
  const scripts = entries.filter((entry) =>
    entry.url.startsWith(env.STUDIO_URL + '/_studio/'),
  )
  for (const entry of scripts) {
    const name = new URL(entry.url).pathname.split('/').at(-1)
    assert.match(name, /^[\w.-]+\.js$/)
    const file = assets + name + '.map'
    if (!existsSync(file)) continue
    const map = JSON.parse(read(file))
    // Vite records paths relative to the client output, before asset grouping.
    map.sources = map.sources.map(
      (source) => pathToFileURL(resolve(assets, '..', source)).href,
    )
    entry.sourceMap = map
  }
  await report.add(scripts)
}

async function finish(report, actors) {
  const entries = await Promise.all(actors.map((actor) => actor.stopCoverage()))
  await collect(report, entries.flat())
  await report.generate()
  const records = read('coverage/studio/lcov.info').split('end_of_record')
  for (const source of globSync('web/studio/**/*.{vue,ts}')) {
    assert.ok(
      records.some(
        (record) =>
          record.includes('SF:' + source + '\n') && record.includes('DA:'),
      ),
      'Missing Studio coverage: ' + source,
    )
  }
}

export async function staffBrowser(t) {
  const browser = await chromium.launch({ executablePath: env.CHROMIUM })
  t.after(() => browser.close())
  const actors = []
  const errors = []
  const report = MCR({
    outputDir: 'coverage/studio',
    reports: ['lcovonly'],
    sourcePath: (path) => path.replace(/^.*?(?=web\/studio\/)/, ''),
    sourceFilter: (path) => include.test(path),
  })
  async function staff(role = 'editor') {
    const page = await browser.newPage({ ignoreHTTPSErrors: true })
    page.setDefaultTimeout(6000)
    page.on('pageerror', (error) => errors.push(error.name))
    page.on('request', (request) => {
      if (new URL(request.url()).origin !== env.STUDIO_URL)
        errors.push('foreign request')
    })
    const actor = new Actor(page, role, true)
    actors.push(actor)
    await fixtureMessages(page, () => actor.groups)
    return actor
  }
  return {
    browser,
    staff,
    async check() {
      assert.deepEqual(errors, [])
      await finish(report, actors)
    },
  }
}

export class Actor {
  constructor(page, role, measure = false) {
    this.measure = measure
    this.entries = []
    this.page = page
    this.role = role
    this.groups = role === 'publisher' ? 'SAEP' : 'SAE'
  }
  async stopCoverage() {
    if (this.collecting) {
      this.entries.push(...(await this.page.coverage.stopJSCoverage()))
      this.collecting = false
    }
    return this.entries
  }
  async visit(url) {
    // Flush each document before Chromium can discard its old script contexts.
    if (this.measure) {
      await this.stopCoverage()
      await this.page.coverage.startJSCoverage()
      this.collecting = true
    }
    if (url) await this.page.goto(url)
    else await this.page.reload()
  }
  field(name) {
    return this.page.locator('[name="' + name + '"]')
  }
  action(name) {
    return this.page.locator('[data-action="' + name + '"]:visible')
  }
  click(name) {
    return this.action(name).click()
  }
  fill(name, value) {
    return this.field(name).fill(value)
  }
  tab(code) {
    return this.page.locator('[data-locale="' + code + '"]').click()
  }
  text(message) {
    return this.page.getByText(message, { exact: true }).first().waitFor()
  }
  async login() {
    await this.visit(env.STUDIO_URL)
    await this.fill('login', this.role)
    const password = read(env.STUDIO_FIXTURES + '/' + this.role).trim()
    await this.field('password').evaluate((input, value) => {
      input.value = value
      input.dispatchEvent(new globalThis.Event('input', { bubbles: true }))
    }, password)
    await this.click('login')
    await this.action('logout').waitFor()
  }
  async list() {
    await this.page.locator('[data-collection="articles"]').click()
    await this.action('create').waitFor()
  }
  async open(id) {
    await this.page
      .locator('article[data-id="' + id + '"] [data-action="open"]')
      .click()
    await this.field('slug').waitFor()
  }
  async command(name, status = 200) {
    const reply = this.page.waitForResponse(
      (r) => r.request().method() !== 'GET' && r.url().includes('/records'),
    )
    await this.click(name)
    const result = await reply
    assert.equal(result.status(), status, name)
    return result.json()
  }
  async save(status = 200) {
    const version = await this.command('save', status)
    await this.text('Черновик сохранён.')
    return version.id
  }
  async language(locale) {
    await this.field('language').selectOption(locale)
    await this.page.locator('html[lang="' + locale + '"]').waitFor()
  }
}
