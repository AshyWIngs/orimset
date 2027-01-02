import { computed, reactive, ref, shallowRef } from 'vue'
import type {
  Model,
  Record as Article,
  Translation,
  TranslationChange,
} from '../../sdk/studio/generated'

export type Snapshot = { model: Model; record?: Article }
type Draft = {
  slug: string
  fields: Map<string, string>
  initial: ReadonlyMap<string, string | null>
}

export function address(collection: string, locale: string, slug: string) {
  if (collection !== 'articles') return slug
  return (
    '/' + encodeURIComponent(locale) + '/articles/' + encodeURIComponent(slug)
  )
}

// Translated labels may change without affecting the shape of an open draft.
export function compatible(model: Model, next: Model) {
  return (
    model.modelVersion === next.modelVersion &&
    model.locales.length === next.locales.length &&
    model.locales.every((code) => next.locales.includes(code)) &&
    model.fields.length === next.fields.length &&
    model.fields.every((field, index) => {
      const other = next.fields.at(index)
      return (
        field.key === other?.key &&
        field.type === other.type &&
        field.public === other.public &&
        field.required === other.required
      )
    })
  )
}

function difference(locale: string, draft: Draft, before?: Translation) {
  const change: TranslationChange = { locale }
  const fields = Array.from(draft.fields).filter(
    ([key, value]) => value !== (draft.initial.get(key) ?? ''),
  )
  if (fields.length) {
    change.fields = Object.fromEntries(
      fields.map(([key, value]) => [key, value || null]),
    )
  }
  if ((before?.slug ?? '') !== draft.slug) change.slug = draft.slug || null
  return change.fields || change.slug !== undefined ? [change] : []
}

function editable(model: Model, locale: string) {
  return (
    model.locales.includes(locale) &&
    model.fields.every((field) => field.type === 'text')
  )
}

export function drafts(initialLocale: string, restoredLocale = '') {
  const source = shallowRef<Snapshot>()
  const forms = reactive(new Map<string, Draft>())
  const active = ref(initialLocale)
  const locales = computed(() =>
    Array.from(
      new Set([
        ...(source.value?.model.locales ?? []),
        ...(source.value?.record?.translations.map((item) => item.locale) ??
          []),
      ]),
    ),
  )
  const current = computed(() => forms.get(active.value))
  const selected = computed(() => translation(active.value))
  const changes = computed(() =>
    Array.from(forms)
      .flatMap(([locale, draft]) =>
        difference(locale, draft, translation(locale)),
      )
      .sort(
        (a, b) =>
          Number(b.locale === active.value) - Number(a.locale === active.value),
      ),
  )
  const dirty = computed(() => changes.value.length > 0)
  function translation(locale: string) {
    return source.value?.record?.translations.find(
      (item) => item.locale === locale,
    )
  }
  function select(locale: string) {
    if (!forms.has(locale)) add(locale)
    active.value = locale
  }
  function add(locale: string) {
    const model = source.value?.model
    if (!model || !editable(model, locale)) return
    const original = translation(locale)
    if (original && (!original.editable || !original.fields)) return
    const initial = new Map(Object.entries(original?.fields ?? {}))
    const fields = new Map(
      model.fields.map(
        (field) => [field.key, initial.get(field.key) ?? ''] as const,
      ),
    )
    forms.set(locale, { slug: original?.slug ?? '', fields, initial })
  }
  function replace(snapshot: Snapshot) {
    const preferred = source.value ? active.value : restoredLocale
    source.value = snapshot
    forms.clear()
    const translations = snapshot.record?.translations ?? []
    const candidates = translations.length
      ? translations.map((item) => item.locale)
      : locales.value
    if (!candidates.includes(active.value)) {
      active.value = candidates.includes('pl') ? 'pl' : (candidates[0] ?? '')
    }
    for (const item of translations) add(item.locale)
    if (!translations.length) add(active.value)
    if (preferred && locales.value.includes(preferred)) select(preferred)
  }
  return {
    source,
    forms,
    current,
    active,
    selected,
    locales,
    dirty,
    changes,
    translation,
    select,
    replace,
  }
}

export type Drafts = ReturnType<typeof drafts>

// Only draft creation can carry unsaved values across models without a revision.
export function newDraftTransfer(form: Drafts, model: Model) {
  const previous = form.source.value?.model
  const retained = new Map<string, Draft>()
  const discarded: { locale: string; labels: string[] }[] = []
  for (const change of form.changes.value) {
    const { locale } = change
    if (!editable(model, locale)) {
      discarded.push({ locale, labels: [] })
      continue
    }
    const fields = new Map(model.fields.map((field) => [field.key, '']))
    const labels: string[] = []
    for (const [key, text] of Object.entries(change.fields ?? {})) {
      const before = previous?.fields.find((field) => field.key === key)
      const after = model.fields.find((field) => field.key === key)
      // A formerly private field must never become public by carrying it over.
      if (before && before.public === after?.public) {
        fields.set(key, text ?? '')
      } else labels.push(before?.label ?? key)
    }
    if (labels.length) discarded.push({ locale, labels })
    retained.set(locale, {
      fields,
      slug: change.slug ?? '',
      initial: new Map(),
    })
  }
  function apply() {
    form.replace({ model })
    for (const [locale, draft] of retained) form.forms.set(locale, draft)
  }
  return { discarded, apply }
}
