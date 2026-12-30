# egradx-render contract

Documents for apps: reports, invoices, certificates, exports. A library, not a service: it serves no HTTP route. ione-render (the shared render service in the suite) is built on it. Java is the reference (`sdks/java/egradx-render`); Node and Python follow this file and the vectors.

Vectors: [test-vectors/render-templates.json](../test-vectors/render-templates.json) (Mustache and branding), [test-vectors/render-csv.json](../test-vectors/render-csv.json) (CSV byte for byte), [test-vectors/render-manifest.json](../test-vectors/render-manifest.json) (signed manifests), [test-vectors/render-complex-scripts.json](../test-vectors/render-complex-scripts.json) (bundled fonts, right-to-left runs, shaped glyphs, text read back).

## 1. What it does

| Input | Output | How |
|---|---|---|
| HTML template (Mustache) + data | HTML, PDF | built-in engine in process (Java: OpenHTMLtoPDF), or headless Chromium through Gotenberg when `engine-url` is set |
| DOCX template with `${name}` placeholders + values | DOCX | Java: docx4j |
| Office document (DOCX, XLSX, PPTX, ODT, RTF...) | PDF | Gotenberg (LibreOffice) at `gotenberg-url` |
| Table (columns + rows) | CSV, XLSX | streaming writers |
| PDF | stamped PDF | text, image, watermark |
| Files | manifest (+ Ed25519 signature), ZIP | section 10 |

## 2. Templates

- **Language:** Mustache, so the same template renders in every SDK. Values are HTML-escaped: exactly `&` `<` `>` `"` `'` become `&amp;` `&lt;` `&gt;` `&quot;` `&#39;` (nothing else; some libraries escape more by default and must be configured). `{{{x}}}` and `{{&x}}` are not escaped.
- **Missing values** render as nothing. In sections, `false`, null, an empty list, `""` and `0` are false.
- **Context:** the data first; then `brand` (section 3) and `generatedAt` (now, ISO-8601 UTC, whole seconds, `2026-12-22T10:00:00Z`). Data keys of the same name win.
- **Finding templates:** by name, lower-case words with folders (`invoices/standard`), in the template locations in order (default `classpath:egradx/render/templates/`): `<location><name>.html` for HTML, `<location><name>.docx` for DOCX. A partial `{{> header}}` is `<location>header.html`; a missing partial is empty. Names with `..`, capitals or other characters are refused (`INVALID_REQUEST`).
- **Templates kept elsewhere** (a database, an upload): rendered from their text. Storing and versioning them is the application's (the specs ask for no template store).

## 3. Branding

Per organisation, from the application (a provider given the organisation id), else from configuration:

| Field | Form |
|---|---|
| `name` | text or null |
| `logo` | `data:image/png|jpeg|svg+xml;base64,...` or `classpath:<path>`; nothing else (a URL would be fetched) |
| `primaryColour`, `accentColour` | `#rrggbb` only (they go into CSS, where escaping does not help); stored upper case; defaults `#1F2937`, `#2563EB` |
| `footer` | text or null |

HTML templates read `{{brand.name}}` and so on. DOCX templates get `${brandName}`, `${brandPrimaryColour}`, `${brandAccentColour}`, `${brandFooter}` (null as empty).

## 4. HTML to PDF (built-in)

- HTML5 is parsed as a browser would and laid out with CSS 2.1 and paged media (`@page` size and margins, `counter(page)`, running elements). No JavaScript.
- **Resources:** only `data:` URIs and `classpath:` resources under the template locations are loaded. Nothing over the network, no local files: a template or a value in it can never make the server fetch a URL.
- **SVG** inline (charts) is drawn when the SVG module is present, scripts and external references off.
- **Fonts:** `fonts.<family>` = a `classpath:` TrueType file, for scripts the PDF base fonts lack. Noto Sans Arabic and Noto Sans Devanagari are bundled and used when no other font draws the text (section 12).
- **Limits:** more than `max-pages` (500) pages: `RENDER_TOO_MANY_PAGES`. Each render within `timeout` (60 s) including waiting for one of `max-concurrent` slots (default: processors): `RENDER_TIMEOUT`.

## 5. Gotenberg

Gotenberg 8. One `multipart/form-data` POST, field `files`:

- Office to PDF: `POST <gotenberg-url>/forms/libreoffice/convert` with the document under its file name (`.docx .doc .xlsx .xls .pptx .ppt .odt .ods .odp .rtf .txt`).
- HTML to PDF, when `engine-url` is set: `POST <engine-url>/forms/chromium/convert/html` with `index.html`. Assets must be inline (`data:`).

A 400 from Gotenberg is `INVALID_REQUEST`; no answer, or any other status, is `RENDER_ENGINE_UNAVAILABLE`. The page limit applies to the result.

## 6. DOCX templates

Placeholders `${name}` (`[A-Za-z][A-Za-z0-9_]{0,63}`) in the body, headers and footers; Word's split runs are joined first. Values are text: XML-special characters are escaped and characters XML cannot carry are dropped. A placeholder without a value renders empty, as in an HTML template.

## 7. Errors

Raised to the calling code (Java: `EgradxRenderException`, an `EgradxCodedFailure`):

| Status | Code | When |
|---|---|---|
| 404 | `RENDER_TEMPLATE_NOT_FOUND` (`details.template`) | no such template |
| 500 | `RENDER_TEMPLATE_INVALID` | a template that does not compile or run; a DOCX that cannot be read |
| 422 | `RENDER_TOO_MANY_PAGES` (`details.max`) | over `max-pages` |
| 503 | `RENDER_TIMEOUT` (`details.timeout`) | over `timeout` |
| 503 | `RENDER_ENGINE_UNAVAILABLE` | Gotenberg not configured or unreachable; docx4j or POI not on the classpath |
| 400 | `INVALID_REQUEST` | a bad name, file name, PDF, image, font or row |

## 8. Tables (CSV, XLSX)

A table is a sheet name, column names, and rows of values in column order (fewer values than columns leave the rest empty; more are refused). Values: text, numbers, booleans, dates (`date`), local date-times, instants, null.

**CSV** (RFC 4180): UTF-8; a byte-order mark first when `csv.bom` (default true, so Excel reads UTF-8); CRLF after every line including the last; the header line first.

- Text: as is. Numbers: integers in full; decimals in plain notation without trailing zeros (`1.50` → `1.5`, `1000.0` → `1000`, `-0` → `0`); NaN and infinities empty. Booleans `true`/`false`. Dates `2026-12-01`; local date-times `2026-12-01T08:05:00`; instants in UTC `2026-12-01T08:05:00Z` (fractions dropped). Null: empty.
- **Formula guard** (OWASP CSV injection): text (not numbers) starting with `=` `+` `-` `@`, tab or CR gets a leading `'`.
- **Quoting:** a field holding `,` `"` CR or LF, or starting or ending with a space, is wrapped in `"` with `"` doubled.

**XLSX:** one sheet named after the table (at most 31 characters; `[ ] : * ? / \` become `_`); a bold header row, frozen, with a filter; numbers, booleans and dates as typed cells (dates `yyyy-mm-dd`, date-times `yyyy-mm-dd hh:mm:ss`, instants in UTC); text as text (never a formula, so no guard); at most 1,048,575 rows (`INVALID_REQUEST`; export CSV instead).

## 9. PDF stamping

Text (Helvetica, or a TrueType font given for other scripts; with a TrueType font, Arabic and Devanagari are shaped and right-to-left text is reordered, section 12), an image (PNG, JPEG) in a box, or a diagonal watermark (45°, grey, 15% opaque) on one page (1-based) or all (0). Coordinates are points from the lower-left corner. Stamping rewrites the file: stamp before signing.

## 10. Signed export manifests

```json
{"version":1,"createdAt":"2026-12-22T10:00:00Z","files":[{"name":"alarms.csv","size":31,"sha256":"74b9..."}]}
```

- Exactly this text: no spaces, keys in this order, files sorted by name (ASCII), `createdAt` UTC to the second, `sha256` lower-case hex of the file's bytes, `size` in bytes.
- File names: `[A-Za-z0-9._ -]` segments joined by `/`, no `..`.
- **Signature file** (`manifest.sig`): `{"alg":"Ed25519","keyId":"<id>","signature":"<base64 of the Ed25519 signature over the manifest's UTF-8 bytes>"}`. Key: `manifest.private-key` (PKCS#8 PEM, `openssl genpkey -algorithm ed25519`) and `manifest.key-id`; or an application signer (a KMS). Without a key the manifest is unsigned and no `manifest.sig` is written.
- **ZIP:** the files by name, then `manifest.json`, then `manifest.sig`. A file may not itself be named `manifest.json` or `manifest.sig`.
- **Checking:** recompute every file's SHA-256 and size, compare with the manifest, check the signature with the public key (`openssl pkey -pubout`).

## 11. Storing output

With egradx-file-storage, a rendered document is stored through the file service in the caller's organisation (S3 or local disk; its size, type, scanning and permission checks apply), optionally attached to an application record. Binaries never go into the application's own tables.

## 12. Arabic, Devanagari and right-to-left text

The built-in HTML engine and TrueType stamps draw Arabic and Devanagari shaped, in every SDK, with no setting.

- **Fonts.** Each SDK bundles Noto Sans Arabic 2.005 and Noto Sans Devanagari 2.001, Regular and Bold, unmodified (SIL OFL 1.1, licence file beside them). The SHA-256 of each file is in the vector. CSS names them `Noto Sans Arabic` and `Noto Sans Devanagari`. They are the last fallback: a template's own fonts win, and a page with no Arabic or Devanagari embeds neither. `EgradxRenderFonts.forText(text)` returns the bundled font file for text that needs one (none for Latin), for stamps.
- **Shaping.** Arabic letters take their joining forms and lam-alef its ligature; Devanagari forms conjuncts, half forms, reph and the reordered short-i sign. Discretionary ligatures are off. The vector lists the font's glyph names for each case; `a|b` accepts either glyph and `alsoAccepted` a whole alternative sequence, because engines pick between equivalent glyphs.
- **Direction.** Text is laid out by the Unicode bidirectional algorithm (UAX #9): runs of one direction, numbers and Latin left to right inside Arabic, brackets mirrored in a right-to-left run. The base direction is the HTML `dir` (or CSS `direction`) for pages, and the first strong character for stamps and `visualRuns`. The vector lists the visual runs for each case.
- **Pages.** `dir="rtl"` on `<html>` or a block makes it right to left: text aligned right by default and table columns from the right. Line widths and wrapping may differ slightly between engines.
- **Stamps.** A character the TrueType font cannot draw is refused as before (Noto Sans Arabic has no brackets: stamp them with a font that has them).
- **Copying and searching.** Shaped text reads back from the PDF. Every glyph drawn has a ToUnicode entry with the characters it was made from: a conjunct, half form or reph its letters (क्ष is U+0915 U+094D U+0937), a glyph that stands for several Arabic letters the presentation form of that ligature (lam-alef U+FEFB: readers reorder right-to-left text code point by code point, and NFKC folds the form back to its letters), any other glyph its character. Where the glyphs read in drawing order differ from the text (the short i drawn before its consonant, the reph after its syllable), the left-to-right run (stamps) or text operator (pages) is inside a marked-content span `/Span <</ActualText (...)>> BDC ... EMC` whose ActualText is the text in reading order (inline, or by name in the page's `Properties`). Readers that honour ActualText (PDFBox 3, Acrobat, PDFium in Chrome and Edge, Poppler, MuPDF) get the text exactly; readers that use only ToUnicode (pdf.js in Firefox, pypdf) get every letter in drawing order. Right-to-left runs carry no ActualText, since readers apply their own bidirectional pass to it. The vector's `extraction` cases give both readings. Gotenberg (Chromium) and WeasyPrint write their own ToUnicode and are not covered by the vector.
