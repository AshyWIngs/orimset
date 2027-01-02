<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import type { Session } from '../../sdk/studio/generated'
import type { commands } from './commands'
import type { ListPosition } from './navigation'
import RecordList from './RecordList.vue'
import RecordPreview from './RecordPreview.vue'

const props = defineProps<{
  actor: Session
  collection: string
  actions: ReturnType<typeof commands>
  blocked: boolean
}>()
const {
  studio,
  uncertainCreate,
  comparison,
  candidate,
  readError,
  setAvailable,
  inspect,
  accept,
  keep,
  canKeep,
  canRecreate,
  recreate,
} = props.actions
const { t } = studio
const lookup = ref<ListPosition>({ locale: '', state: '', offset: 0 })
const heading = ref<globalThis.HTMLElement>()
const result = ref<globalThis.HTMLElement>()

function reveal(target?: globalThis.HTMLElement) {
  target?.focus({ preventScroll: true })
  target?.scrollIntoView({ block: 'start' })
}
onMounted(() => reveal(heading.value))
watch([candidate, readError], async () => {
  await nextTick()
  reveal(result.value)
})
</script>

<template>
  <section
    v-if="comparison"
    class="om-stack"
  >
    <h2
      ref="heading"
      tabindex="-1"
    >
      {{ t('admin.editor.reload') }}
    </h2>
    <template v-if="uncertainCreate">
      <RecordList
        v-model:position="lookup"
        :actor="actor"
        :collection="collection"
        lookup
        @available="setAvailable"
        @open="inspect"
      />
      <div
        v-if="candidate || readError"
        ref="result"
        data-comparison-result
        tabindex="-1"
      >
        <p
          v-if="readError"
          role="alert"
          class="om-error"
        >
          {{ t(readError) }}
        </p>
        <RecordPreview
          v-else-if="candidate"
          :collection="collection"
          :snapshot="candidate"
        />
      </div>
    </template>
    <RecordPreview
      v-else
      :collection="collection"
      :snapshot="comparison"
    />
    <div class="om-row">
      <button
        class="om-button"
        data-action="stay"
        :disabled="!canKeep"
        @click="keep"
      >
        {{ t('admin.editor.stay') }}
      </button>
      <button
        v-if="!uncertainCreate || candidate"
        class="om-button"
        :data-action="candidate ? 'accept' : 'discard'"
        :disabled="blocked"
        @click="accept"
      >
        {{ t('admin.editor.discard') }}
        <template v-if="candidate"> · {{ t('admin.editor.reload') }}</template>
      </button>
      <button
        v-else-if="canRecreate"
        class="om-button"
        data-action="recreate"
        :disabled="blocked"
        @click="recreate"
      >
        {{ t('admin.list.create') }} · {{ t('ui.retry') }}
      </button>
    </div>
  </section>
</template>
