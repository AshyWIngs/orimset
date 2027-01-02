import { fileURLToPath } from 'node:url'
import { defineNuxtConfig } from 'nuxt/config'
// Reject ambiguous registrations before building either renderer bundle.
import './portal/manifest.ts'

const studio = process.env.STUDIO_BUILD === '1'
const directory = studio ? 'studio' : 'portal'
const styles = new URL('../ui/', import.meta.url)

// Nuxt 4.7 supplies this legacy input for both client and server builds.
function takeNuxtCssSourcemap(css?: { devSourcemap?: boolean }) {
  if (!css) return
  const { devSourcemap } = css
  delete css.devSourcemap
  return devSourcemap
}

export default defineNuxtConfig({
  compatibilityDate: '2026-12-01',
  srcDir: `${directory}/`,
  serverDir: `${directory}/server/`,
  ...(studio
    ? {
        ssr: false,
        pages: false,
        buildDir: 'studio/.nuxt',
        nitro: {
          output: {
            dir: fileURLToPath(new URL('./studio/.output', import.meta.url)),
          },
        },
      }
    : { runtimeConfig: { apiUrl: '' } }),
  sourcemap: {
    server: !studio && process.env.PORTAL_COVERAGE === '1',
    client: studio && process.env.STUDIO_COVERAGE === '1' ? 'hidden' : false,
  },
  devtools: { enabled: false },
  vite: {
    plugins: [
      {
        name: 'nuxt-css-sourcemap',
        config(config) {
          const enabled = takeNuxtCssSourcemap(config.css)
          if (enabled === undefined) return
          const dev = (config.dev ??= {})
          if (typeof dev.sourcemap !== 'boolean') {
            dev.sourcemap = { css: enabled, ...dev.sourcemap }
          }
        },
      },
    ],
  },
  css: [
    fileURLToPath(new URL('foundation.css', styles)),
    fileURLToPath(
      new URL(studio ? 'studio/studio.css' : 'portal/editorial.css', styles),
    ),
  ],
  app: {
    buildAssetsDir: studio ? '/_studio/' : '/_nuxt/',
    head: { bodyAttrs: { class: 'om-surface' } },
  },
})
