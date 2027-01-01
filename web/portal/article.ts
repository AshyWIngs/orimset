export interface Article {
  title: string
  summary?: string
  body: string
  publicationVersion: number
}

export type ArticleResult =
  { status: 200; article: Article } | { status: 404 | 503 }

export function articleAddress(raw: string, locale: unknown, slug: unknown) {
  // Vue Router and H3 can keep malformed escapes verbatim. Validate the wire
  // encoding separately, since a decoded slug can legitimately contain "%FF".
  try {
    decodeURIComponent(raw)
  } catch {
    return
  }
  if (typeof locale !== 'string' || !/^[a-z]{2,3}$/.test(locale)) return
  if (typeof slug !== 'string' || !slug || slug === '.' || slug === '..') return
  if (slug.includes('/') || slug.includes('\0')) return
  return { locale, slug }
}
