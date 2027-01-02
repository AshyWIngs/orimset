<script setup lang="ts">
import { computed } from 'vue'
import type { CreateRecordErrors, Model } from '../../sdk/studio/generated'
import { useStudio } from './session'

const props = defineProps<{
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
      <span
        >{{ t('admin.editor.slug') }} ·
        <span class="om-meta">{{ t('admin.editor.required') }}</span></span
      >
      <input
        v-model="slug"
        :lang="locale"
        name="slug"
        class="om-field"
        :disabled="disabled"
        :aria-invalid="invalid === 'slug'"
        :aria-describedby="invalid === 'slug' ? 'field-error' : undefined"
      />
      <span
        v-if="invalid === 'slug'"
        id="field-error"
        class="om-error"
        >{{ message }}</span
      >
    </label>
    <label
      v-for="spec in model.fields"
      :key="spec.key"
    >
      <span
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
        :lang="locale"
        :value="values.get(spec.key)"
        :rows="spec.key === 'body' ? 10 : 3"
        :disabled="disabled"
        :aria-invalid="invalid === spec.key"
        :aria-describedby="invalid === spec.key ? 'field-error' : undefined"
        @input="update(spec.key, $event)"
      ></textarea>
      <span
        v-if="invalid === spec.key"
        id="field-error"
        class="om-error"
        >{{ message }}</span
      >
    </label>
  </div>
</template>
