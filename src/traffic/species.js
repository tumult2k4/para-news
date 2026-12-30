// The field guide: which species a visitor belongs to, and the evidence for it.
// Pure functions over what is known about a visitor; no I/O, so every rule can be tested.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../config.js';

// Species follow the Paraworld map: a newspaper about non-human intelligence sorts its own visitors.
export const SPECIES = {
  human: { name: 'The living', what: 'People. A real browser that moves, scrolls or types the way a person does.' },
  live: { name: 'Mediums', what: 'AI assistants fetching a page live, because a person has just asked about it.' },
  agent: { name: 'Walk-ins', what: 'AI agents acting on their own: they sign their requests, speak MCP or act on written instructions.' },
  ai: { name: 'Greys', what: 'AI crawlers collecting pages for AI search or for training.' },
  search: { name: 'Watchers', what: 'Classic search engines, quietly indexing everything.' },
  disguised: { name: 'Shapeshifters', what: 'Claim to be an ordinary browser or a well-known bot, but give themselves away.' },
  attack: { name: 'Poltergeists', what: 'Rattle at locked doors: scanners and attackers looking for a way in.' },
  other: { name: 'Familiars', what: 'Small servants: link previews, SEO tools, feed readers, monitors, scripts.' },
  unclear: { name: 'The unexplained', what: 'Looks like a browser, but showed no sign of life. Human or not, we cannot tell.' },
};
export const MAYBE_HUMAN = new Set(['human', 'unclear']);

// What a visitor has shown it can do.
export const CAPS = { images: 1, scripts: 2, input: 4, automated: 8, reads: 16 };

const CATEGORY_SPECIES = { 'ai-training': 'ai', 'ai-search': 'ai', 'ai-assistant': 'live', 'ai-agent': 'agent', search: 'search', security: 'attack' };

let catalogue = null;
export function bots() {
  catalogue ||= JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'traffic', 'bots.json'), 'utf8'))
    .bots.map((b) => ({ ...b, needle: b.token.toLowerCase(), kind: CATEGORY_SPECIES[b.cat] || 'other' }))
    .sort((a, b) => b.needle.length - a.needle.length); // the most specific name wins
  return catalogue;
}

const known = new Map();
/** The catalogue entry a User-Agent names, a generic entry for anything else that calls itself a bot, or null. */
const TEXT_BROWSER = /^(lynx|w3m|e?links|dillo|netsurf)\b/i; // people use these, few as they are
export function identify(ua) {
  if (known.has(ua)) return known.get(ua);
  const lower = ua.toLowerCase();
  let entry = bots().find((b) => lower.includes(b.needle)) || null;
  if (!entry && !TEXT_BROWSER.test(ua)) {
    const named = /([a-z0-9][a-z0-9 ._-]{0,30}?(?:(?<!cu)bot|crawl(?:er)?|spider|scraper|fetch(?:er)?|scan(?:ner)?|monitor|preview|archiver|reader|agent)s?)\b/i.exec(ua.replace(/^Mozilla\/\S+\s*/, '').replace(/user-?agent/gi, ''));
    if (named || /\+?https?:\/\//.test(ua)) entry = { name: (named?.[1] || ua).trim().slice(0, 40), op: null, cat: 'other-bot', kind: 'other', unlisted: true };
    else if (ua && !/mozilla|opera|safari|webkit|gecko/i.test(ua)) entry = { name: ua.split(/[\s/(]/)[0].slice(0, 40) || 'script', op: null, cat: 'library', kind: 'other', unlisted: true };
  }
  if (known.size > 5000) known.clear();
  known.set(ua, entry);
  return entry;
}

// Chrome 153 came out on 8 September 2026. A new major version used to appear every four weeks, since then every two.
const chromeNow = (now) => {
  const days = (now - Date.UTC(2026, 8, 8)) / 864e5;
  return 153 + Math.floor(days / (days < 0 ? 28 : 14));
};

/** Ways in which the headers contradict the browser they claim to come from. Returns [points, reason][]. */
export function headerTells(headers, ua, now = Date.now()) {
  const tells = [];
  const chrome = Number(/(?:Chrome|CriOS)\/(\d+)/.exec(ua)?.[1] || 0);
  const firefox = Number(/(?:Firefox|FxiOS)\/(\d+)/.exec(ua)?.[1] || 0);
  const safari = !chrome && !firefox && /Version\/(\d+).*Safari/.exec(ua);
  const hints = headers['sec-ch-ua'] || '';
  if (!headers['accept-language']) tells.push([30, 'sends no language, which every browser does']);
  if (!headers['sec-fetch-mode'] && (chrome >= 80 || firefox >= 90 || (safari && Number(safari[1]) >= 17))) tells.push([25, 'lacks headers this browser always sends']);
  if (hints && !chrome) tells.push([40, 'sends Chrome headers while claiming to be another browser']);
  if (chrome >= 100 && !hints && !/CriOS/.test(ua)) tells.push([15, 'sends no client hints although it claims to be Chrome']);
  const hinted = Number(/"(?:Chromium|Google Chrome)";v="(\d+)"/.exec(hints)?.[1] || 0);
  if (chrome && hinted && hinted !== chrome) tells.push([35, `claims Chrome ${chrome} but its headers say ${hinted}`]);
  if (/headless/i.test(hints)) tells.push([60, 'its headers say headless browser']);
  if (chrome && chrome < chromeNow(now - 730 * 864e5)) tells.push([20, `claims a browser that is years old (Chrome ${chrome})`]);
  if (chrome > chromeNow(now) + 25) tells.push([30, `claims a browser that does not exist yet (Chrome ${chrome})`]);
  if (/^Mozilla\//.test(ua) && !/AppleWebKit|Gecko|Trident|MSIE|Presto|KHTML/.test(ua)) tells.push([50, 'claims to be a browser, but not which one']);
  if (/MSIE |Trident\/|Windows NT [45]\.|Windows 98/.test(ua)) tells.push([35, 'claims a browser from another era']);
  if (headers['sec-fetch-mode'] === 'navigate' && headers['sec-fetch-dest'] && headers['sec-fetch-dest'] !== 'document' && headers['sec-fetch-dest'] !== 'iframe') tells.push([25, 'combines headers no browser combines']);
  if ((headers.accept || '*/*') === '*/*') tells.push([20, 'does not say it wants a web page']);
  return tells;
}

/** Does this Accept header prefer Markdown? Claude Code lists it first, without quality values. */
export function wantsMarkdown(accept) {
  if (!/text\/(x-)?markdown/i.test(accept || '')) return false;
  const list = accept.split(',').map((part, i) => {
    const [type, ...params] = part.trim().toLowerCase().split(';');
    const q = params.map((p) => /^\s*q=([\d.]+)/.exec(p)?.[1]).find(Boolean);
    return { type: type.trim(), q: q === undefined ? 1 : Number(q), i };
  });
  const md = list.find((t) => /markdown/.test(t.type));
  const html = list.find((t) => t.type === 'text/html') || list.find((t) => t.type === 'text/*') || list.find((t) => t.type === '*/*');
  return md.q > 0 && (!html || md.q > html.q || (md.q === html.q && md.i < html.i));
}

/**
 * Decide the species.
 * v: { ua, entry, tells, net, hosting, verified (true|false|null), sig ({status, signer, reason}|null), caps, attacks (Set),
 *      baits (Set), pages, first, last, perMinute, robots, disobeyed, markdown, client (MCP client name), swarm (number) }
 */
const step = (n, steps) => steps.findLast((s) => n >= s); // in steps, so that the reasons don't change with every request

export const UNNAMED = 'an unnamed client';

/** After a restart: what the last verdict on a visitor was based on and its requests alone would not show. */
export function recall(v, { op, vfy, why }) {
  const said = (pattern) => pattern.exec(why || '')?.[1];
  const told = said(/introduced itself over MCP as ([^;]+)/);
  if (told && told !== UNNAMED) v.name ||= told;
  if (told && (!v.client || v.client === UNNAMED)) v.client = v.name || told;
  // The answer of an address check stands until a new one is certain: the lists may not load this time.
  if (vfy === 'verified') v.verified ??= true;
  if (vfy === 'fake' && /calls itself .+ but the address does not belong/.test(why)) v.verified ??= false;
  v.swarm = Number(said(/one of at least (\d+) visitors/)) || 0;
  v.pages = Math.max(v.pages, Number(said(/opened (\d+) pages or more/)) || 0);
  for (const kind of said(/tried: ([^;]+)/)?.split(', ') || []) v.attacks.add(kind);
  v.markdown ||= /asked for Markdown/.test(why || '');
  v.disobeyed ||= /entered pages robots\.txt closes/.test(why || '');
  v.perMinute = Math.max(v.perMinute, Number(said(/opened more than (\d+) pages in a minute/)) + 1 || 0);
  if (!v.sig && vfy === 'signed') v.sig = { status: 'signed', signer: op, reason: why.split('; ')[0] };
  if (!v.sig && vfy === 'fake' && /^signature claims/.test(why)) v.sig = { status: 'fake', signer: null, reason: why.split('; ')[0] };
}

export function judge(v) {
  const why = v.doubtful ? ['its address may be made up (the request seems to have gone around the CDN)'] : [];
  const out = (kind, score, extra = {}) => ({ kind, score: Math.max(0, Math.min(100, Math.round(score))), bot: null, op: null, cat: null, vfy: null, ...extra, why });
  const e = v.entry;
  const claim = e ? { bot: e.name, op: e.op || null, cat: e.cat } : {};
  const reads = Boolean(v.caps & CAPS.reads);
  if (reads) why.push('understood and followed a written instruction');
  if (v.client) why.push(`introduced itself over MCP as ${v.client}`);
  if (v.markdown) why.push('asked for Markdown instead of a web page');

  if (v.sig?.status === 'signed') {
    why.unshift(v.sig.reason);
    const kind = e && e.op === v.sig.signer && e.kind !== 'other' ? e.kind : v.sig.signer === 'Ahrefs' ? 'other' : 'agent';
    return out(kind, 100, { bot: `${v.sig.signer} agent`, cat: 'ai-agent', ...(e && e.op === v.sig.signer ? claim : {}), op: v.sig.signer, vfy: 'signed' });
  }
  if (v.sig?.status === 'fake') {
    why.unshift(v.sig.reason);
    return out('disguised', 95, { ...claim, vfy: 'fake' });
  }

  if (e && v.verified === false) {
    why.unshift(`calls itself ${e.name}, but the address does not belong to ${e.op || 'its operator'}`);
    if (v.attacks.size) why.push(`tried: ${[...v.attacks].join(', ')}`);
    return out(v.attacks.size ? 'attack' : 'disguised', 95, { ...claim, vfy: 'fake' });
  }
  if (v.attacks.size && v.verified !== true) {
    why.unshift(`tried: ${[...v.attacks].join(', ')}`);
    return out('attack', 95, { ...claim, vfy: e ? 'unproven' : null });
  }
  if (e) {
    why.unshift(v.verified ? `names itself, and the address belongs to ${e.op || e.name}` : 'names itself');
    if (v.disobeyed) why.push('entered pages robots.txt closes to it');
    const kind = (reads || v.client) && e.kind === 'other' ? 'agent' : e.kind;
    return out(kind, 100, { ...claim, vfy: v.verified ? 'verified' : 'unproven' });
  }

  if (!v.ua) {
    why.unshift('gives no name at all');
    return out(reads || v.client ? 'agent' : 'other', 90, { bot: 'nameless', cat: 'library' });
  }

  // From here on it claims to be a person's browser.
  let score = 0;
  const add = (points, reason) => {
    score += points;
    why.push(reason);
  };
  for (const [points, reason] of v.tells) add(points, reason);
  if (v.relayed) why.push('fetched ahead of time by Google for somebody searching there');
  // Movement is reported by the page and can be made up, so it does not outweigh a data centre or a frantic pace.
  // It does prevent the opposite mistake: whoever moves, perhaps behind a VPN, is not called a machine for the address alone.
  const moves = v.caps & CAPS.input && v.perMinute <= 20;
  const cloud = v.hosting && !v.relayed && !(v.relay && moves);
  if (cloud) add(35, `comes from a data centre (${v.net?.org || 'unknown'})`);
  if (v.caps & CAPS.automated) add(60, 'its browser reports being remote-controlled');
  if (v.baits.size) add(60, `followed bait no person can see (${[...v.baits].join(', ')})`);
  if (v.robots) add(30, 'read robots.txt, which people do not');
  if (v.perMinute > 20) add(40, `opened more than ${step(v.perMinute - 1, [20, 50, 100, 200])} pages in a minute`);
  // A handful could be coincidence; dozens of silent twins are a bot network.
  if (v.swarm) add(v.swarm >= 30 ? 55 : 40, `one of at least ${v.swarm} visitors with identical headers, almost none of which run scripts`);
  if (v.pages >= 4 && !(v.caps & CAPS.scripts) && !v.optedOut) add(25, `opened ${step(v.pages, [4, 10, 30, 100, 300, 1000])} pages or more without ever running a script`);
  const lively = moves && !cloud;
  if (lively) {
    score -= 40;
    why.unshift('moved, scrolled or typed like a person');
  } else if (v.caps & CAPS.scripts) score -= 10;

  if (reads || v.client) return out('agent', Math.max(score, 80), { bot: v.client || 'unnamed agent', cat: 'ai-agent', vfy: 'unproven' });
  if (score >= 50 && !(moves && cloud && score < 95 && !v.baits.size && !(v.caps & CAPS.automated))) return out('disguised', score);
  if (lively) return out('human', score);
  why.push(v.optedOut ? 'asked not to be measured' : v.caps & CAPS.input ? 'reports movement, but not from where people usually are' : 'has shown no sign of life so far');
  return out('unclear', Math.min(score, 49));
}

// ---------------------------------------------------------------- What was asked for

// These run on whatever strangers send: no nested or overlapping repetition, or one request can block the server.
const ATTACKS = [
  ['SQL injection', /\bunion(\s|\/\*[^*]{0,40}\*\/|\()+(all\s+|distinct\s+)?\(?select\s*([\d'"(*@]|null\b|\w+\s*,|\w+\s+from\b|(concat|char|version|user|database|password)\b)|(['")]|\b\d+)\s*(or|and|\|\||&&)\s*\(*['"]?\d+['"]?\s*=\s*['"]?\d|'[\s)]*(or|and)\s+\(*'[^']{0,40}'\s*(=|like\b)|\bsleep\s*\(\s*\d+(\.\d+)?\s*\)|benchmark\s*\(\s*\d|waitfor\s+delay\s*'|pg_sleep|information_schema|extractvalue\s*\(|updatexml\s*\(|\bxp_cmdshell|[;']\s*(drop\s+(table|database|schema)|insert\s+into|update\s+\w+\s+set|delete\s+from)\b|order\s+by\s+\d+\s*(--|#)|dbms_pipe|randomblob/i],
  ['script injection', /<\s*(script|svg|img|iframe)\b|javascript:|on(error|load|mouseover)\s*=/i],
  ['path traversal', /(^|[^.])\.\.[/\\]|\/etc\/(passwd|shadow|hosts)|boot\.ini|win\.ini|php:\/\/|file:\/\/|\/proc\/self/i],
  ['command injection', /[;|&`]\s*((cat|head|tail|more|less)\s+[/.~$]|(ls|id|uname|whoami|ifconfig)\s*(-|$|[;|&`])|(wget|curl)\s+(-|https?:|\w+[.:]\w)|(nc|ping|nslookup|dig)\s+(-|[\w-]+\.\w)|(ba)?sh\s+[-/])|\$\((cat|id|curl|wget|whoami)|\/bin\/(ba)?sh|powershell(\.exe|\s+-)|cmd\.exe|\bchmod\s+[0-7]{3}|\beval\(|base64_decode|allow_url_include|auto_prepend_file/i],
  ['Log4Shell', /\$\{[^}]{0,60}(jndi|lower|upper|env):/i],
  ['cloud metadata theft', /169\.254\.169\.254|metadata\.google|metadata\/computemetadata|latest\/meta-data/i],
  ['template injection', /\{\{[^{}]{0,60}\d{1,9}\s{0,5}\*\s{0,5}\d|\$\{\d+\*\d+\}|<%=/],
];
const PROBES = [
  ['secrets hunt', /(^|\/)\.(env|aws|ssh|npmrc|netrc|dockercfg|docker|kube|htpasswd|htaccess|pypirc|s3cfg|pgpass|my\.cnf|bash_history|zsh_history|vscode\/sftp|remote-sync|ftpconfig|credentials|dev\.vars)|terraform\.tfstate|web\.config$|(^|\/)(credentials|secrets?|config|settings|appsettings|service-?account|firebase|parameters|database|wp-config)[\w.-]*\.(json|ya?ml|ini|php|bak|old|txt|env|js|toml|save|swp|properties)(~|\.\w+)?$|id_(rsa|dsa|ed25519)|\.(pem|ppk|p12|pfx|key)$|\/env(\.js|\.json)?$|phpinfo|\/_?profiler/i],
  ['source code hunt', /(^|\/)\.(git|svn|hg|bzr|gitlab-ci|github|circleci|DS_Store|idea)(\/|$|\.)|composer\.(json|lock)$|package(-lock)?\.json$|yarn\.lock$|Dockerfile|docker-compose|Gemfile|requirements\.txt$/i],
  ['backup hunt', /\.(sql|sqlite3?|db|mdb|dump|bak|old|orig|swp|tar|tgz|gz|zip|rar|7z|war)$|(^|\/)(backups?|dump|db_?backup)(\/|$|\.)/i],
  ['WordPress probe', /(^|\/)(wp-(admin|login|content|includes|json|cron|config|signup|trackback|links|mail|settings|load)|xmlrpc\.php|wordpress|wlwmanifest)/i],
  ['web shell hunt', /(^|\/)(shell|cmd|c99|r57|wso|alfa|webshell|mini|up(load)?|adminer|filemanager|fm|xleet|bypass|0x|about|radio|gel4y|classwithtostring)\d*\.(php\d?|phtml|asp|aspx|jsp|cgi)$|eval-stdin|\.(php\d?|phtml|aspx?|jspx?|cgi|cfm|do|action)$/i],
  ['admin panel hunt', /(^|\/)(phpmyadmin|pma|myadmin|adminer|administrator|cpanel|webmail|roundcube|plesk|whm|manager\/html|solr|geoserver|jenkins|grafana|kibana|zabbix|nagios|portainer|sonarqube|gitea|superset|airflow|jmx-console|web-console|console|hudson|owa|ecp|remote\/login\w*|dana-na|sslvpn\w*|\+CSCOE\+|auth1\.html|sonicos|global-protect|boaform|cgi-bin|HNAP1|GponForm|setup\.cgi|luci|telescope|horizon|_ignition|elfinder)(\/|$|\.|\?)/i],
  ['server internals probe', /(^|\/)(server-(status|info)|actuator|metrics|debug|trace|heapdump|threaddump|jolokia|druid|_cat|_cluster|_search|v2\/_catalog|containers\/json|info\.php|test\.php|status\.php|nginx_status|trace\.axd|@vite|@fs|\.vite)(\/|$|\.)/i],
  ['AI service hunt', /(^|\/)(v1\/(chat|completions|models|embeddings|messages|responses)|api\/(tags|generate|chat|show|ps|version)|openai|ollama|vllm|litellm|langserve|gradio_api|queue\/join|sdapi|comfyui|playground\/v1)(\/|$)/i],
  ['AI tool config hunt', /(^|\/)\.(claude|cursor|codex|gemini|windsurf|continue|aider|mcp|openai|anthropic|copilot)(\/|\.|$)|mcp_?(config|settings)?\.json$|claude_desktop_config|\.credentials\.json/i],
  ['router and camera probe', /(^|\/)(tmUnblock|hndUnblock|goform|onvif|ISAPI|SDK\/webLanguage|device\.rsp|evox|nmaplowercheck|sdk$|Portal\/|ews\/)/i],
];

/** Names of the attack techniques or scanner habits a request shows. Asking for a page that exists is no probe, whatever its headline. */
export function attacksIn(target, body = '', status = 404) {
  let text = target;
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(text.replace(/\+/g, ' '));
      if (next === text) break;
      text = next;
    } catch {
      break;
    }
  }
  const found = ATTACKS.filter(([, re]) => re.test(text) || (body && re.test(body))).map(([n]) => n);
  if (status < 400) return found;
  const file = text.split('?')[0];
  if (/^\/\.well-known\/|^\/sitemap[\w.-]*$/.test(file)) return found; // discovery files, not break-ins
  return [...found, ...PROBES.filter(([, re]) => re.test(file)).map(([n]) => n)];
}

/** Which part of the site a path belongs to. */
export function pageType(p, status) {
  if (p === '/') return 'front page';
  if (/^\/\d{4}\/\d\d\/\d\d\/[a-z0-9-]+\.md$|^\/index\.md$|^\/\d{4}\/\d\d\/\d\d(\/index)?\.md$/.test(p)) return 'markdown';
  if (/^\/\d{4}\/\d\d\/\d\d\/[a-z0-9-]+\/?$/.test(p)) return 'article';
  if (/^\/\d{4}\/\d\d\/\d\d\/?$/.test(p)) return 'edition';
  if (p.startsWith('/section/')) return 'section';
  if (p === '/archive') return 'archive';
  if (p === '/about') return 'about';
  if (p === '/robots.txt') return 'robots.txt';
  if (/^\/(news-)?sitemap\.xml$/.test(p)) return 'sitemap';
  if (p === '/feed.xml') return 'feed';
  if (/^\/llms(-full)?\.txt$/.test(p)) return 'llms.txt';
  if (/^\/(wire|vault|letters)(\/|$)/.test(p)) return 'trap';
  if (/^\/agents(\/|$)/.test(p)) return 'agent desk';
  if (/^\/(mcp|\.well-known\/(mcp|ai-catalog|agent-card))/.test(p)) return 'MCP';
  if (p.startsWith('/api/')) return 'API';
  if (/^\/(admin|paraworld)(\/|$)/.test(p)) return 'back office';
  return status === 404 || status === 405 ? 'not here' : 'other';
}
