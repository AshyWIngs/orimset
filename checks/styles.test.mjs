import assert from 'node:assert/strict'
import test from 'node:test'
import { checkSources, checkStyles } from './styles.mjs'

test('standalone CSS rejects unknown properties', async () => {
  await checkStyles('base.css', '.card { color: red; }')
  await assert.rejects(
    checkStyles('base.css', '.card { colr: red; }'),
    /property-no-unknown/,
  )
})

test('scoped selectors work and every Vue style block is checked', async () => {
  const validHtml = `<template><div /></template>
<style scoped>.card :deep(a) { color: red; }</style>`
  const invalidHtml = validHtml + '\n<style>.card { colr: blue; }</style>'
  await checkSources({ 'ExampleCard.vue': validHtml })
  await assert.rejects(
    checkSources({ 'ExampleCard.vue': invalidHtml }),
    /3:\d+.*property-no-unknown/,
  )
})

test('unsupported Vue styles and invalid components fail explicitly', async () => {
  const malformedHtml = '<template><div></template>'
  const lessHtml =
    '<template><div /></template><style lang="less">.a {}</style>'
  await assert.rejects(
    checkSources({ 'BadCard.vue': malformedHtml }),
    /BadCard.vue/,
  )
  await assert.rejects(
    checkSources({ 'BadCard.vue': lessHtml }),
    /configure a parser for less/,
  )
})
