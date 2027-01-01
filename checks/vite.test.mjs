import assert from 'node:assert/strict'
import { test } from 'node:test'
import nuxt from '../web/nuxt.config.ts'

test('Nuxt CSS sourcemaps respect explicit Vite settings', () => {
  const plugin = nuxt.vite.plugins.find(
    ({ name }) => name === 'nuxt-css-sourcemap',
  )
  for (const enabled of [true, false]) {
    const config = { css: { devSourcemap: enabled } }
    plugin.config(config)
    assert.deepEqual(config.dev.sourcemap, { css: enabled })
    assert.ok(!Object.hasOwn(config.css, 'devSourcemap'))
  }
  for (const sourcemap of [false, { js: false, css: false }]) {
    const config = { css: { devSourcemap: true }, dev: { sourcemap } }
    plugin.config(config)
    assert.deepEqual(config.dev.sourcemap, sourcemap)
  }
  const current = { dev: { sourcemap: { css: true } } }
  plugin.config(current)
  assert.deepEqual(current.dev.sourcemap, { css: true })
})
