import { defineNuxtPlugin } from '#imports'

// H3 decodes the path before Nuxt separates its query. Give Vue Router the
// original encoded article path on both SSR and hydration, so a literal "?" or
// "%" in a slug cannot select another publication.
export default defineNuxtPlugin({
  name: 'article-path',
  order: -25, // Before Nuxt's pre-router plugin.
  setup(app) {
    const context = app.ssrContext
    const raw = context?.event.node.req.url
    if (!context || !raw) return
    const path = raw.split('?', 1)[0]
    if (!path || !/^\/[^/]+\/articles\/[^/]+\/?$/.test(path)) return
    context.url = path
    app.payload.path = path
  },
})
