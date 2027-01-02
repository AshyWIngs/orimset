import {
  computed,
  inject,
  onMounted,
  onUnmounted,
  provide,
  ref,
  shallowRef,
} from 'vue'
import type { ComputedRef, InjectionKey, ShallowRef } from 'vue'
import {
  getCsrf,
  getModel,
  getSession,
  login,
  logout,
} from '../../sdk/studio/generated'
import type {
  Session,
  CredentialsWritable,
  Model,
} from '../../sdk/studio/generated'
import { Failure, catalog, csrf, read, statusOf } from './api'

const recovery = {
  ru: ['Сервис временно недоступен.', 'Повторить'],
  en: ['The service is temporarily unavailable.', 'Try again'],
  pl: ['Usługa jest chwilowo niedostępna.', 'Spróbuj ponownie'],
  kk: ['Қызмет уақытша қолжетімсіз.', 'Қайталау'],
} as const

type Locale = keyof typeof recovery
export const languages = Object.keys(recovery) as Locale[]
type Messages = ReadonlyMap<string, string>
const studio: InjectionKey<ReturnType<typeof createStudio>> = Symbol('studio')

export function useStudio() {
  const value = inject(studio)
  if (!value) throw new Error('Missing Studio context')
  return value
}

function sameAccess(a: Session, b: Session) {
  return (
    a.login === b.login &&
    a.csrfToken === b.csrfToken &&
    a.permissions.length === b.permissions.length &&
    a.permissions.every((p) =>
      b.permissions.some(
        (other) =>
          other.action === p.action && other.collection === p.collection,
      ),
    )
  )
}

function dictionaries() {
  const locale = ref<Locale>('ru')
  const guest = shallowRef<Messages>()
  const workspace = shallowRef<Messages>()
  const names = computed(
    () =>
      new Intl.DisplayNames(locale.value, {
        type: 'language',
        fallback: 'none',
      }),
  )
  const labels = shallowRef<string>()
  const model = shallowRef<Model>()
  function language(code: string) {
    try {
      const label = names.value.of(code)
      return label ? code.toUpperCase() + ' · ' + label : code.toUpperCase()
    } catch {
      return code
    }
  }
  function t(key: string) {
    const text = workspace.value?.get(key) ?? guest.value?.get(key)
    if (text) return text
    if (key === 'ui.retry') return recovery[locale.value][1]
    if (key === 'ui.unavailable') return recovery[locale.value][0]
    return ''
  }
  function collectionName(key: string) {
    return key === 'articles' ? t('admin.collection.articles') : key
  }
  return {
    locale,
    guest,
    workspace,
    labels,
    model,
    t,
    language,
    collectionName,
  }
}

export function createStudio(
  home: () => void,
  collection: ComputedRef<string | undefined>,
) {
  const words = dictionaries()
  const user = shallowRef<Session>()
  const busy = ref(false)
  const notice = ref('')
  const retry = shallowRef<() => void>()
  const collections = computed(
    () =>
      user.value?.permissions
        .filter((p) => p.action === 'edit')
        .map((p) => p.collection) ?? [],
  )
  const auth = { ...words, user, busy, notice, retry, collections, collection }
  const actions = sessionActions(auth, home)
  const value = { ...auth, ...actions }
  provide(studio, value)
  return value
}

type Access = ReturnType<typeof dictionaries> & {
  user: ShallowRef<Session | undefined>
  collection: ComputedRef<string | undefined>
  busy: { value: boolean }
  notice: { value: string }
  retry: { value: (() => void) | undefined }
}

function sessionActions(auth: Access, home: () => void) {
  const { user, busy, notice, retry, workspace, guest, locale } = auth
  let generation = 0
  let channel: BroadcastChannel | undefined
  function clear() {
    user.value = undefined
    workspace.value = undefined
    auth.model.value = undefined
    auth.labels.value = undefined
  }
  function restart(message: string) {
    clear()
    home()
    void restore(message)
  }
  function invalidate() {
    restart('admin.accessChanged')
  }
  async function restore(message = '') {
    const ticket = ++generation
    busy.value = true
    retry.value = undefined
    notice.value = ''
    try {
      guest.value ??= await catalog('login', locale.value)
      if (ticket !== generation) return
      const current = await read(getSession())
      const messages = await catalog('workspace', locale.value)
      if (ticket !== generation) return
      user.value = current
      workspace.value = messages
      notice.value = message
    } catch (error) {
      if (ticket !== generation) return
      if (statusOf(error) === 401) {
        clear()
        notice.value = message ? 'admin.login.expired' : ''
      } else {
        notice.value = 'ui.unavailable'
        retry.value = () => {
          void restore(message)
        }
      }
    } finally {
      if (ticket === generation) busy.value = false
    }
  }
  const guard = monitor(auth, invalidate, () => generation)
  const operations = account(
    auth,
    () => ++generation,
    () => generation,
    restore,
    () => {
      restart('admin.logoutFailed')
    },
    () => {
      clear()
      home()
      channel?.postMessage(null)
    },
    () => {
      channel?.postMessage(null)
    },
  )
  onMounted(() => {
    if ('BroadcastChannel' in window) {
      channel = new BroadcastChannel('studio-session')
      channel.onmessage = invalidate
    }
    void restore()
  })
  onUnmounted(() => {
    channel?.close()
  })
  return { ...operations, ...guard }
}

function canContinue(actor: Session, current: Session, collection?: string) {
  if (actor.login !== current.login || actor.csrfToken !== current.csrfToken)
    return false
  return (
    !collection ||
    current.permissions.some(
      (p) => p.collection === collection && p.action === 'edit',
    )
  )
}

function restrict(actor: Session, current: Session): Session {
  // Apply revocations immediately, then expose grants with their labels.
  const permissions = actor.permissions.filter((p) =>
    current.permissions.some(
      (other) => other.action === p.action && other.collection === p.collection,
    ),
  )
  return { ...actor, permissions }
}

function monitor(auth: Access, invalidate: () => void, version: () => number) {
  const { user } = auth
  function denied(error: unknown, actor: Session | undefined) {
    if (![401, 403].includes(statusOf(error))) return false
    if (actor && actor.csrfToken === user.value?.csrfToken) invalidate()
    return true
  }
  let probe = 0
  let pending: Session | undefined
  function failure(error: unknown) {
    if (denied(error, user.value) || pending !== user.value) return
    auth.notice.value = 'ui.unavailable'
    auth.retry.value = checkAccess
  }
  function checkAccess() {
    void verify()
  }
  async function verify() {
    const actor = user.value
    if (!actor || document.hidden || auth.busy.value) return
    const ticket = version()
    const request = ++probe
    const latest = () => request === probe && ticket === version()
    try {
      const current = await read(getSession())
      if (!latest() || (sameAccess(actor, current) && actor !== pending)) return
      if (!canContinue(actor, current, auth.collection.value)) {
        invalidate()
        return
      }
      pending = restrict(actor, current)
      user.value = pending
      const messages = await catalog('workspace', auth.locale.value)
      if (!latest()) return
      pending = undefined
      user.value = current
      auth.workspace.value = messages
      auth.notice.value = 'admin.accessChanged'
      auth.retry.value = undefined
    } catch (error) {
      if (latest()) failure(error)
    }
  }
  function resume(event: PageTransitionEvent) {
    if (event.persisted) invalidate()
  }
  onMounted(() => {
    window.addEventListener('pageshow', resume)
    window.addEventListener('focus', checkAccess)
    document.addEventListener('visibilitychange', checkAccess)
  })
  onUnmounted(() => {
    window.removeEventListener('pageshow', resume)
    window.removeEventListener('focus', checkAccess)
    document.removeEventListener('visibilitychange', checkAccess)
  })
  return { denied }
}

async function localize(auth: Access, next: Locale, current: () => boolean) {
  const collection = auth.labels.value
  const [guest, workspace, model] = await Promise.all([
    catalog('login', next),
    auth.user.value ? catalog('workspace', next) : undefined,
    collection
      ? read(getModel({ path: { collection }, query: { labelLocale: next } }))
      : undefined,
  ])
  if (!current()) return
  if (collection === auth.labels.value && model) {
    if (model.modelVersion !== auth.model.value?.modelVersion) {
      throw new Error('Editing model changed')
    }
    auth.model.value = model
  }
  auth.guest.value = guest
  auth.workspace.value = workspace
  auth.locale.value = next
}

type AccountAction =
  | { kind: 'login'; body: CredentialsWritable }
  | { kind: 'logout'; token: string }
  | { kind: Locale }

function requireLogout(response?: Response) {
  if (!response?.ok) throw new Failure(response?.status ?? 0)
}

function account(
  auth: Access,
  start: () => number,
  version: () => number,
  restore: () => Promise<void>,
  failedLogout: () => void,
  signedOut: () => void,
  signedIn: () => void,
) {
  const { user, notice, retry, busy } = auth
  function failed(action: 'login' | 'logout' | Locale, error: unknown) {
    const status = statusOf(error)
    if (action === 'login') {
      notice.value = [400, 401, 403].includes(status)
        ? 'admin.login.denied'
        : 'ui.unavailable'
    } else if (action === 'logout' && status === 403) {
      failedLogout()
    } else if ([401, 403].includes(status)) {
      signedOut()
      if (action !== 'logout') void restore()
    } else if (action === 'logout') {
      notice.value = 'admin.logoutFailed'
    } else {
      notice.value = 'ui.unavailable'
      retry.value = () => {
        changeLanguage(action)
      }
    }
  }
  async function run(action: AccountAction) {
    if (busy.value) return
    const ticket = start()
    const current = () => ticket === version()
    busy.value = true
    notice.value = ''
    retry.value = undefined
    try {
      if (action.kind === 'login') {
        const challenge = await read(getCsrf())
        if (!current()) return
        const headers = csrf(challenge.csrfToken)
        await read(login({ body: action.body, headers }))
        if (!current()) return
        signedIn()
        await restore()
      } else if (action.kind === 'logout') {
        const result = await logout({ headers: csrf(action.token) })
        requireLogout(result.response)
        if (current()) signedOut()
      } else {
        await localize(auth, action.kind, current)
      }
    } catch (error) {
      if (current()) failed(action.kind, error)
    } finally {
      if (current()) busy.value = false
    }
  }
  function signIn(body: CredentialsWritable) {
    void run({ kind: 'login', body })
  }
  function signOut() {
    if (user.value) void run({ kind: 'logout', token: user.value.csrfToken })
  }
  function changeLanguage(next: Locale) {
    void run({ kind: next })
  }
  return { signIn, signOut, changeLanguage }
}
