import type { Out } from '../render/ast'

export interface Profile {
  name: string
  handle: string
  role: string
  years: string
  location: string
  /** How he works, not where he sits. Printed by whoami, beside location. */
  availability: string
  timezone: string
  stack: string[]
  /** HTML. The one paragraph that runs in the serif. */
  bio: string
  email: string
  github: string
  linkedin: string
  /** Earned only. One being worked towards belongs in `now`, under learning. */
  /** `url` is the issuer's verification page, so the claim can be checked. */
  certifications: { name: string; url: string }[]
}

export interface Project {
  slug: string
  title: string
  summary: string
  /** The result in one table cell. What `ls` and `grep` print beside the name. */
  hook: string
  /** Listed under "start here". */
  featured: boolean
  order: number
  started: Date
  stack: string[]
  throughput: string
  latency: string
  broke: string
  fixed: string
  kind: 'work' | 'personal'
  failed: boolean
  repo?: string
  /** The write-up, as HTML. Resolved from markdown in data/site.ts. */
  body: string
  /** Byte length of the write-up as written, in markdown. Powers `ls` size. */
  size: number
}

export interface Role {
  id: string
  org: string
  title: string
  start: Date
  end: Date | null
  location: string
  message: string
  body: string
}

export interface NowData {
  updated: Date
  building: string[]
  reading: string[]
  learning: string[]
  body: string
}

export interface SiteData {
  profile: Profile
  projects: Project[]
  roles: Role[]
  now: NowData
}

export interface Ctx {
  /** Positional arguments, e.g. ["projects/kafka-ingest"] for `cat projects/...`. */
  args: string[]
  /** `--tree` -> { tree: true }, `--since=2023` -> { since: "2023" }. */
  flags: Record<string, string | boolean>
  /**
   * Everything after the command name, exactly as typed. `args` is split on
   * whitespace and reads `-1` as a flag, which is right for a shell command
   * and wrong for a query with a quoted string in it.
   */
  raw: string
  data: SiteData
}

export interface Command {
  name: string
  aliases?: string[]
  /** One line. Powers `help`, tab completion, and the did-you-mean list. */
  summary: string
  /** Shown by `help`. Omit when the command takes no arguments. */
  usage?: string
  /**
   * Whether this command has a fixed output worth a static page at /<name>.
   * `cat` is false because its output depends on an argument — its pages are
   * generated from the projects collection instead.
   */
  page: boolean
  /**
   * Kept out of `help` and out of any URL, but left in the candidate list —
   * completion and the did-you-mean fallback read one list on purpose, and
   * a command the prompt completes but the shell disowns is worse than a
   * secret nobody finds.
   */
  hidden?: boolean
  /**
   * The page shows the argument-free form and nothing else. With arguments the
   * output is some other thing, and it gets no URL rather than borrowing this one.
   */
  bareOnly?: boolean
  /** Default argv used when rendering the static page, e.g. ["projects/"]. */
  pageArgs?: { args?: string[]; flags?: Record<string, string | boolean> }
  run(ctx: Ctx): Out[]
}
