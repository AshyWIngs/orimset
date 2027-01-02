<script setup lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  shallowRef,
} from 'vue'
import type { Session, RecordList, Summary } from '../../sdk/studio/generated'
import { getModel, listRecords } from '../../sdk/studio/generated'
import { read, readTogether, statusOf } from './api'
import type { ListPosition } from './navigation'
import StudioChoice from './StudioChoice.vue'
import { useStudio } from './session'

const props = defineProps<{
  collection: string
  actor: Session
  lookup?: boolean
}>()
const emit = defineEmits<{
  open: [pathId?: string, displayId?: string]
  available: [loaded: boolean]
}>()
const position = defineModel<ListPosition>('position', { required: true })
const {
  t,
  language,
  denied,
  collectionName,
  locale: uiLanguage,
  busy,
} = useStudio()
const path = { collection: props.collection }
const limit = 10
const states = ['draft', 'ready', 'published'] as const
const data = shallowRef<RecordList>()
const locales = ref<string[]>([])
const error = ref('')
const heading = ref<globalThis.HTMLElement>()
const rows = ref<globalThis.HTMLElement>()
const create = ref<globalThis.HTMLButtonElement>()
const filtered = computed(
  () => !!(position.value.state || position.value.locale),
)
let sequence = 0

function listQuery() {
  const { locale, state, offset } = position.value
  return {
    locale: locale || undefined,
    state: state || undefined,
    offset,
    limit,
  }
}

async function load(): Promise<void> {
  const ticket = ++sequence
  emit('available', false)
  const query = listQuery()
  error.value = ''
  data.value = undefined
  try {
    const [list, model] = await readTogether([
      read(listRecords({ path, query })),
      locales.value.length
        ? undefined
        : read(getModel({ path, query: { labelLocale: uiLanguage.value } })),
    ])
    if (ticket !== sequence) return
    if (model) locales.value = model.locales
    if (!list.items.length && query.offset > 0) {
      position.value.offset =
        Math.max(0, Math.ceil(list.total / limit) - 1) * limit
      return load()
    }
    data.value = list
    emit('available', true)
    await nextTick()
    if (ticket === sequence) restorePosition()
  } catch (reason) {
    if (ticket !== sequence || denied(reason, props.actor)) return
    error.value =
      statusOf(reason) === 404 ? 'admin.editor.missing' : 'ui.unavailable'
  }
}

function restorePosition() {
  const { focus, scroll } = position.value
  if (scroll === undefined) return
  const links = rows.value?.querySelectorAll('button')
  const selected = focus
    ? Array.from(links ?? []).find((link) => link.dataset.record === focus)
    : create.value
  if (selected) {
    globalThis.scrollTo(0, scroll)
    selected.focus({ preventScroll: true })
    const bounds = selected.getBoundingClientRect()
    if (bounds.bottom > globalThis.innerHeight || bounds.top < 0)
      selected.scrollIntoView({ block: 'nearest' })
  } else heading.value?.focus()
  position.value = { ...position.value, focus: undefined, scroll: undefined }
}

function open(record?: Summary) {
  position.value = {
    ...position.value,
    focus: record?.id,
    scroll: globalThis.scrollY,
  }
  emit('open', record?.pathId ?? record?.id, record?.id)
}

function filter(offset = 0, clear = false) {
  const filters = clear ? { state: '' as const, locale: '' } : position.value
  position.value = { ...filters, offset, scroll: undefined, focus: undefined }
  void nextTick(load)
  if (offset !== position.value.offset || clear) heading.value?.focus()
}

onMounted(load)
onUnmounted(() => {
  sequence++
})
</script>

<template>
  <section class="om-stack">
    <div class="om-row studio-between">
      <div>
        <component
          :is="lookup ? 'h3' : 'h1'"
          ref="heading"
          tabindex="-1"
        >
          {{ collectionName(collection) }} · {{ t('admin.list.records') }}
        </component>
        <output
          class="om-meta"
          v-if="!error"
        >
          {{
            data ? t('admin.list.total') + ' · ' + data.total : t('ui.loading')
          }}
        </output>
      </div>
      <button
        v-if="!lookup"
        ref="create"
        class="om-button"
        data-action="create"
        data-intent="primary"
        :disabled="busy"
        @click="open()"
      >
        {{ t('admin.list.create') }}
      </button>
    </div>
    <div class="om-row studio-controls">
      <StudioChoice
        v-model="position.locale"
        name="locale"
        @change="filter()"
        :label="t('admin.editor.language')"
        :value="
          position.locale ? language(position.locale) : t('admin.list.all')
        "
      >
        <option value="">{{ t('admin.list.all') }}</option>
        <option
          v-for="code in locales"
          :key="code"
          :value="code"
        >
          {{ language(code) }}
        </option>
      </StudioChoice>
      <StudioChoice
        v-model="position.state"
        name="state"
        @change="filter()"
        :label="t('admin.list.state')"
        :value="
          position.state
            ? t('admin.editor.' + position.state)
            : t('admin.list.all')
        "
      >
        <option value="">{{ t('admin.list.all') }}</option>
        <option
          v-for="state in states"
          :key="state"
          :value="state"
        >
          {{ t('admin.editor.' + state) }}
        </option>
      </StudioChoice>
      <button
        class="om-button"
        data-action="reset"
        :disabled="!filtered"
        @click="filter(0, true)"
      >
        {{ t('admin.list.reset') }}
      </button>
    </div>
    <div
      v-if="error"
      class="om-row"
      role="alert"
    >
      <p class="om-error">{{ t(error) }}</p>
      <button
        data-action="retry"
        class="om-button"
        @click="load"
      >
        {{ t('ui.retry') }}
      </button>
    </div>
    <div
      v-else-if="data"
      ref="rows"
      class="om-stack"
    >
      <output v-if="!data.total">
        {{ t(filtered ? 'admin.list.noResults' : 'admin.list.empty') }}
      </output>
      <article
        v-for="record in data.items"
        :key="record.id"
        class="studio-panel om-row studio-between"
        :data-id="record.id"
      >
        <div class="studio-row-info">
          <p
            v-for="translation in record.translations"
            :key="translation.locale"
          >
            <b>{{ translation.locale.toUpperCase() }}</b>
            ·
            <bdi :lang="translation.locale">{{
              translation.slug || t('admin.list.noAddress')
            }}</bdi>
            · {{ t('admin.editor.' + translation.state) }}
            <span
              v-if="translation.publicationVersion !== null"
              class="studio-live"
            >
              · {{ t('admin.editor.live') }} №{{
                translation.publicationVersion
              }}
            </span>
          </p>
          <p class="om-meta">
            <bdi>{{ record.id }}</bdi>
          </p>
        </div>
        <button
          class="om-button"
          data-action="open"
          :disabled="busy"
          :data-record="record.id"
          @click="open(record)"
        >
          {{ t('admin.list.open') }}
          <span class="studio-sr">{{ record.id }}</span>
        </button>
      </article>
      <nav
        v-if="data.total > limit"
        class="om-row studio-between"
      >
        <button
          data-action="previous"
          class="om-button"
          :disabled="!position.offset"
          @click="filter(position.offset - limit)"
        >
          {{ t('admin.list.previous') }}
        </button>
        <span
          >{{ position.offset / limit + 1 }} /
          {{ Math.ceil(data.total / limit) }}</span
        >
        <button
          data-action="next"
          class="om-button"
          :disabled="position.offset + limit >= data.total"
          @click="filter(position.offset + limit)"
        >
          {{ t('admin.list.next') }}
        </button>
      </nav>
    </div>
  </section>
</template>
