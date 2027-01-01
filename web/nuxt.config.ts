import { fileURLToPath } from 'node:url'
import { defineNuxtConfig } from 'nuxt/config'
// Reject ambiguous registrations before building either renderer bundle.
import './portal/manifest.ts'

const styles = new URL('../ui/', import.meta.url)

export default defineNuxtConfig({
  compatibilityDate: '2026-12-01',
  srcDir: 'portal/',
  serverDir: 'portal/server/',
  runtimeConfig: { apiUrl: '' },
  sourcemap: { server: process.env.PORTAL_COVERAGE === '1', client: false },
  devtools: { enabled: false },
  vite: {
    plugins: [
      {
        // Nuxt 4.7 sets the legacy Vite option for both client and server.
        name: 'nuxt-css-sourcemap',
        config(config) {
          const css = config.css
          if (css?.devSourcemap === undefined) return
          const dev = (config.dev ??= {})
          if (typeof dev.sourcemap !== 'boolean') {
            dev.sourcemap = { css: css.devSourcemap, ...dev.sourcemap }
          }
          delete css.devSourcemap
        },
      },
    ],
  },
  css: [
    fileURLToPath(new URL('foundation.css', styles)),
    fileURLToPath(new URL('portal/editorial.css', styles)),
  ],
  app: { head: { bodyAttrs: { class: 'om-surface' } } },
})
