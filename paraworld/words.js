// Names and explanations used across the views.
export const GROUP = { ai: 'ai', live: 'ai', agent: 'ai', search: 'machine', disguised: 'machine', attack: 'machine', other: 'machine', human: 'people', unclear: 'people' };
export const groupOf = (kind) => GROUP[kind] || 'machine';
export const GROUPS = [['ai', 'AI'], ['machine', 'Other machines'], ['people', 'Possibly human']];
export const kindsOf = (group) => Object.keys(GROUP).filter((k) => GROUP[k] === group);
export const ORDER = ['live', 'agent', 'ai', 'search', 'other', 'disguised', 'attack', 'unclear', 'human'];

// One of them, for the live feed.
export const ONE = { human: 'One of the living', unclear: 'Something unexplained', disguised: 'A shapeshifter', attack: 'A poltergeist', ai: 'A grey', live: 'A medium', agent: 'A walk-in', search: 'A watcher', other: 'A familiar' };

export const CLAIM = {
  verified: ['✓ verified', 'ok', 'The address belongs to the operator it names'],
  signed: ['✓ signed', 'ok', 'The request carries a valid signature by the operator'],
  fake: ['✕ forged', 'bad', 'The name is borrowed: address or signature does not belong to that operator'],
  unproven: ['? unproven', 'open', 'It gives this name, but the operator publishes nothing to check it against, or the check is still running'],
};

export const TRAP = {
  maze: ['Wire Room', 'An endless-looking set of filler pages that no person is ever shown a link to'],
  vault: ['The Vault', 'An address mentioned only in robots.txt, as forbidden'],
  letters: ['Letters form', 'A form no person can see. Whoever fills it in sends spam'],
  desk: ['Agent desk', 'An open page where AI agents may introduce themselves'],
  hello: ['Hello', 'Built an address that is only described in words'],
  riddle: ['Index riddle', 'Worked out an address from a written description'],
  sighting: ['Sighting', 'Picked from a list of words and built the address'],
  mcp: ['MCP server', 'The paper’s read-only tools for AI agents'],
  'llms.txt': ['llms.txt', 'The site overview written for AI'],
  probe: ['Break-in attempt', 'Asked for something only an attacker would look for'],
};
export const BAIT = {
  'hidden link': ['Invisible link', 'on every page', 'Reads the source code, not the screen'],
  comment: ['HTML comment', 'on every page', 'Pulls addresses out of raw text'],
  'hidden form': ['Invisible form', 'on every page', 'Fills in whatever it finds: a spam bot'],
  'robots.txt': ['Forbidden address', 'in robots.txt', 'Reads the rules and goes there because of them'],
  markdown: ['Agent desk link', 'in the Markdown edition', 'Asks for Markdown and follows its links'],
  'llms.txt': ['Agent desk link', 'in llms.txt', 'Looks for the file written for AI'],
  'agent desk': ['Written descriptions', 'on the agent desk', 'Understands a sentence and acts on it'],
  MCP: ['Tools', 'on the MCP server', 'Speaks the protocol AI agents use'],
};
export const CAPS = [[1, 'loads images'], [2, 'runs scripts'], [4, 'moves, scrolls or types'], [8, 'reports being remote-controlled'], [16, 'understands written instructions']];
export const CATEGORY = { 'ai-training': 'collects for AI training', 'ai-search': 'AI search index', 'ai-assistant': 'AI assistant on request', 'ai-agent': 'AI agent', search: 'search engine', seo: 'SEO tool', security: 'security scanner', library: 'script or library', 'other-bot': 'other bot', social: 'link preview', monitoring: 'monitor', headless: 'remote-controlled browser', feed: 'feed reader', archive: 'web archive' };
export const FILTER = { cc: 'Country', city: 'Town', bot: 'Name', op: 'Run by', asn: 'Network', ip: 'Address', path: 'Page', page: 'Part of the site', st: 'Status', trap: 'Trap', chan: 'Bait', vfy: 'Claim', q: 'Search', fp: 'Header set', ref: 'Sent by', can: 'Ability', cat: 'Type', meth: 'Method' };
