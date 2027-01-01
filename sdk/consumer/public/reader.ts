import type { Publication } from '../../public/dist/index.js'

// The generated client leaves future values unknown. Narrow only the field
// types this reader can display, preserving order and explicit nulls.
export function textFields(publication: Publication) {
  const seen = new Set<string>()
  return publication.fields.flatMap((field) => {
    if (seen.has(field.key) || !Object.hasOwn(field, 'value')) {
      throw new TypeError('Duplicate field or missing value')
    }
    seen.add(field.key)
    if (field.type !== 'text') return []
    const value = field.value
    if (value !== null && typeof value !== 'string') {
      throw new TypeError('Invalid text field')
    }
    return [{ ...field, value }]
  })
}
