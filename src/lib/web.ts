/**
 * Websites JARVIS can open for you, and the links it builds to them.
 *
 * The model never writes a URL. It names a site from the table below and,
 * optionally, what to search for; the address is assembled here, with the
 * query encoded by URLSearchParams. So a misheard query can only ever become a
 * strange search on eBay, never a link somewhere else.
 *
 * Opening happens in this page rather than through the bridge because this
 * page is already running in the user's Chrome. The bridge's own route to
 * Chrome (the extension socket) is absent on some setups — under WSL the
 * browser is on the Windows side and the socket never exists — and fetching
 * these sites from the bridge is not an option either: eBay answers any
 * non-browser request with 403 from its bot protection.
 */

import { desktop, type DesktopApi } from './desktop'

export type SiteKey = 'google' | 'google_images' | 'ebay_uk'

type Site = { label: string; home: string; search: string; param: string; extra?: Record<string, string> }

export const SITES: Record<SiteKey, Site> = {
  google: { label: 'Google', home: 'https://www.google.co.uk/', search: 'https://www.google.co.uk/search', param: 'q' },
  google_images: {
    label: 'Google Images',
    home: 'https://images.google.co.uk/',
    search: 'https://www.google.co.uk/search',
    param: 'q',
    extra: { tbm: 'isch' },
  },
  ebay_uk: { label: 'eBay UK', home: 'https://www.ebay.co.uk/', search: 'https://www.ebay.co.uk/sch/i.html', param: '_nkw' },
}

/** Long enough for any spoken part description; short enough to be one. */
const MAX_QUERY = 200

export type WebLink = { site: SiteKey; label: string; url: string; query: string | null }

/** Control characters out, whitespace collapsed, length capped. Null if nothing is left. */
export function cleanQuery(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const q = raw.replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_QUERY).trim()
  return q || null
}

/**
 * The link for a request from the bridge. The request is model output, so it
 * is parsed strictly: an unknown site is null rather than a guess.
 */
export function buildLink(raw: unknown): WebLink | null {
  if (!raw || typeof raw !== 'object') return null
  const { site, query } = raw as { site?: unknown; query?: unknown }
  if (typeof site !== 'string' || !Object.hasOwn(SITES, site)) return null
  const key = site as SiteKey
  const def = SITES[key]
  const q = cleanQuery(query)
  if (!q) return { site: key, label: def.label, url: def.home, query: null }
  const params = new URLSearchParams({ ...def.extra, [def.param]: q })
  return { site: key, label: `${def.label}: ${q}`, url: `${def.search}?${params}`, query: q }
}

/**
 * Try to open the link in a new tab.
 *
 * A voice command carries no click, so Chrome's pop-up blocker usually stops
 * this unless the user has allowed pop-ups for this site; a blocked open
 * returns null. Not 'noopener' in the features: with it, window.open returns
 * null even on success and blocking could not be told apart. The opener is
 * cut by hand instead, which is what noopener would have done.
 */
export function openInNewTab(
  url: string,
  open: typeof window.open = window.open.bind(window),
  shell: Pick<DesktopApi, 'openExternal'> | null = desktop(),
): boolean {
  // The desktop app has no tabs: the link goes to the default browser through
  // the shell, which has no pop-up blocker to refuse it. The main process only
  // opens http(s), and every link here is built by buildLink, so it is.
  if (shell) {
    void shell.openExternal(url)
    return true
  }
  try {
    const w = open(url, '_blank')
    if (!w) return false
    try {
      w.opener = null
    } catch {
      /* the browser refused the assignment; the tab opened all the same */
    }
    return true
  } catch {
    return false
  }
}

/** What the model is told happened. Every word may be spoken, so no URLs. */
export function describeOpen(link: WebLink, opened: boolean): string {
  const what = link.query ? `the ${SITES[link.site].label} search for "${link.query}"` : SITES[link.site].label
  return opened
    ? `Opened ${what} in a new browser tab.`
    : `The browser blocked the new tab, so ${what} was NOT opened automatically. ` +
        'A clickable link is on screen beside your answer. Tell the user to click it, ' +
        'and that allowing pop-ups for this page lets you open sites directly.'
}

/**
 * "Open eBay", answered without asking Claude.
 *
 * Measured, opening a site through the model took two model calls and about
 * five seconds for a request with exactly one possible meaning. When the whole
 * utterance is one of these commands and nothing else, it is routed straight
 * to buildLink — the same validated table, the same encoding — and the model
 * is never involved. Anything more ("search eBay for a turbo and tell me the
 * cheapest", "open eBay and Google") does not match and goes to the model as
 * before, because only the model can do the rest of it.
 *
 * Patterns are anchored at both ends on purpose. Matching a command somewhere
 * inside a sentence is how a question about eBay becomes a tab nobody wanted.
 */
const SITE_WORDS: { re: string; site: SiteKey }[] = [
  { re: 'e-?bay(?: uk| u\\.k\\.| united kingdom| \\.co\\.uk)?', site: 'ebay_uk' },
  { re: 'google images|google image search|google pictures', site: 'google_images' },
  { re: 'google', site: 'google' },
]
const SITE_ALT = SITE_WORDS.map((s) => `(?:${s.re})`).join('|')

const POLITE_HEAD = "(?:(?:can|could|would|will) you\\s+)?(?:please\\s+)?"
const POLITE_TAIL = "(?:\\s+(?:please|for me|now|thanks|thank you))*"
const OPEN_VERB = '(?:open(?: up)?|go to|bring up|pull up|load|launch|show me)'
const SEARCH_VERB = '(?:search|look up|find|look for)'

const OPEN_SITE = new RegExp(`^${POLITE_HEAD}${OPEN_VERB}\\s+(${SITE_ALT})${POLITE_TAIL}$`, 'i')
const SEARCH_SITE_FOR = new RegExp(`^${POLITE_HEAD}${SEARCH_VERB}\\s+(?:on\\s+)?(${SITE_ALT})\\s+for\\s+(.+?)${POLITE_TAIL}$`, 'i')
const SEARCH_FOR_ON_SITE = new RegExp(`^${POLITE_HEAD}${SEARCH_VERB}\\s+(?:for\\s+)?(.+?)\\s+on\\s+(${SITE_ALT})${POLITE_TAIL}$`, 'i')
const PICTURES_OF = new RegExp(
  `^${POLITE_HEAD}(?:show me|find|get me)\\s+(?:some\\s+)?(?:pictures|photos|images)\\s+of\\s+(.+?)\\s+(?:online|on google)${POLITE_TAIL}$`,
  'i',
)

/**
 * A query that asks for more than a search. These are the model's: it has to
 * read, compare or answer, and a tab cannot.
 */
const MORE_THAN_A_SEARCH = /\b(?:and|then|tell me|let me know|which|what|why|how|cheapest|best|compare|price of|cost)\b|[?]/i

function siteOf(word: string): SiteKey | null {
  const w = word.trim()
  for (const s of SITE_WORDS) if (new RegExp(`^(?:${s.re})$`, 'i').test(w)) return s.site
  return null
}

/**
 * The open_website request a plain command stands for, or null when it is not
 * one. The result goes through buildLink exactly as a model's request would.
 */
export function matchOpenCommand(said: string): { site: SiteKey; query?: string } | null {
  const text = said.trim().replace(/[.!]+$/, '').replace(/\s+/g, ' ')
  if (!text) return null
  let m = OPEN_SITE.exec(text)
  if (m) {
    const site = siteOf(m[1])
    return site ? { site } : null
  }
  let site: SiteKey | null = null
  let query = ''
  if ((m = SEARCH_SITE_FOR.exec(text))) {
    site = siteOf(m[1])
    query = m[2]
  } else if ((m = SEARCH_FOR_ON_SITE.exec(text))) {
    site = siteOf(m[2])
    query = m[1]
  } else if ((m = PICTURES_OF.exec(text))) {
    site = 'google_images'
    query = m[1]
  }
  if (!site) return null
  const q = cleanQuery(query)
  if (!q || MORE_THAN_A_SEARCH.test(q)) return null
  return { site, query: q }
}

/** What JARVIS says having opened it himself. In the persona: success unframed, failure as a fact. */
export function spokenOpen(link: WebLink, opened: boolean): string {
  const what = link.query ? `The ${SITES[link.site].label} search for ${link.query}` : SITES[link.site].label
  return opened
    ? `${what} is open, sir.`
    : "I'm afraid the browser blocked the new tab. The link is on screen, sir."
}
