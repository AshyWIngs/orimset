<script setup lang="ts">
import { computed, useTemplateRef, watch } from 'vue'
import {
  definePageMeta,
  setResponseStatus,
  useHead,
  useLazyAsyncData,
  useNuxtApp,
  useRequestEvent,
  useResponseHeader,
  useRoute,
} from '#imports'
import { articleAddress, type ArticleResult } from '~/article'
import ArticleText from '~/ArticleText.vue'
import ArticleReader from '~/ArticleReader.vue'
import { messages } from '~/messages'
import { articleRenderer, resolveRenderer } from '~/manifest'

defineOptions({ name: 'ArticlePage' })
definePageMeta({ key: (route) => route.path })
const route = useRoute()
const { locale, slug } = route.params
const address = articleAddress(route.path, locale, slug)
const labels = messages(typeof locale === 'string' ? locale : '')
const renderer = { reader: ArticleReader, fallback: ArticleText }[
  resolveRenderer(articleRenderer)
]
const initialRender = useNuxtApp().isHydrating
const main = useTemplateRef('main')

const { data, status } = await useLazyAsyncData(
  'article:' + route.path,
  async (_, { signal }): Promise<ArticleResult> => {
    if (!address) return { status: 404 }
    try {
      const response = await globalThis.$fetch.raw<ArticleResult>(
        '/api/article',
        {
          query: address,
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          ignoreResponseError: true,
          retry: 0,
          signal,
        },
      )
      if (response._data?.status === response.status) return response._data
    } catch {
      // Keep transport errors out of the page and hydration payload.
    }
    return { status: 503 }
  },
)

if (import.meta.server) {
  useResponseHeader('Cache-Control').value = 'no-store'
  const event = useRequestEvent()
  if (event) setResponseStatus(event, data.value?.status ?? 503)
}

const loading = computed(
  () => status.value === 'pending' || status.value === 'idle',
)
const article = computed(() =>
  data.value?.status === 200 ? data.value.article : undefined,
)
const failure = computed(() =>
  data.value?.status === 404 ? labels.missing : labels.unavailable,
)
useHead(() => ({
  htmlAttrs: {
    lang: !loading.value && article.value ? address?.locale : labels.lang,
  },
  title: loading.value
    ? labels.loading
    : (article.value?.title ?? failure.value),
}))

if (import.meta.client && !initialRender) {
  watch(
    loading,
    (pending) => {
      if (!pending) main.value?.querySelector('h1')?.focus()
    },
    { flush: 'post' },
  )
}
</script>

<template>
  <main
    ref="main"
    class="om-public"
  >
    <output v-if="loading">{{ labels.loading }}</output>
    <component
      :is="renderer"
      v-else-if="article"
      :article="article"
    />
    <div
      v-else
      class="om-stack"
    >
      <h1 tabindex="-1">{{ failure }}</h1>
      <a
        v-if="data?.status !== 404"
        class="om-button"
        data-intent="primary"
        href=""
      >
        {{ labels.retry }}
      </a>
    </div>
  </main>
</template>

<style scoped>
main {
  padding-block: var(--om-space-8);
}

main > * {
  max-inline-size: 65ch;
  margin-inline: auto;
}

main :deep(h1) {
  font-size: clamp(2rem, 5cqi, 3rem);
}

main :deep(article p) {
  white-space: pre-wrap;
}

.om-button {
  justify-self: start;
}

@container (width <= 16rem) {
  main :deep(h1) {
    font-size: clamp(1.125rem, 13cqi, 2rem);
  }

  .om-button {
    padding-inline: var(--om-space-2);
  }
}
</style>
