import { THEME_KEY } from '../commands/theme'

/**
 * The one side effect the command layer is not allowed to perform itself.
 *
 * `commands/theme.ts` decides what the output says; this decides what the page
 * does. Keeping them apart is what lets the same command render identically on
 * the static /theme page, where there is no DOM to mutate.
 */

export type Theme = 'dark' | 'light'

export const currentTheme = (): Theme =>
  document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark'

export function applyTheme(arg?: string): Theme {
  const next: Theme =
    arg === 'light' || arg === 'dark' ? arg : currentTheme() === 'dark' ? 'light' : 'dark'

  wipe(next !== currentTheme(), () => {
    document.documentElement.setAttribute('data-theme', next)

    // Mobile browser chrome reads this; leaving it stale is the one visible way
    // a theme switch can look half-applied.
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', next === 'light' ? '#faf7f2' : '#14161d')
  })

  try {
    localStorage.setItem(THEME_KEY, next)
  } catch {
    // Private mode. The change still applies for this page; it just will not
    // survive a reload, which is a better outcome than refusing to switch.
  }

  return next
}

/**
 * Redraws the screen top to bottom, the way a CRT repaints, by handing the
 * change to the View Transitions API. The sweep itself is in theme.css.
 *
 * The browser snapshots the page and runs `change` a frame later, so nothing
 * after this call may read the theme back off the document. A browser without
 * the API, a visitor who refuses motion, and a switch to the theme already
 * showing all get the plain change: sweeping the same colours over themselves
 * would say something happened when nothing did.
 */
function wipe(changes: boolean, change: () => void): void {
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  if (!changes || still || typeof document.startViewTransition !== 'function') {
    change()
    return
  }
  // `ready` rejects when the sweep is skipped, by a hidden tab or a second
  // switch mid-sweep. `change` has still run, so there is nothing to handle.
  document.startViewTransition(change).ready.catch(() => {})
}
