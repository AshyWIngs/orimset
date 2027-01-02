import {
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  shallowRef,
  type ShallowRef,
} from 'vue'
import type { TranslationSummary } from '../../sdk/studio/generated'

type Route = { collection?: string; editor?: true; id?: string }

export interface ListPosition {
  locale: string
  state: TranslationSummary['state'] | ''
  offset: number
  focus?: string
  scroll?: number
}

function parsePath(): Route {
  const [prefix, section, collection, mode, id] =
    window.location.pathname.split('/')
  if (prefix || section !== 'records' || !collection) return {}
  try {
    const key = decodeURIComponent(collection)
    if (mode === 'new') return { collection: key, editor: true }
    if (mode === 'edit' && id) {
      const value = decodeURIComponent(id)
      if (!value.includes('/') && value !== '.' && value !== '..') {
        return { collection: key, editor: true, id: value }
      }
    }
    return { collection: key }
  } catch {
    return {}
  }
}

function path(route: Route) {
  if (!route.collection) return '/'
  const list = '/records/' + encodeURIComponent(route.collection)
  if (!route.editor) return list
  return list + (route.id ? '/edit/' + encodeURIComponent(route.id) : '/new')
}

function startPosition(): ListPosition {
  return { locale: '', state: '', offset: 0 }
}

function entryState(): Record<string, unknown> {
  return { ...history.state }
}

function withoutLocale() {
  const state = entryState()
  delete state.materialLocale
  return state
}

function materialLanguage(route: ShallowRef<Route>) {
  const restoredLocale = ref('')
  function forgetLocale() {
    restoredLocale.value = ''
    history.replaceState(withoutLocale(), '')
  }
  function rememberLocale(materialLocale: string) {
    if (!route.value.id) return
    restoredLocale.value = materialLocale
    const state = entryState()
    if (state.materialLocale !== materialLocale)
      history.replaceState({ ...state, materialLocale }, '')
  }
  return { restoredLocale, forgetLocale, rememberLocale }
}

function focusPage() {
  void nextTick(() => {
    window.scrollTo(0, 0)
    document.querySelector<HTMLElement>('main h1')?.focus()
  })
}

function guard() {
  const dirty = ref(false)
  const writing = ref(false)
  const discardDialog = ref<HTMLDialogElement>()
  const proposed = shallowRef<() => void>()
  function ask(action: () => void) {
    if (writing.value) return
    if (!dirty.value) {
      action()
      return
    }
    proposed.value = action
    discardDialog.value?.showModal()
  }
  function discard() {
    discardDialog.value?.close()
    proposed.value?.()
    proposed.value = undefined
  }
  function clear() {
    dirty.value = false
    writing.value = false
    proposed.value = undefined
    discardDialog.value?.close()
  }
  return { dirty, writing, ask, discardDialog, discard, clear }
}

export function navigation() {
  const route = shallowRef<Route>({})
  const position = ref(startPosition())
  const language = materialLanguage(route)
  const page = ref(0)
  const { dirty, writing, ask, discardDialog, discard, clear } = guard()
  function load(target: Route) {
    language.restoredLocale.value = ''
    if (route.value.collection !== target.collection)
      position.value = startPosition()
    route.value = target
    page.value++
    clear()
    focusPage()
  }
  function go(target: Route) {
    ask(() => {
      history.pushState(null, '', path(target))
      load(target)
    })
  }
  function reset() {
    history.replaceState(withoutLocale(), '', '/')
    load({})
  }
  function saved(id: string) {
    const current = { ...route.value, id }
    history.replaceState(entryState(), '', path(current))
    route.value = current
  }
  function pop(event: PopStateEvent) {
    const target = parsePath()
    if (!writing.value && !dirty.value) {
      load(target)
      return
    }
    // Prevent Nuxt from replacing the restored editor URL after its async guards.
    event.stopImmediatePropagation()
    // At popstate, history.state already belongs to the destination.
    const materialLocale = language.restoredLocale.value
    const state = route.value.id && materialLocale ? { materialLocale } : null
    history.pushState(state, '', path(route.value))
    ask(() => {
      dirty.value = false
      history.back()
    })
  }
  function beforeUnload(event: BeforeUnloadEvent) {
    if (dirty.value || writing.value) event.preventDefault()
  }
  onMounted(() => {
    history.scrollRestoration = 'manual'
    route.value = parsePath()
    const { materialLocale } = entryState()
    if (route.value.id && typeof materialLocale === 'string')
      language.restoredLocale.value = materialLocale
    window.addEventListener('popstate', pop, true)
    window.addEventListener('beforeunload', beforeUnload)
  })
  onUnmounted(() => {
    window.removeEventListener('popstate', pop, true)
    window.removeEventListener('beforeunload', beforeUnload)
  })
  return {
    route,
    position,
    ...language,
    page,
    dirty,
    writing,
    discardDialog,
    ask,
    discard,
    go,
    reset,
    saved,
  }
}
