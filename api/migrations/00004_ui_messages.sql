-- +goose Up
-- Check both catalogs even on initial installation.
LOCK TABLE public.content_baseline, public.studio_baseline,
studio.accounts, studio.assignments, studio.sessions, studio.editorial_audit
IN SHARE ROW EXCLUSIVE MODE;

-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (
        (TABLE public.content_catalog EXCEPT ALL TABLE public.content_baseline)
        UNION ALL
        (TABLE public.content_baseline EXCEPT ALL TABLE public.content_catalog)
    ) OR EXISTS (
        (TABLE public.studio_catalog EXCEPT ALL TABLE public.studio_baseline)
        UNION ALL
        (TABLE public.studio_baseline EXCEPT ALL TABLE public.studio_catalog)
    ) THEN
        RAISE EXCEPTION 'unexpected catalog before Studio messages upgrade';
    END IF;
END
$$;
-- +goose StatementEnd

CREATE TABLE studio.ui_messages (
    message_key text,
    language_code text,
    message_text text NOT NULL,
    CONSTRAINT ui_message_identity PRIMARY KEY (message_key, language_code),
    CONSTRAINT ui_message_key CHECK (message_key ~ '[^[:space:]]'),
    CONSTRAINT ui_language CHECK (language_code IN ('ru', 'en', 'pl', 'kk')),
    CONSTRAINT ui_message_text CHECK (message_text ~ '[^[:space:]]')
);

COMMENT ON TABLE studio.ui_messages IS
'One translation of a Studio interface message in this installation.';
COMMENT ON COLUMN studio.ui_messages.message_key IS
'Stable UI key. Studio checks the permitted keys on each request.';
COMMENT ON COLUMN studio.ui_messages.language_code IS
'Interface language, independent of content. Russian is the fallback.';
COMMENT ON COLUMN studio.ui_messages.message_text IS
'Nonblank plain text. Never interpret it as markup.';

GRANT SELECT ON studio.ui_messages TO studio_api;

WITH initial (message_key, ru, en, pl, kk) AS (
    VALUES
        (
            'admin.login.title', 'Вход в Studio', 'Sign in to Studio',
            'Logowanie do Studio', 'Studio жүйесіне кіру'
        ),
        (
            'admin.login.user', 'Логин', 'Username', 'Nazwa użytkownika',
            'Логин'
        ),
        ('admin.login.password', 'Пароль', 'Password', 'Hasło', 'Құпиясөз'),
        ('admin.login.submit', 'Войти', 'Sign in', 'Zaloguj się', 'Кіру'),
        (
            'admin.login.denied', 'Проверьте логин и пароль.',
            'Check your username and password.',
            'Sprawdź nazwę użytkownika i hasło.',
            'Логин мен құпиясөзді тексеріңіз.'
        ),
        (
            'admin.login.expired', 'Войдите снова.', 'Sign in again.',
            'Zaloguj się ponownie.', 'Қайта кіріңіз.'
        ),
        (
            'ui.language', 'Язык интерфейса', 'Interface language',
            'Język interfejsu', 'Интерфейс тілі'
        ),
        ('ui.theme', 'Тема', 'Theme', 'Motyw', 'Тақырып'),
        ('ui.light', 'Светлая', 'Light', 'Jasny', 'Ашық'),
        ('ui.dark', 'Тёмная', 'Dark', 'Ciemny', 'Қараңғы'),
        (
            'ui.loading', 'Загрузка…', 'Loading…', 'Wczytywanie…',
            'Жүктелуде…'
        ),
        (
            'ui.unavailable', 'Сервис временно недоступен.',
            'The service is temporarily unavailable.',
            'Usługa jest chwilowo niedostępna.',
            'Қызмет уақытша қолжетімсіз.'
        ),
        (
            'ui.retry', 'Повторить', 'Try again', 'Spróbuj ponownie',
            'Қайталау'
        ),
        (
            'ui.invalid', 'Проверьте введённые данные.',
            'Check the entered details.', 'Sprawdź wprowadzone dane.',
            'Енгізілген деректерді тексеріңіз.'
        ),
        ('admin.logout', 'Выйти', 'Sign out', 'Wyloguj się', 'Шығу'),
        (
            'admin.noAccess', 'Нет доступных коллекций.',
            'No collections available.', 'Brak dostępnych kolekcji.',
            'Қолжетімді топтамалар жоқ.'
        ),
        (
            'admin.accessChanged', 'Права доступа изменились.',
            'Your access has changed.', 'Twoje uprawnienia się zmieniły.',
            'Қол жеткізу құқықтары өзгерді.'
        ),
        (
            'admin.logoutFailed', 'Выход не подтверждён.',
            'Sign-out was not confirmed.', 'Nie potwierdzono wylogowania.',
            'Жүйеден шығу расталмады.'
        ),
        (
            'admin.collection.articles', 'Статьи', 'Articles', 'Artykuły',
            'Мақалалар'
        ),
        ('admin.list.records', 'Записи', 'Records', 'Wpisy', 'Жазбалар'),
        ('admin.list.create', 'Создать', 'Create', 'Utwórz', 'Жасау'),
        (
            'admin.list.empty', 'Записей пока нет.', 'No records yet.',
            'Nie ma jeszcze wpisów.', 'Әзірге жазбалар жоқ.'
        ),
        (
            'admin.list.noResults', 'По этим фильтрам записей нет.',
            'No records match the filters.',
            'Brak wpisów dla tych filtrów.',
            'Бұл сүзгілерге сай жазбалар жоқ.'
        ),
        (
            'admin.list.reset', 'Сбросить фильтры', 'Clear filters',
            'Wyczyść filtry', 'Сүзгілерді тазарту'
        ),
        ('admin.list.all', 'Все', 'All', 'Wszystkie', 'Барлығы'),
        (
            'admin.list.state', 'Состояние перевода', 'Translation status',
            'Stan tłumaczenia', 'Аударма күйі'
        ),
        (
            'admin.list.previous', 'Предыдущая страница', 'Previous page',
            'Poprzednia strona', 'Алдыңғы бет'
        ),
        (
            'admin.list.next', 'Следующая страница', 'Next page',
            'Następna strona', 'Келесі бет'
        ),
        (
            'admin.list.total', 'Всего записей', 'Total records',
            'Liczba wpisów', 'Жазбалар саны'
        ),
        ('admin.list.open', 'Открыть', 'Open', 'Otwórz', 'Ашу'),
        (
            'admin.list.back', 'К списку', 'Back to list', 'Wróć do listy',
            'Тізімге оралу'
        ),
        (
            'admin.list.noAddress', 'Без адреса', 'No address', 'Bez adresu',
            'Мекенжайы жоқ'
        ),
        (
            'admin.editor.new', 'Новая запись', 'New record', 'Nowy wpis',
            'Жаңа жазба'
        ),
        (
            'admin.editor.language', 'Язык материала', 'Content language',
            'Język treści', 'Материал тілі'
        ),
        (
            'admin.editor.add', 'Добавить перевод', 'Add translation',
            'Dodaj tłumaczenie', 'Аударма қосу'
        ),
        ('admin.editor.draft', 'Черновик', 'Draft', 'Szkic', 'Нобай'),
        (
            'admin.editor.ready', 'Готов к публикации', 'Ready to publish',
            'Gotowe do publikacji', 'Жариялауға дайын'
        ),
        (
            'admin.editor.published', 'Опубликован', 'Published',
            'Opublikowano', 'Жарияланды'
        ),
        (
            'admin.editor.live', 'Версия на сайте', 'Live version',
            'Wersja na stronie', 'Сайттағы нұсқа'
        ),
        (
            'admin.editor.slug', 'Адрес перевода', 'Translation address',
            'Adres tłumaczenia', 'Аударманың мекенжайы'
        ),
        (
            'admin.editor.private', 'Только для редакции',
            'Editorial team only', 'Tylko dla redakcji',
            'Тек редакцияға арналған'
        ),
        (
            'admin.editor.required', 'Обязательно для готовности',
            'Required to mark as ready', 'Wymagane do zatwierdzenia',
            'Дайын деп белгілеу үшін міндетті'
        ),
        (
            'admin.editor.save', 'Сохранить черновик', 'Save draft',
            'Zapisz szkic', 'Нобайды сақтау'
        ),
        (
            'admin.editor.scope',
            'Сохранятся все изменённые переводы. На сайте ничего не '
            'изменится.',
            'All edited translations will be saved. The website will '
            'stay unchanged.',
            'Zapiszemy wszystkie zmienione tłumaczenia. Treść na '
            'stronie się nie zmieni.',
            'Өзгертілген барлық аударма сақталады. Сайттағы мәтін өзгермейді.'
        ),
        (
            'admin.editor.saved', 'Черновик сохранён.', 'Draft saved.',
            'Zapisano szkic.', 'Нобай сақталды.'
        ),
        (
            'admin.editor.unsaved', 'Есть несохранённые изменения.',
            'You have unsaved changes.', 'Masz niezapisane zmiany.',
            'Сақталмаған өзгерістер бар.'
        ),
        (
            'admin.editor.discard', 'Отменить изменения', 'Discard changes',
            'Odrzuć zmiany', 'Өзгерістерден бас тарту'
        ),
        (
            'admin.editor.stay', 'Продолжить редактирование', 'Keep editing',
            'Kontynuuj edycję', 'Өңдеуді жалғастыру'
        ),
        (
            'admin.editor.prepare', 'Отметить перевод готовым',
            'Mark translation as ready', 'Oznacz tłumaczenie jako gotowe',
            'Аударманы дайын деп белгілеу'
        ),
        (
            'admin.editor.prepareScope',
            'Готовность относится только к выбранному переводу.',
            'Only the selected translation will be marked as ready.',
            'Zatwierdzasz tylko wybrane tłumaczenie.',
            'Тек таңдалған аударма дайын деп белгіленеді.'
        ),
        (
            'admin.editor.saveFirst', 'Сначала сохраните изменения.',
            'Save your changes first.', 'Najpierw zapisz zmiany.',
            'Алдымен өзгерістерді сақтаңыз.'
        ),
        (
            'admin.editor.readOnly', 'Перевод доступен только для чтения.',
            'This translation is read-only.',
            'To tłumaczenie jest tylko do odczytu.',
            'Бұл аударманы тек оқуға болады.'
        ),
        (
            'admin.editor.fieldError', 'Проверьте значение поля.',
            'Check this field.', 'Sprawdź wartość pola.',
            'Өріс мәнін тексеріңіз.'
        ),
        (
            'admin.editor.addressError', 'Проверьте адрес перевода.',
            'Check the translation address.', 'Sprawdź adres tłumaczenia.',
            'Аударманың мекенжайын тексеріңіз.'
        ),
        (
            'admin.editor.missing', 'Запись недоступна.',
            'This record is unavailable.', 'Wpis jest niedostępny.',
            'Жазба қолжетімсіз.'
        ),
        (
            'admin.editor.revisionConflict',
            'Запись уже изменили. Скопируйте свой текст перед '
            'загрузкой новой версии.',
            'This record has changed. Copy your text before reloading.',
            'Wpis został zmieniony. Skopiuj swój tekst przed ponownym '
            'wczytaniem.',
            'Жазба өзгерді. Жаңа нұсқаны жүктемес бұрын мәтініңізді '
            'көшіріп алыңыз.'
        ),
        (
            'admin.editor.modelConflict',
            'Настройки записи изменились. Проверьте новую версию.',
            'The record settings have changed. Review the latest version.',
            'Zmieniono ustawienia wpisu. Sprawdź nową wersję.',
            'Жазба баптаулары өзгерді. Жаңа нұсқаны тексеріңіз.'
        ),
        (
            'admin.editor.slugConflict', 'Адрес занят. Выберите другой.',
            'This address is taken. Choose another.',
            'Ten adres jest zajęty. Wybierz inny.',
            'Бұл мекенжай бос емес. Басқасын таңдаңыз.'
        ),
        (
            'admin.editor.notReady', 'Перевод нужно подготовить заново.',
            'Mark the translation as ready again.',
            'Ponownie zatwierdź tłumaczenie.',
            'Аударманы қайта дайындаңыз.'
        ),
        (
            'admin.editor.reload', 'Загрузить версию с сервера',
            'Load server version', 'Wczytaj wersję z serwera',
            'Сервердегі нұсқаны жүктеу'
        ),
        (
            'admin.editor.unknown',
            'Результат операции неизвестен. Проверьте запись перед повтором.',
            'The result is unknown. Check the record before trying again.',
            'Wynik operacji jest nieznany. Sprawdź wpis przed ponowieniem.',
            'Нәтиже белгісіз. Қайталау алдында жазбаны тексеріңіз.'
        ),
        (
            'admin.publish.action', 'Опубликовать перевод',
            'Publish translation', 'Opublikuj tłumaczenie',
            'Аударманы жариялау'
        ),
        (
            'admin.publish.review',
            'Проверьте язык и адрес. Будет опубликован только этот перевод.',
            'Check the language and address. Only this translation '
            'will be published.',
            'Sprawdź język i adres. Opublikujesz tylko to tłumaczenie.',
            'Тіл мен мекенжайды тексеріңіз. Тек осы аударма жарияланады.'
        ),
        (
            'admin.publish.confirm', 'Подтвердить публикацию',
            'Confirm publication', 'Potwierdź publikację',
            'Жариялауды растау'
        ),
        (
            'admin.publish.cancel', 'Отменить', 'Cancel', 'Anuluj',
            'Бас тарту'
        ),
        (
            'admin.publish.done', 'Перевод опубликован.',
            'Translation published.', 'Opublikowano tłumaczenie.',
            'Аударма жарияланды.'
        )
)

INSERT INTO studio.ui_messages (message_key, language_code, message_text)
SELECT
    i.message_key,
    t.language_code,
    t.message_text
FROM initial AS i
CROSS JOIN LATERAL (
    VALUES ('ru', i.ru), ('en', i.en), ('pl', i.pl), ('kk', i.kk)
) AS t (language_code, message_text);

-- Keep every existing definition intact. Only record this new table and PK.
INSERT INTO public.studio_baseline
SELECT
    relation_name,
    relation_kind,
    relation_options,
    row_security,
    index_valid,
    description,
    index_definition,
    column_definitions,
    constraint_definitions
FROM public.studio_catalog
WHERE relation_name IN ('ui_messages', 'ui_message_identity');
