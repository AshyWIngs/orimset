import { defineNuxtPlugin } from '#imports'

export default defineNuxtPlugin((app) => {
  // Even without pages, Nuxt replaces the initial history state at app:created.
  const url = window.location.href
  const state: unknown = window.history.state
  if (!state || typeof state !== 'object') return
  app.hooks.hookOnce('app:beforeMount', () => {
    if (window.location.href === url)
      window.history.replaceState({ ...state, ...window.history.state }, '')
  })
})
