#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'

const AI_BOTS = [
  'GPTBot',
  'ChatGPT-User',
  'OAI-SearchBot',
  'ClaudeBot',
  'Claude-Web',
  'anthropic-ai',
  'PerplexityBot',
  'Perplexity-User',
  'Google-Extended',
  'Applebot-Extended',
  'CCBot',
  'Bytespider',
  'Amazonbot',
  'meta-externalagent',
  'meta-externalfetcher',
  'Diffbot',
  'cohere-ai',
  'cohere-training-data-crawler',
  'YouBot',
  'Timpibot',
  'ImagesiftBot',
]

const CF_EMAIL = process.env.CLOUDFLARE_API_EMAIL
const CF_KEY = process.env.CLOUDFLARE_API_KEY

function normalizeUrl(input: string): string {
  const url = /^https?:\/\//i.test(input) ? input : `https://${input}`
  return url.replace(/\/+$/, '')
}

async function fetchText(url: string): Promise<{ status: number; finalUrl: string; body: string | null }> {
  try {
    const res = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'ai-visibility-mcp/0.1' } })
    const body = res.ok ? await res.text() : null
    return { status: res.status, finalUrl: res.url, body }
  } catch (err: any) {
    return { status: 0, finalUrl: url, body: null }
  }
}

function parseRobotsBlocks(robots: string): { agent: string; disallowedRoot: boolean }[] {
  const lines = robots.split('\n').map((l) => l.trim())
  const results: { agent: string; disallowedRoot: boolean }[] = []
  let currentAgents: string[] = []
  let pendingDisallowRoot = false

  const flush = () => {
    for (const a of currentAgents) {
      results.push({ agent: a, disallowedRoot: pendingDisallowRoot })
    }
    currentAgents = []
    pendingDisallowRoot = false
  }

  for (const raw of lines) {
    const line = raw.split('#')[0].trim()
    if (!line) continue
    const [rawKey, ...rest] = line.split(':')
    const key = rawKey.trim().toLowerCase()
    const value = rest.join(':').trim()
    if (key === 'user-agent') {
      if (currentAgents.length && !currentAgents.includes(value)) {
        // new block starting — but only flush if we already saw a directive for the prior block
      }
      currentAgents.push(value)
    } else if (key === 'disallow') {
      if (value === '/' || value === '') {
        if (value === '/') pendingDisallowRoot = true
      }
    } else if (key === 'allow') {
      // explicit allow after disallow / doesn't clear root block by itself; leave as-is
    } else {
      flush()
    }
  }
  flush()
  return results
}

async function checkVisibility(rawUrl: string): Promise<string> {
  const base = normalizeUrl(rawUrl)
  const lines: string[] = [`# AI visibility check for ${base}`]

  const robots = await fetchText(`${base}/robots.txt`)
  if (!robots.body) {
    lines.push(`\n## robots.txt\nNot reachable (HTTP ${robots.status}). No explicit bot rules — crawlers default to allowed.`)
  } else {
    const blocks = parseRobotsBlocks(robots.body)
    const blockedBots = AI_BOTS.filter((bot) =>
      blocks.some((b) => b.agent.toLowerCase() === bot.toLowerCase() && b.disallowedRoot)
    )
    const wildcardBlocked = blocks.some((b) => b.agent === '*' && b.disallowedRoot)
    lines.push(`\n## robots.txt (${robots.finalUrl})`)
    if (wildcardBlocked) {
      lines.push('User-agent: * is Disallow: / — the entire site is blocked from ALL crawlers, including AI ones.')
    } else if (blockedBots.length) {
      lines.push(`Blocked AI bots (Disallow: /): ${blockedBots.join(', ')}`)
      lines.push('These crawlers will not fetch any page on this site, regardless of any Content-Signal or llms.txt present.')
    } else {
      lines.push('No named AI bots found with a root Disallow. AI crawlers are not blocked by robots.txt.')
    }
    const signalLine = robots.body.split('\n').find((l) => /^content-signal:/i.test(l.trim()))
    if (signalLine) lines.push(`Content-Signal directive present: ${signalLine.trim()}`)
  }

  const llms = await fetchText(`${base}/llms.txt`)
  lines.push(`\n## llms.txt`)
  if (llms.body && llms.finalUrl.replace(/\/+$/, '').endsWith('/llms.txt')) {
    lines.push(`Present (HTTP ${llms.status}) at ${llms.finalUrl}.`)
    lines.push('```\n' + llms.body.slice(0, 2000) + '\n```')
  } else {
    lines.push(`Not found as a real file — request either failed or fell through to a catch-all route (final URL: ${llms.finalUrl}). Treat as ABSENT.`)
  }

  return lines.join('\n')
}

async function cfRequest(pathSuffix: string): Promise<any> {
  if (!CF_EMAIL || !CF_KEY) {
    throw new Error('CLOUDFLARE_API_EMAIL and CLOUDFLARE_API_KEY env vars are required for Cloudflare tools.')
  }
  const res = await fetch(`https://api.cloudflare.com/client/v4${pathSuffix}`, {
    headers: {
      'X-Auth-Email': CF_EMAIL,
      'X-Auth-Key': CF_KEY,
      'Content-Type': 'application/json',
    },
  })
  const json: any = await res.json()
  if (!json.success) {
    throw new Error(`Cloudflare API error: ${JSON.stringify(json.errors)}`)
  }
  return json.result
}

async function cloudflareAiBotAudit(domain: string): Promise<string> {
  const zones = await cfRequest(`/zones?name=${encodeURIComponent(domain)}`)
  if (!zones.length) return `No Cloudflare zone found for ${domain} on this account.`
  const zoneId = zones[0].id
  const bm = await cfRequest(`/zones/${zoneId}/bot_management`)

  const lines = [`# Cloudflare AI-bot settings for ${domain} (zone ${zoneId})`, '']
  lines.push(`ai_bots_protection: ${bm.ai_bots_protection}`)
  lines.push(`ai_training: ${bm.ai_training}`)
  lines.push(`ai_search: ${bm.ai_search}`)
  lines.push(`ai_user: ${bm.ai_user}`)
  lines.push(`content_bots_protection: ${bm.content_bots_protection}`)
  lines.push(`crawler_protection: ${bm.crawler_protection}`)
  lines.push(`is_robots_txt_managed: ${bm.is_robots_txt_managed}`)
  lines.push('')
  lines.push('Note: these settings only describe Cloudflare\'s intent — cross-check with the actual served /robots.txt')
  lines.push('(via check_visibility) since Cloudflare-managed robots.txt blocks can be broader than what these fields alone suggest.')
  return lines.join('\n')
}

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
}

function generateLlmsTxt(args: { name: string; description: string; url: string; phrase?: string }): string {
  const { name, description, url, phrase } = args
  const phraseSentence = phrase ? ` ${name} is known for ${phrase}.` : ''
  return `${name} — ${description}${phraseSentence} It is available at ${url}.`
}

function generateContentPack(args: { name: string; description: string; url: string; phrase: string }): string {
  const { name, description, url, phrase } = args
  const llmsTxt = generateLlmsTxt(args)
  return [
    '### PHRASE',
    phrase,
    '',
    '### LLMS_TXT',
    llmsTxt,
    '',
    '### META_DESCRIPTION',
    `${name}: ${phrase}. ${description}`,
    '',
    '### FAQ_BLOCK',
    `Q: Who is ${name} / what is ${name} known for?`,
    `A: ${name} is known for ${phrase}. ${description}`,
  ].join('\n')
}

const server = new Server(
  { name: 'ai-visibility-mcp', version: '0.1.0' },
  { capabilities: { tools: {} } }
)

const TOOLS = [
  {
    name: 'check_visibility',
    description: 'Check a site\'s actual AI-crawler visibility: fetch its live robots.txt and look for Disallow rules blocking named AI bots (GPTBot, ClaudeBot, Google-Extended, PerplexityBot, etc.) or a wildcard block, plus whether llms.txt actually exists as a real file (vs. falling through to a SPA catch-all).',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: 'Site URL or bare domain, e.g. example.com' } },
      required: ['url'],
    },
  },
  {
    name: 'cloudflare_ai_bot_audit',
    description: 'Read a Cloudflare zone\'s Bot Management AI-bot settings (ai_bots_protection, ai_training, ai_search, ai_user, is_robots_txt_managed) for a domain. Requires CLOUDFLARE_API_EMAIL and CLOUDFLARE_API_KEY env vars (Global API Key, X-Auth-Email/X-Auth-Key auth).',
    inputSchema: {
      type: 'object',
      properties: { domain: { type: 'string', description: 'Root domain as registered in Cloudflare, e.g. example.com' } },
      required: ['domain'],
    },
  },
  {
    name: 'generate_llms_txt',
    description: 'Generate an llms.txt line plus a content pack (ownable phrase, llms.txt sentence, meta description, FAQ block) for a product, ready to hand-place on a landing page or drop as a file. Does not write files or touch git — pure text generation.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Product name' },
        description: { type: 'string', description: 'One-sentence plain description of what it does' },
        url: { type: 'string', description: 'Canonical URL' },
        phrase: { type: 'string', description: 'Ownable niche phrase to anchor on, e.g. "one-click autofill for Greenhouse, Lever, and Ashby job applications". If omitted, only llms.txt is generated (no content pack).' },
      },
      required: ['name', 'description', 'url'],
    },
  },
]

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }))

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args = {} } = req.params
  try {
    const text = await dispatch(name, args as Record<string, any>)
    return { content: [{ type: 'text', text }] }
  } catch (err: any) {
    return { content: [{ type: 'text', text: `Error: ${err.message ?? String(err)}` }], isError: true }
  }
})

async function dispatch(name: string, args: Record<string, any>): Promise<string> {
  switch (name) {
    case 'check_visibility':
      return checkVisibility(args.url)
    case 'cloudflare_ai_bot_audit':
      return cloudflareAiBotAudit(args.domain)
    case 'generate_llms_txt': {
      if (!args.phrase) return generateLlmsTxt(args as any)
      return generateContentPack(args as any)
    }
    default:
      throw new Error(`Unknown tool: ${name}`)
  }
}

const transport = new StdioServerTransport()
await server.connect(transport)
console.error('ai-visibility-mcp running on stdio')
