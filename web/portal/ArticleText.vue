<script setup lang="ts">
import type { Article } from './article'

defineProps<{ article: Article }>()
</script>

<template>
  <article
    class="om-stack"
    :data-publication-version="article.publicationVersion"
  >
    <h1 tabindex="-1">{{ article.title }}</h1>
    <slot />
    <p>{{ article.body }}</p>
  </article>
</template>
