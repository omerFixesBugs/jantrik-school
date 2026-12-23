/**
 * Whether a help page's link may go to a screen of this app (docs/help/README.md → In the app).
 * One rule for the converter (scripts/help-markdown.mjs, which keeps such a link) and the help
 * sheet (help-content.tsx, which draws it as a link).
 *
 * A path of plain segments (letters, digits, `-`, `.`, `_`, `~`), then an optional query and
 * fragment of the same letters (and `=`, `&` in the query). Never another host: no `//`, no empty,
 * `.` or `..` segment (`/.//evil.com` and `/..//evil.com` become `//evil.com`), no whitespace or
 * control character (the URL parser drops a tab, so `/\t/evil.com` is `//evil.com` too), no
 * backslash, no `%` (an escaped dot or slash), no `[id]` (not an address).
 *
 * Plain JavaScript, so the Node build script can use it as it is.
 *
 * @param {unknown} href
 * @returns {boolean}
 */
export function isScreenHref(href) {
  if (typeof href !== 'string') return false;
  const m = /^\/([^?#]*)(?:\?[A-Za-z0-9\-._~=&]*)?(?:#[A-Za-z0-9\-._~]*)?$/.exec(href);
  if (!m) return false;
  if (m[1] === '') return true; // the root, `/`
  return m[1]
    .split('/')
    .every((seg) => /^[A-Za-z0-9\-._~]+$/.test(seg) && seg !== '.' && seg !== '..');
}
