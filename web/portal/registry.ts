export interface RendererKey {
  readonly type: string
  readonly contractVersion: number
  readonly implementationId: string
}

function identity({ type, contractVersion, implementationId }: RendererKey) {
  return JSON.stringify([type, contractVersion, implementationId])
}

export function createRegistry<T>(
  entries: readonly (RendererKey & { component: T })[],
  fallback: T,
) {
  if (fallback == null) throw new TypeError('Missing fallback renderer')
  const components = new Map<string, T>()
  for (const entry of entries) {
    const key = identity(entry)
    if (components.has(key)) throw new TypeError('Duplicate renderer ' + key)
    components.set(key, entry.component)
  }
  return (key: RendererKey) => components.get(identity(key)) ?? fallback
}
