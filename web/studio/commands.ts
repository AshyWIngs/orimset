import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import {
  createRecord,
  getModel,
  getRecord,
  publishTranslation,
  readyTranslation,
  updateRecord,
} from '../../sdk/studio/generated'
import type {
  RecordVersion,
  LiveRelease,
  Session,
  Published,
  CreateRecordErrors,
} from '../../sdk/studio/generated'
import { Failure, commandHeaders, read, statusOf } from './api'
import {
  compatible,
  newDraftTransfer,
  type Drafts,
  type Snapshot,
} from './drafts'
import type { navigation } from './navigation'
import { useStudio } from './session'

type Context = { actor: Session; collection: string; id?: string }
type Action = 'save' | 'prepare' | 'publish'
type FieldError = CreateRecordErrors[422]

function issue(error: unknown, writing: boolean) {
  const status = statusOf(error)
  if (status === 404) return 'missing'
  if (status === 400) return 'invalid'
  if (error instanceof Failure) {
    switch (error.code) {
      case 'revision_conflict':
        return 'revisionConflict'
      case 'model_conflict':
        return 'modelConflict'
      case 'not_ready':
        return 'notReady'
      case 'slug_conflict':
        return 'slugConflict'
      case 'invalid_field':
        return error.field?.key === 'slug' ? 'addressError' : 'fieldError'
    }
  }
  return writing ? 'unknown' : 'unavailable'
}

function permissions(context: Context, studio: ReturnType<typeof useStudio>) {
  const allowed = computed(
    () =>
      !!studio.t('admin.publish.action') &&
      context.actor.permissions.some(
        (p) => p.action === 'publish' && p.collection === context.collection,
      ),
  )
  const active = () =>
    studio.user.value?.csrfToken === context.actor.csrfToken &&
    studio.collections.value.includes(context.collection) &&
    !disposed
  let disposed = false
  onUnmounted(() => {
    disposed = true
  })
  return { active, allowed }
}

function requestState(context: Context, form: Drafts) {
  const studio = useStudio()
  const busy = ref(false)
  const problem = ref('')
  const success = ref('')
  watch(
    form.active,
    () => {
      success.value = ''
    },
    { flush: 'sync' },
  )
  const field = shallowRef<FieldError>()
  const verifying = shallowRef<{
    result: RecordVersion | Published
    action: Action
    locale: string
  }>()
  const model = computed(() => {
    const original = form.source.value?.model
    const latest = studio.model.value
    if (!original || !latest || compatible(original, latest)) return latest
    return original
  })
  watch(studio.model, (latest) => {
    if (!latest || latest === model.value || verifying.value) return
    if (problem.value === 'unknown') return
    clear()
    problem.value = 'modelConflict'
  })
  const problemText = computed(() => {
    const prefix = ['invalid', 'unavailable'].includes(problem.value)
      ? 'ui.'
      : 'admin.editor.'
    return studio.t(prefix + problem.value)
  })
  const needsComparison = computed(
    () =>
      !!verifying.value ||
      ['revisionConflict', 'modelConflict', 'notReady', 'unknown'].includes(
        problem.value,
      ),
  )
  const { active, allowed } = permissions(context, studio)
  function clear() {
    field.value = undefined
    success.value = ''
    problem.value = ''
  }
  function report(error: unknown, writing = false) {
    if (!active() || studio.denied(error, context.actor)) return
    problem.value = issue(error, writing)
    if (error instanceof Failure) field.value = error.field
    if (field.value) form.active.value = field.value.locale
    if (problem.value === 'slugConflict') {
      field.value = {
        code: 'invalid_field',
        locale: form.active.value,
        key: 'slug',
      }
    }
  }
  return {
    studio,
    active,
    busy,
    problem,
    success,
    field,
    problemText,
    verifying,
    model,
    needsComparison,
    allowed,
    clear,
    report,
  }
}
type State = ReturnType<typeof requestState>

function queries(context: Context, form: Drafts, state: State) {
  const { locale, model, labels } = state.studio
  const path = { collection: context.collection }
  function loadModel(labelLocale: string) {
    return read(getModel({ path, query: { labelLocale } }))
  }
  async function fetchSnapshot(id = context.id): Promise<Snapshot> {
    if (!id) return { model: await loadModel(locale.value) }
    const record = await read(
      getRecord({
        path: { ...path, id },
        query: { labelLocale: locale.value },
      }),
    )
    return { record, model: record.model }
  }
  function useSnapshot(snapshot: Snapshot) {
    form.replace(snapshot)
    model.value = snapshot.model
    labels.value = path.collection
    state.clear()
  }
  async function load() {
    if (state.busy.value) return
    state.busy.value = true
    state.clear()
    try {
      const snapshot = await fetchSnapshot()
      if (state.active()) useSnapshot(snapshot)
    } catch (error) {
      state.report(error)
    } finally {
      state.busy.value = false
    }
  }
  onMounted(load)
  onUnmounted(() => {
    if (labels.value === path.collection) {
      labels.value = undefined
      model.value = undefined
    }
  })
  return { load, fetchSnapshot, useSnapshot }
}
type Queries = ReturnType<typeof queries>

function lookup(context: Context, state: State, query: Queries) {
  const comparison = shallowRef<Snapshot>()
  const candidate = shallowRef<Snapshot>()
  const readError = shallowRef<{ key: string; displayId?: string }>()
  const lookupReady = ref(false)
  const uncertainCreate = computed(
    () => state.problem.value === 'unknown' && !context.id,
  )
  const blocked = computed(() => state.busy.value || state.studio.busy.value)
  const canKeep = computed(
    () => !blocked.value && (!uncertainCreate.value || lookupReady.value),
  )
  let sequence = 0
  function reset() {
    comparison.value = undefined
    setAvailable(false)
  }
  function setAvailable(loaded: boolean) {
    lookupReady.value = loaded
    candidate.value = undefined
    readError.value = undefined
    sequence++
    state.busy.value = false
  }
  watch(state.studio.locale, reset)
  async function inspect(id?: string, displayId?: string) {
    if (state.studio.busy.value) return
    const ticket = ++sequence
    state.busy.value = true
    readError.value = undefined
    candidate.value = undefined
    try {
      const snapshot = await query.fetchSnapshot(id)
      if (ticket !== sequence || !state.active()) return
      if (id) candidate.value = snapshot
      else comparison.value = snapshot
    } catch (error) {
      if (ticket !== sequence || !state.active()) return
      if (!state.studio.denied(error, context.actor)) {
        readError.value = {
          displayId,
          key:
            statusOf(error) === 404 ? 'admin.editor.missing' : 'ui.unavailable',
        }
      }
    } finally {
      if (ticket === sequence) state.busy.value = false
    }
  }
  function compare() {
    if (blocked.value) return
    reset()
    return inspect()
  }
  return {
    comparison,
    candidate,
    canKeep,
    blocked,
    reset,
    lookupReady,
    uncertainCreate,
    readError,
    compare,
    inspect,
    setAvailable,
  }
}

function reconciliation(
  context: Context,
  form: Drafts,
  state: State,
  query: Queries,
  saved: ReturnType<typeof navigation>['saved'],
) {
  const search = lookup(context, state, query)
  const {
    comparison,
    candidate,
    canKeep,
    blocked,
    reset,
    lookupReady,
    uncertainCreate,
    readError,
  } = search
  function accept() {
    if (!comparison.value || blocked.value) return
    const snapshot = uncertainCreate.value ? candidate.value : comparison.value
    if (!snapshot) return
    if (snapshot.record && !context.id)
      saved(snapshot.record.pathId ?? snapshot.record.id)
    query.useSnapshot(snapshot)
    reset()
  }
  const unchanged = computed(() => {
    const before = form.source.value
    const next = comparison.value
    return (
      before &&
      next &&
      before.record?.revision === next.record?.revision &&
      compatible(before.model, next.model)
    )
  })
  function keep() {
    if (!canKeep.value) return
    if (
      unchanged.value &&
      !uncertainCreate.value &&
      state.problem.value === 'unknown'
    )
      state.clear()
    reset()
  }
  const checked = computed(
    () =>
      uncertainCreate.value &&
      lookupReady.value &&
      !candidate.value &&
      !readError.value,
  )
  const transfer = computed(() => {
    if (!checked.value || unchanged.value || !comparison.value) return
    return newDraftTransfer(form, comparison.value.model)
  })
  function acceptModel() {
    if (blocked.value || !transfer.value || !comparison.value) return
    transfer.value.apply()
    state.studio.model.value = comparison.value.model
  }
  const canRecreate = computed(() => checked.value && unchanged.value)
  function recreate() {
    if (!canRecreate.value || blocked.value) return
    state.clear()
    reset()
  }
  return {
    ...search,
    accept,
    keep,
    transfer,
    acceptModel,
    canRecreate,
    recreate,
  }
}

function write(
  context: Context,
  form: Drafts,
  action: Action,
  source: Snapshot,
) {
  const { actor, collection } = context
  const headers = commandHeaders(actor)
  const modelVersion = source.model.modelVersion
  const translations = form.changes.value
  const record = source.record
  if (!record) {
    if (action !== 'save') throw new Failure(400)
    return read(
      createRecord({
        path: { collection },
        headers,
        body: { modelVersion, translations },
      }),
    )
  }
  const id = record.pathId ?? record.id
  const version = { modelVersion, expectedRevision: record.revision }
  if (action === 'save') {
    return read(
      updateRecord({
        path: { collection, id },
        headers,
        body: { ...version, translations },
      }),
    )
  }
  const locale = form.active.value
  const path = { collection, id, locale }
  if (action === 'prepare')
    return read(readyTranslation({ path, headers, body: version }))
  const slug = record.translations.find((item) => item.locale === locale)?.slug
  if (!slug) throw new Failure(400)
  return read(publishTranslation({ path, headers, body: { ...version, slug } }))
}

function published(version: RecordVersion | Published): version is Published {
  return 'publicationVersion' in version
}

function checkResult(
  snapshot: Snapshot,
  version: RecordVersion | Published,
  action: Action,
  locale: string,
) {
  const record = snapshot.record
  if (record?.id !== version.id || record.revision !== version.revision) {
    throw new Failure(409, { code: 'revision_conflict' })
  }
  const item = record.translations.find((t) => t.locale === locale)
  if (action === 'prepare' && item?.state !== 'ready') throw new Failure(503)
  if (action === 'publish') {
    checkPublication(version, item?.live, locale)
  }
}

function checkPublication(
  version: RecordVersion | Published,
  live: LiveRelease | undefined,
  locale: string,
) {
  if (
    !published(version) ||
    live?.publicationVersion !== version.publicationVersion ||
    locale !== version.locale ||
    live.slug !== version.slug
  ) {
    throw new Failure(503)
  }
}

function publicationReview(state: State, form: Drafts, query: Queries) {
  const review = shallowRef<Snapshot>()
  watch(state.allowed, (allowed) => {
    if (!allowed) review.value = undefined
  })
  const { busy, active, report, needsComparison } = state
  async function reviewLatest() {
    if (
      busy.value ||
      needsComparison.value ||
      form.dirty.value ||
      !state.allowed.value
    )
      return
    busy.value = true
    state.clear()
    try {
      const latest = await query.fetchSnapshot()
      if (!active() || !state.allowed.value) return
      const item = latest.record?.translations.find(
        (t) => t.locale === form.active.value,
      )
      if (item?.state !== 'ready' || !item.editable)
        throw new Failure(409, { code: 'not_ready' })
      review.value = latest
    } catch (error) {
      report(error)
    } finally {
      busy.value = false
    }
  }
  return { review, reviewLatest }
}

export function commands(
  context: Context,
  form: Drafts,
  saved: ReturnType<typeof navigation>['saved'],
) {
  const state = requestState(context, form)
  const query = queries(context, form, state)
  const { review, reviewLatest } = publicationReview(state, form, query)
  const { busy, active, report, success, needsComparison } = state
  const blocked = () => busy.value || state.studio.busy.value || !active()
  const released = shallowRef<Published>()
  function pending(action: Action) {
    if (blocked() || needsComparison.value) return
    if ((action === 'save') !== form.dirty.value) return
    if (action !== 'publish') return form.source.value
    return state.allowed.value ? review.value : undefined
  }
  async function commit(action: Action) {
    const source = pending(action)
    if (!source) return
    busy.value = true
    state.clear()
    review.value = undefined
    released.value = undefined
    try {
      const result = await write(context, form, action, source)
      if (!active()) return
      state.verifying.value = { result, action, locale: form.active.value }
      if (!source.record) saved(result.pathId ?? result.id)
    } catch (error) {
      report(error, true)
      busy.value = false
      return
    }
    await verify()
  }
  async function verify() {
    const pending = state.verifying.value
    if (!pending) return
    busy.value = true
    state.clear()
    const { result, action, locale } = pending
    try {
      const snapshot = await query.fetchSnapshot(result.pathId ?? result.id)
      if (!active()) return
      state.verifying.value = undefined
      checkResult(snapshot, result, action, locale)
      query.useSnapshot(snapshot)
      if (published(result)) {
        released.value = result
        success.value = 'admin.publish.done'
      } else
        success.value =
          action === 'save' ? 'admin.editor.saved' : 'admin.editor.ready'
    } catch (error) {
      report(error, !state.verifying.value)
    } finally {
      busy.value = false
    }
  }
  function retry() {
    if (blocked()) return
    if (state.verifying.value) return verify()
    return query.load()
  }
  return {
    ...state,
    ...reconciliation(context, form, state, query, saved),
    retry,
    review,
    reviewLatest,
    released,
    commit,
  }
}
