import assert from 'node:assert/strict'
import { test } from 'node:test'
import type {
  CreateRecordErrors,
  UpdateRecordErrors,
  ReadyTranslationErrors,
  PublishTranslationErrors,
} from '../dist/index.js'
import {
  modelPath,
  publishPath,
  readyPath,
  recordPath,
  recordsPath,
  requiredWriteHeaders,
  operationFor,
} from './transport.test.ts'

await test('Editorial operations declare access, statuses and conflicts', () => {
  const read = [200, 400, 401, 403, 404, 503]
  const write = [200, 400, 401, 403, 404, 409, 422, 503]
  const model = ['model_conflict'] satisfies CreateRecordErrors[409]['code'][]
  const edit = [
    ...model,
    'revision_conflict',
  ] satisfies UpdateRecordErrors[409]['code'][]
  const ready = [
    ...edit,
    'slug_conflict',
  ] satisfies ReadyTranslationErrors[409]['code'][]
  const publish = [
    ...ready,
    'not_ready',
  ] satisfies PublishTranslationErrors[409]['code'][]
  const operations: [string, string, number[], string[]?][] = [
    [modelPath, 'get', read],
    [recordsPath, 'get', read.filter((status) => status !== 404)],
    [recordPath, 'get', read],
    [recordsPath, 'post', [201, ...write.slice(1)], model],
    [recordPath, 'patch', write, edit],
    [readyPath, 'post', write, ready],
    [publishPath, 'post', write.filter((status) => status !== 422), publish],
  ]
  for (const [route, method, statuses, conflicts] of operations) {
    const operation = operationFor(route, method)
    assert.deepEqual(operation.security, [{ session: [] }])
    assert.deepEqual(Object.keys(operation.responses).map(Number), statuses)
    if (!conflicts) continue
    const content = operation.responses['409'].content['application/json']
    assert.deepEqual(
      content.schema.properties.code.enum.toSorted(),
      conflicts.toSorted(),
    )
    const headers = operation.parameters.filter(
      (p: { in: string }) => p.in === 'header',
    )
    for (const name of requiredWriteHeaders) {
      assert.ok(
        headers.some(
          (p: { name: string; required: boolean }) =>
            p.required && p.name.toLowerCase() === name.toLowerCase(),
        ),
      )
    }
  }
})
