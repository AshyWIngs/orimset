import { defineNuxtPlugin } from '#imports'
import { studioHistory } from '../navigation'

export default defineNuxtPlugin({
  name: 'studio-history',
  // Register before Nuxt's router (enforce: pre, order -20).
  order: -25,
  setup(app) {
    const listener: { pop?: EventListener } = {}
    app.vueApp.provide(studioHistory, listener)
    function pop(event: PopStateEvent) {
      listener.pop?.(event)
    }
    window.addEventListener('popstate', pop)
    app.vueApp.onUnmount(() => {
      window.removeEventListener('popstate', pop)
    })
    // Even without pages, Nuxt replaces the initial history state at app:created.
    const url = window.location.href
    const state: unknown = window.history.state
    if (!state || typeof state !== 'object') return
    app.hooks.hookOnce('app:beforeMount', () => {
      if (window.location.href === url)
        window.history.replaceState({ ...state, ...window.history.state }, '')
    })
  },
})
