<script setup lang="ts">
import { computed } from 'vue'
import type { Record as Article } from '../../sdk/studio/generated'
import { useStudio } from './session'

const props = defineProps<{
  collection: string
  record?: Article
  id?: string
  initialLocale: string
  blocked: boolean
}>()
const emit = defineEmits<{ back: [id?: string] }>()
const { t, collectionName } = useStudio()

// Keep the saved identity stable when switching translations or typing.
const title = computed(() => {
  const record = props.record
  if (
    props.collection !== 'articles' ||
    !record?.model.fields.some(
      (field) => field.public && field.key === 'title' && field.type === 'text',
    )
  )
    return
  const preferred = props.initialLocale || 'pl'
  const titles = record.translations.filter((item) =>
    item.fields?.title?.trim(),
  )
  return titles.find((item) => item.locale === preferred) ?? titles[0]
})
const heading = computed(() => {
  const record = props.record
  return (
    title.value?.fields?.title?.trim() ||
    record?.translations.find((item) => item.slug)?.slug ||
    record?.id ||
    props.id ||
    t('admin.editor.new')
  )
})
</script>

<template>
  <div class="om-row">
    <button
      data-action="back"
      class="om-button"
      :disabled="blocked"
      @click="emit('back', record?.id)"
    >
      {{ t('admin.list.back') }}
    </button>
    <div>
      <p class="om-meta">
        {{ collectionName(collection) }}
        <template v-if="record">
          <span v-if="heading !== record.id">
            · <bdi>{{ record.id }}</bdi></span
          >
          · №{{ record.revision }}
        </template>
      </p>
      <h1
        tabindex="-1"
        :lang="title?.locale"
      >
        {{ heading }}
      </h1>
    </div>
  </div>
</template>
