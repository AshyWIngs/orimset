<script setup lang="ts" generic="T extends string">
import { useId } from 'vue'

defineProps<{
  label: string
  value: string
  name: string
  disabled?: boolean
}>()
const model = defineModel<T>({ required: true })
const emit = defineEmits<{ change: [] }>()
const id = useId()
</script>

<template>
  <label :for="id">
    {{ label }}
    <span class="studio-choice">
      <select
        :id="id"
        v-model="model"
        class="om-field"
        :name="name"
        :disabled="disabled"
        @change="emit('change')"
      >
        <slot />
      </select>
      <span
        aria-hidden="true"
        class="om-field studio-value"
        >{{ value }}</span
      >
    </span>
  </label>
</template>
