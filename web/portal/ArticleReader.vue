<script setup lang="ts">
import ArticleText from './ArticleText.vue'
import type { Article } from './article'

defineProps<{ article: Article }>()
</script>

<template>
  <ArticleText :article="article">
    <p
      v-if="article.summary"
      class="article-lead"
    >
      {{ article.summary }}
    </p>
  </ArticleText>
</template>

<style scoped>
.article-lead {
  color: var(--om-muted);
  font-size: 1.125rem;
}
</style>
