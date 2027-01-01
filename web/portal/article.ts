export interface Article {
  title: string
  summary?: string
  body: string
  publicationVersion: number
}

export type ArticleResult =
  { status: 200; article: Article } | { status: 404 | 503 }

export function articleAddress(locale: unknown, slug: unknown) {
  if (typeof locale !== 'string' || !/^[a-z]{2,3}$/.test(locale)) return
  if (typeof slug !== 'string' || !slug || slug === '.' || slug === '..') return
  if (slug.includes('/') || slug.includes('\0')) return
  return { locale, slug }
}
