<script setup lang="ts">
import { computed } from 'vue'
import type { CreateRecordErrors, Model } from '../../sdk/studio/generated'
import { address } from './drafts'
import { useStudio } from './session'

const props = defineProps<{
  collection: string
  locale: string
  model: Model
  field?: CreateRecordErrors[422]
  message: string
  disabled: boolean
}>()
const slug = defineModel<string>('slug', { required: true })
const values = defineModel<Map<string, string>>('values', { required: true })
const { t } = useStudio()
const invalid = computed(() =>
  props.field?.locale === props.locale ? props.field.key : undefined,
)
const example = computed(() => {
  if (props.collection !== 'articles') return
  if (props.locale === 'pl') return 'spacer-po-parku'
  if (props.locale === 'en') return 'park-walk'
  return '2027-01'
})
const showExample = computed(
  () => example.value && (!slug.value.trim() || invalid.value === 'slug'),
)
const slugDescription = computed(() => {
  const ids = []
  if (invalid.value === 'slug') ids.push('slug-error')
  if (showExample.value) ids.push('slug-example')
  return ids.join(' ') || undefined
})

function update(key: string, event: globalThis.Event) {
  const input = event.currentTarget
  if (!(input instanceof globalThis.HTMLTextAreaElement)) return
  const text = input.value
  values.value.set(key, text)
}
</script>

<template>
  <div class="om-stack">
    <label>
      <span id="slug-label"
        >{{ t('admin.editor.slug') }} ·
        <span class="om-meta">{{ t('admin.editor.required') }}</span></span
      >
      <input
        v-model="slug"
        :lang="locale"
        name="slug"
        :placeholder="example"
        aria-labelledby="slug-label"
        class="om-field"
        :disabled="disabled"
        :aria-invalid="invalid === 'slug'"
        :aria-describedby="slugDescription"
      />
      <span
        v-if="invalid === 'slug'"
        role="alert"
        id="slug-error"
        class="om-error"
        >{{ message }}</span
      >
      <span
        v-if="showExample && example"
        id="slug-example"
        class="om-meta"
      >
        {{ address(collection, locale, example) }}
      </span>
    </label>
    <label
      v-for="(spec, index) in model.fields"
      :key="spec.key"
    >
      <span :id="'field-label-' + index"
        >{{ spec.label }}
        <span
          v-if="spec.required"
          class="om-meta"
        >
          · {{ t('admin.editor.required') }}</span
        >
        <span
          v-if="!spec.public"
          class="studio-private"
        >
          · {{ t('admin.editor.private') }}</span
        >
      </span>
      <textarea
        class="om-field"
        :name="spec.key"
        :aria-labelledby="'field-label-' + index"
        :lang="locale"
        :value="values.get(spec.key)"
        :rows="spec.key === 'body' ? 10 : 3"
        :disabled="disabled"
        :aria-invalid="invalid === spec.key"
        :aria-describedby="
          invalid === spec.key ? 'field-error-' + index : undefined
        "
        @input="update(spec.key, $event)"
      ></textarea>
      <span
        v-if="invalid === spec.key"
        role="alert"
        :id="'field-error-' + index"
        class="om-error"
        >{{ message }}</span
      >
    </label>
  </div>
</template>
