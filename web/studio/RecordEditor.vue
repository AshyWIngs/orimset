<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { Session } from '../../sdk/studio/generated'
import { address, drafts } from './drafts'
import { commands } from './commands'
import RecordHeading from './RecordHeading.vue'
import RecordPreview from './RecordPreview.vue'
import TranslationForm from './TranslationForm.vue'
import RecordComparison from './RecordComparison.vue'

const props = defineProps<{
  collection: string
  id?: string
  actor: Session
  initialLocale: string
  restoredLocale: string
}>()
const emit = defineEmits<{
  back: [id?: string]
  dirty: [value: boolean]
  writing: [value: boolean]
  saved: [id: string]
  materialLocale: [code: string]
}>()
const form = drafts(props.initialLocale, props.restoredLocale)
const { source, active, selected, current, dirty, locales, translation } = form
const actions = commands(props, form, (id) => {
  emit('saved', id)
})
const {
  studio,
  busy,
  allowed,
  success,
  problem,
  problemText,
  field,
  needsComparison,
  readError,
  verifying,
  model,
  retry,
  review,
  reviewLatest,
  released,
  commit,
  comparison,
  compare,
  clear,
} = actions
const { t, language } = studio
const blocked = computed(() => busy.value || studio.busy.value)
const disabled = computed(() => blocked.value || needsComparison.value)
const dialog = ref<globalThis.HTMLDialogElement>()
const feedback = ref<globalThis.HTMLElement>()
const panel = ref<globalThis.HTMLElement>()
const publishButton = ref<globalThis.HTMLButtonElement>()
const editor = ref<globalThis.HTMLElement>()
watch(comparison, async (snapshot) => {
  if (snapshot) return
  await nextTick()
  const target = feedback.value ?? editor.value?.querySelector('h1')
  target?.focus({ preventScroll: true })
  target?.scrollIntoView({ block: 'center' })
})
const inlineError = computed(() => {
  const error = field.value
  if (error?.locale !== active.value || !current.value) return false
  return error.key === 'slug' || current.value.fields.has(error.key)
})
function changed(code: string) {
  return form.changes.value.some((item) => item.locale === code)
}
function status(code: string) {
  if (changed(code)) return t('admin.editor.unsaved')
  const item = translation(code)
  if (item) return t('admin.editor.' + item.state)
  if (source.value?.record || !form.forms.has(code))
    return t('admin.editor.add')
  return t('admin.editor.new')
}
function edited() {
  if (!needsComparison.value) clear()
}
function cancel() {
  review.value = undefined
}

watch([active, source, () => props.id], ([code, snapshot, id]) => {
  if (id && snapshot && locales.value.includes(code))
    emit('materialLocale', code)
})
watch(
  dirty,
  (value) => {
    emit('dirty', value)
  },
  { flush: 'sync' },
)
watch(
  busy,
  (value) => {
    emit('writing', value)
  },
  { flush: 'sync' },
)
watch(review, async (value) => {
  await nextTick()
  const modal = dialog.value
  if (!modal) return
  if (value) {
    modal.showModal()
    modal.querySelector<globalThis.HTMLElement>('#review-title')?.focus()
    modal.scrollTop = 0
  } else {
    modal.close()
    if (!busy.value) publishButton.value?.focus()
  }
})
watch([problem, success], async ([error, done]) => {
  if (!error && !done) return
  await nextTick()
  const invalid = panel.value?.querySelector<globalThis.HTMLElement>(
    '[aria-invalid=true]',
  )
  const target = invalid ?? feedback.value
  target?.focus({ preventScroll: !!invalid })
  invalid?.scrollIntoView({ block: 'center' })
})
</script>

<template>
  <section
    ref="editor"
    class="om-stack"
  >
    <RecordHeading
      :collection="collection"
      :id="id"
      :record="source?.record"
      :initial-locale="initialLocale"
      :blocked="blocked"
      @back="emit('back', $event)"
    />
    <output v-if="busy">
      {{ t('ui.loading') }}
    </output>
    <div
      v-if="success || (problem && !inlineError)"
      ref="feedback"
      tabindex="-1"
      class="om-stack"
    >
      <output
        v-if="success"
        class="studio-live"
      >
        {{ t(success) }}
        <span v-if="released">
          {{ language(released.locale) }} · №{{
            released.publicationVersion
          }}</span
        >
      </output>
      <p
        v-else
        class="om-error"
        role="alert"
      >
        {{ problemText }}
      </p>
      <div
        v-if="!comparison && (!source || needsComparison)"
        class="om-row"
      >
        <button
          v-if="!source || verifying"
          class="om-button"
          data-action="retry"
          :disabled="blocked"
          @click="retry"
        >
          {{ t('ui.retry') }}
        </button>
        <button
          v-else
          class="om-button"
          data-action="reload"
          :disabled="blocked"
          @click="compare"
        >
          {{ t('admin.editor.reload') }}
        </button>
        <p
          v-if="readError"
          role="alert"
          class="om-error"
        >
          {{ t(readError.key) }}
        </p>
      </div>
      <RecordComparison
        v-if="comparison"
        :actions="actions"
        :actor="actor"
        :collection="collection"
        :blocked="blocked"
      />
    </div>
    <template v-if="source && model">
      <fieldset
        class="om-translations"
        :aria-label="t('admin.editor.language')"
      >
        <button
          v-for="code in locales"
          :key="code"
          class="om-status"
          :data-locale="code"
          :disabled="blocked"
          :aria-current="active === code"
          :data-state="changed(code) ? 'changed' : translation(code)?.state"
          @click="form.select(code)"
        >
          <b>{{ language(code) }}</b>
          <span v-if="status(code)">{{ status(code) }}</span>
          <span
            v-if="translation(code)?.live"
            class="studio-live"
          >
            {{ t('admin.editor.live') }} №{{
              translation(code)?.live?.publicationVersion
            }}
          </span>
        </button>
      </fieldset>
      <section
        ref="panel"
        class="om-stack studio-panel"
      >
        <h2>{{ language(active) }}</h2>
        <p
          v-if="selected?.live"
          class="studio-live"
        >
          {{ t('admin.editor.live') }} №{{ selected.live.publicationVersion }} ·
          <code class="studio-path">{{
            address(collection, selected.locale, selected.live.slug)
          }}</code>
        </p>
        <template v-if="current">
          <div
            v-if="
              selected?.state === 'draft' ||
              (selected?.state === 'ready' && (allowed || dirty))
            "
            class="om-row studio-between"
          >
            <p v-if="dirty">{{ t('admin.editor.saveFirst') }}</p>
            <p v-else-if="selected.state === 'draft'">
              {{ t('admin.editor.prepareScope') }}
            </p>
            <button
              v-if="selected.state === 'draft'"
              class="om-button"
              data-action="prepare"
              :disabled="disabled || dirty"
              @click="commit('prepare')"
            >
              {{ t('admin.editor.prepare') }}
            </button>
            <button
              v-else-if="allowed"
              ref="publishButton"
              class="om-button"
              data-action="publish"
              :disabled="disabled || dirty"
              @click="reviewLatest"
            >
              {{ t('admin.publish.action') }}
            </button>
          </div>
          <TranslationForm
            :collection="collection"
            :key="active"
            :live-slug="selected?.live?.slug"
            v-model:slug="current.slug"
            v-model:values="current.fields"
            :locale="active"
            :model="model"
            :field="field"
            :message="problemText"
            :disabled="blocked"
            :readonly="!!verifying || problem === 'modelConflict'"
            @input="edited"
          />
        </template>
        <template v-else>
          <p>{{ t('admin.editor.readOnly') }}</p>
          <RecordPreview
            :collection="collection"
            v-if="selected?.fields"
            :snapshot="source"
            :locale="active"
          />
        </template>
      </section>
      <footer class="om-edit-bar">
        <p>
          <strong
            >{{ t('admin.editor.language') }} ·
            {{ active.toUpperCase() }}</strong
          >
          <br />
          <span>{{ t('admin.editor.scope') }}</span>
        </p>
        <button
          class="om-button"
          data-action="save"
          data-intent="primary"
          :disabled="disabled || !dirty"
          @click="commit('save')"
        >
          {{ t('admin.editor.save') }}
        </button>
      </footer>
    </template>
    <dialog
      v-if="allowed"
      ref="dialog"
      aria-labelledby="review-title"
      @cancel.prevent="cancel"
    >
      <div
        v-if="review"
        class="om-stack"
      >
        <h2
          id="review-title"
          tabindex="-1"
        >
          {{ t('admin.publish.review') }}
        </h2>
        <RecordPreview
          :collection="collection"
          :snapshot="review"
          :locale="active"
        />
        <div class="om-row">
          <button
            class="om-button"
            data-action="cancel"
            @click="cancel"
          >
            {{ t('admin.publish.cancel') }}
          </button>
          <button
            class="om-button"
            data-action="confirm"
            data-intent="primary"
            @click="commit('publish')"
          >
            {{ t('admin.publish.confirm') }}
          </button>
        </div>
      </div>
    </dialog>
  </section>
</template>
