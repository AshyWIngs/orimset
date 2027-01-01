INSERT INTO content.collections VALUES ('articles', true), ('news', true);
INSERT INTO content.models VALUES
    ('articles', 1, true), ('articles', 2, false), ('news', 1, true);

INSERT INTO content.fields VALUES
    ('articles', 'title', true),
    ('articles', 'summary', true),
    ('articles', 'body', true),
    ('articles', 'internal_key', false),
    ('articles', 'illustration', true),
    ('news', 'title', true);

INSERT INTO content.model_fields VALUES
    ('articles', 1, 'title', 1, 'text', true),
    ('articles', 1, 'summary', 2, 'text', false),
    ('articles', 1, 'body', 3, 'text', true),
    ('articles', 1, 'internal_key', 4, 'text', false),
    ('articles', 2, 'body', 1, 'text', true),
    ('articles', 2, 'illustration', 2, 'mediaRef', false),
    ('articles', 2, 'title', 3, 'text', true),
    ('news', 1, 'title', 1, 'text', true);

INSERT INTO content.records VALUES
    ('r_101', 'articles'), ('r_102', 'articles'), ('r_103', 'news');

INSERT INTO content.translations VALUES
    ('tr_201', 'articles', 'r_101', 'pl', '{"title":"DRAFT_PL"}'),
    ('tr_202', 'articles', 'r_101', 'en', '{"title":"DRAFT_EN"}'),
    ('tr_203', 'articles', 'r_102', 'pl', null),
    ('tr_204', 'news', 'r_103', 'pl', null);

INSERT INTO content.releases VALUES
    ('articles', 'tr_201', 7, 'pl', 1, 'wiosna', true),
    ('articles', 'tr_201', 8, 'pl', 2, 'wiosna', false),
    ('articles', 'tr_203', 1, 'pl', 2, 'lato', true),
    ('news', 'tr_204', 1, 'pl', 1, 'wiosna', true);

INSERT INTO content.release_fields VALUES
    ('articles', 'tr_201', 7, 1, 'title', 'text', true, 'Tytuł', '"Wiosna"'),
    ('articles', 'tr_201', 7, 1, 'summary', 'text', false, 'Opis', 'null'),
    (
        'articles', 'tr_201', 7, 1, 'body', 'text', true, 'Treść',
        '"W parku kwitną jabłonie."'
    ),
    (
        'articles',
        'tr_201',
        7,
        1,
        'internal_key',
        'text',
        false,
        'PRIVATE_LABEL',
        '"PRIVATE_VALUE"'
    ),
    ('articles', 'tr_201', 8, 2, 'title', 'text', true, 'Tytuł', '"Maj"'),
    (
        'articles',
        'tr_201',
        8,
        2,
        'body',
        'text',
        true,
        'Treść',
        '"Zielony sad."'
    ),
    (
        'articles',
        'tr_203',
        1,
        2,
        'body',
        'text',
        true,
        'Treść',
        '"Długi dzień."'
    ),
    (
        'articles', 'tr_203', 1, 2, 'illustration', 'mediaRef', false, 'Obraz',
        '{"id":2}'
    ),
    ('articles', 'tr_203', 1, 2, 'title', 'text', true, 'Tytuł', '"Lato"'),
    ('news', 'tr_204', 1, 1, 'title', 'text', true, 'Tytuł', '"Nowy park"');
