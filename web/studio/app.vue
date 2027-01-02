<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue'
import { useHead } from '#imports'
import { navigation } from './navigation'
import { createStudio, languages } from './session'
import StudioChoice from './StudioChoice.vue'
import RecordList from './RecordList.vue'
import RecordEditor from './RecordEditor.vue'

defineOptions({ name: 'StudioApp' })
const {
  route,
  position,
  restoredLocale,
  forgetLocale,
  rememberLocale,
  page,
  dirty,
  writing,
  discardDialog,
  ask,
  discard,
  go,
  reset,
  saved,
} = navigation()
const collection = computed(() => route.value.collection)
const {
  locale,
  user,
  busy,
  notice,
  retry,
  collections,
  guest,
  t,
  language,
  collectionName,
  signIn,
  signOut,
  changeLanguage,
} = createStudio(reset, collection)
const theme = ref('light')
const username = ref('')
const password = ref('')
const allowed = computed(
  () => collection.value && collections.value.includes(collection.value),
)
const locked = computed(() => busy.value || writing.value)
const selected = computed({ get: () => locale.value, set: changeLanguage })
useHead(() => ({
  title: 'Orimset Studio',
  htmlAttrs: { lang: locale.value },
  bodyAttrs: { 'data-theme': theme.value },
}))
watchEffect(() => {
  if (user.value) {
    username.value = ''
    password.value = ''
  }
})
function back(id?: string) {
  if (id && position.value.scroll === undefined) {
    position.value = { ...position.value, focus: id, scroll: 0 }
  }
  go({ collection: collection.value })
}

function submit() {
  forgetLocale()
  void signIn({ login: username.value, password: password.value })
  password.value = ''
}
</script>

<template>
  <main class="om-workspace om-stack">
    <header
      v-if="guest"
      class="om-row studio-header"
    >
      <button
        v-if="user"
        type="button"
        class="om-button studio-brand"
        :disabled="locked"
        @click="go({})"
      >
        Orimset Studio
      </button>
      <strong
        v-else
        class="studio-brand"
        >Orimset Studio</strong
      >
      <button
        v-if="user"
        class="om-button"
        data-action="logout"
        :disabled="locked"
        @click="ask(signOut)"
      >
        {{ t('admin.logout') }}
      </button>
      <StudioChoice
        v-model="selected"
        name="language"
        :disabled="locked"
        :label="t('ui.language')"
        :value="language(locale)"
      >
        <option
          v-for="code in languages"
          :key="code"
          :value="code"
        >
          {{ language(code) }}
        </option>
      </StudioChoice>
      <StudioChoice
        v-model="theme"
        name="theme"
        :label="t('ui.theme')"
        :value="t('ui.' + theme)"
      >
        <option value="light">{{ t('ui.light') }}</option>
        <option value="dark">{{ t('ui.dark') }}</option>
      </StudioChoice>
    </header>
    <div
      v-if="notice"
      class="om-row om-error"
      role="alert"
    >
      <span id="studio-message">{{ t(notice) }}</span>
      <button
        v-if="retry"
        data-action="retry"
        :disabled="locked"
        class="om-button"
        @click="retry()"
      >
        {{ t('ui.retry') }}
      </button>
    </div>
    <output v-if="busy">
      {{ t('ui.loading') }}
    </output>
    <template v-if="user">
      <template v-if="collection && allowed">
        <RecordEditor
          v-if="route.editor"
          :key="page"
          :collection="collection"
          :id="route.id"
          :initial-locale="position.locale"
          :restored-locale="restoredLocale"
          :actor="user"
          @material-locale="rememberLocale"
          @dirty="dirty = $event"
          @writing="writing = $event"
          @saved="saved"
          @back="back"
        />
        <RecordList
          v-else
          :key="page"
          v-model:position="position"
          :collection="collection"
          :actor="user"
          @open="go({ collection, editor: true, id: $event })"
        />
      </template>
      <section
        v-else
        class="om-stack"
      >
        <h1 tabindex="-1">{{ user.login }}</h1>
        <p v-if="!collections.length">{{ t('admin.noAccess') }}</p>
        <p v-else-if="collection">{{ t('admin.accessChanged') }}</p>
        <button
          v-for="key in collections"
          :key="key"
          :data-collection="key"
          class="om-button"
          :disabled="busy"
          @click="go({ collection: key })"
        >
          {{ collectionName(key) }} · {{ t('admin.list.records') }}
        </button>
      </section>
    </template>
    <form
      v-else-if="guest && !retry && !busy"
      class="om-stack studio-panel studio-login"
      @submit.prevent="submit"
    >
      <h1 tabindex="-1">{{ t('admin.login.title') }}</h1>
      <label
        >{{ t('admin.login.user') }}
        <input
          v-model="username"
          required
          class="om-field"
          autocomplete="username"
          name="login"
          :disabled="busy"
          :aria-invalid="notice === 'admin.login.denied'"
          :aria-describedby="notice ? 'studio-message' : undefined"
        />
      </label>
      <label
        >{{ t('admin.login.password') }}
        <input
          v-model="password"
          required
          class="om-field"
          autocomplete="current-password"
          type="password"
          name="password"
          :disabled="busy"
          :aria-invalid="notice === 'admin.login.denied'"
          :aria-describedby="notice ? 'studio-message' : undefined"
        />
      </label>
      <button
        class="om-button"
        type="submit"
        data-action="login"
        data-intent="primary"
        :disabled="busy"
      >
        {{ t('admin.login.submit') }}
      </button>
    </form>
    <dialog
      ref="discardDialog"
      aria-labelledby="unsaved"
    >
      <div class="om-stack">
        <h2 id="unsaved">{{ t('admin.editor.unsaved') }}</h2>
        <div class="om-row">
          <button
            class="om-button"
            data-action="stay"
            data-intent="primary"
            @click="discardDialog?.close()"
          >
            {{ t('admin.editor.stay') }}
          </button>
          <button
            class="om-button"
            data-action="discard"
            @click="discard"
          >
            {{ t('admin.editor.discard') }}
          </button>
        </div>
      </div>
    </dialog>
  </main>
</template>
