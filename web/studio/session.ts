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
import { Failure, catalog, csrf, read, readTogether, statusOf } from './api'
import { recovery } from './recovery'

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
    sameActor(a, b) &&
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

function restrict(actor: Session, current: Session): Session {
  // Apply revocations immediately, then expose grants with their labels.
  const permissions = actor.permissions.filter((p) =>
    current.permissions.some(
      (other) => other.action === p.action && other.collection === p.collection,
    ),
  )
  return { ...actor, permissions }
}

function sameActor(actor: Session, current: Session) {
  return actor.login === current.login && actor.csrfToken === current.csrfToken
}

function accessScope(auth: Access, home: () => void, notify: () => void) {
  const { user, workspace } = auth
  function clear() {
    user.value = undefined
    workspace.value = undefined
    auth.model.value = undefined
    auth.labels.value = undefined
    home()
  }
  function signedOut() {
    clear()
    notify()
  }
  function revoke(current: Session) {
    const actor = user.value
    const key = auth.collection.value
    if (!actor || sameAccess(actor, current)) return false
    if (!sameActor(actor, current)) {
      signedOut()
      return true
    }
    const restricted = restrict(actor, current)
    user.value = restricted
    if (
      key &&
      !restricted.permissions.some(
        (p) => p.collection === key && p.action === 'edit',
      )
    ) {
      auth.model.value = undefined
      auth.labels.value = undefined
      home()
    }
    return true
  }
  return { clear, signedOut, revoke }
}

function sessionActions(auth: Access, home: () => void) {
  const { user, locale } = auth
  let generation = 0
  let channel: BroadcastChannel | undefined
  function notify() {
    channel?.postMessage(null)
  }
  const scope = accessScope(auth, home, notify)
  const actions = account(
    auth,
    () => ++generation,
    () => generation,
    scope,
    notify,
  )
  function invalidate() {
    scope.clear()
    void actions.restore(locale.value, 'admin.accessChanged')
  }
  function denied(error: unknown, actor?: Session) {
    const status = statusOf(error)
    if (status !== 401 && status !== 403) return false
    if (!actor || actor.csrfToken !== user.value?.csrfToken) return true
    if (status === 401) notify()
    invalidate()
    return true
  }
  monitor(auth, () => generation, actions.restore, invalidate, denied)
  onMounted(() => {
    if ('BroadcastChannel' in window) {
      channel = new BroadcastChannel('studio-session')
      channel.onmessage = invalidate
    }
    void actions.restore(locale.value)
  })
  onUnmounted(() => {
    generation++
    channel?.close()
  })
  return { ...actions, denied }
}

type Restore = ReturnType<typeof account>['restore']
type AccessScope = ReturnType<typeof accessScope>

function monitor(
  auth: Access,
  version: () => number,
  restore: Restore,
  invalidate: () => void,
  denied: ReturnType<typeof sessionActions>['denied'],
) {
  let probe = 0
  function checkAccess() {
    void verify()
  }
  async function verify() {
    const actor = auth.user.value
    if (!actor || document.hidden || auth.busy.value) return
    const ticket = version()
    const request = ++probe
    const latest = () => request === probe && ticket === version()
    try {
      const current = await read(getSession())
      if (!latest() || sameAccess(actor, current)) return
      await restore(auth.locale.value, 'admin.accessChanged', current)
    } catch (error) {
      if (latest() && !denied(error, actor)) {
        auth.notice.value = 'ui.unavailable'
        auth.retry.value = () => {
          void restore(auth.locale.value)
        }
      }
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
}

function loadLabels(collection: string, labelLocale: Locale) {
  return read(getModel({ path: { collection }, query: { labelLocale } }))
}

function refresh(auth: Access, { revoke, signedOut }: AccessScope) {
  const { user, guest, workspace, notice, locale } = auth
  async function update(
    next: Locale,
    message: string,
    current: () => boolean,
    session?: Session,
  ) {
    const cached = next === locale.value ? guest.value : undefined
    if (!user.value) {
      const login = cached ?? (await catalog('login', next))
      if (!current()) return
      guest.value = login
      locale.value = next
    }
    const actor = session ?? (await read(getSession()))
    if (!current()) return
    await updateWorkspace(actor, next, message, current)
  }
  async function updateWorkspace(
    actor: Session,
    next: Locale,
    message: string,
    current: () => boolean,
  ) {
    const changed = revoke(actor)
    const collection = auth.labels.value
    const [login, messages, model] = await readTogether([
      next === locale.value ? guest.value : catalog('login', next),
      catalog('workspace', next),
      collection ? loadLabels(collection, next) : undefined,
    ])
    if (!current()) return
    // The session cookie can change while the catalog or model is in flight.
    const confirmed = await read(getSession())
    if (!current()) return
    if (!sameAccess(actor, confirmed)) {
      revoke(confirmed)
      throw new Failure(503)
    }
    if (model && collection === auth.labels.value) auth.model.value = model
    guest.value = login
    locale.value = next
    user.value = confirmed
    workspace.value = messages
    notice.value = changed ? 'admin.accessChanged' : message
  }
  function fail(error: unknown, message: string) {
    const status = statusOf(error)
    if (status === 401) {
      if (user.value) signedOut()
      notice.value = message ? 'admin.login.expired' : ''
      return true
    }
    return false
  }
  return { update, fail }
}

function account(
  auth: Access,
  start: () => number,
  version: () => number,
  scope: AccessScope,
  signedIn: () => void,
) {
  const { user, notice, retry, busy, locale } = auth
  const { signedOut } = scope
  const { update, fail } = refresh(auth, scope)
  function begin(interactive = true) {
    const ticket = start()
    busy.value = interactive
    notice.value = ''
    retry.value = undefined
    return () => ticket === version()
  }
  async function restore(next: Locale, message = '', session?: Session) {
    // A background permission probe must not blur the field being edited.
    const current = begin(!session)
    try {
      await update(next, message, current, session)
    } catch (error) {
      if (!current() || fail(error, message)) return
      if (statusOf(error) === 403 && user.value) {
        // Recheck a collection denial locally. Other tabs still own their forms.
        scope.clear()
        await restore(next, 'admin.accessChanged')
        return
      }
      notice.value =
        user.value && message === 'admin.logoutFailed'
          ? message
          : 'ui.unavailable'
      retry.value = () => {
        void restore(next, message)
      }
    } finally {
      if (current()) busy.value = false
    }
  }
  async function signIn(body: CredentialsWritable) {
    if (busy.value) return
    const current = begin()
    try {
      const challenge = await read(getCsrf())
      if (!current()) return
      const headers = csrf(challenge.csrfToken)
      await read(login({ body, headers }))
      if (!current()) return
      signedIn()
      await restore(locale.value)
    } catch (error) {
      if (!current()) return
      notice.value = [400, 401, 403].includes(statusOf(error))
        ? 'admin.login.denied'
        : 'ui.unavailable'
    } finally {
      if (current()) busy.value = false
    }
  }
  async function signOut() {
    if (!user.value || busy.value) return
    const current = begin()
    try {
      const result = await logout({ headers: csrf(user.value.csrfToken) })
      if (!result.response?.ok) throw new Failure(result.response?.status ?? 0)
      if (current()) signedOut()
    } catch (error) {
      if (!current()) return
      if (statusOf(error) === 401) signedOut()
      else await restore(locale.value, 'admin.logoutFailed')
    } finally {
      if (current()) busy.value = false
    }
  }
  function changeLanguage(next: Locale) {
    if (!busy.value) void restore(next)
  }
  return { restore, signIn, signOut, changeLanguage }
}
