import { computed, reactive, ref, shallowRef } from 'vue'
import type {
  Model,
  Record as Article,
  Translation,
  TranslationChange,
} from '../../sdk/studio/generated'

export type Snapshot = { model: Model; record?: Article }
type Draft = { slug: string; fields: Map<string, string> }

export function address(collection: string, locale: string, slug: string) {
  if (collection !== 'articles') return slug
  return (
    '/' + encodeURIComponent(locale) + '/articles/' + encodeURIComponent(slug)
  )
}

function difference(locale: string, draft: Draft, before?: Translation) {
  const change: TranslationChange = { locale }
  const fields = Array.from(draft.fields).filter(
    ([key, value]) => value !== (before?.fields?.[key] ?? ''),
  )
  if (fields.length) {
    change.fields = Object.fromEntries(
      fields.map(([key, value]) => [key, value || null]),
    )
  }
  if ((before?.slug ?? '') !== draft.slug) change.slug = draft.slug || null
  return change.fields || change.slug !== undefined ? [change] : []
}

export function drafts(initial: string) {
  const source = shallowRef<Snapshot>()
  const forms = reactive(new Map<string, Draft>())
  const active = ref(initial)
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
    if (
      !model?.locales.includes(locale) ||
      model.fields.some((field) => field.type !== 'text')
    )
      return
    const original = translation(locale)
    if (original && (!original.editable || !original.fields)) return
    const fields = new Map(
      model.fields.map(
        (field) => [field.key, original?.fields?.[field.key] ?? ''] as const,
      ),
    )
    forms.set(locale, { slug: original?.slug ?? '', fields })
  }
  function replace(snapshot: Snapshot) {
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
