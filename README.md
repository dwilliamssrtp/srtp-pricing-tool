# SRTP Pricing Tool

Browser rebuild of `Pricing Tool - v7.xlsx` — the braided reinforced thermoplastic
pipe design and cost engine used at Specialty RTP.

Live site: **https://dwilliamssrtp.github.io/srtp-pricing-tool/**

## Why there are no prices in this repository

Every material, braid and coupling price lives in Supabase behind Row Level
Security, not in this source. That is deliberate and it is what allows this
repository to be public. Two checks back it up:

* An anonymous caller holding the publishable key gets `[]` from
  `price_book_items`, `price_books`, `designs` and `profiles`.
* The access helper functions are in a `private` schema that PostgREST does not
  expose, so `/rest/v1/rpc/is_admin` and friends return 404.

Signing up grants nothing on its own: `profiles.is_active` defaults to `false`
and an administrator has to switch it on.

The source keeps engineering constants only — pipe dimensions, braid widths and
strengths, coupling geometry, the material selection matrices. None of that is
commercially sensitive.

## Layout

```
index.html        shell: sign-in gate + application markup + all CSS
app/config.js     Supabase URL and publishable key (public by design)
app/db.js         Supabase client, auth, price books, designs
app/data.js       engineering lookup tables — NO prices
app/engine.js     the formula chain; pure functions, prices injected
app/ui.js         rendering and wiring
supabase/schema.sql   current database schema
serve.ps1         local static server (ES modules need a real HTTP origin)
```

No build step and no dependencies to install. `supabase-js` is loaded from a
pinned CDN URL as an ES module. Deploy by pushing to `main`.

## Deploying

Run `bump.ps1` before committing whenever anything under `app/` changes, then
push. GitHub Pages serves every file with `Cache-Control: max-age=600`, so for
ten minutes after a deploy a browser can hold a stale copy — and can end up with
a fresh `index.html` beside a stale `app/ui.js`, which fails confusingly.
`bump.ps1` stamps one `?v=` token across the entry point and every import, so a
deploy is a distinct set of URLs and the browser takes all of it or none.

The build id is shown in the header next to your name, so a stale tab is
identifiable at a glance.

## Running locally

```
powershell -NoProfile -File serve.ps1
```

then open http://localhost:8777. Opening `index.html` directly off disk will not
work — ES modules require `http://`.

## The engine

`app/engine.js` mirrors the Inputs sheet formula chain, with the source cell
named in a comment on nearly every line. It is pure: `solve(inputs)` in,
results out, no I/O. Prices arrive on `inputs.prices` as
`{ polymer: {...}, braid: {...} }`. A material with no price in the active book
is reported as a warning and never silently costed at zero.

Keeping the engine in one place and client-side is what makes the workbook
verification meaningful: 45 cached values from the spreadsheet — including the
full stress-rupture chain, three-pass burst, coupling retention and the reel
wrap model — are reproduced exactly, with prices served from the database.

Known workbook defects that this rebuild routes around are listed in the code
comments; the significant ones are the dead external link behind `MDS (2)`, the
`#N/A` in `CDS!E26`, and a longs lookup range that makes one braid unselectable.

## Price books

Versioned and dated, exactly one `active` at a time. Two are seeded from the
workbook: *Inputs sheet (v7)*, which is what v7 shipped with and what the
verification reproduces, and *Confirmed Jan 2026*, newer figures from the
Materials sheet that were never promoted. Switching the active book is a
commercial decision, so it is admin-only.

Quotes are not built yet. When they are, a quote must store a frozen snapshot of
its inputs *and* the resolved prices, pinned to a `price_book_id`; re-pricing
creates a revision rather than mutating the original.

## Laser page

`app/laser.js` composes the text a Keyence MD-X marking job prints, from the
design on screen, and writes it into a `.MA3S` job file. `app/ma3s.js` is the
file-format layer — it reads and writes the format with no dependencies and no
network.

The engine already builds the printed label (`printLine1..3`, `productCode`, in
`engine.js` section 14). The Laser page assembles those the way the production
recipes on the machine are assembled and swaps the
`XXXXXXXXX01 (Date Code & Footage)` placeholder for the codes the marker
expands by itself, per mark:

    %4Y%02M%02D%02h01   date stamp, from the marker's clock
    %05C0C              5-digit counter, from the marker's own sequence

That is why nothing has to be sent to the machine per pipe. The per-pipe data
is already generated inside it. What changes per order is the spec text, which
is a recipe.

**No template ships in this repository, and none should.** The repository is
public and the recipes carry customer designations and duty specs. The page
loads a template from the operator's own disk, reads it in the browser, and
offers the result as a download. Nothing is uploaded.

The page writes the job title and the text of one object. Everything else —
laser power, speed, frequency, font, character size, position, the logo, every
marking condition — is copied from the template untouched. It does not re-fit
the layout, so longer text can overflow the mark area, and that is only visible
in Marking Builder Plus.

The format was reverse-engineered from nine production jobs; the long-form
notes and the verification steps live in `KeyenceConnect\RECIPE_FILES_DECODED.txt`
and `KeyenceConnect\VERIFY_A_GENERATED_RECIPE.txt` on the Desktop\Claude share.
A PowerShell twin of `ma3s.js` is at `KeyenceConnect\scripts\Ma3sLib.ps1`; the two
were checked to emit identical bytes.
