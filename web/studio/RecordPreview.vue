<script setup lang="ts">
import { computed } from 'vue'
import { address, type Snapshot } from './drafts'
import { useStudio } from './session'
const props = defineProps<{
  snapshot: Snapshot
  locale?: string
  collection: string
}>()
const { t, language } = useStudio()
const items = computed(() =>
  props.snapshot.record?.translations.filter(
    (item) => !props.locale || item.locale === props.locale,
  ),
)
</script>

<template>
  <section class="studio-panel om-stack">
    <p
      v-if="snapshot.record"
      class="om-meta"
    >
      <bdi>{{ snapshot.record.id }}</bdi>
      <template v-if="locale === undefined">
        · №{{ snapshot.record.revision }}</template
      >
    </p>
    <p
      v-else
      class="om-meta"
    >
      №{{ snapshot.model.modelVersion }}
    </p>
    <section
      v-for="item in items"
      :key="item.locale"
      class="om-stack"
    >
      <h3>
        {{ language(item.locale) }} · {{ t('admin.editor.' + item.state) }}
      </h3>
      <p>
        {{ t('admin.editor.slug') }} ·
        <code
          v-if="item.slug"
          class="studio-path"
          >{{ address(collection, item.locale, item.slug) }}</code
        >
        <span v-else>{{ t('admin.list.noAddress') }}</span>
      </p>
      <p
        v-if="item.live"
        class="studio-live"
      >
        {{ t('admin.editor.live') }} №{{ item.live.publicationVersion }} ·
        <code class="studio-path">{{
          address(collection, item.locale, item.live.slug)
        }}</code>
      </p>
      <p v-if="!item.fields">{{ t('admin.editor.readOnly') }}</p>
      <div
        v-for="field in item.fields ? snapshot.model.fields : []"
        :key="field.key"
      >
        <strong>{{ field.label }}</strong>
        <span
          v-if="!field.public"
          class="om-meta"
        >
          · {{ t('admin.editor.private') }}</span
        >
        <p
          class="studio-preview"
          :lang="item.locale"
        >
          {{ item.fields?.[field.key] || '—' }}
        </p>
      </div>
    </section>
    <template v-if="!snapshot.record">
      <p
        v-for="field in snapshot.model.fields"
        :key="field.key"
      >
        {{ field.label }} · {{ field.type }}
        <span v-if="field.required"> · {{ t('admin.editor.required') }}</span>
      </p>
    </template>
  </section>
</template>
