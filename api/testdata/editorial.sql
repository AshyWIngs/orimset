INSERT INTO content.locales (collection_key, language_code)
VALUES ('articles', 'pl'), ('articles', 'en'), ('news', 'pl'), ('news', 'en');

WITH labels (field_key, ru, pl, en) AS (
    VALUES
        ('title', 'Заголовок', 'Tytuł', 'Title'),
        ('summary', 'Краткое описание', 'Opis', 'Summary'),
        ('body', 'Текст', 'Treść', 'Body'),
        (
            'internal_key',
            'Внутренняя заметка',
            'Notatka wewnętrzna',
            'Internal note'
        ),
        ('illustration', 'Иллюстрация', 'Obraz', 'Illustration')
)

INSERT INTO
    content.field_labels (
        collection_key, model_version, field_key, language_code, field_label
    )
SELECT
    m.collection_key,
    m.model_version,
    m.field_key,
    l.language_code,
    l.field_label
FROM content.model_fields AS m
INNER JOIN labels AS f ON m.field_key = f.field_key
CROSS JOIN LATERAL (
    VALUES ('ru', f.ru), ('pl', f.pl), ('en', f.en)
) AS l (language_code, field_label);
