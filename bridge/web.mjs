import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'

/**
 * The web, as far as this bridge is concerned: opening sites for the user, and
 * noticing when a site has refused us.
 *
 * `open_website` opens a site in the Chrome the interface is running in. The
 * model names the site and the search; the browser builds the address from a
 * fixed table (src/lib/web.ts), tries a new tab, and always leaves a link in
 * the conversation, because a voice command carries no click and Chrome's
 * pop-up blocker is entitled to refuse it.
 *
 * Why not fetch these sites from here: eBay answers every non-browser request
 * with 403 from its Akamai bot protection, and search engines do the same or
 * worse. That refusal is the site's decision, and the honest response is to
 * send the user there rather than to look more like a browser.
 */

const SITES = ['google', 'google_images', 'ebay_uk']

const DESCRIPTION = `Open a website, or a search on it, in a new tab of the user's Chrome.

Use this whenever the user says to open or search a site you can name here:
- ebay_uk — eBay UK. With a query, an eBay UK search for that part.
- google — Google search.
- google_images — Google image search, for pictures of a part or component.

Pass only the words to search for; the address is built for you. Leave the
query out to open the site's home page.

The result says whether the tab actually opened. If it was blocked, a link is
on screen instead: say so and tell them to click it. Never claim a tab opened
unless the result says it did. This opens a page for the user to look at; it
does not read the page and gives you no results.`

/**
 * @param {(kind: string, args: object, timeoutMs?: number) => Promise<any>} ask
 * @param {() => string | null} currentTurn
 */
export function webServer(ask, currentTurn) {
  return createSdkMcpServer({
    name: 'jarvis_web',
    version: '1.0.0',
    instructions: 'Opens Google, Google Images and eBay UK in the user\'s browser. Use `open_website`.',
    alwaysLoad: true,
    tools: [
      tool(
        'open_website',
        DESCRIPTION,
        {
          site: z.enum(SITES).describe('Which site.'),
          query: z
            .string()
            .optional()
            .catch(undefined)
            .describe('What to search for, in plain words, e.g. "BMW 320d turbocharger".'),
        },
        async ({ site, query }) => {
          try {
            const reply = await ask('open_link', { request: { site, query }, turn: currentTurn() }, 8_000)
            if (reply?.error || typeof reply?.summary !== 'string') throw new Error(reply?.error || 'no answer')
            return { content: [{ type: 'text', text: reply.summary }] }
          } catch (err) {
            console.warn('[jarvis] open_website:', err?.message ?? err)
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: `Nothing was opened: ${err?.message ?? err}. Tell the user the site could not be opened.`,
                },
              ],
            }
          }
        },
      ),
    ],
  })
}

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

/** Names people say, for hosts they will recognise. */
const KNOWN_HOSTS = [
  [/(^|\.)ebay\.co\.uk$/, 'eBay UK'],
  [/(^|\.)ebay\.[a-z.]+$/, 'eBay'],
  [/(^|\.)google\.[a-z.]+$/, 'Google'],
  [/(^|\.)bing\.com$/, 'Bing'],
  [/(^|\.)duckduckgo\.com$/, 'DuckDuckGo'],
]

const STATUS_TEXT = {
  401: 'needs credentials',
  402: 'needs a paid plan',
  403: 'refused automated access',
  407: 'needs proxy credentials',
  429: 'is rate limiting requests',
  451: 'is unavailable for legal reasons',
}

/**
 * How WebFetch words a refusal, captured from the SDK: "The server returned
 * HTTP 403 Forbidden." Matched as a whole, at the start, because a page that
 * merely begins by discussing a 403 is a page the model did receive.
 */
const WEBFETCH_REFUSAL = /^\s*The server returned HTTP (401|402|403|407|429|451)\b/i

/** "HTTP 403", "status 403", "403 Forbidden" — but not any three digits. */
const STATUS_PATTERN =
  /\b(?:HTTP(?:\/[\d.]+)?|status(?: code)?)[\s:]*(401|402|403|407|429|451)\b|\b(401|402|403|407|429|451)\s+(?:Forbidden|Unauthori[sz]ed|Payment Required|Proxy Authentication Required|Too Many Requests|Unavailable For Legal Reasons)\b/i

const CREDENTIALS_PATTERN =
  /\b(?:(?:missing|invalid|no|bad|expired|incorrect|revoked)\s+(?:api[ _-]?key|token|credentials)|api[ _-]?key\s+(?:is\s+)?(?:missing|invalid|required|not (?:set|found|provided))|unauthori[sz]ed|authentication (?:failed|required)|not authenticated)\b/i

const QUOTA_PATTERN = /\b(quota|rate[ -]?limit|too many requests|credits? (?:exhausted|exceeded)|usage limit)\b/i

/** Our own servers never talk to the web. */
const OWN_SERVERS = new Set(['jarvis', 'jarvis_ui', 'jarvis_auto', 'jarvis_eyes', 'jarvis_web'])

function resultText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
}

function serviceFor(toolName, input) {
  const raw = typeof input?.url === 'string' ? input.url : null
  if (raw) {
    try {
      const host = new URL(raw).hostname.toLowerCase()
      const known = KNOWN_HOSTS.find(([re]) => re.test(host))
      return { service: known ? known[1] : host, host }
    } catch {
      /* not a URL — fall through to the tool's own name */
    }
  }
  if (toolName === 'WebSearch') return { service: 'Claude web search', host: null }
  if (toolName === 'WebFetch') return { service: 'WebFetch', host: null }
  const server = toolName.startsWith('mcp__') ? toolName.split('__')[1] : toolName
  return { service: server, host: null }
}

/**
 * Whether a tool result is a web service turning us away, and which one.
 *
 * Deliberately narrow. Only tools that reach the network are read, a page of
 * search results that merely mentions "403" is not a refusal, and for anything
 * but WebFetch — whose refusals open with the status — the tool has to have
 * reported an error first.
 *
 * @returns {{ service: string, host: string | null, status: number | null, reason: string, detail: string } | null}
 */
export function deniedService(toolName, input, content, isError) {
  if (typeof toolName !== 'string') return null
  const server = toolName.startsWith('mcp__') ? toolName.split('__')[1] : null
  const webTool = toolName === 'WebFetch' || toolName === 'WebSearch' || (server && !OWN_SERVERS.has(server))
  if (!webTool) return null

  const text = resultText(content)
  let status = null
  if (toolName === 'WebFetch') {
    // Anything else counts only when the tool itself said it failed.
    const m = text.match(WEBFETCH_REFUSAL) ?? (isError ? text.match(STATUS_PATTERN) : null)
    status = m ? Number(m[1] ?? m[2]) : null
    if (!status) return null
  } else {
    if (!isError) return null
    const m = text.match(STATUS_PATTERN)
    status = m ? Number(m[1] ?? m[2]) : null
  }

  const credentials = CREDENTIALS_PATTERN.test(text)
  const quota = QUOTA_PATTERN.test(text)
  if (!status && !credentials && !quota && toolName !== 'WebSearch') return null

  const { service, host } = serviceFor(toolName, input)
  const reason = status
    ? STATUS_TEXT[status]
    : credentials
      ? 'needs credentials'
      : quota
        ? 'is out of quota or rate limiting requests'
        : 'failed'
  return {
    service,
    host,
    status,
    reason,
    detail: text.replace(/\s+/g, ' ').trim().slice(0, 200),
  }
}
