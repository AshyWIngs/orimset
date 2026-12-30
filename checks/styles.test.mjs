import assert from 'node:assert/strict'
import test from 'node:test'
import { checkStyles } from './styles.mjs'

test('standalone CSS rejects unknown properties', async () => {
  await checkStyles('base.css', '.card { color: red; }')
  await assert.rejects(
    checkStyles('base.css', '.card { colr: red; }'),
    /property-no-unknown/,
  )
})

test('scoped selectors work and every Vue style block is checked', async () => {
  const first = '<style scoped>.card :deep(a) { color: red; }</style>'
  const second = '<style>.card { colr: blue; }</style>'
  const view = '<template><div /></template>\n' + first
  await checkStyles('ExampleCard.vue', view)
  await assert.rejects(
    checkStyles('ExampleCard.vue', view + '\n' + second),
    /3:\d+.*property-no-unknown/,
  )
})

test('unsupported Vue styles and invalid components fail explicitly', async () => {
  await assert.rejects(
    checkStyles('BadCard.vue', '<template><div></template>'),
    /BadCard.vue/,
  )
  await assert.rejects(
    checkStyles(
      'BadCard.vue',
      '<template><div /></template><style lang="less">.a {}</style>',
    ),
    /configure a parser for less/,
  )
})
