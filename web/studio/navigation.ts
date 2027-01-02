import { nextTick, onMounted, onUnmounted, ref, shallowRef } from 'vue'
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
  const page = ref(0)
  const { dirty, writing, ask, discardDialog, discard, clear } = guard()
  function load(target: Route) {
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
    history.replaceState(null, '', '/')
    load({})
  }
  function saved(id: string) {
    const current = { ...route.value, id }
    history.replaceState(null, '', path(current))
    route.value = current
  }
  function pop() {
    const target = parsePath()
    if (!writing.value && !dirty.value) {
      load(target)
      return
    }
    history.pushState(null, '', path(route.value))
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
    window.addEventListener('popstate', pop)
    window.addEventListener('beforeunload', beforeUnload)
  })
  onUnmounted(() => {
    window.removeEventListener('popstate', pop)
    window.removeEventListener('beforeunload', beforeUnload)
  })
  return {
    route,
    position,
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
