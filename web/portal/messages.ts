const catalog = {
  en: {
    loading: 'Loading the article…',
    missing: 'This article is unavailable in English.',
    unavailable: 'This article is temporarily unavailable.',
    retry: 'Try again',
  },
  pl: {
    loading: 'Wczytywanie artykułu…',
    missing: 'Ten artykuł nie jest dostępny po polsku.',
    unavailable: 'Ten artykuł jest chwilowo niedostępny.',
    retry: 'Spróbuj ponownie',
  },
  ru: {
    loading: 'Загружаем статью…',
    missing: 'Статья недоступна на русском языке.',
    unavailable: 'Статья временно недоступна.',
    retry: 'Попробовать снова',
  },
  kk: {
    loading: 'Мақала жүктелуде…',
    missing: 'Бұл мақала қазақ тілінде қолжетімсіз.',
    unavailable: 'Бұл мақала уақытша қолжетімсіз.',
    retry: 'Қайталап көру',
  },
}

export function messages(locale: string) {
  if (Object.hasOwn(catalog, locale)) {
    return { lang: locale, ...catalog[locale as keyof typeof catalog] }
  }
  return {
    lang: 'en',
    ...catalog.en,
    missing: 'This article is unavailable in the requested language.',
  }
}
