<script setup lang="ts">
import { computed } from 'vue'
import type { CreateRecordErrors, Model } from '../../sdk/studio/generated'
import { address } from './drafts'
import { useStudio } from './session'

const props = defineProps<{
  collection: string
  locale: string
  liveSlug?: string
  model: Model
  field?: CreateRecordErrors[422]
  message: string
  disabled: boolean
  readonly: boolean
}>()
const slug = defineModel<string>('slug', { required: true })
const values = defineModel<Map<string, string>>('values', { required: true })
const { t } = useStudio()
const invalid = computed(() =>
  props.field?.locale === props.locale ? props.field.key : undefined,
)
const example = 'spacer-nad-wisla'
const emptySlug = computed(
  () => props.collection === 'articles' && !slug.value.trim(),
)
const slugPath = computed(() => {
  if (props.collection !== 'articles' || emptySlug.value) return
  const value = slug.value
  if (value === props.liveSlug) return
  if (
    invalid.value === 'slug' ||
    value === '.' ||
    value === '..' ||
    value.includes('\0') ||
    value.includes('/') ||
    !value.isWellFormed()
  ) {
    return
  }
  return address(props.collection, props.locale, value)
})
const slugDescription = computed(() => {
  const ids = ['slug-example']
  if (invalid.value === 'slug') ids.push('slug-error')
  if (emptySlug.value) ids.push('slug-empty')
  if (slugPath.value) ids.push('slug-path')
  return ids.join(' ')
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
        aria-labelledby="slug-label"
        class="om-field"
        :disabled="disabled"
        :readonly="readonly"
        :aria-invalid="invalid === 'slug'"
        :aria-describedby="slugDescription"
      />
      <span
        id="slug-example"
        class="om-meta"
      >
        <code>{{ example }}</code>
        <template v-if="collection === 'articles'">
          →
          <code
            >{{ address(collection, locale, '')
            }}<strong>{{ example }}</strong></code
          >
        </template>
      </span>
      <span
        v-if="invalid === 'slug'"
        role="alert"
        id="slug-error"
        class="om-error"
        >{{ message }}</span
      >
      <span
        v-if="emptySlug"
        id="slug-empty"
        class="om-meta"
      >
        {{ t('admin.list.noAddress') }} · {{ address(collection, locale, '') }}…
      </span>
      <code
        v-else-if="slugPath"
        id="slug-path"
        class="studio-path om-meta"
      >
        {{ slugPath }}
      </code>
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
        :readonly="readonly"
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
