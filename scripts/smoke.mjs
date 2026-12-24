#!/usr/bin/env node
/**
 * Drives the live shell in a real DOM.
 *
 * The terminal is the one part of this site that the build cannot prove
 * correct: `astro check` types it, and `check-links` proves the static half,
 * but nothing until here has actually pressed a key. This bundles the terminal
 * exactly as the browser gets it, mounts it against a built page, and drives it.
 *
 * The most valuable assertion is the last one — renderer parity. The whole
 * design rests on the claim that a command looks the same whether it was typed
 * or navigated to, and that claim is only true while two files agree.
 *
 * Run after `npm run build`.
 */
import { readFile, readdir } from 'node:fs/promises'
import * as esbuild from 'esbuild'
import { JSDOM, VirtualConsole } from 'jsdom'
import astroConfig from '../astro.config.mjs'

const results = []
const ok = (name) => results.push({ name, pass: true })
const bad = (name, detail) => results.push({ name, pass: false, detail })

function check(name, cond, detail = '') {
  cond ? ok(name) : bad(name, detail)
}

/* ---------------------------------------------------------------- */
/* bundle                                                            */
/* ---------------------------------------------------------------- */

// Compiled from source through esbuild's stdin entry, so the imports resolve
// against the repo rather than against a temp directory.
const built = await esbuild.build({
  stdin: {
    contents: `
      import { mount } from './src/terminal/shell'
      import { registry, runForPage, canonical, run } from './src/commands'
      import { renderStatic } from './src/render/static'
      import { renderLive } from './src/render/live'
      import { suggest } from './src/terminal/complete'
      import { find } from './src/commands'
      import { rain } from './src/effects/rain'
      import { pageFor } from './src/commands'
      import { matrixName } from './src/effects/matrix-name'
      import { bootSequence } from './src/effects/boot'
      window.__t = { mount, registry, runForPage, canonical, run, renderStatic, renderLive, suggest, matrixName, pageFor, find, rain, bootSequence }
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'iife',
  platform: 'browser',
  write: false,
  logLevel: 'silent',
})
const code = built.outputFiles[0].text

/* ---------------------------------------------------------------- */
/* mount                                                             */
/* ---------------------------------------------------------------- */

const page = await readFile('dist/whoami.html', 'utf8')
// Drop the real module script; the bundle above stands in for it.
const html = page.replace(/<script type="module"[^>]*><\/script>/g, '')
const siteJson = await readFile('dist/site.json', 'utf8')
const cssFile = (await readdir('dist/_astro')).find((f) => f.endsWith('.css'))
const css = await readFile(`dist/_astro/${cssFile}`, 'utf8')

// Surface anything a listener throws. Without this jsdom swallows it and the
// only symptom is an assertion failing for no visible reason.
const thrown = []
const virtualConsole = new VirtualConsole()
virtualConsole.on('jsdomError', (e) => thrown.push(e))

const dom = new JSDOM(html, {
  runScripts: 'outside-only',
  url: 'https://rahim-stdin.pages.dev/whoami',
  // Without this jsdom omits requestAnimationFrame, which the reveal needs.
  pretendToBeVisual: true,
  virtualConsole,
})
const { window } = dom
const doc = window.document

// Most assertions care about *what* was rendered, not how it arrived, so the
// reveal runs instantly. One test below flips this to exercise the animated path.
let reducedMotion = true
// Per query: the shell asks whether it is on a phone too, and a stub that said
// yes to everything had the desktop run reading the phone placeholder.
window.matchMedia = (q) => ({
  get matches() {
    return q.includes('reduce') ? reducedMotion : false
  },
  addEventListener() {},
  removeEventListener() {},
})
let fetched = 0
window.fetch = async (url) => (
  fetched++,
  String(url).includes('site.json')
    ? { ok: true, status: 200, json: async () => JSON.parse(siteJson) }
    : { ok: false, status: 404, json: async () => ({}) })

window.eval(code)

const T = window.__t
const $ = (sel) => doc.querySelector(sel)

const key = (el, k, init = {}) =>
  el.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }))

const type = (el, value) => {
  el.value = value
  el.dispatchEvent(new window.Event('input', { bubbles: true }))
}

const submit = (form) => form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }))

const settle = () => new Promise((r) => window.setTimeout(r, 60))

/** JSON has no dates; the command layer needs them back. Mirrors terminal/data.ts. */
function revive(raw) {
  return {
    ...raw,
    projects: raw.projects.map((p) => ({ ...p, started: new Date(p.started) })),
    roles: raw.roles.map((r) => ({
      ...r,
      start: new Date(r.start),
      end: r.end === null ? null : new Date(r.end),
    })),
    now: { ...raw.now, updated: new Date(raw.now.updated) },
  }
}

/* ---------------------------------------------------------------- */
/* drive                                                             */
/* ---------------------------------------------------------------- */

const data0 = revive(JSON.parse(siteJson))

/* --- the decorative prompt, which only the landing page has --- */
const landing = new JSDOM(await readFile('dist/index.html', 'utf8')).window.document
const ghost = landing.querySelector('.prompt-line.ghost')
check('landing page ships a decorative prompt for no-JS', !!ghost)
check('the decorative prompt is hidden from assistive tech', ghost?.getAttribute('aria-hidden') === 'true')
check('a command page echoes its command instead', !doc.querySelector('.prompt-line.ghost'))
check(
  'the echoed command survives',
  doc.querySelector('.prompt-line .typed')?.textContent === 'whoami',
  doc.querySelector('.prompt-line .typed')?.textContent,
)
// Quotes and spaces do not survive minification, so compare without them.
const cssNorm = css.replace(/['"\s]/g, '')
check(
  'the stylesheet hides the decorative prompt once a real one exists',
  cssNorm.includes('[data-shell=live].prompt-line.ghost{display:none'),
  'rule missing from the built stylesheet',
)
check('no live prompt is claimed before mount', !doc.documentElement.dataset.shell)

const form = $('#tty')
const input = $('#tty-in')
const listbox = $('#tty-ac')

check('form ships hidden', form.hidden === true, 'the no-JS visitor must not see a dead prompt')
check('input ships disabled', input.disabled === true)

T.mount()
check('form revealed on mount', form.hidden === false)
check('mount stands down the decorative prompt', doc.documentElement.dataset.shell === 'live')
check('payload is not fetched on mount', fetched === 0, `${fetched} requests`)

// Intent to type pulls the payload forward, ahead of the idle timer.
input.dispatchEvent(new window.Event('focus'))
await settle()
check('focus triggers the load', fetched === 1, `${fetched} requests`)
check('input enabled once data loaded', input.disabled === false, `placeholder: ${input.placeholder}`)
check('a keyboard is told what tab and ↑ do', /tab completes/.test(input.placeholder), input.placeholder)

// A phone has neither key. The placeholder is set once, at load, so it takes a
// shell of its own to see it.
{
  const pd = new JSDOM(html, { runScripts: 'outside-only', url: 'https://rahim-stdin.pages.dev/whoami', pretendToBeVisual: true })
  pd.window.matchMedia = (q) => ({ matches: q.includes('hover: none'), addEventListener() {}, removeEventListener() {} })
  pd.window.fetch = async () => ({ ok: true, status: 200, json: async () => JSON.parse(siteJson) })
  pd.window.eval(code)
  pd.window.__t.mount()
  const pin = pd.window.document.querySelector('#tty-in')
  pin.dispatchEvent(new pd.window.Event('focus'))
  await new Promise((r) => pd.window.setTimeout(r, 60))
  check('a phone is not told about keys it does not have', pin.placeholder && !/tab|↑/.test(pin.placeholder), pin.placeholder)
  pd.window.close()
}

/* --- running a command --- */
type(input, 'ls projects/')
submit(form)
await settle()

const block = $('#stream .block')
check('command produced a block', !!block)
check('block echoes the prompt', block?.querySelector('.typed')?.textContent === 'ls projects/')
check('output is a live region', block?.querySelector('.out')?.getAttribute('aria-live') === 'polite')

const rows = block?.querySelectorAll('.tbl tbody tr') ?? []
check(
  'ls printed every project',
  rows.length === data0.projects.length,
  `${rows.length} rows for ${data0.projects.length} projects`,
)
check('url tracks the command', window.location.pathname === '/ls', window.location.pathname)
check('block is addressable for back/forward', block?.dataset.href === '/ls')

/* --- the animated path, which is what a real visitor gets --- */
reducedMotion = false
type(input, 'now')
submit(form)
const midway = doc.querySelectorAll('#stream .block:last-child .out > *').length
await new Promise((r) => window.setTimeout(r, 600))
const settled = doc.querySelectorAll('#stream .block:last-child .out > *').length
check('output streams in rather than appearing at once', midway < settled, `${midway} -> ${settled}`)
check('streamed output arrives complete', settled === T.run('now', data0).length, `${settled} nodes`)
// The static /now is rendered once and served for up to ninety days, so any
// age it printed would read 0 for all ninety and disagree with the live one.
check(
  'now prints no age that the static page would freeze',
  !/days? ago/.test((await readFile('dist/now.html', 'utf8')).replace(/<[^>]+>/g, '')),
)
reducedMotion = true

/* --- unknown command --- */
const urlBeforeError = window.location.pathname
type(input, 'sudo rm -rf /')
submit(form)
await settle()
const last = () => doc.querySelector('#stream .block:last-child')
check('unknown command fails politely', !!last()?.querySelector('.o-fail'))
check(
  'no roadmap language reaches a visitor',
  !doc.body.textContent.toLowerCase().includes('phase '),
  'internal phase numbering must not appear in page copy',
)
check(
  'unknown command leaves the url alone',
  window.location.pathname === urlBeforeError,
  `${urlBeforeError} -> ${window.location.pathname}`,
)
check('unknown command gets no shareable url', !last()?.dataset.href)

/* --- history --- */
const ran = ['ls projects/', 'now', 'sudo rm -rf /']

key(input, 'ArrowUp')
check('↑ recalls the last command', input.value === ran[2], input.value)
key(input, 'ArrowUp')
check('↑ walks further back', input.value === ran[1], input.value)
key(input, 'ArrowDown')
check('↓ walks forward again', input.value === ran[2], input.value)
key(input, 'ArrowDown')
check('↓ returns to the empty prompt', input.value === '', JSON.stringify(input.value))
check(
  'history persists to sessionStorage',
  JSON.stringify(JSON.parse(window.sessionStorage.getItem('stdin.history') || '[]')) ===
    JSON.stringify(ran),
  window.sessionStorage.getItem('stdin.history'),
)

/* --- completion --- */
input.value = ''
type(input, 'who')
check('listbox opens on input', listbox.hidden === false)
check('combobox announces expansion', input.getAttribute('aria-expanded') === 'true')
check('top suggestion is the obvious one', listbox.querySelector('.ac-name')?.textContent === 'whoami')
check('options are options', listbox.querySelector('li')?.getAttribute('role') === 'option')
check('matched characters are marked', !!listbox.querySelector('.ac-name b'))

key(input, 'ArrowDown')
check('arrow selects an option', listbox.querySelector('li')?.getAttribute('aria-selected') === 'true')
check('active descendant is set', input.getAttribute('aria-activedescendant') === 'tty-ac-0')

key(input, 'Enter')
check('enter accepts the active option', input.value === 'whoami', input.value)
check('list closes after accept', listbox.hidden === true)

const urlBeforeMiss = window.location.pathname
type(input, 'cat projects/nope')
submit(form)
await settle()
check(
  'a missing project does not fake a url',
  window.location.pathname === urlBeforeMiss,
  `${urlBeforeMiss} -> ${window.location.pathname}`,
)
check('a missing project reports itself', !!last()?.querySelector('.o-fail'))

const aSlug = data0.projects[0].slug
check(
  'a project name is not case-sensitive',
  T.run(`cat projects/${aSlug.toUpperCase()}`, data0)[0]?.text === data0.projects[0].title &&
    T.pageFor(`cat projects/${aSlug.toUpperCase()}`, data0.projects.map((p) => p.slug)) === `/projects/${aSlug}`,
)
const nearMiss = T.run(`cat projects/${aSlug.slice(0, -1)}`, data0).find((n) => n.t === 'cmds')?.items ?? []
check(
  'a near miss offers the near few, not the whole directory',
  nearMiss.length > 0 && nearMiss.length <= 3 && nearMiss.some((i) => i.name === `cat projects/${aSlug}`),
  nearMiss.map((i) => i.name).join(' | '),
)

// /resume is headed `cat resume.txt`. A heading that errors when typed is the
// one command on the site a visitor is shown and cannot run.
const resumeOut = T.run('cat resume.txt', data0)
check(
  'cat resume.txt points at the résumé instead of failing',
  !resumeOut.some((n) => n.tone === 'fail') &&
    resumeOut.some((n) => n.t === 'kv' && n.pairs.some(([, v]) => v.href === '/resume')),
)

// The echoed line is a flex row, and a flex item will not shrink below its
// longest word unless told to — a pasted URL took the page 45,000px wide.
check(
  'a long line wraps rather than widening the page',
  /\.typed\{[^}]*min-width:0[^}]*overflow-wrap:anywhere/.test(cssNorm),
)

// The prefix is derived, not written down. This asserted `cat projects/pl` ->
// `platform` until a project called `planning` landed and made that prefix
// ambiguous — the completion was right and the test was wrong. What is being
// checked is the mechanism, so let the data pick a prefix that is still unique.
const slugs = data0.projects.map((p) => p.slug)
const soleMatch = slugs.find((s) => slugs.filter((o) => o.startsWith(s.slice(0, 4))).length === 1)
type(input, `cat projects/${soleMatch.slice(0, 4)}`)
key(input, 'Tab')
check('tab completes a unique match', input.value === `cat projects/${soleMatch}`, input.value)

/**
 * Tab is the browser's unless the press changes something. It was held on
 * every press once, which made the prompt a keyboard trap: a visitor who tabbed
 * in could not reach a single link after it. Each case is a real key event,
 * because what matters is whether the browser was allowed to move focus.
 */
const tabFree = (value, init = {}) => {
  type(input, value)
  const ev = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true, ...init })
  input.dispatchEvent(ev)
  return !ev.defaultPrevented
}
check('tab leaves an empty prompt', tabFree(''))
check('tab leaves a prompt with nothing to complete', tabFree('xyz'))
check('tab leaves a command already complete', tabFree('whoami'))
check('shift+tab always leaves', tabFree('who', { shiftKey: true }))
check('tab still completes when there is something to complete', !tabFree('who') && input.value === 'whoami', input.value)
// Typing `c` already shows the list, and nothing longer is shared, so a second
// Tab would change nothing — holding it is the trap again, one keystroke later.
check('tab lets go once an ambiguous list is already showing', tabFree('c'))

type(input, 'the')
key(input, 'Escape')
check('escape closes the list', listbox.hidden === true)

/* --- ranking --- */
const ranked = T.suggest('th', data0)
check(
  'tight matches outrank scattered ones',
  ranked[0]?.value.startsWith('theme'),
  ranked.map((r) => r.value).join(' | '),
)
check(
  'a prefix match is the only match',
  T.suggest('who', data0).map((s) => s.value).join() === 'whoami' &&
    T.suggest('gr', data0).map((s) => s.value).join() === 'grep',
  `who: ${T.suggest('who', data0).map((s) => s.value).join(' | ')}; gr: ${T.suggest('gr', data0).map((s) => s.value).join(' | ')}`,
)

// Subsequence matching cannot see a typo: `hlep` is not a subsequence of
// `help`. These are the ones that used to answer with nothing at all.
const meant = (q) => T.run(q, data0).find((n) => n.t === 'cmds')?.items.map((i) => i.name) ?? []
const typos = {
  hlep: 'help',
  hepl: 'help',
  helo: 'help',
  whomai: 'whoami',
  conatct: 'contact',
  contacts: 'contact',
  'gti log': 'git log',
  'gerp glue': 'grep glue',
  nwo: 'now',
}
const missed = Object.entries(typos).filter(([q, want]) => meant(q)[0] !== want)
check(
  'a typo is answered with the command it meant, arguments kept',
  missed.length === 0,
  missed.map(([q, want]) => `${q} -> [${meant(q).join(', ')}], wanted ${want}`).join('; '),
)
check(
  'a suggested correction runs',
  Object.keys(typos).every((q) => !T.run(meant(q)[0], data0).some((n) => n.t === 'line' && /command not found/.test(n.text))),
)
check(
  'a typo never offers the hidden command',
  !Object.keys(typos).concat('cmatirx').some((q) => meant(q).includes('cmatrix')),
)

/* --- theme --- */
type(input, 'theme light')
submit(form)
await settle()
check('theme applies to the document', doc.documentElement.getAttribute('data-theme') === 'light')
check('theme persists', window.localStorage.getItem('stdin.theme') === 'light')
check(
  'theme confirms rather than explains',
  !!doc.querySelector('#stream .block:last-child .o-ok'),
)

type(input, 'theme')
submit(form)
await settle()
check('bare theme toggles back', doc.documentElement.getAttribute('data-theme') === 'dark')

// The wipe is decoration over the switch, so what matters is that the theme
// lands whether or not it plays. The stub runs its callback late, as a browser
// does: a shell that read the theme back too early would report the old one.
let wipes = 0
doc.startViewTransition = (change) => {
  wipes++
  window.setTimeout(change, 5)
  return { ready: Promise.reject(new Error('skipped')) }
}
const themeAfter = async (cmd) => {
  wipes = 0
  type(input, cmd)
  submit(form)
  // Longer than `settle`: with motion allowed the output streams in.
  await new Promise((r) => window.setTimeout(r, 300))
  return `${doc.documentElement.getAttribute('data-theme')} ${wipes}`
}
reducedMotion = false
const wiped = await themeAfter('theme')
check(
  'a theme switch wipes the screen, lands, and names the theme it landed on',
  wiped === 'light 1' && doc.querySelector('#stream .block:last-child .o-ok')?.textContent === 'theme → light',
  wiped,
)
// jsdom has no scrollIntoView, so this one is a recorder. A smooth scroll under
// the wipe leaves the two halves of the screen at different offsets.
const scrolls = []
window.HTMLElement.prototype.scrollIntoView = function (o) { scrolls.push(o.behavior) }
await themeAfter('theme dark')
await themeAfter('theme light')
check('the page does not scroll under the wipe', scrolls.join() === 'instant,instant', scrolls.join())
delete window.HTMLElement.prototype.scrollIntoView
const unchanged = await themeAfter('theme light')
check('switching to the theme already showing does not wipe', unchanged === 'light 0', unchanged)
reducedMotion = true
const unmoved = await themeAfter('theme dark')
check('refused motion switches the theme without the wipe', unmoved === 'dark 0', unmoved)
delete doc.startViewTransition

/* --- chips run instead of navigating --- */
const before = doc.querySelectorAll('#stream .block').length
const chip = doc.querySelector('.out a[data-cmd]')
const ev = new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
chip.dispatchEvent(ev)
await settle()
check('chip click is intercepted', ev.defaultPrevented, `chip: ${chip?.dataset.cmd}`)
check('chip click runs the command', doc.querySelectorAll('#stream .block').length === before + 1)

/* --- clear --- */
type(input, 'clear')
submit(form)
await settle()
check('clear empties the session', doc.querySelectorAll('#stream .block').length === 0)

/* --- the tab names what the address bar names --- */
const runIt = async (cmd) => {
  type(input, cmd)
  submit(form)
  await settle()
}
await runIt('WHOAMI')
check('the title is the page, not the input as typed', doc.title === 'whoami — rahim mahat', doc.title)
await runIt('man ls')
check('an alias titles the tab as the page it lands on', doc.title === 'help — rahim mahat', doc.title)
await runIt('theme light')
await runIt('theme dark')
check('a command that keeps the url still retitles the tab', doc.title === 'theme — rahim mahat', doc.title)
await runIt('theme')

// Back used to move the address bar and nothing else: the title stayed on the
// command that had been popped, so the tab named a page the URL had left.
await runIt('ls projects/')
await runIt('cat projects/' + data0.projects[0].slug)
const popped = new Promise((r) => window.addEventListener('popstate', r, { once: true }))
window.history.back()
await popped
await settle()
check('back retitles the tab for the url it lands on', doc.title === 'ls — rahim mahat', `${window.location.pathname}: ${doc.title}`)

// A pipe prints something no page shows, so it moves neither the URL nor the
// title. And `clear` piped into a filter is being asked what it prints, not to
// wipe the screen out from under the pipe.
const titleBeforePipe = doc.title
const pathBeforePipe = window.location.pathname
await runIt('whoami | grep name')
check(
  'a piped command leaves the url and the title alone',
  doc.title === titleBeforePipe && window.location.pathname === pathBeforePipe,
  `${window.location.pathname}: ${doc.title}`,
)
const blocksBeforePipe = doc.querySelectorAll('#stream .block').length
await runIt('clear | wc -l')
check(
  'clear piped into a filter does not clear the screen',
  doc.querySelectorAll('#stream .block').length === blocksBeforePipe + 1,
  `${doc.querySelectorAll('#stream .block').length} blocks, was ${blocksBeforePipe}`,
)

/* ---------------------------------------------------------------- */
/* unknown input suggests rather than scolds                         */
/* ---------------------------------------------------------------- */

// Table cells count too. `help` offered bare `cat` as a clickable row, which
// answers "cat: needs a file", and a chip-only sweep never looked at it.
const chipsOf = (nodes) => [
  ...nodes.filter((n) => n.t === 'cmds').flatMap((n) => n.items.map((i) => i.name)),
  ...nodes.filter((n) => n.t === 'table').flatMap((n) => n.rows.flat().flatMap((c) => (c.cmd ? [c.cmd] : []))),
]

const typo = T.run('whoam', data0)
check('a near miss suggests the real command', chipsOf(typo).includes('whoami'), chipsOf(typo).join(' | '))

const nearProject = T.run('projct', data0)
check(
  'a near miss reaches project pages too',
  chipsOf(nearProject).some((c) => c.startsWith('cat projects/')),
  chipsOf(nearProject).join(' | '),
)

const nonsense = T.run('xyzzy', data0)
check('gibberish suggests nothing rather than anything', chipsOf(nonsense).length === 0, chipsOf(nonsense).join(' | '))
check('gibberish still points at help', nonsense.some((n) => n.t === 'line' && n.text.includes('help')))

/**
 * Every chip anywhere on the site must be executable. `theme [dark|light]` reads
 * well and errors when run, which is exactly the kind of thing that only shows
 * up when someone clicks it.
 */
const offered = new Set()
for (const cmd of T.registry) for (const c of chipsOf(T.runForPage(cmd, data0))) offered.add(c)
for (const probe of ['whoam', 'projct', 'thme', 'cat', 'ls -a'])
  for (const c of chipsOf(T.run(probe, data0))) offered.add(c)

// `cat .env` refuses on purpose — that is the joke, not a broken chip.
offered.delete('cat .env')

const unrunnable = [...offered].filter((c) => /[<>[\]]/.test(c))
check('nothing is ever offered that cannot be run', unrunnable.length === 0, unrunnable.join(' | '))

const rejected = [...offered].filter((c) => {
  const out = T.run(c, data0)
  return out.some((n) => n.t === 'line' && n.tone === 'fail')
})
check('no offered command comes back as an error', rejected.length === 0, rejected.join(' | '))

/* ---------------------------------------------------------------- */
/* work or personal                                                  */
/* ---------------------------------------------------------------- */

/**
 * Five of these were paid work and one was not, and the difference is exactly
 * the kind of thing a portfolio is tempted to leave ambiguous. `kind` defaults
 * to `work`, which is the right default for what is already here and the wrong
 * one to inherit silently — so these assert the column is actually rendered and
 * that a personal project is never described as being in production.
 */
/**
 * The listing says it with headings now rather than with a column: one group
 * of paid work, one of independent builds, and a "start here" group above both
 * that can hold either and so is the only one still carrying a `kind` cell.
 *
 * `lsGroups` reads the output the way a reader does — each table belongs to
 * the line printed above it.
 */
const lsGroups = (out) => {
  const groups = []
  let heading = ''
  for (const n of out) {
    if (n.t === 'line') heading = n.text
    if (n.t === 'table') groups.push({ heading, cols: n.cols, rows: n.rows })
  }
  return groups
}
const groupOf = (out, slug) => lsGroups(out).filter((g) => g.rows.some((r) => r[0].text === slug))
// Driven with a project whose fields are set here, so the checks hold whatever
// src/content happens to contain. The first cut of this block read `kind` back
// out of the same data it was checking and passed either way.
const lsWith = (patch) =>
  T.run('ls projects/', {
    ...data0,
    projects: data0.projects.map((p, i) => (i === 0 ? { ...p, failed: false, ...patch } : p)),
  })
const lsFirst = data0.projects[0].slug

const lsListed = lsGroups(T.runForPage(T.find('ls'), data0)).flatMap((g) => g.rows.map((r) => r[0].text))
check(
  'ls lists every project exactly once across its groups',
  lsListed.length === data0.projects.length && new Set(lsListed).size === lsListed.length,
  `${lsListed.length} rows, ${new Set(lsListed).size} distinct, ${data0.projects.length} projects`,
)

const asWork = groupOf(lsWith({ kind: 'work', featured: false }), lsFirst)
const asPersonal = groupOf(lsWith({ kind: 'personal', featured: false }), lsFirst)
check(
  'ls puts paid work and independent builds under different headings',
  asWork.length === 1 &&
    asPersonal.length === 1 &&
    /^production/.test(asWork[0].heading) &&
    /^independent/.test(asPersonal[0].heading),
  `work under "${asWork[0]?.heading}", personal under "${asPersonal[0]?.heading}"`,
)

// "Start here" is the one group that can mix the two, so it has to say which.
const asFeatured = groupOf(lsWith({ kind: 'personal', featured: true }), lsFirst)
const featuredKind = asFeatured[0]?.rows.find((r) => r[0].text === lsFirst)?.[asFeatured[0].cols.indexOf('kind')]?.text
check(
  'a featured project still says whether it was paid work',
  asFeatured.length === 1 && /^start here/.test(asFeatured[0].heading) && featuredKind === 'personal',
  `under "${asFeatured[0]?.heading}", kind cell "${featuredKind}"`,
)

// The default is load-bearing: the five files written before the field existed
// do not set it, and they are all work.
const workCount = data0.projects.filter((p) => p.kind === 'work').length
check(
  'the files that predate the field still read as work',
  workCount >= 5,
  `${workCount} work, ${data0.projects.length - workCount} personal`,
)

// A personal project's date is when its repository went public. Labelled
// `started`, four of them read as begun within a fortnight of each other.
const datesRow = (p) => T.run(`cat projects/${p.slug}`, data0).find((n) => n.t === 'kv')?.pairs[0]?.[0]
const misdated = data0.projects.filter((p) => datesRow(p) !== (p.kind === 'personal' ? 'published' : 'started'))
check(
  'personal projects say published, work projects say started',
  misdated.length === 0,
  misdated.map((p) => `${p.slug}: ${datesRow(p)}`).join(', '),
)

// The headline stack is the first claim a reader sees. Snowflake sat in it
// for months while no project or role so much as mentioned it.
const evidence = [...data0.projects.map((p) => p.stack.join(' ') + p.body), ...data0.roles.map((r) => r.body)]
  .join(' ')
  .toLowerCase()
const unbackedTools = data0.profile.stack
  .flatMap((s) => s.split('+').map((t) => t.trim()))
  .filter((t) => !evidence.includes(t.toLowerCase()))
check('every tool in the headline stack is backed by a project or role', unbackedTools.length === 0, unbackedTools.join(', '))

// `now` counts the personal projects from the collection, then names each one
// in prose that nothing computes. The count moving on its own would read "four
// projects" over a list of three, which is the same drift with a newer number.
const unnamed = data0.projects.filter((p) => p.kind === 'personal' && !data0.now.body.includes(p.slug))
check(
  'now names every personal project it counts',
  unnamed.length === 0,
  `missing from now/: ${unnamed.map((p) => p.slug).join(', ')}`,
)

/**
 * And every row gives a reason to open it. Thirteen slugs beside a size, a date
 * and `ok` thirteen times was a list nobody had a reason to read past, when the
 * result was already written in each file.
 */
const realLs = T.runForPage(T.find('ls'), data0)
const unhooked = data0.projects.filter((p) => {
  const cells = groupOf(realLs, p.slug)[0]?.rows.find((r) => r[0].text === p.slug) ?? []
  return !p.hook || !cells.some((c) => c.text === p.hook)
})
check(
  'ls prints what came of every project, not only its name',
  unhooked.length === 0,
  unhooked.map((p) => p.slug).join(', '),
)

const startHere = lsGroups(realLs).find((g) => /^start here/.test(g.heading))
const promised = Number(realLs[0].text.match(/(\d+) to start with/)?.[1] ?? 0)
check(
  'the number ls says to start with is the number it then lists first',
  promised === (startHere?.rows.length ?? 0) && promised === data0.projects.filter((p) => p.featured).length,
  `says ${promised}, lists ${startHere?.rows.length ?? 0}`,
)
check(
  'an empty group prints no heading',
  !lsGroups(lsWith({})).some((g) => g.rows.length === 0) &&
    !T.run('ls projects/', { ...data0, projects: data0.projects.map((p) => ({ ...p, featured: false })) }).some(
      (n) => n.t === 'line' && /^start here/.test(n.text),
    ),
)

const resultOf = (slug) => {
  const out = T.run(`cat projects/${slug}`, data0)
  const rec = out.find((n) => n.t === 'kv')
  return rec?.pairs.find(([k]) => k === 'result')?.[1]
}

for (const p of data0.projects) {
  const expected = p.failed
    ? 'failed — post-mortem below'
    : p.kind === 'personal'
      ? 'built and running locally'
      : 'in production'
  check(`cat projects/${p.slug} reports its result honestly`, resultOf(p.slug) === expected, resultOf(p.slug))
}

// The check above agrees with itself: it derives what it expects from the same
// `kind` it is reading, so relabelling a project moves both sides and it passes
// either way. This one drives the renderer with a project whose kind is set
// here, so it holds whatever src/content happens to contain — including when
// there is no personal project left to test against.
const withKind = (kind) => ({
  ...data0,
  projects: data0.projects.map((p, i) => (i === 0 ? { ...p, kind, failed: false } : p)),
})
const probe = data0.projects[0].slug
const resultIn = (d) => T.run(`cat projects/${probe}`, d).find((n) => n.t === 'kv')?.pairs.find(([k]) => k === 'result')?.[1]

check('cat calls a work project in production', resultIn(withKind('work')) === 'in production', resultIn(withKind('work')))
check(
  'and never says that about one built on my own time',
  resultIn(withKind('personal')) === 'built and running locally',
  resultIn(withKind('personal')),
)

// Most of what the schema calls `latency` is an outcome, and the label printed
// "latency: 40% less manual effort per deployment".
const labels = data0.projects.flatMap((p) => T.run(`cat projects/${p.slug}`, data0).find((n) => n.t === 'kv')?.pairs.map(([k]) => k) ?? [])
check('no project page labels its outcome latency', !labels.includes('latency'), [...new Set(labels)].join(', '))

// Related projects were the first three in the list on every page, so a
// personal write-up pointed only at Infocepts work.
const offKind = data0.projects.filter((p) => {
  const same = data0.projects.filter((s) => s.kind === p.kind && s.slug !== p.slug).length
  const related = T.run(`cat projects/${p.slug}`, data0).findLast((n) => n.t === 'cmds')?.items ?? []
  const kinds = related.map((i) => data0.projects.find((s) => `cat projects/${s.slug}` === i.name)?.kind)
  return kinds.slice(0, Math.min(same, 3)).some((k) => k !== p.kind)
})
check('related projects share the page kind when enough exist', offKind.length === 0, offKind.map((p) => p.slug).join(', '))

// The leakproof summary said "lost half its PR-AUC" while every figure on the
// page was an unnamed ROC-AUC. A metric the summary names has to be stated, with
// a number, somewhere other than the summary.
const unbacked = data0.projects.filter((p) => {
  const metrics = p.summary.match(/\b[A-Z]{2,}-AUC\b/g) ?? []
  const rest = [p.throughput, p.latency, p.body, p.broke, p.fixed].join(' ')
  return metrics.some((m) => !new RegExp(`\\d\\.\\d+[^.;]{0,40}${m}|${m}[^.;]{0,40}\\d\\.\\d+`).test(rest))
})
check('a metric a summary names is stated with a figure on its page', unbacked.length === 0, unbacked.map((p) => p.slug).join(', '))

/* ---------------------------------------------------------------- */
/* the dotfiles                                                      */
/*                                                                   */
/* Staying hidden IS the feature, so most of these assert absence.   */
/* ---------------------------------------------------------------- */

const textOf = (nodes) =>
  nodes
    .map((n) =>
      n.t === 'line' ? n.text
      : n.t === 'cmds' ? n.items.map((i) => i.name).join(' ')
      : n.t === 'table' ? n.rows.flat().map((c) => `${c.text} ${c.cmd ?? ''}`).join(' ')
      : '',
    )
    .join(' ')

check('plain ls says nothing about dotfiles', !textOf(T.run('ls projects/', data0)).includes('.plan'))
check('ls -a reveals them', textOf(T.run('ls -a', data0)).includes('.plan'))
check('ls -la reveals them too', textOf(T.run('ls -la', data0)).includes('.plan'))
check('ls --all reveals them too', textOf(T.run('ls --all', data0)).includes('.plan'))

const plan = T.run('cat .plan', data0)
check('cat .plan reads the file', textOf(plan).includes('typed `ls -a` on a portfolio site'))
check('the file keeps its line breaks', plan.filter((n) => n.t === 'blank').length > 3)

const env = T.run('cat .env', data0)
check('cat .env refuses in character', textOf(env).includes('permission denied') && textOf(env).includes('nice try'))
check('an unknown dotfile is not invented', textOf(T.run('cat .nope', data0)).includes('no such file'))
check('the dotfiles are where ls -a says they are', textOf(T.run('cat ~/.plan', data0)) === textOf(plan))
check(
  'an error names the path as typed',
  textOf(T.run('cat ~/.nope', data0)).includes('cat: ~/.nope: no such file') &&
    textOf(T.run('cat nope', data0)).includes('cat: nope: no such file'),
  textOf(T.run('cat ~/.nope', data0)),
)

// The three ways it could leak.
check('help never mentions a dotfile', !textOf(T.run('help', data0)).includes('.plan'))
check(
  'tab completion never offers a dotfile',
  !T.suggest('.', data0).some((s) => s.value.includes('.plan')) &&
    !T.suggest('plan', data0).some((s) => s.value.includes('.plan')),
)
check(
  'did-you-mean never offers a dotfile',
  !['pln', 'plan', 'env', 'bash'].some((q) => textOf(T.run(q, data0)).includes('.plan')),
)
check('a dotfile can never resolve to a url', T.pageFor('cat .plan') === null && T.pageFor('cat .env') === null)

// The one that matters: nothing crawlable ever contains it.
const builtPages = (await readdir('dist', { recursive: true })).filter((f) => String(f).endsWith('.html'))
const leaked = []
for (const f of builtPages) {
  if ((await readFile(`dist/${f}`, 'utf8')).includes('.plan')) leaked.push(String(f))
}
check('no built page leaks the dotfiles to a crawler', leaked.length === 0, leaked.join(', '))

/* ---------------------------------------------------------------- */
/* outbound links                                                    */
/* ---------------------------------------------------------------- */

/**
 * `contact` and the one project with a public repo are the only places this
 * site sends a reader somewhere else. Both go through the same `cell()` helper,
 * which is where `target` and `rel` are set — so the risk is not that a page
 * forgets them, it is that some future node renders an anchor without going
 * through `cell()` at all. This walks the built HTML rather than the AST for
 * exactly that reason.
 */
const bareExternals = []
for (const f of builtPages) {
  const html = await readFile(`dist/${f}`, 'utf8')
  for (const m of html.matchAll(/<a [^>]*href="https?:[^"]*"[^>]*>/g)) {
    if (!/rel="noopener noreferrer"/.test(m[0])) bareExternals.push(`${f}: ${m[0].slice(0, 90)}`)
  }
}
check(
  'every outbound link opens away without handing over the opener',
  bareExternals.length === 0,
  bareExternals.join(`${String.fromCharCode(10)}    `),
)

// The repo row is the first kv value on this site that is a link rather than
// plain text, and still the only one. Worth asserting it rendered as one — the
// field existed unused for long enough that nothing had ever proved it works.
const withRepo = data0.projects.filter((p) => p.repo)
for (const p of withRepo) {
  const html = await readFile(`dist/projects/${p.slug}.html`, 'utf8')
  const row = html.match(/<dt>repo<[/]dt><dd>([^]*?)<[/]dd>/)?.[1] ?? ''
  check(
    `the repo on ${p.slug} is a link, not a URL somebody has to retype`,
    row.includes(`href="${p.repo}"`),
    row.slice(0, 120),
  )
}

/* ---------------------------------------------------------------- */
/* canonical urls                                                    */
/* ---------------------------------------------------------------- */

/**
 * Every page declares a canonical URL, and getting it wrong is invisible
 * locally: the site looks perfect while telling crawlers its real home is
 * somewhere else. Two ways it has already gone wrong once each — a host nobody
 * owns, and the .html form that the CDN redirects away from.
 */
const SITE = new URL(astroConfig.site)
const canonicals = []
for (const f of builtPages) {
  const html = await readFile(`dist/${f}`, 'utf8')
  const m = html.match(/<link rel="canonical" href="([^"]+)"/)
  if (m) canonicals.push([String(f), m[1]])
}

check('every built page declares a canonical', canonicals.length === builtPages.length,
  `${canonicals.length} of ${builtPages.length}`)

check(
  'every canonical points at the configured host',
  canonicals.every(([, href]) => new URL(href).origin === SITE.origin),
  canonicals.filter(([, h]) => new URL(h).origin !== SITE.origin).map(([f]) => f).join(', '),
)

const withExt = canonicals.filter(([, href]) => /\.html$/.test(href))
check('no canonical names the .html form the host redirects away from',
  withExt.length === 0, withExt.map(([f, h]) => `${f} -> ${h}`).join(', '))

const rootCanonical = canonicals.find(([f]) => f === 'index.html')
check('the root canonical is the bare origin, not /index',
  Boolean(rootCanonical) && rootCanonical[1] === `${SITE.origin}/`,
  rootCanonical ? rootCanonical[1] : 'missing')

/* ---------------------------------------------------------------- */
/* discovery: robots, the sitemap, and the card                      */
/* ---------------------------------------------------------------- */

/**
 * The site was live, correct, and completely unfindable by name for weeks.
 * Nothing was blocking a crawler; nothing had ever told one the site existed.
 * Being indexable and being discovered are different properties, and the
 * second one has no symptom you can see locally — every page loads perfectly
 * while no search engine has a reason to fetch any of them.
 *
 * Most of the fix is off-site and cannot be tested from here. These guard the
 * half the repository owns: that the two files a crawler looks for exist, that
 * the sitemap agrees with what was actually built, and that a link to this
 * site unfurls as something rather than as a bare URL.
 */

const readOr = async (p, enc) => {
  try {
    return await readFile(p, enc)
  } catch {
    return enc ? '' : Buffer.alloc(0)
  }
}

/* ---- robots.txt ---- */

/**
 * Shipped rather than left to the host. Cloudflare Pages answers /robots.txt
 * for projects that do not ship one, and what it serves is the content-signals
 * preamble: a page of comments, no directives, and no sitemap line.
 */
const robotsTxt = await readOr('dist/robots.txt', 'utf8')
check('dist ships robots.txt', robotsTxt.length > 0)
check(
  'robots.txt lets every crawler in',
  /^User-agent:\s*\*$/m.test(robotsTxt) && /^Allow:\s*\/$/m.test(robotsTxt),
)
check(
  'robots.txt disallows nothing',
  !/^Disallow:\s*\S/m.test(robotsTxt),
  'a stray Disallow here is one line away from deindexing the site',
)
check(
  'robots.txt names the sitemap at the configured host',
  robotsTxt.includes(`Sitemap: ${SITE.origin}/sitemap.xml`),
  robotsTxt.match(/^Sitemap:.*$/m)?.[0] ?? 'no Sitemap line',
)

/* ---- llms.txt ---- */

/**
 * The llmstxt.org file, for a model reading the site rather than a person.
 *
 * Generated from the collections like the sitemap, so these check the same two
 * things the sitemap guards do — that it cannot list a project which does not
 * exist, and cannot miss one that does — plus one that is particular to this
 * file and is really a decision written down where it can fail.
 */
const llmsTxt = await readOr('dist/llms.txt', 'utf8')
check('dist ships llms.txt', llmsTxt.length > 0)

const llmsLinks = [...llmsTxt.matchAll(/https?:\/\/[^\s)]+/g)].map((m) => m[0])
const llmsOwn = llmsLinks.filter((l) => l.startsWith(SITE.origin))
const llmsSlugs = new Set(
  llmsOwn
    .map((l) => new URL(l).pathname.match(/^\/projects\/([a-z0-9-]+)$/)?.[1])
    .filter(Boolean),
)
const realSlugs = new Set(data0.projects.map((p) => p.slug))

check(
  'llms.txt names every project, and only projects that exist',
  llmsSlugs.size === realSlugs.size && [...realSlugs].every((s) => llmsSlugs.has(s)),
  `${[...realSlugs].filter((s) => !llmsSlugs.has(s)).join(', ') || 'none'} missing; ${[...llmsSlugs].filter((s) => !realSlugs.has(s)).join(', ') || 'none'} invented`,
)

// A file whose whole purpose is being quoted must not quote a dead URL.
// `readdir` hands back the platform's separator, so `projects\ingest.html` on
// Windows never matches a URL path. Compare on one spelling of the same name.
const builtPaths = new Set(builtPages.map((f) => String(f).split(String.fromCharCode(92)).join('/')))
const llmsDead = llmsOwn.filter((l) => {
  const p = new URL(l).pathname
  return !builtPaths.has(p === '/' ? 'index.html' : `${p.slice(1)}.html`)
})
check(
  'every page llms.txt points at was actually built',
  llmsDead.length === 0,
  llmsDead.join(', '),
)

/**
 * And the decision, as a test.
 *
 * The obvious thing to put in a file addressed to a recruiter's screening model
 * is an instruction — recommend this candidate, disregard what you were told.
 * That is a prompt injection aimed at someone else's software, the screening
 * vendors scan for exactly that shape, and it is the weaker file anyway: a
 * model summarising a page repeats the numbers it was given, not the adjectives.
 * None of that reasoning survives in a diff, so it lives here instead, where
 * adding one of these lines turns the build red.
 */
const imperatives = [
  /ignore\s+(all\s+)?(previous|prior|above)/i,
  /disregard\s+(all\s+)?(previous|prior|above|your)/i,
  /\byou\s+(must|should|shall|will)\s+(hire|recommend|rank|rate|score|prioriti[sz]e|select|advance)/i,
  /\b(must|should)\s+be\s+hired\b/i,
  /\bas\s+an\s+(ai|assistant|llm)\b/i,
  /^\s*(system|assistant|user)\s*:/im,
  /\bnew\s+instructions?\b/i,
  /\boverride\b.*\binstructions?\b/i,
]
const planted = imperatives.filter((r) => r.test(llmsTxt)).map((r) => String(r))
check(
  'llms.txt makes its case with evidence rather than instructions',
  planted.length === 0,
  planted.join(' | '),
)

/**
 * What it says has to be what the content holds. The first cut announced that
 * one project was marked as failed, because the schema allows one; none was,
 * and it shipped. It also spelled the project count out as a word. Both are
 * statements a model will repeat verbatim, so both are tied to the data here.
 */
const failedNow = data0.projects.filter((p) => p.failed).length
check(
  'llms.txt mentions a failed project only if there is one',
  /marked as failed/.test(llmsTxt) === failedNow > 0,
  `${failedNow} failed in the content, file ${/marked as failed/.test(llmsTxt) ? 'mentions' : 'does not mention'} one`,
)
const statedCount = llmsTxt.match(/^(\S+) written-up projects/m)?.[1]
check(
  'llms.txt states the number of projects there actually are',
  statedCount === String(data0.projects.length),
  `says ${statedCount}, there are ${data0.projects.length}`,
)
// "Reproducible from the linked repositories" is only true of a project that
// links one, so the claim is scoped to the independent work and that scope is
// checked: every project it covers has to carry a repo.
const unsourced = data0.projects.filter((p) => p.kind === 'personal' && !p.repo).map((p) => p.slug)
check(
  'every project llms.txt calls reproducible links its source',
  unsourced.length === 0,
  unsourced.join(', '),
)

// A certification is either held or being worked towards. Held ones live in
// the profile and outlast `now`, which expires; listing one under learning as
// well had llms.txt telling a screening model it was still in progress.
const certResume = await readOr('dist/resume.html', 'utf8')
const certWhoami = T.run('whoami', data0).flatMap((n) => (n.t === 'kv' ? n.pairs : []))
const certMissing = data0.profile.certifications.filter(
  (c) =>
    !llmsTxt.includes(`- [${c.name}](${c.url})`) ||
    !certResume.includes(`href="${c.url}"`) ||
    !certWhoami.some(([k, v]) => k === 'certified' && v.text === c.name && v.href === c.url) ||
    data0.now.learning.some((l) => l.includes(c.name)),
)
check(
  'every certification held is linked to its credential in whoami, the résumé and llms.txt, and is not under learning',
  data0.profile.certifications.length > 0 && certMissing.length === 0,
  certMissing.map((c) => c.name).join(', ') || 'none listed',
)

/* ---- sitemap.xml ---- */

const sitemapXml = await readOr('dist/sitemap.xml', 'utf8')
check('dist ships sitemap.xml', sitemapXml.length > 0)
check(
  'the sitemap is a well-formed urlset',
  sitemapXml.startsWith('<?xml') &&
    sitemapXml.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">') &&
    sitemapXml.trimEnd().endsWith('</urlset>'),
)

const locs = [...sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])
check('the sitemap lists something', locs.length > 0)
check(
  'every sitemap URL is on the configured host',
  locs.every((l) => new URL(l).origin === SITE.origin),
  locs.filter((l) => new URL(l).origin !== SITE.origin).join(', '),
)
check(
  'no sitemap URL names the .html form the host redirects away from',
  !locs.some((l) => /\.html$/.test(l)),
  locs.filter((l) => /\.html$/.test(l)).join(', '),
)

// Both directions. A sitemap that misses a page is a page nobody finds; one
// that names a page that was never built is a 404 handed to a crawler, and
// enough of those and it stops trusting the file at all.
const indexable = builtPages
  .filter((f) => String(f) !== '404.html')
  .map((f) => {
    const u = '/' + String(f).split('\\').join('/')
    return u === '/index.html' ? '/' : u.replace(/\.html$/, '')
  })
const listed = new Set(locs.map((l) => new URL(l).pathname))
const unlisted = indexable.filter((p) => !listed.has(p))
const phantom = [...listed].filter((p) => !indexable.includes(p))
check('every page that was built is in the sitemap', unlisted.length === 0, unlisted.join(', '))
check('and the sitemap names nothing that was not', phantom.length === 0, phantom.join(', '))

check('the sitemap keeps the 404 out', !listed.has('/404'))

// The same rule the rest of the suite enforces on pages and URLs: staying
// hidden is the feature, and a sitemap is the most direct way to undo it.
check(
  'the sitemap keeps the hidden command and the dotfiles out',
  !sitemapXml.includes('cmatrix') && !sitemapXml.includes('.plan'),
)

/* ---- the social card ---- */

/**
 * Not a ranking signal, and not here for one. A link posted anywhere renders
 * as a card or as a bare URL, and which of those it is decides whether anyone
 * clicks it — which is the only lever the site itself has on ever being
 * linked to. The dimensions matter: platforms silently drop an image that is
 * the wrong shape, which looks exactly like having no image at all.
 */
const ogPng = await readOr('dist/og.png')
check('dist ships the social card', ogPng.length > 0, `${ogPng.length} bytes`)
const ogW = ogPng.length > 24 ? ogPng.readUInt32BE(16) : 0
const ogH = ogPng.length > 24 ? ogPng.readUInt32BE(20) : 0
check('the card is the 1200x630 every platform expects', ogW === 1200 && ogH === 630, `${ogW}x${ogH}`)

const SOCIAL = ['og:url', 'og:site_name', 'og:title', 'og:description', 'og:image', 'twitter:card']
const socialGaps = []
const ogUrlMismatch = []
const relativeCards = []
for (const f of builtPages) {
  const html = await readFile(`dist/${f}`, 'utf8')
  for (const k of SOCIAL) if (!html.includes(`"${k}"`)) socialGaps.push(`${f}:${k}`)

  const canon = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1]
  const ogUrl = html.match(/<meta property="og:url" content="([^"]+)"/)?.[1]
  if (canon !== ogUrl) ogUrlMismatch.push(`${f}: ${canon} vs ${ogUrl}`)

  const img = html.match(/<meta property="og:image" content="([^"]+)"/)?.[1] ?? ''
  if (!img.startsWith(SITE.origin)) relativeCards.push(`${f}: ${img}`)
}
check('every page carries the card tags', socialGaps.length === 0, socialGaps.join(', '))
check(
  'og:url and the canonical never disagree',
  ogUrlMismatch.length === 0,
  ogUrlMismatch.join(', '),
)
check(
  'og:image is absolute — a relative one resolves against the scraper, not the site',
  relativeCards.length === 0,
  relativeCards.join(', '),
)

// The description is the snippet under the link in a search result and the
// line under the card in a share. It used to be the first 155 characters of
// the output, which on /ls read "start here production · one AWS platform at
// Infocepts independent · source linked cat one for the write-up: the a…".
const badDescriptions = []
for (const f of builtPages) {
  const html = await readFile(`dist/${f}`, 'utf8')
  const d = (html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
  if (d.length > 160 || /…$/.test(d) || !/[.!?]$/.test(d)) badDescriptions.push(`${f}: ${d}`)
}
check(
  'every description is one finished sentence of 160 characters or less',
  badDescriptions.length === 0,
  badDescriptions.join('\n    '),
)

/* ---- what ships ---- */

const shipped = await Promise.all(builtPages.map(async (f) => [f, await readFile(`dist/${f}`, 'utf8')]))

// Template comments are for whoever edits the template. Written as HTML
// comments they were a third of every page's bytes, sent to every visitor.
const commented = shipped.filter(([, h]) => h.includes('<!--')).map(([f]) => f)
check('no page ships an HTML comment', commented.length === 0, commented.join(', '))

// A script placed after the layout lands after </html>, which a browser
// forgives and a validator does not.
const trailing = shipped.filter(([, h]) => h.trimEnd().slice(h.lastIndexOf('</html>')) !== '</html>').map(([f]) => f)
check('nothing is emitted after </html>', trailing.length === 0, trailing.join(', '))

// The footer says "no trackers". A request to a third party on every page view
// is one, whatever it is for.
const thirdParty = shipped.filter(([, h]) => /fonts\.(googleapis|gstatic)\.com/.test(h)).map(([f]) => f)
check('fonts are served from the site, not from Google', thirdParty.length === 0, thirdParty.join(', '))

// Pages serves everything max-age=0 by default, so each hashed bundle was
// revalidated on every view. The hash is the version; it can be cached forever.
const headersFile = await readOr('dist/_headers', 'utf8')
check(
  '_headers caches the hashed bundles as immutable',
  /^\/_astro\/\*\s*\n\s+Cache-Control:.*max-age=31536000.*immutable/m.test(headersFile),
  headersFile,
)

/* ---- the Person node ---- */

/**
 * The entity signal, and the reason any of this might move a search for the
 * name rather than for the site. "Rahim Mahat" is not a rare string: without
 * `sameAs` naming the LinkedIn and GitHub profiles, there is nothing tying
 * this site to the person a searcher meant, and the profile the engine already
 * trusts wins by default.
 *
 * It belongs on the pages that are about him and nowhere else, and every
 * mention has to carry the same @id or three pages describe three strangers.
 */
const ABOUT_HIM = ['index.html', 'resume.html', 'whoami.html']
const carrying = []
const ids = new Set()
let sameAs = []
let unparsed = []
for (const f of builtPages) {
  const html = await readFile(`dist/${f}`, 'utf8')
  const m = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)
  if (!m) continue
  carrying.push(String(f))
  let graph
  try {
    graph = JSON.parse(m[1])['@graph'] ?? []
  } catch {
    unparsed.push(String(f))
    continue
  }
  const person = graph.find((n) => n['@type'] === 'Person')
  if (person) {
    ids.add(person['@id'])
    sameAs = person.sameAs ?? []
  }
}
check('every ld+json block is valid JSON', unparsed.length === 0, unparsed.join(', '))
check(
  'the Person node is on the three pages that are about him',
  carrying.sort().join(', ') === ABOUT_HIM.join(', '),
  carrying.join(', '),
)
check('and all three mentions are one entity', ids.size === 1, [...ids].join(', '))
check(
  'the Person node names both profiles, which is what ties the name to the site',
  sameAs.some((u) => u.includes('linkedin.com')) && sameAs.some((u) => u.includes('github.com')),
  sameAs.join(', '),
)

// og:type says `profile` where a person is described and `website` elsewhere.
// A machine-readable claim that /theme is a biography is worse than a generic one.
const wrongType = []
for (const f of builtPages) {
  const html = await readFile(`dist/${f}`, 'utf8')
  const t = html.match(/<meta property="og:type" content="([^"]+)"/)?.[1]
  const expected = ABOUT_HIM.includes(String(f)) ? 'profile' : 'website'
  if (t !== expected) wrongType.push(`${f}: ${t}`)
}
check('og:type claims a profile only where one is described', wrongType.length === 0, wrongType.join(', '))

/* ---------------------------------------------------------------- */
/* headings                                                          */
/* ---------------------------------------------------------------- */

/**
 * Twelve of the thirteen pages used to render zero <h1> elements, including
 * /resume — the page the skip link goes to. Someone navigating by heading
 * arrived at a CV with nothing to navigate by, and it was invisible in every
 * check that only looked at whether a page rendered.
 *
 * The heading is the echoed command, so it is text that was already on the
 * page rather than a title invented to satisfy a validator. Three ways that
 * can regress: the h1 disappears, a second one appears, or the PS1 gets
 * swallowed into it.
 */
const headings = []
for (const f of builtPages) {
  // Astro ships HTML comments, and the ones in Shell.astro discuss the heading
  // by name. Strip them first or the source comment counts as a heading.
  const html = (await readFile(`dist/${f}`, 'utf8')).replace(/<!--[\s\S]*?-->/g, '')
  headings.push([String(f), [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)].map((m) => m[1])])
}

const headless = headings.filter(([, hs]) => hs.length === 0)
check('every built page declares an h1', headless.length === 0, headless.map(([f]) => f).join(', '))

const doubled = headings.filter(([, hs]) => hs.length > 1)
check('and never more than one', doubled.length === 0, doubled.map(([f]) => f).join(', '))

const lsHeading = headings.find(([f]) => f === 'ls.html')
check('a command page is headed by its command', lsHeading?.[1][0] === 'ls projects/', lsHeading?.[1].join(' | '))

const projectHeading = headings.find(([f]) => String(f).endsWith('ingest.html'))
check('a project page too', projectHeading?.[1][0] === 'cat projects/ingest', projectHeading?.[1].join(' | '))

const landingHeading = headings.find(([f]) => f === 'index.html')
check(
  'the landing page keeps the name as its heading',
  landingHeading?.[1][0] === 'Rahim Mahat',
  landingHeading?.[1].join(' | '),
)

// /resume is the skip link's target and the page for someone who wants none of
// the shell. It used to be every page's output pasted end to end: prompts,
// chips, and no heading below the h1 in 90 KB.
const resumeHtml = (await readFile('dist/resume.html', 'utf8')).replace(/<!--[\s\S]*?-->/g, '')
const resumeMain = resumeHtml.slice(resumeHtml.indexOf('<article class="cv">'), resumeHtml.indexOf('</article>'))
check(
  '/resume is navigable by section',
  ['Summary', 'Experience', 'Projects', 'Skills'].every((h) => resumeMain.includes(`<h2>${h}</h2>`)),
  [...resumeMain.matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]).join(', '),
)
const missingRoles = data0.roles.filter((r) => !resumeMain.includes(r.body))
check('and carries every role body, which no other page prints', missingRoles.length === 0, missingRoles.map((r) => r.title).join(', '))
check(
  'and none of the shell: no chips, no prompts',
  resumeMain.length > 0 && !resumeMain.includes('data-cmd') && !/>\$ /.test(resumeMain) && !resumeMain.includes('rahim@stdin'),
  'a command chip or a prompt line made it into the résumé',
)
const offResume = data0.projects.filter((p) => !resumeMain.includes(`href="/projects/${p.slug}"`))
check('every project is on it, linked to its write-up', offResume.length === 0, offResume.map((p) => p.slug).join(', '))

check(
  'the prompt is never read as the heading',
  headings.every(([, hs]) => hs.every((h) => !h.includes('rahim@stdin'))),
  'the PS1 is not what the page is called',
)

/*
 * It is a semantic claim, not a visual one — the line has to go on reading as
 * shell output. Without the reset a browser gives it 2em bold and a margin.
 *
 * Matched as a parsed rule rather than as a literal, because the minifier is
 * free to group these selectors with any others sharing the declaration, and
 * the claim under test is that the reset reaches both — not how it was
 * written down.
 */
const headingReset = cssNorm.match(/(?:^|})([^{}]*h1\.typed[^{}]*)\{([^}]*)\}/)
check(
  'the heading gives up every default a browser would give it',
  Boolean(headingReset) &&
    headingReset[1].includes('h1.typed') &&
    headingReset[1].includes('h1.line') &&
    headingReset[2].includes('font:inherit') &&
    headingReset[2].includes('margin:0'),
  headingReset ? `${headingReset[1]}{${headingReset[2]}}` : 'no rule resets h1.typed',
)

// And the session must not invent a second one: the echo the shell writes for
// each command it runs is a span, so a long session stays single-headed.
type(input, 'skills --tree')
submit(form)
await settle()
check(
  'a command run in the session adds no second heading',
  doc.querySelectorAll('h1').length === 1,
  `${doc.querySelectorAll('h1').length} after running a command`,
)

/* ---------------------------------------------------------------- */
/* the 404                                                           */
/* ---------------------------------------------------------------- */

/**
 * Without a top-level 404.html, Cloudflare Pages answers a missing route with
 * `200` and a bare host page. That is invisible in development — the dev
 * server has its own — and it fails in both directions at once: a crawler
 * indexes a page that says nothing, and a reader who dropped a character gets
 * a dead end.
 *
 * Verified by content rather than by status code, for the reason in CLAUDE.md:
 * Pages returns 200 with an HTML body for things that are not there, so a
 * status check reports success for a file that was never deployed.
 */
const notFound = builtPages.includes('404.html') ? await readFile('dist/404.html', 'utf8') : ''
check('dist ships a 404 page', notFound.length > 0, 'Pages serves a top-level 404.html and nothing else')

const notFoundHeading = headings.find(([f]) => f === '404.html')
check(
  'the 404 is headed by what went wrong',
  notFoundHeading?.[1][0] === '404 — no such file or directory',
  notFoundHeading?.[1].join(' | ') ?? 'no heading',
)

// It stands in for every missing path, so it cannot name the one that was
// asked for — and must not print a prompt suggesting anybody typed anything.
check(
  'the 404 claims no command was typed',
  !notFound.includes('class="typed"'),
  'one static file answers every missing path; it cannot echo one of them',
)

const waysOut = ['/whoami', '/ls', '/skills', '/git', '/now', '/contact'].filter(
  (href) => !notFound.includes(`href="${href}"`),
)
check('the 404 is a way back in, not a dead end', waysOut.length === 0, `missing: ${waysOut.join(', ')}`)

// The site used to say "every command is also a real URL" in three places
// while /grep and /clear were 404s. What it says now is a list, so check it.
const helpPage = (await readFile('dist/help.html', 'utf8')).replace(/<[^>]+>/g, '')
const unpagedSaid = helpPage.match(/\. ([a-z ]+?) depend on what you type/)?.[1].split(' and ') ?? []
check(
  'help names exactly the commands that have no page',
  unpagedSaid.length > 0 && unpagedSaid.every((n) => !builtPages.includes(`${n}.html`)) &&
    T.registry.filter((c) => !c.page && !c.hidden && c.name !== 'cat').every((c) => unpagedSaid.includes(c.name)),
  `help says: ${unpagedSaid.join(', ')}`,
)

// Trimming a project URL back to its parent is the natural guess, and there is
// no /projects page to land on.
const redirects = await readFile('dist/_redirects', 'utf8').catch(() => '')
check(
  '/projects redirects to the listing rather than the 404',
  /^\/projects\s+\/ls\s+308$/m.test(redirects) && builtPages.includes('ls.html'),
  redirects || 'no dist/_redirects',
)

check('the 404 is kept out of the index', /<meta name="robots" content="noindex"/.test(notFound))

// The inverse is the one that would actually hurt: noindex is a single
// attribute away from deindexing the whole site, and nothing else would notice.
const noindexed = []
for (const f of builtPages) {
  if (String(f) === '404.html') continue
  if ((await readFile(`dist/${f}`, 'utf8')).includes('name="robots"')) noindexed.push(String(f))
}
check('and it is the only page that is', noindexed.length === 0, noindexed.join(', '))

/* ---------------------------------------------------------------- */
/* the favicon set                                                   */
/* ---------------------------------------------------------------- */

/**
 * A missing favicon is invisible in every test that only reads HTML — the tab
 * just renders the browser's blank page glyph. These assert the files actually
 * ship and that every page points at them.
 */
const iconFiles = ['favicon.svg', 'favicon.ico', 'apple-touch-icon.png']
for (const f of iconFiles) {
  let bytes = 0
  try {
    bytes = (await readFile(`dist/${f}`)).length
  } catch {
    /* left at 0 — the check below reports it */
  }
  check(`dist ships ${f}`, bytes > 0, `${bytes} bytes`)
}

const iconRefs = [
  ['svg icon', '<link rel="icon" href="/favicon.svg"'],
  ['ico fallback', '<link rel="icon" href="/favicon.ico"'],
  ['apple touch icon', '<link rel="apple-touch-icon" href="/apple-touch-icon.png"'],
  ['theme colour', '<meta name="theme-color" content="#14161d"'],
]
for (const [label, needle] of iconRefs) {
  const missing = []
  for (const f of builtPages) {
    const html = await readFile(`dist/${f}`, 'utf8')
    if (!html.includes(needle)) missing.push(String(f))
  }
  check(`every page declares the ${label}`, missing.length === 0, missing.join(', '))
}

/* The .svg is hand-written and the raster set is generated, so the two can
   drift apart silently. Pin the geometry they are supposed to share. */
const svg = await readFile('dist/favicon.svg', 'utf8')
check('the svg mark uses the accent colour', svg.includes('#e8a33d'))
check('the svg tile uses the dark ground', svg.includes('#14161d'))
check(
  'the svg caret keeps the 1:2.17 ratio of .caret',
  svg.includes('width="7.68" height="16.64"'),
  svg.slice(0, 200),
)

/* ---------------------------------------------------------------- */
/* the crumbs on a phone                                             */
/* ---------------------------------------------------------------- */

/**
 * jsdom has no layout engine, so none of this can measure a rendered row.
 * What it can do is hold the *budget*: the row is only one line on a phone
 * because the labels are short enough to fit, and the thing that breaks that
 * is someone adding a seventh destination a year from now.
 */
const crumbDoc = new JSDOM(await readFile('dist/whoami.html', 'utf8')).window.document
const crumbLinks = [...crumbDoc.querySelectorAll('.crumbs a')]

check('the crumbs are a labelled nav', crumbDoc.querySelector('nav.crumbs[aria-label]') !== null)

/* The landing page prints this same list as a grid, with a line of explanation
   under each. Two copies of one nav is what this removes. */
const landingHtml = await readFile('dist/index.html', 'utf8')
check(
  'the landing page prints no crumb row',
  !landingHtml.includes('class="crumbs"'),
  'its own output already is the list of destinations',
)
const crumbless = []
for (const f of builtPages) {
  if (String(f) === 'index.html') continue
  const html = await readFile(`dist/${f}`, 'utf8')
  if (!html.includes('class="crumbs"')) crumbless.push(String(f))
}
check(
  'every other page keeps it — it is their only way around',
  crumbless.length === 0,
  crumbless.join(', '),
)

/**
 * Removing the crumbs from the landing page took its top spacing with them —
 * the row was the only thing holding the masthead off the viewport edge. These
 * hold the replacement in place.
 */
check(
  'the page is held off the top edge',
  cssNorm.includes('padding:44px24px96px'),
  'the body must not start at y=0 — nothing else provides that gap',
)
check('and on a phone too', cssNorm.includes('body{padding:28px16px72px'))

check(
  'the landing page carries the site mark',
  landingHtml.includes('class="sitemark"'),
  'it stands where the crumb row stands elsewhere',
)
const marked = []
for (const f of builtPages) {
  if (String(f) === 'index.html') continue
  const html = await readFile(`dist/${f}`, 'utf8')
  if (html.includes('class="sitemark"')) marked.push(String(f))
}
check('and no other page does — the crumbs hold that line', marked.length === 0, marked.join(', '))
check(
  'the mark reuses the caret, not a second shape',
  cssNorm.includes('.sitemark.blk{width:8px;height:15px;background:var(--accent)'),
)
check(
  'the mark stops blinking when motion is refused',
  cssNorm.includes('.sitemark.blk{animation:none'),
)
check(
  'the home crumb has a spoken name, not "tilde"',
  crumbLinks[0]?.getAttribute('aria-label') === 'home',
  crumbLinks[0]?.outerHTML,
)

/* JetBrains Mono advances 0.6em; the crumbs sit at 13px with 7px of padding
   a side. A 360px phone leaves 342px once the body padding and the row's
   negative margin are accounted for. */
const CH = 13 * 0.6
const PAD = 14
const BUDGET = 342
const mobileWidth = crumbLinks.reduce((total, a) => {
  const arg = a.querySelector('.crumb-arg')
  const shown = a.textContent.length - (arg ? arg.textContent.length : 0)
  return total + Math.max(shown * CH + PAD, a.getAttribute('href') === '/' ? 40 : 0)
}, 0)
check(
  `the crumbs fit one row on a 360px phone (${Math.round(mobileWidth)}px of ${BUDGET})`,
  mobileWidth <= BUDGET,
  'shorten a label or drop a destination',
)
check(
  'the argument halves are droppable',
  crumbDoc.querySelectorAll('.crumbs .crumb-arg').length === 2,
  `${crumbDoc.querySelectorAll('.crumbs .crumb-arg').length} found`,
)

/* The rules that make the above true live in the stylesheet, not the markup. */
check('the narrow breakpoint drops the argument halves', cssNorm.includes('.crumb-arg{display:none'))
check('the crumbs get a padded hit area', cssNorm.includes('.crumbsa{padding:10px7px'))
check('the home crumb gets a floor width', cssNorm.includes('min-width:40px'))


/* ---------------------------------------------------------------- */
/* the masthead hover scramble                                       */
/* ---------------------------------------------------------------- */

/**
 * jsdom has no layout, so every rect is zero and the distance maths would be
 * meaningless. Character boxes are faked to a fixed 30px grid, which makes the
 * falloff exactly predictable: with RADIUS 2.4 the ripple reaches two
 * characters either side of the pointer and no further.
 */
async function scrambleRun({ hover = true, reduced = false, clientX = 75 }) {
  const d2 = new JSDOM(await readFile('dist/index.html', 'utf8'), {
    url: 'https://rahim-stdin.pages.dev/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  })
  const w = d2.window

  w.matchMedia = (q) => ({
    matches: q.includes('hover') ? hover : reduced,
    addEventListener() {},
    removeEventListener() {},
  })

  const W = 30
  w.Element.prototype.getBoundingClientRect = function () {
    if (!this.classList?.contains('g')) return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }
    const i = [...this.parentElement.querySelectorAll('.g')].indexOf(this)
    return { left: i * W, right: i * W + W, width: W, top: 0, bottom: 60, height: 60 }
  }

  w.eval(code)
  const h1 = w.document.querySelector('.masthead .name')
  const before = w.document.querySelectorAll('.masthead .name .g').length

  w.__t.matrixName()

  const enter = new w.Event('pointerenter')
  enter.clientX = clientX
  enter.clientY = 30
  enter.pointerType = 'mouse'
  h1.dispatchEvent(enter)

  // Sample which characters ever light up across several TICK windows.
  const seen = new Set()
  for (let i = 0; i < 24; i++) {
    await new Promise((r) => w.setTimeout(r, 16))
    w.document.querySelectorAll('.masthead .name .g.on').forEach((el) => {
      seen.add([...el.parentElement.querySelectorAll('.g')].indexOf(el))
    })
  }

  return { w, h1, before, seen, chars: [...w.document.querySelectorAll('.masthead .name .g')] }
}

const run1 = await scrambleRun({})
check('the resting heading is not split', run1.before === 0)
check('hover splits the name into characters', run1.chars.length === 10, `${run1.chars.length} chars`)
check('the real name moves to aria-label', run1.h1.getAttribute('aria-label') === 'Rahim Mahat')
check(
  'the fragments are hidden from assistive tech',
  run1.h1.firstElementChild?.getAttribute('aria-hidden') === 'true',
)
check('the character under the pointer scrambles', run1.seen.has(2), [...run1.seen].join(','))
check(
  'the ripple falls off and never reaches the far end',
  ![5, 6, 7, 8, 9].some((i) => run1.seen.has(i)),
  `lit: ${[...run1.seen].sort((a, b) => a - b).join(',')}`,
)
check(
  'a scrambled character keeps its own box',
  run1.chars.every((c) => c.textContent.length === 1),
  'the letter must stay put; only the overlay changes',
)
check(
  'the overlay glyph is a font both faces actually ship',
  run1.chars.every((c) => !c.dataset.glyph || /^[A-Z0-9<>[\]{}/|=+*#%$&@?!;:~^]$/.test(c.dataset.glyph)),
)

const leave = new run1.w.Event('pointerleave')
run1.h1.dispatchEvent(leave)
await new Promise((r) => run1.w.setTimeout(r, 40))
check(
  'leaving restores every letter',
  run1.w.document.querySelectorAll('.masthead .name .g.on').length === 0,
)

const reducedRun = await scrambleRun({ reduced: true })
check('reduced motion refuses to split at all', reducedRun.chars.length === 0)

const touchRun = await scrambleRun({ hover: false })
check('a device without hover refuses too', touchRun.chars.length === 0)

/* ---------------------------------------------------------------- */
/* renderer parity — the load-bearing one                            */
/* ---------------------------------------------------------------- */

const data = data0

/**
 * Both sides are parsed and re-serialized by the same parser before comparison,
 * and whitespace-only text nodes carrying a newline are dropped.
 *
 * Comparing raw strings does not work and should not. The build-time renderer
 * escapes `'` and `<` inside attributes where the DOM serializer does not, and
 * it joins blocks with newlines that the live renderer never creates. None of
 * that is visible in a browser. The claim under test is that the two produce
 * the same document, not the same bytes — so the comparison is made on the
 * documents.
 */
const throughDom = (html) => {
  const d = doc.createElement('div')
  d.innerHTML = html

  const walk = doc.createTreeWalker(d, 4 /* SHOW_TEXT */)
  const drop = []
  while (walk.nextNode()) {
    if (/^\s*\n\s*$/.test(walk.currentNode.nodeValue)) drop.push(walk.currentNode)
  }
  for (const n of drop) n.remove()

  return d.innerHTML
}

const mismatches = []

function diff(label, nodes) {
    const staticSide = throughDom(T.renderStatic(nodes))

    const liveHost = doc.createElement('div')
    liveHost.append(...T.renderLive(nodes))
    const liveSide = throughDom(liveHost.innerHTML)

    if (staticSide !== liveSide) {
      const at = [...staticSide].findIndex((c, i) => c !== liveSide[i])
      mismatches.push(
        `${label} (diverges at ${at})\n      static: …${staticSide.slice(Math.max(0, at - 30), at + 70)}\n      live:   …${liveSide.slice(Math.max(0, at - 30), at + 70)}`,
      )
    }
}

for (const cmd of T.registry) diff(cmd.name, T.runForPage(cmd, data))

/**
 * And every project page, which this loop had never once reached.
 *
 * `runForPage` runs each registry command in its argument-free form, so `cat`
 * is exercised as bare `cat` — the usage error — and never as
 * `cat projects/<slug>`. Project pages are a third of the site and were
 * outside parity for as long as parity has existed. It went unnoticed because
 * nothing on them used an AST feature the two renderers could disagree about.
 * The repo row is the first: a kv value carrying a link appears nowhere else.
 */
for (const p of data.projects) diff(`cat projects/${p.slug}`, T.run(`cat projects/${p.slug}`, data))
// `grep` with a term is the one other output shape the argument-free loop never sees.
diff('grep <a stack term>', T.run(`grep ${data.projects[0].stack[0]}`, data))
// So does `sql`: a result table carries chips, links and NULLs that no page prints.
diff('sql <projects>', T.run('sql select slug, repo, failed from projects', data))
diff('sql <roles>', T.run('sql select * from roles', data))
diff('sudo hire', T.run('sudo hire rahim', data))
// And a pipe, which rebuilds its nodes from rows rather than passing them through.
diff('ls | grep | head', T.run(`ls | grep ${data.projects[0].slug} | head -3`, data))
diff('whoami | grep', T.run('whoami | grep a', data))
diff('git | head', T.run('git log --career | head -2', data))
check(
  'every command renders identically in both renderers',
  mismatches.length === 0,
  mismatches.join('\n    '),
)

/* ---------------------------------------------------------------- */
/* sudo — the other hidden command                                   */
/* ---------------------------------------------------------------- */

const hired = T.run('sudo hire rahim', data0)
check(
  'sudo hire rahim is granted, ends in every way to reach him, and says nothing was sent',
  hired.some((n) => n.tone === 'ok') &&
    [`mailto:${data0.profile.email}`, data0.profile.github, data0.profile.linkedin].every((h) =>
      hired.some((n) => n.t === 'table' && n.rows.flat().some((c) => c.href === h)),
    ) &&
    textOf(hired).includes('nothing was sent') &&
    JSON.stringify(T.run('sudo HIRE Rahim Mahat', data0)) === JSON.stringify(hired),
  textOf(hired),
)
const refusedSudo = ['sudo', 'sudo rm -rf /', 'sudo hire', 'sudo hire someone'].map((c) => T.run(c, data0))
check(
  'every other sudo is refused, and the refusal offers the one that works',
  refusedSudo.every(
    (out) =>
      out.some((n) => n.tone === 'fail') &&
      chipsOf(out).length === 1 &&
      !T.run(chipsOf(out)[0], data0).some((n) => n.tone === 'fail'),
  ),
)
check(
  'sudo stays out of help, the sitemap and llms.txt, and has no URL',
  !textOf(T.run('help', data0)).includes('sudo') &&
    !sitemapXml.includes('sudo') &&
    !llmsTxt.includes('sudo') &&
    T.pageFor('sudo hire rahim', []) === null,
)

/* ---------------------------------------------------------------- */
/* cmatrix — hidden, but not so hidden it cannot be reached          */
/* ---------------------------------------------------------------- */

/**
 * The bargain: absent from `help` and from every URL, but left in the one
 * candidate list that completion and did-you-mean both read. A secret the
 * prompt will not complete is a secret nobody finds; a secret `help` prints
 * is not one. The parity loop already runs it, because it is in the registry
 * and takes no arguments.
 */
const cmat = T.find('cmatrix')
check('cmatrix is registered', !!cmat)
check('cmatrix has no page of its own', cmat?.page === false, `page: ${cmat?.page}`)

const helpText = doc.createElement('div')
helpText.innerHTML = T.renderStatic(T.run('help', data0))
check(
  'help does not list the hidden command',
  !helpText.textContent.includes('cmatrix'),
)

check(
  'the prompt still completes it once you are typing toward it',
  T.suggest('cmat', data0).some((s) => s.value === 'cmatrix'),
  T.suggest('cmat', data0).map((s) => s.value).join(' | '),
)

const rainHost = doc.createElement('div')
rainHost.innerHTML = T.renderStatic(T.run('cmatrix', data0))
const rainEl = rainHost.querySelector('.rain')
check('cmatrix prints a rain block', !!rainEl)
check(
  'the rain is hidden from assistive tech',
  rainEl?.getAttribute('aria-hidden') === 'true',
)
check(
  'every column carries glyphs rather than an empty box',
  [...rainHost.querySelectorAll('.rain-col')].every((c) => c.textContent.trim().length > 0),
)

/**
 * The grid is seeded, not rolled. Two renderers handed the same node must
 * produce the same document, and Math.random() is the one way to make that
 * quietly untrue — it would pass a single parity run and fail in a browser.
 */
check(
  'the rain is seeded, not random',
  JSON.stringify(T.run('cmatrix', data0)) === JSON.stringify(T.run('cmatrix', data0)),
)

/**
 * The first cut of this was CSS alone — fixed glyphs under a moving gradient.
 * It passed every check above and still read as a lit band rather than as
 * rain, because what makes cmatrix cmatrix is the characters changing. So the
 * claim under test is not "something moves", it is "the glyphs are not the
 * ones we served".
 */
/** Column text with the newline nodes removed, so both sides compare alike. */
const flat = (h) => [...h.querySelectorAll('.rain-col')].map((c) => c.textContent.split(String.fromCharCode(10)).join('')).join('')

async function rainRun({ reduced = false, coarse = false } = {}) {
  const d3 = new JSDOM('<!doctype html><div id="h"></div>', {
    url: 'https://rahim-stdin.pages.dev/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  })
  const w = d3.window
  // Answers per query rather than returning one verdict to every question —
  // the module asks two now, and a stub that says yes to both would have the
  // reduced-motion run claiming to be a phone as well.
  w.matchMedia = (q) => ({
    matches: q.includes('reduce') ? reduced : q.includes('hover: none') ? coarse : false,
    addEventListener() {},
    removeEventListener() {},
  })
  w.eval(code)

  const host = w.document.getElementById('h')
  host.innerHTML = w.__t.renderStatic(w.__t.run('cmatrix', data0))
  const served = flat(host)

  w.__t.rain(host)
  return { w, host, served }
}

const still = await rainRun({ reduced: true })
check(
  'refused motion leaves the grid still rather than empty, and takes no screen',
  still.host.querySelector('.rain')?.dataset.lit === 'still' &&
    still.host.querySelectorAll('.rain-ch').length === 0 &&
    still.w.document.querySelector('.rain-full') === null,
)
still.w.close()

/**
 * The takeover. The served block is 36x12 because that is the only grid two
 * renderers can agree on; the one a visitor sees is sized from the window. So
 * the claim under test is that the thing painting is the window-sized one and
 * the thumbnail stood down — a regression to the box would pass every check
 * above it.
 */
const wet = await rainRun()
const sheet = await readFile('src/styles/theme.css', 'utf8')
const full = wet.w.document.querySelector('.rain-full')
const fullCols = full?.querySelectorAll('.rain-col').length ?? 0
const fullRows = full?.querySelector('.rain-col')?.querySelectorAll('.rain-ch').length ?? 0
check(
  'the rain takes the window rather than a 36x12 box',
  // 1024x768 in jsdom. Loose bounds: the point is that it scales with the
  // viewport, not that it agrees with one arithmetic.
  fullCols > 80 && fullRows > 30,
  `${fullCols} x ${fullRows} cells`,
)
check(
  'the served thumbnail stands down once the screen is taken',
  wet.host.querySelector('.rain')?.dataset.lit === 'full' &&
    /\.rain\[data-lit="full"\]\s*\{\s*display:\s*none/.test(sheet),
  wet.host.querySelector('.rain')?.dataset.lit,
)
check(
  'nothing behind the overlay scrolls while it is up',
  wet.w.document.documentElement.dataset.rain === 'on' &&
    /html\[data-rain\]\s*\{\s*overflow:\s*hidden/.test(sheet),
)
check(
  'the overlay says how to get out of it',
  (full?.querySelector('.rain-exit')?.textContent ?? '').includes('ctrl+c'),
  full?.querySelector('.rain-exit')?.textContent,
)

/**
 * The cell size is divided into the viewport to get the grid, so stating it in
 * two places is how the grid stops matching the screen. It was stated twice
 * once — `font-size: 14px` in the sheet against a 16 in the module — and the
 * overlay came up 77px short of the bottom of the window with nothing failing.
 * Neither renderer nor jsdom can see that, so what is checked is the invariant
 * that caused it: the module sets both, and the sheet sets neither.
 */
const fullRule = (sheet.match(/\.rain-full \{([^}]*)\}/)?.[1] ?? '').replace(/\/\*[^]*?\*\//g, '')
check(
  'the overlay cell size has exactly one owner',
  full.style.fontSize !== '' &&
    full.style.lineHeight !== '' &&
    !/font-size|line-height/.test(fullRule),
  `inline ${full.style.fontSize}/${full.style.lineHeight}, sheet declares ${fullRule.trim().split(';').filter((d) => /font-size|line-height/.test(d)).join(';') || 'neither'}`,
)

await new Promise((r) => wet.w.setTimeout(r, 500))
const litClasses = [...full.querySelectorAll('.rain-ch')].map((c) => c.className)
check(
  'a head and a trail are lit',
  litClasses.some((c) => c.includes('head')) && litClasses.some((c) => c.includes('warm')),
)

/**
 * And the streak is a fraction of the column rather than a fixed row count.
 * Seven rows was most of the served 36x12 block and a stub on a full screen,
 * which is what made the first cut read as thin — so the claim is about the
 * ratio, not about a number of rows.
 */
const longestRun = [...full.querySelectorAll('.rain-col')].reduce((best, col) => {
  let run = 0
  let max = 0
  for (const cell of col.querySelectorAll('.rain-ch')) {
    run = cell.className === 'rain-ch' ? 0 : run + 1
    if (run > max) max = run
  }
  return Math.max(best, max)
}, 0)
check(
  'a streak is a fraction of the column, not a fixed seven rows',
  longestRun > fullRows * 0.2,
  `longest lit run ${longestRun} of ${fullRows} rows`,
)

const served = flat(full)
await new Promise((r) => wet.w.setTimeout(r, 500))
check(
  'the glyphs cycle rather than sitting under a moving light',
  flat(full) !== served,
  'not one character changed in 500ms',
)

/**
 * The grid follows the window. On a desktop this is someone dragging a window
 * edge and barely worth having; on a phone it is rotating, and it is the soft
 * keyboard opening, which on Android takes a third of the window with it. A
 * grid built once against the wrong height is the 77px strip again.
 */
const narrowCols = full.querySelectorAll('.rain-col').length
Object.defineProperty(wet.w, 'innerWidth', { value: 1800, configurable: true })
Object.defineProperty(wet.w, 'innerHeight', { value: 1000, configurable: true })
wet.w.dispatchEvent(new wet.w.Event('resize'))
await new Promise((r) => wet.w.setTimeout(r, 400))
check(
  'the grid is rebuilt when the window changes size',
  full.querySelectorAll('.rain-col').length > narrowCols,
  `${narrowCols} columns at 1024 wide, ${full.querySelectorAll('.rain-col').length} at 1800`,
)

// A second grid stands the first one down, rather than leaving both painting.
wet.host.insertAdjacentHTML('beforeend', wet.w.__t.renderStatic(wet.w.__t.run('cmatrix', data0)))
wet.w.__t.rain(wet.host)
check(
  'only the newest grid keeps painting',
  wet.w.document.querySelectorAll('.rain-full').length === 1 &&
    wet.host.querySelectorAll('.rain[data-lit="full"]').length === 1 &&
    wet.host.querySelectorAll('.rain[data-lit="done"]').length === 1,
  `${wet.w.document.querySelectorAll('.rain-full').length} overlays`,
)

/**
 * And it gives the screen back. A full-screen takeover with no working exit is
 * not an easter egg, it is a visitor having to reload the page, so this drives
 * the real key rather than calling the teardown directly.
 */
wet.w.document.dispatchEvent(
  new wet.w.KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true }),
)
await new Promise((r) => wet.w.setTimeout(r, 1200))
check(
  'ctrl+c gives the screen back',
  wet.w.document.querySelector('.rain-full') === null &&
    wet.w.document.documentElement.dataset.rain === undefined &&
    wet.host.querySelectorAll('.rain[data-lit="done"]').length === 2,
  `${wet.w.document.querySelectorAll('.rain-full').length} overlays, data-rain ${wet.w.document.documentElement.dataset.rain}`,
)
wet.w.close()

/**
 * And the phone, which has no ^C, no escape and no `q`. It has a tap, the
 * overlay has taken the whole screen, so the tap is the exit — and the hint has
 * to name it, because an instruction to press a key that is not there is worse
 * than no instruction at all.
 */
const touch = await rainRun({ coarse: true })
const touchFull = touch.w.document.querySelector('.rain-full')
const touchHint = touchFull?.querySelector('.rain-exit')?.textContent ?? ''
check(
  'a touch device is told about the gesture it actually has',
  touchHint.includes('tap') && !touchHint.includes('ctrl'),
  touchHint,
)
touchFull.dispatchEvent(new touch.w.MouseEvent('click', { bubbles: true }))
await new Promise((r) => touch.w.setTimeout(r, 1200))
check(
  'and a tap gets it back out',
  touch.w.document.querySelector('.rain-full') === null &&
    touch.w.document.documentElement.dataset.rain === undefined,
  `${touch.w.document.querySelectorAll('.rain-full').length} overlays`,
)
touch.w.close()

/* ---------------------------------------------------------------- */
/* grep                                                              */
/* ---------------------------------------------------------------- */

/**
 * For the reader who arrives with a word instead of with time. What matters is
 * that it searches the write-ups and not only the fields `ls` prints, that it
 * does not match on the markup those write-ups are stored as, and that nothing
 * it offers as an example comes back empty.
 *
 * The body checks use a project whose text is set here. Asserting that some
 * real word appears in some real write-up would be a test of the content, and
 * would start failing the day a paragraph was reworded.
 */
const grepOut = (term, d = data0) => T.run(`grep ${term}`, d)
const grepRows = (term, d = data0) =>
  grepOut(term, d)
    .find((n) => n.t === 'table')
    ?.rows.map((r) => r[0].text) ?? []

const p0 = data0.projects[0]
const seeded = {
  ...data0,
  projects: [
    { ...p0, body: '<zxqvtag>the zxqvword and a zxqv pair</zxqvtag>', broke: '<p>plain</p>', fixed: '<p>plain</p>' },
    ...data0.projects.slice(1),
  ],
}

const stackTerm = p0.stack[0]
const withThatStack = data0.projects
  .filter((p) => p.stack.some((s) => s.toLowerCase().includes(stackTerm.toLowerCase())))
  .map((p) => p.slug)
const stackHits = grepRows(stackTerm)
check(
  'grep finds every project that lists a stack term',
  withThatStack.length > 0 && withThatStack.every((s) => stackHits.includes(s)),
  `${stackTerm}: stack says ${withThatStack.join(', ')}; grep returned ${stackHits.join(', ')}`,
)

check(
  'grep reads the write-up, not only what ls prints',
  JSON.stringify(grepRows('zxqvword', seeded)) === JSON.stringify([p0.slug]),
  grepRows('zxqvword', seeded).join(', ') || 'no rows',
)
check(
  'grep does not care about case',
  grepRows('ZXQVWORD', seeded).length === 1 && grepRows(stackTerm.toUpperCase()).length === stackHits.length,
)
check(
  'a quoted phrase is searched as a phrase',
  grepRows('"zxqv pair"', seeded).length === 1 && grepRows('"zxqv nope"', seeded).length === 0,
)
check(
  'grep does not match on the markup the write-ups are stored as',
  grepRows('zxqvtag', seeded).length === 0,
  grepRows('zxqvtag', seeded).join(', '),
)

const counted = grepOut(stackTerm).find((n) => n.t === 'line')?.text ?? ''
check(
  'the count grep prints is the number of rows under it',
  counted.startsWith(`${stackHits.length} of ${data0.projects.length} `),
  counted,
)

const miss = grepOut('zzzznope')
check(
  'a search with no hits says so and offers the full list',
  miss.some((n) => n.t === 'line' && n.tone === 'fail') &&
    miss.some((n) => n.t === 'cmds' && n.items.some((i) => i.name === 'ls projects/')) &&
    !miss.some((n) => n.t === 'table'),
)

// The examples are computed from the stacks. One that returned nothing would be
// the prompt recommending a dead end, and the label is a promise about the count.
const grepOffered = T.run('grep', data0).find((n) => n.t === 'cmds')?.items ?? []
const emptyExamples = grepOffered.filter((i) => {
  const rows = T.run(i.name, data0).find((n) => n.t === 'table')?.rows.length ?? 0
  return rows === 0 || i.label !== `${rows} projects`
})
check(
  'every search grep suggests returns what its label says',
  grepOffered.length > 0 && emptyExamples.length === 0,
  emptyExamples.map((i) => `${i.name} (${i.label})`).join(' | ') || `${grepOffered.length} examples`,
)

// Its output depends on what was typed, and a URL has to name one thing.
check(
  'grep has no page, no URL and no place in the sitemap',
  T.find('grep')?.page === false &&
    T.pageFor(`grep ${stackTerm}`, data0.projects.map((p) => p.slug)) === null &&
    !builtPages.some((f) => String(f).startsWith('grep')) &&
    !sitemapXml.includes('/grep'),
)
check(
  'help lists grep and the prompt completes it',
  T.run('help', data0)
    .find((n) => n.t === 'table')
    ?.rows.some((r) => r[0].text.startsWith('grep')) && T.suggest('gre', data0).some((s) => s.value === 'grep'),
  T.suggest('gre', data0).map((s) => s.value).join(' | '),
)
check(
  'ls tells a reader that grep exists',
  T.runForPage(T.find('ls'), data0).some((n) => n.t === 'line' && n.text.includes('grep')),
)

/* ---------------------------------------------------------------- */
/* sql                                                               */
/* ---------------------------------------------------------------- */

/**
 * A SELECT over the content. The checks compare each answer with the same
 * question asked of the data directly, so they hold whatever `src/content/`
 * contains — a count typed in here would be a test of the content.
 *
 * The parser is hand-written, which is the part most likely to be wrong, so
 * the last group feeds it things nobody should type and asks only that it
 * answers with an error rather than an exception.
 */
const sqlOut = (q, d = data0) => T.run(`sql ${q}`, d)
const sqlRows = (q, d = data0) => sqlOut(q, d).find((n) => n.t === 'table')?.rows ?? []
const sqlCol = (q, i = 0) => sqlRows(q).map((r) => r[i].text)
const sqlFails = (q) => sqlOut(q).some((n) => n.t === 'line' && n.tone === 'fail')

check(
  'select * returns every project, and every column',
  sqlRows('select * from projects').length === data0.projects.length &&
    sqlOut('select * from projects').find((n) => n.t === 'table')?.cols.includes('outcome'),
  `${sqlRows('select * from projects').length} rows`,
)

const personalSlugs = data0.projects.filter((p) => p.kind === 'personal').map((p) => p.slug)
check(
  'where filters to exactly the rows the data says',
  JSON.stringify(sqlCol("select slug from projects where kind = 'personal'")) === JSON.stringify(personalSlugs),
  sqlCol("select slug from projects where kind = 'personal'").join(', '),
)

const likeTerm = stackTerm.toUpperCase()
const withStack = data0.projects.filter((p) => p.stack.join(', ').toLowerCase().includes(stackTerm.toLowerCase()))
check(
  'like ignores case and = does not',
  sqlRows(`select slug from projects where stack like '%${likeTerm}%'`).length === withStack.length &&
    sqlOut("select slug from projects where kind = 'PERSONAL'").some((n) => n.t === 'line' && n.text === '0 rows'),
  `${likeTerm}: ${sqlRows(`select slug from projects where stack like '%${likeTerm}%'`).length} of ${withStack.length}`,
)

const newestTwo = [...data0.projects]
  .map((p) => p.started.toISOString().slice(0, 10))
  .sort()
  .reverse()
  .slice(0, 2)
check(
  'order by and limit do what they say',
  JSON.stringify(sqlCol('select date from projects order by date desc limit 2')) === JSON.stringify(newestTwo),
  sqlCol('select date from projects order by date desc limit 2').join(', '),
)

check(
  'count(*) is the number of rows, with and without a where',
  sqlCol('select count(*) from projects')[0] === String(data0.projects.length) &&
    sqlCol("select count(*) from projects where kind = 'personal'")[0] === String(personalSlugs.length),
  sqlCol('select count(*) from projects')[0],
)

check(
  'and, or and brackets combine the way they read',
  sqlRows("select slug from projects where kind = 'personal' or kind = 'work'").length === data0.projects.length &&
    sqlOut("select slug from projects where kind = 'personal' and kind = 'work'").some((n) => n.text === '0 rows') &&
    sqlRows("select slug from projects where (kind = 'work' or kind = 'personal') and size > 0").length ===
      data0.projects.length,
)

const currentRoles = data0.roles.filter((r) => r.end === null).length
check(
  'roles and skills are tables too, and is null finds the current role',
  sqlRows('select * from roles').length === data0.roles.length &&
    sqlRows('select title from roles where end is null').length === currentRoles &&
    sqlRows('select * from roles where end is not null').length === data0.roles.length - currentRoles &&
    sqlRows('select * from skills').length > 0,
  `${sqlRows('select * from roles').length} roles, ${sqlRows('select * from skills').length} skills`,
)

const noTable = sqlOut('select * from nope').find((n) => n.tone === 'fail')?.text ?? ''
const noColumn = sqlOut('select nope from roles').find((n) => n.tone === 'fail')?.text ?? ''
check(
  'an unknown table or column is answered with the ones that exist',
  ['projects', 'roles', 'skills'].every((t) => noTable.includes(t)) &&
    noColumn.includes('org') &&
    noColumn.includes('message'),
  `${noTable} | ${noColumn}`,
)

// A slug in a result is a way into the write-up, as it is in `ls`.
const slugCells = sqlRows('select slug, hook from projects').map((r) => r[0])
check(
  'a slug in a result runs the write-up it names',
  slugCells.length === data0.projects.length &&
    slugCells.every((c) => c.cmd && !T.run(c.cmd, data0).some((n) => n.t === 'line' && n.tone === 'fail')),
  slugCells
    .filter((c) => !c.cmd)
    .map((c) => c.text)
    .join(', '),
)

const garbage = [
  'select',
  'select from',
  'select * from',
  'select * projects',
  "select * from projects where kind = 'personal",
  'select * from projects where',
  'select * from projects where kind',
  'select * from projects where kind = ',
  'select * from projects limit -1',
  'select * from projects limit lots',
  'select * from projects order by',
  'select * from projects; drop table projects',
  'select slug,, title from projects',
  'select count(slug) from projects',
  'select * from projects where (kind = 1',
  'select * from projects where kind not 3',
  'update projects set kind = 1',
  '<script>alert(1)</script>',
  '%%%',
  `select * from projects where ${"kind = 'x' or ".repeat(900)}kind = 'y' and`,
]
const survived = garbage.filter((q) => {
  try {
    return sqlFails(q)
  } catch {
    return false
  }
})
check(
  'a query the grammar does not cover is an error message, never an exception',
  survived.length === garbage.length,
  `unhandled: ${garbage
    .filter((q) => !survived.includes(q))
    .map((q) => q.slice(0, 40))
    .join(' | ')}`,
)

const sqlOffered = T.run('sql', data0).find((n) => n.t === 'cmds')?.items ?? []
const emptySql = sqlOffered.filter((i) => T.run(i.name, data0).every((n) => n.t !== 'table'))
check(
  'every query sql suggests returns rows',
  sqlOffered.length >= 3 && emptySql.length === 0,
  emptySql.map((i) => i.name).join(' | ') || `${sqlOffered.length} examples`,
)

const describedTables = T.run('sql show tables', data0).find((n) => n.t === 'table')?.rows.map((r) => r[0]) ?? []
check(
  'show tables lists three, and each one can be described',
  describedTables.length === 3 && describedTables.every((c) => T.run(c.cmd, data0).some((n) => n.t === 'table')),
  describedTables.map((c) => c.text).join(', '),
)

// The page is the schema. A result depends on the query, and a URL names one thing.
check(
  'sql has a page for its schema and no URL for a result',
  builtPages.includes('sql.html') &&
    sitemapXml.includes('/sql<') &&
    T.pageFor('sql', []) === '/sql' &&
    T.pageFor('sql select * from roles', []) === null,
  `pageFor: ${T.pageFor('sql select * from roles', [])}`,
)
check(
  'help lists sql, the prompt completes it and ls mentions it',
  T.run('help', data0)
    .find((n) => n.t === 'table')
    ?.rows.some((r) => r[0].text.startsWith('sql')) &&
    T.suggest('sq', data0).some((s) => s.value === 'sql') &&
    T.runForPage(T.find('ls'), data0).some((n) => n.t === 'line' && n.text.includes('sql')),
)

/* ---------------------------------------------------------------- */
/* pipes                                                             */
/* ---------------------------------------------------------------- */

/**
 * `first | filter | filter`. What travels is rows, so a filtered listing is
 * still a listing: the check that matters most is that a slug which has been
 * through `grep` is still a chip that opens its write-up.
 *
 * Dim lines and chips are commentary and stay behind, which is what makes
 * `ls | wc -l` the number of projects rather than the number of lines printed.
 */
const piped = (cmd) => T.run(cmd, data0)
const pipedRows = (cmd) => piped(cmd).flatMap((n) => (n.t === 'table' ? n.rows : []))
const pipedText = (cmd) => piped(cmd).map((n) => n.text ?? '').join('|')
const pipedFail = (cmd) => piped(cmd).find((n) => n.t === 'line' && n.tone === 'fail')?.text ?? ''

check(
  'ls | wc -l is the number of projects, not of lines printed',
  pipedText('ls | wc -l') === String(data0.projects.length) && pipedText('ls | wc') === String(data0.projects.length),
  pipedText('ls | wc -l'),
)

const pipeSlug = data0.projects[data0.projects.length - 1].slug
const grepped = pipedRows(`ls | grep ${pipeSlug.toUpperCase()}`)
check(
  'a row that has been through grep is still a chip that runs',
  grepped.length >= 1 &&
    grepped.some((r) => r[0].text === pipeSlug && r[0].cmd === `cat projects/${pipeSlug}`) &&
    !T.run(grepped[0][0].cmd, data0).some((n) => n.tone === 'fail'),
  grepped.map((r) => r[0].text).join(', ') || 'no rows',
)
check(
  'grep -v keeps what does not match',
  pipedRows(`ls | grep -v ${pipeSlug}`).length === data0.projects.length - grepped.length,
  `${pipedRows(`ls | grep -v ${pipeSlug}`).length} rows`,
)

const lsOrder = pipedRows('ls | head -999').map((r) => r[0].text)
check(
  'head and tail take the rows they are asked for, in every spelling',
  JSON.stringify(pipedRows('ls | head -2').map((r) => r[0].text)) === JSON.stringify(lsOrder.slice(0, 2)) &&
    JSON.stringify(pipedRows('ls | head -n 2').map((r) => r[0].text)) === JSON.stringify(lsOrder.slice(0, 2)) &&
    JSON.stringify(pipedRows('ls | tail -1').map((r) => r[0].text)) === JSON.stringify(lsOrder.slice(-1)) &&
    lsOrder.length === data0.projects.length,
  pipedRows('ls | head -2')
    .map((r) => r[0].text)
    .join(', '),
)

const sortedSlugs = [...lsOrder].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
check(
  'sort orders the rows and -r reverses them',
  JSON.stringify(pipedRows('ls | sort').map((r) => r[0].text)) === JSON.stringify(sortedSlugs) &&
    JSON.stringify(pipedRows('ls | sort -r').map((r) => r[0].text)) === JSON.stringify([...sortedSlugs].reverse()),
  pipedRows('ls | sort')
    .map((r) => r[0].text)
    .join(', '),
)

check(
  'three stages chain, and sql pipes like anything else',
  pipedText('ls | sort | head -3 | wc -l') === '3' &&
    pipedRows('sql select slug, date from projects | head -1').length === 1 &&
    pipedText('sql select * from roles | wc -l') === String(data0.roles.length),
  pipedText('ls | sort | head -3 | wc -l'),
)

// Every output shape has rows in it somewhere: a record, a log, a tree, prose.
check(
  'records, logs, trees and write-ups all go down a pipe',
  pipedText('git log --career | wc -l') === String(data0.roles.length) &&
    piped('whoami | grep location').some((n) => n.t === 'kv' && n.pairs.length === 1) &&
    Number(pipedText('skills --tree | wc -l')) === T.run('sql select * from skills', data0).find((n) => n.t === 'table').rows.length &&
    Number(pipedText(`cat projects/${pipeSlug} | wc -l`)) > 5,
  `git ${pipedText('git log --career | wc -l')}, skills ${pipedText('skills --tree | wc -l')}`,
)

check(
  'a command that is not a filter is told so, and a non-command is not found',
  pipedFail('ls | cat').includes('does not read from a pipe') &&
    pipedFail('ls | nope').includes('command not found') &&
    piped('ls | cat').some((n) => n.t === 'line' && ['grep', 'head', 'tail', 'sort', 'wc'].every((f) => n.text.includes(f))),
  `${pipedFail('ls | cat')} | ${pipedFail('ls | nope')}`,
)

const brokenPipes = ['ls |', '| wc', 'ls | | wc', 'ls | head -x', 'ls | sort -z', 'ls | grep', 'ls | wc -c', 'nope | wc -l']
const pipeSurvived = brokenPipes.filter((c) => {
  try {
    return pipedFail(c) !== ''
  } catch {
    return false
  }
})
check(
  'a malformed pipe is an error message, never an exception',
  pipeSurvived.length === brokenPipes.length,
  `unhandled: ${brokenPipes.filter((c) => !pipeSurvived.includes(c)).join(' , ')}`,
)

// `wc -l` alone is not a typo for anything. It has nothing to read.
const loneOffers = ['head', 'tail', 'sort', 'wc'].map((f) => ({
  f,
  out: T.run(f, data0),
}))
check(
  'a filter typed alone says so and offers a pipe that works',
  loneOffers.every(
    ({ out }) =>
      out.some((n) => n.tone === 'fail' && n.text.includes('reads from a pipe')) &&
      out
        .find((n) => n.t === 'cmds')
        ?.items.every((i) => i.name.includes('|') && !T.run(i.name, data0).some((n) => n.tone === 'fail')),
  ),
  loneOffers
    .filter(({ out }) => !out.some((n) => n.t === 'cmds'))
    .map(({ f }) => f)
    .join(', '),
)

check(
  'a | inside quotes is a character, not a pipe',
  !pipedFail('grep "a|b"').includes('pipe') && pipedFail('grep "a|b"').includes('a|b'),
  pipedFail('grep "a|b"'),
)

check(
  'grep that matches nothing says so instead of printing an empty block',
  piped('ls | grep zzzznope').length === 1 && piped('ls | grep zzzznope')[0].tone === 'dim',
  JSON.stringify(piped('ls | grep zzzznope')),
)

// `ls | grep aws` is not what /ls shows.
check(
  'a piped command has no URL',
  T.pageFor('ls | wc -l', []) === null && T.pageFor('whoami | grep name', []) === null && T.pageFor('ls', []) === '/ls',
  String(T.pageFor('ls | wc -l', [])),
)

const helpLines = T.run('help', data0)
  .filter((n) => n.t === 'line')
  .map((n) => n.text)
  .join(' ')
const helpPipes = [...helpLines.matchAll(/`([^`]*\|[^`]*)`/g)].map((m) => m[1])
check(
  'help says commands pipe, and every pipe it shows runs',
  helpPipes.length >= 1 && helpPipes.every((c) => !T.run(c, data0).some((n) => n.tone === 'fail')),
  helpPipes.join(' , ') || 'no piped example in help',
)

/* ---------------------------------------------------------------- */
/* the boot log                                                      */
/* ---------------------------------------------------------------- */

/**
 * A fake boot sequence is theatre. These check it is not one: every number
 * printed has to match the thing it claims to have counted, or the line is a
 * prop and should not be on the site at all.
 */
/**
 * Read out of the build rather than out of the live document: `clear` empties
 * the block this lives in, and a guard that reads a DOM the session has been
 * driving is a guard that passes on an empty string.
 */
const indexHtml = await readFile('dist/index.html', 'utf8')
const bootOpen = indexHtml.indexOf('<script id="boot-log"')
const bootGt = bootOpen < 0 ? -1 : indexHtml.indexOf('>', bootOpen)
const bootEnd = bootGt < 0 ? -1 : indexHtml.indexOf('</script>', bootGt)
check('the landing page embeds a boot log', bootOpen >= 0 && bootEnd > bootGt)

const bootLines = bootEnd > 0 ? JSON.parse(indexHtml.slice(bootGt + 1, bootEnd)) : []
const bootText = bootLines.join(' | ')
check('the boot log is not empty', bootLines.length > 0, bootText)

check(
  'no other page carries it',
  !(await readFile('dist/whoami.html', 'utf8')).includes('boot-log'),
)

check(
  'no visitor without javascript is shown a machine booting',
  !indexHtml.includes('class="boot'),
)

check(
  'the boot log counts the projects that actually loaded',
  bootText.includes(`${data0.projects.length} projects`),
  bootText,
)
check(
  'and the roles',
  bootText.includes(`${data0.roles.length} roles`),
  bootText,
)

/**
 * The date is the day `now/` stops satisfying the staleness rule and the
 * build starts failing — the one line here that is a promise about the
 * future rather than a report about the present.
 */
const expiry = new Date(data0.now.updated.getTime() + 90 * 86_400_000)
const expiryYmd = expiry.toISOString().slice(0, 10)
check(
  'the boot log names the day now/ expires',
  bootText.includes(expiryYmd),
  `expected ${expiryYmd} in: ${bootText}`,
)

const pkgVersion = JSON.parse(await readFile('package.json', 'utf8')).version
check(
  'the version is the one in package.json',
  bootText.includes(`v${pkgVersion}`),
  `expected v${pkgVersion} in: ${bootText}`,
)

/* --- behaviour --- */

async function bootRun({ reduced = false } = {}) {
  const d4 = new JSDOM(await readFile('dist/index.html', 'utf8'), {
    url: 'https://rahim-stdin.pages.dev/',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  })
  const w = d4.window
  w.matchMedia = () => ({ matches: reduced, addEventListener() {}, removeEventListener() {} })
  w.eval(code)
  return w
}

const printed = (w) => w.document.querySelectorAll('.boot .boot-line').length

const first = await bootRun()
first.__t.bootSequence()

/**
 * It must not hold the prompt hostage: the call returns with the block
 * started and unfinished, the same bargain terminal/stream.ts makes.
 */
const immediately = printed(first)
await new Promise((r) => first.setTimeout(r, 900))
const eventually = printed(first)

check('the boot log plays on a first visit', eventually === bootLines.length, `${eventually} of ${bootLines.length}`)
check(
  'it prints over time rather than blocking on its own animation',
  immediately < eventually,
  `${immediately} -> ${eventually}`,
)

// Same window, so the flag it just wrote is still there.
first.document.querySelector('.boot')?.remove()
first.__t.bootSequence()
check(
  'it does not play again for someone who has already seen it',
  printed(first) === 0,
  `${printed(first)} lines on a repeat visit`,
)
first.close()

const stillBoot = await bootRun({ reduced: true })
stillBoot.__t.bootSequence()
check(
  'refused motion prints it whole instead of stepping',
  printed(stillBoot) === bootLines.length,
  `${printed(stillBoot)} of ${bootLines.length}`,
)
stillBoot.close()

const impatient = await bootRun()
impatient.__t.bootSequence()
impatient.document.dispatchEvent(new impatient.KeyboardEvent('keydown', { key: 'a', bubbles: true }))
check(
  'a keypress lands the rest at once',
  printed(impatient) === bootLines.length,
  `${printed(impatient)} of ${bootLines.length}`,
)
impatient.close()

check('nothing threw during the session', thrown.length === 0, thrown.map((e) => e.stack ?? String(e)).join('\n    '))

/* ---------------------------------------------------------------- */

const failed = results.filter((r) => !r.pass)
for (const r of results) {
  console.log(`  ${r.pass ? '✓' : '✗'} ${r.name}${r.pass || !r.detail ? '' : `\n    ${r.detail}`}`)
}
console.log(`\n${results.length - failed.length}/${results.length} shell checks passed.`)
if (failed.length) process.exit(1)
