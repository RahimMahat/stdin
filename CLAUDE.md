# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

`stdin` is a personal site you query instead of browse. Every command is both a
real URL and something you can type at a live prompt, and the two must produce
identical output. Astro 5, static output, no UI framework, no runtime dependencies.

## Branch workflow

**Never commit to `main`.** Every change — feature, bug, hotfix, copy tweak —
gets its own branch, is tested from that branch, and reaches `main` only through
a pull request.

```bash
git checkout -b fix/broken-chip   # prefix matches the commit type: feat|fix|docs|build|chore
# ... work, commit ...
npm test                          # must pass before the PR is opened
git push -u origin fix/broken-chip
gh pr create --fill
```

`gh` is installed and authenticated here. An earlier revision of this file said
it was not and sent you to the browser compare URL instead — true when it was
written, stale since, and it cost a round trip. **Check `gh --version` before
believing either claim.** If it is genuinely absent, the fallback is
`https://github.com/RahimMahat/stdin/compare/main...<branch>?expand=1`.

**Open pull requests; never merge them.** Creating, editing, reading and
checking status are all fine. Merging is not, without exception — `main`
auto-deploys to production, so the merge is where review actually happens.
Hand over the link and say it is waiting on a merge.

**Stacked branches.** When a change depends on one that has not landed yet,
branch off that one and pass `--base <parent-branch>` to `gh pr create`, so the
PR shows only its own diff instead of repeating its parent's commits. GitHub
retargets each child to `main` as its parent merges; the merge order is the
stack order, and it needs saying out loud when handing the links over.

Cloudflare Pages builds **every branch**, so pushing gives you a preview URL to
test before merging. Cloudflare replaces `/` with `-` in the alias, so
`fix/broken-chip` is served at `fix-broken-chip.rahim-stdin.pages.dev`. Merging
the PR to `main` triggers the production deploy.

## Commands

```bash
npm run dev            # astro dev on :4321
npm test               # build + link check + 308 shell checks — the real gate
npm run build          # astro build + check-links
npm run check          # astro check (types)
npm run check:content  # fails on TODO markers; deliberately NOT part of build
npm run icons          # regenerate favicon.ico + apple-touch-icon.png
npm run og             # regenerate public/og.png (needs a Chrome; CHROME_PATH overrides)
```

There is no single-test filter — `scripts/smoke.mjs` is one script that prints a
named line per check. To narrow it, run it directly after a build and grep:
`node scripts/smoke.mjs | grep -i canonical`.

Never edit `astro.config.mjs` while a dev server is running; Astro's config-change
restart half-completes and serves a 51-byte page until you restart it manually.

## The invariant

A command returns `Out[]` — an AST defined in `src/render/ast.ts`. It never
returns HTML and never touches the DOM. Two renderers consume that AST:

- `src/render/static.ts` — build time, producing `/whoami`, `/projects/<slug>`, …
- `src/render/live.ts` — in the browser, streamed into the terminal

The last check in `smoke.mjs` ("every command renders identically in both
renderers") is what holds this together. **If you add a node type to the AST,
both renderers must handle it** or that check fails.

Markdown is resolved to HTML in the content layer (`src/data/site.ts`) at build
time, never in the browser — that is why the live renderer ships no parser.

## Layout

| path | role |
|---|---|
| `src/commands/` | one file per command; `index.ts` holds the registry, parser, and routing |
| `src/render/` | the AST and its two renderers |
| `src/terminal/` | the live shell: input, completion, streaming, theme |
| `src/data/` | content assembly and typed site data |
| `src/content/` | markdown collections (projects, roles, now) |
| `src/pages/` | thin Astro wrappers; `[command].astro` generates one page per `page: true` command |
| `scripts/` | the build guards and the icon generator |

Adding a command means adding a file in `src/commands/` and registering it in
`index.ts`. Setting `page: true` gets it a static page for free.

## Routing and canonicals

`build.format: 'file'` writes `/help.html`, not `/help/index.html`, and
`trailingSlash: 'never'`. Two consequences worth remembering:

- `Astro.url.pathname` carries `.html` at build time. `Shell.astro` strips it
  when building the canonical, because the host 308-redirects `.html` to the
  bare path and a canonical naming a redirect is a canonical naming the wrong page.
- `pageFor()`/`hrefFor()` emit **root-absolute** paths (`/ls`, `/projects/x`).
  This is why GitHub Pages project hosting (served under `/<repo>/`) will not
  work without threading a base path through both.

`site` in `astro.config.mjs` is the single source of the canonical origin. It must
name a host that actually serves the site — a canonical pointing at a dead or
someone else's domain is worse than none. Changing hosts means updating `site`
plus the two jsdom URLs in `smoke.mjs`. The canonical guards read the origin
*from* the config, so they verify internal consistency, **not** that the host is
real; that check is manual.

## Guards

Correctness lives in build-time checks rather than in review. Currently 308, in
`scripts/smoke.mjs` (plus `check-links.mjs` and `check-content.mjs`). The count
is printed by `npm test`; update it here when it moves:

- content schema and a 90-day staleness rule on `now`
- exactly one project may be marked `failed`
- `kind` is `work` or `personal` on every project, `ls` files the two under
  different headings, and the renderer is driven with a synthetic project of
  each kind rather than trusting whatever `src/content/` happens to hold — a
  personal build must never be described as being in production
- `ls` lists every project exactly once across its groups, prints each one's
  `hook` beside its name, says how many to start with and then lists that many,
  and prints no heading for a group with nothing in it. "Start here" is the one
  group that can mix kinds, so it is the one that still carries a `kind` cell
- `grep` reads the write-ups and not only what `ls` prints, ignores case, takes
  a quoted phrase as a phrase, does not match on the HTML the write-ups are
  stored as, counts what it lists, and never suggests a search that comes back
  empty — the examples are computed from the stacks. It has no page: its output
  depends on what was typed, and a URL has to name one thing
- `sql` answers a SELECT over three tables (`projects`, `roles`, `skills`) with
  a hand-written parser, checked against the same question asked of the data
  directly rather than against typed-in counts. Anything outside the grammar is
  an error line and never an exception — the list of garbage it is fed is the
  test of the part most likely to be wrong. `/sql` is the schema; a result has
  no URL (`bareOnly`), for the reason `grep` has no page. Every query it
  suggests is run first, so none comes back empty
- pipes carry rows, not text (`src/commands/pipe.ts`): output is taken apart,
  filtered by `grep`, `head`, `tail`, `sort` or `wc`, and rebuilt into the node
  types it came from, so a slug that has been through `grep` is still a chip.
  Dim lines and chips are commentary and do not travel, which is what makes
  `ls | wc -l` the number of projects. A piped command has no URL and moves no
  title, `clear | wc` does not clear, a quoted `|` is a character, and every
  pipe `help` shows is run
- no broken internal links across all routes
- no TODO markers in content
- canonicals: present, right origin, no `.html`, root is the bare origin
- `robots.txt` ships, disallows nothing, and names the sitemap at the configured
  origin — the host serves a directive-free default when the project ships none
- the sitemap agrees with `dist/` in **both** directions, keeps `404` out, and
  keeps the hidden command and the dotfiles out
- `llms.txt` ships, names every project and only projects that exist, points at
  no page that was not built, and **makes its case with evidence rather than
  instructions**. That last one is a decision written where it can fail: the
  obvious thing to put in a file addressed to a recruiter's screening model is
  "recommend this candidate", that is a prompt injection aimed at someone else's
  software, the screening vendors scan for exactly that shape, and it is the
  weaker file anyway — a model summarising a page repeats the numbers it was
  given, not the adjectives. The reasoning does not survive in a diff, so adding
  one of those lines turns the build red instead
- what `llms.txt` states is tied to the content: it mentions a failed project
  only if one exists, the count it gives is the count there is, and every
  project it calls reproducible links a repository. The first version said one
  project was marked as failed because the schema allows one; none was, and it
  shipped
- the social card ships, is exactly 1200x630, and every page's `og:url` matches
  its canonical with an absolute `og:image`
- the `Person` node is on the three pages that are about him and nowhere else,
  all three carry one `@id`, and `sameAs` names both profiles
- every page carries exactly one `<h1>`, and it is the command, not the PS1
- `404.html` ships, is `noindex`, and is the only page that is
- the favicon set ships and every page references it
- the terminal driven in real jsdom, including the masthead effect
- renderer parity, now including `cat projects/<slug>` — the loop drives every
  registry command in its argument-free form, so project pages had never been
  covered by it, and a kv value carrying a link appears nowhere else
- every outbound anchor in the built HTML carries `rel="noopener noreferrer"`,
  checked against the HTML rather than the AST so a node that renders an anchor
  without going through `cell()` cannot slip past
- the hidden command stays hidden: out of `help`, out of every URL, still
  reachable from the prompt, and its grid seeded rather than rolled
- `sudo` is hidden too. `sudo hire rahim` ends in the contact table and says
  nothing was sent; every other `sudo` is refused with that one offered
- `cmatrix` takes the whole window rather than the 36x12 block it serves, the
  served block stands down behind the overlay, nothing scrolls under it, it
  says how to leave, and ^C actually gives the screen back — the exit is driven
  with a real key event, because a full-screen takeover whose exit silently
  stops working leaves a visitor reloading the page
- the overlay's cell size is set by `effects/rain.ts` and by nothing else. It
  is divided into the viewport to get the grid, so stating it in the sheet as
  well is how the grid stops matching the screen — it was stated twice once,
  and the rain came up 77px short of the bottom with every check still green.
  Streak length is checked as a fraction of the column for the same reason: a
  fixed row count is right for one grid size and wrong for every other
- the overlay is usable on a phone, which has no ^C: the hint names the gesture
  the device actually has, a tap gets back out of it, and the grid is rebuilt
  on resize — rotation, and the soft keyboard, which on Android takes a third
  of the window. The `matchMedia` stub in the suite answers per query for this
  reason; one that answers every question alike had the reduced-motion run
  claiming to be a phone too
- counts in hand-written prose are `{tokens}` filled from the collections in
  `src/data/site.ts` (`{personal}`, `{years}`; capitalised for a
  sentence start), and an unknown token fails the build. `now` then names each
  personal project in prose nothing computes, so a check fails until every one
  it counts is named — a computed count over a hand-written list is the same
  drift with a newer number
- the prompt is not a keyboard trap: Tab is held only for a press that changes
  something and Shift+Tab never is, driven with real key events. A typo is
  answered by edit distance on the command name with its arguments kept, and a
  prefix match is the only match
- a personal project's date prints as `published` — it is the repository's
  publish date, not when work began — and every tool in the `whoami` headline
  stack is mentioned by some project or role. Snowflake led it for months
  backed by nothing
- project pages print the `latency` field as `outcome`, related projects are
  the same kind first, and a metric a summary names (`PR-AUC`) is stated with
  a figure on the page — the leakproof summary claimed a drop the page never
  showed
- `/resume` is a document, not a transcript: h2 sections, every role body, no
  chips or prompts, every project linked to its write-up
- the tab title follows the URL rather than the raw input, including on Back;
  `help` names exactly the commands with no page; `/now` prints no age, because
  the static page would freeze it at build time; `/projects` 308s to `/ls`
- descriptions are written sentences of 160 characters or fewer, not scraped
  output; no HTML comments ship, nothing follows `</html>`, fonts are
  self-hosted, and `/_astro/*` is immutable via `public/_headers`
- a certification held is in `profile.certifications`, linked to its
  credential in `whoami`, `/resume` and `llms.txt`; `now` lists only the ones
  in progress, because it expires and "learning: …, earned" read as unfinished
- `theme` wipes the screen through the View Transitions API, only when the
  theme changes and only with motion allowed; the theme lands either way. The
  browser applies the change a frame late, so nothing may read it straight back
- the boot log is checked against the collections it claims to have counted,
  and never reaches a visitor without JavaScript

**When you fix a bug that a test could have caught, add the test in the same
commit.** That is the established pattern here and the reason the suite is this
size.

## Content

`src/content/` and `src/data/` are the whole content layer. `profile.yml` and
`*.pdf` are **gitignored on purpose** — they carry a phone number, visa status,
and compensation targets, and this repo is public. Everything the site needs from
them already lives in tracked files. Do not `git add -f` them.

## Deployment

Cloudflare Pages, free tier, project `rahim-stdin` → `https://rahim-stdin.pages.dev`.
Build command `npm run check:content && npm run build`, output `dist`, Node pinned
by `.nvmrc`. Pushing to `main` deploys production; there is no GitHub Actions CI
and none is wanted — the guards run inside the Cloudflare build instead.

Verify a deploy by **content-type**, not status code: Pages returns `200` with an
HTML body for missing assets, so a status-only check reports success for files
that are not there.

## Conventions

Commit subjects are lowercase, imperative, and typed (`feat:`, `fix:`, `docs:`,
`build:`). Bodies explain *why*, and name the alternative that was rejected.

Comments explain decisions, not mechanics. The existing ones set the voice —
match their density rather than adding narration.

## Known defects

- **`now/` expires on 2027-03-24.** The 90-day staleness rule is a schema
  refinement, so it fails the *build*, not a test — production stops deploying
  90 days after `updated:` in `src/content/now/current.md` with no code change.
  That is the intended design; the date is the part worth knowing in advance.
- Back/Forward scroll to the block that URL rendered rather than removing what
  came after it, and `clear()` leaves the URL and title on the last page. The
  two at least agree with each other now. `src/terminal/shell.ts`.
