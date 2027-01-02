import assert from 'node:assert/strict'
import { env } from 'node:process'
import { test } from 'node:test'
import portal from '../../web/nuxt.config.ts'

test('the staff client has independent sources, assets and output', async () => {
  env.STUDIO_BUILD = '1'
  env.STUDIO_COVERAGE = '1'
  const { default: studio } = await import('../../web/nuxt.config.ts?studio')
  assert.equal(studio.ssr, false)
  assert.equal(studio.pages, false)
  assert.equal(studio.srcDir, 'studio/')
  assert.equal(studio.app.buildAssetsDir, '/_studio/')
  assert.equal(studio.buildDir, 'studio/.nuxt')
  assert.ok(studio.nitro.output.dir.endsWith('/web/studio/.output'))
  assert.equal(studio.sourcemap.client, 'hidden')
  assert.equal(portal.srcDir, 'portal/')
  assert.equal(portal.app.buildAssetsDir, '/_nuxt/')
  assert.ok(!portal.css.some((file) => file.includes('/studio/')))
})
