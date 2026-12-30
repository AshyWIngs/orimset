import assert from 'node:assert/strict'
import test from 'node:test'
import { ESLint } from 'eslint'

const lint = new ESLint()

test('public clients cannot reference private modules', async () => {
  const source = [
    "import '@/admin/secret'",
    "export { read } from '../studio/read'",
    "export const api = import('~/admin/api')",
    "export const data = require('~/studio/private')",
  ].join('\n')
  const [result] = await lint.lintText(source, {
    filePath: 'sdk/public/client.ts',
  })
  assert.deepEqual(
    result.messages.map((issue) => issue.ruleId),
    [
      'no-restricted-imports',
      'no-restricted-imports',
      'no-restricted-syntax',
      'no-restricted-syntax',
    ],
  )
})

test('portal components can import shared code and Studio can use its client', async () => {
  const component = (file) =>
    `<script setup lang="ts">import '${file}'</script>`
  const check = async (area, file) => {
    const [result] = await lint.lintText(component(file), {
      filePath: `web/${area}/ExampleCard.vue`,
    })
    return result.messages.map((issue) => issue.ruleId)
  }
  assert.deepEqual(await check('portal', '@/studio/client'), [
    'no-restricted-imports',
  ])
  assert.deepEqual(await check('portal', '@/shared/client'), [])
  assert.deepEqual(await check('studio', '@/studio/client'), [])
})
