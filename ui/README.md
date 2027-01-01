# Interface styles

Load `foundation.css` and either `portal/editorial.css` for published content or
`studio/editor.css` for editing. No JavaScript or asset imports are required.

- Place `om-surface` on the themed root. The default follows the system.
  Set `data-theme="light"` or `data-theme="dark"` on that root to override it.
  Keep the editor and its preview in separate scopes. Bind approved palette
  values to semantic properties on the root. Never insert a user stylesheet.
- Use `om-row`, `om-stack`, `om-button` and `om-field` for layout and native
  controls. A primary action has `data-intent="primary"`. Keep a visible label,
  use native disabled states and associate error text with the invalid input.
- In `om-public`, use `om-masthead` for branding and navigation.
  `om-signature` expects a mark and a span containing the wordmark image
  and an optional decorative image with `data-part="ornament"`. Supply the
  accessible site name once. Wrap mark images in a span and use
  `data-part="small"` and `"large"` for optional size variants.
  The mark and wordmark use 36 and 100–128 CSS pixels at the default
  font size. At a container width of 32rem they use 64 and 148 pixels.
  A feature pairs copy and an image. An event
  pairs a time element containing a strong day number with a title and venue.
- In `om-workspace`, `om-translations` groups language statuses. Each
  `om-status` needs a language and localized state text. Mark the active one
  with `aria-current="true"`. Use `data-state="published"` or `"changed"` for
  emphasis. Put the `om-edit-bar` last inside the scrolling editor. Its
  paragraph explains the scope of the change next to the primary action.
  The bar stays in normal flow during keyboard input and on short screens.

Styles do not confer permissions, save data or select a language. Applications
own state, focus after navigation, localization and validation. Test at 320,
390 and 1440 CSS pixels in both schemes, with keyboard focus, long labels
and 200% text. Check the last input and the action bar together.
