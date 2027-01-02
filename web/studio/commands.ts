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
import type { Drafts, Snapshot } from './drafts'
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
  const problemText = computed(() => {
    const prefix = ['invalid', 'unavailable'].includes(problem.value)
      ? 'ui.'
      : 'admin.editor.'
    return studio.t(prefix + problem.value)
  })
  const needsComparison = computed(() =>
    ['revisionConflict', 'modelConflict', 'notReady', 'unknown'].includes(
      problem.value,
    ),
  )
  const allowed = computed(
    () =>
      !!studio.t('admin.publish.action') &&
      context.actor.permissions.some(
        (p) => p.action === 'publish' && p.collection === context.collection,
      ),
  )
  const active = () =>
    studio.user.value?.csrfToken === context.actor.csrfToken && !disposed
  let disposed = false
  onUnmounted(() => {
    disposed = true
  })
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

function reconciliation(
  context: Context,
  form: Drafts,
  state: State,
  query: Queries,
) {
  const comparison = shallowRef<Snapshot>()
  const unavailable = ref(false)
  const lookupReady = ref(false)
  const uncertainCreate = computed(
    () => state.problem.value === 'unknown' && !context.id,
  )
  const canKeep = computed(
    () =>
      !state.busy.value &&
      !state.studio.busy.value &&
      (!uncertainCreate.value || lookupReady.value),
  )
  watch(state.studio.locale, () => {
    comparison.value = undefined
    unavailable.value = false
    lookupReady.value = false
  })
  function compare() {
    lookupReady.value = false
    return inspect()
  }
  async function inspect(id?: string) {
    if (state.busy.value || state.studio.busy.value) return
    state.busy.value = true
    unavailable.value = false
    try {
      const snapshot = await query.fetchSnapshot(id)
      if (state.active()) comparison.value = snapshot
    } catch (error) {
      if (!state.studio.denied(error, context.actor)) unavailable.value = true
    } finally {
      state.busy.value = false
    }
  }
  function accept() {
    if (!comparison.value || state.studio.busy.value || state.busy.value) return
    query.useSnapshot(comparison.value)
    comparison.value = undefined
  }
  const unchanged = computed(
    () =>
      comparison.value &&
      comparison.value.record?.revision ===
        form.source.value?.record?.revision &&
      comparison.value.model.modelVersion ===
        form.source.value?.model.modelVersion,
  )
  function keep() {
    if (!canKeep.value) return
    if (
      (unchanged.value || uncertainCreate.value) &&
      state.problem.value === 'unknown'
    )
      state.clear()
    comparison.value = undefined
  }
  return {
    comparison,
    compare,
    inspect,
    accept,
    keep,
    unavailable,
    lookupReady,
    uncertainCreate,
    canKeep,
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

export function commands(
  context: Context,
  form: Drafts,
  saved: ReturnType<typeof navigation>['saved'],
) {
  const state = requestState(context, form)
  const query = queries(context, form, state)
  const recovery = reconciliation(context, form, state, query)
  const review = shallowRef<Snapshot>()
  const released = shallowRef<Published>()
  watch(state.allowed, (allowed) => {
    if (!allowed) review.value = undefined
  })
  const { busy, active, report, success, needsComparison } = state
  async function reviewLatest() {
    if (busy.value || form.dirty.value || !state.allowed.value) return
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
  function pending(action: Action) {
    if (!active() || busy.value || needsComparison.value) return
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
      const id = result.pathId ?? result.id
      if (!source.record) saved(id)
      const snapshot = await query.fetchSnapshot(id)
      if (!active()) return
      checkResult(snapshot, result, action, form.active.value)
      query.useSnapshot(snapshot)
      if (published(result)) {
        released.value = result
        success.value = 'admin.publish.done'
      } else
        success.value =
          action === 'save' ? 'admin.editor.saved' : 'admin.editor.ready'
    } catch (error) {
      report(error, true)
    } finally {
      busy.value = false
    }
  }
  return {
    ...state,
    ...recovery,
    load: query.load,
    review,
    reviewLatest,
    released,
    commit,
  }
}
