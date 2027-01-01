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
    <p
      v-if="article.summary"
      class="article-lead"
    >
      {{ article.summary }}
    </p>
    <p>{{ article.body }}</p>
  </article>
</template>

<style scoped>
.article-lead {
  color: var(--om-muted);
  font-size: 1.125rem;
}
</style>
