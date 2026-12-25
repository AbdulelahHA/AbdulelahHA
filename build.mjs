// Builds dark.svg and light.svg from card.config.json, art/*.txt and live GitHub stats.
// Usage: GITHUB_TOKEN=... node build.mjs   (no dependencies, Node 18+)
import { readFileSync, writeFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const config = JSON.parse(read('card.config.json'));

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, 'User-Agent': 'profile-card' },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(JSON.stringify(json.errors ?? json));
  return json.data;
}

// Public, non-fork repos only; only commits authored by the user are counted.
async function getStats(login) {
  const { user } = await gql(`query($login:String!){ user(login:$login){ id createdAt
    repositories(first:100, ownerAffiliations:OWNER, privacy:PUBLIC, isFork:false){ totalCount nodes{ name } } } }`, { login });
  const s = { createdAt: user.createdAt, repos: user.repositories.totalCount, commits: 0, added: 0, deleted: 0 };
  for (const repo of user.repositories.nodes) {
    if (repo.name === login) continue; // skip this profile repo
    let after = null, page;
    do {
      const { repository } = await gql(`query($login:String!,$name:String!,$id:ID!,$after:String){ repository(owner:$login,name:$name){
        defaultBranchRef{ target{ ... on Commit{ history(first:100, after:$after, author:{id:$id}){
          nodes{ additions deletions } pageInfo{ hasNextPage endCursor } } } } } } }`, { login, name: repo.name, id: user.id, after });
      page = repository.defaultBranchRef?.target.history;
      if (!page) break;
      for (const c of page.nodes) { s.commits++; s.added += c.additions; s.deleted += c.deletions; }
      after = page.pageInfo.endCursor;
    } while (page.pageInfo.hasNextPage);
  }
  return s;
}

function uptime(from, now = new Date()) {
  const a = new Date(from);
  let y = now.getUTCFullYear() - a.getUTCFullYear(), m = now.getUTCMonth() - a.getUTCMonth(), d = now.getUTCDate() - a.getUTCDate();
  if (d < 0) { m--; d += new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).getUTCDate(); }
  if (m < 0) { y--; m += 12; }
  const unit = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return [unit(y, 'year'), unit(m, 'month'), unit(d, 'day')].join(', ');
}

const COLS = 62, CHAR = 8.4, LINE = 24;          // info panel grid
const ART_CHAR = 4.15, ART_LINE = 8.3;           // portrait grid
const WIDTH = 985, INFO_X = 442;
const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const n = (x) => x.toLocaleString('en-US');

// A line is a list of [cssClass, text] parts. textLength pins it to the grid in any font.
const text = (x, y, parts, char, cls = '') => {
  const len = parts.reduce((a, [, t]) => a + t.length, 0);
  return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}"${cls && ` class="${cls}"`} textLength="${(len * char).toFixed(1)}">` +
    parts.map(([c, t]) => (c ? `<tspan class="${c}">${esc(t)}</tspan>` : esc(t))).join('') + '</text>';
};
const field = (key, value, width) => {
  const parts = Array.isArray(value) ? value : [['v', value]];
  const dots = width - key.length - 3 - parts.reduce((a, [, t]) => a + t.length, 0);
  if (dots < 1) throw new Error(`"${key}" is ${1 - dots} characters too long for the card`);
  return [['k', key], ['', ':'], ['d', ` ${'.'.repeat(dots)} `], ...parts];
};
const row = (key, value) => [['d', '. '], ...field(key, value, COLS - 2)];
const rule = (label) => [['', label + ' '], ['d', '─'.repeat(COLS - label.length - 1)]];
const pair = (k1, v1, k2, v2) => [['d', '. '], ...field(k1, v1, 32), ['d', ' | '], ...field(k2, v2, COLS - 37)];

function lines(s) {
  // Age if a birthday (YYYY-MM-DD) is set, otherwise time since joining GitHub.
  const age = config.birthday ? uptime(config.birthday) : `${uptime(s.createdAt)} on GitHub`;
  const out = [rule(config.title)];
  config.sections.forEach((sec, i) => {
    if (i) out.push(null);
    if (sec.heading) out.push(rule(`- ${sec.heading}`));
    for (const [k, v] of sec.rows) out.push(row(k, v.replace('{uptime}', age)));
  });
  out.push(null, rule('- GitHub Stats'),
    pair('Repos', n(s.repos), 'Commits', n(s.commits)),
    row('Lines of Code', [['v', n(s.added - s.deleted)], ['', ' ( '], ['add', `${n(s.added)}++`], ['', ', '], ['del', `${n(s.deleted)}--`], ['', ' )']]));
  return out;
}

const themes = {
  dark: { bg: '#161b22', fg: '#c9d1d9', k: '#ffa657', v: '#a5d6ff', d: '#616e7f', add: '#3fb950', del: '#f85149' },
  light: { bg: '#f6f8fa', fg: '#24292f', k: '#953800', v: '#0a3069', d: '#8c959f', add: '#1a7f37', del: '#cf222e' },
};

function render(name, info) {
  const t = themes[name], art = read(`art/${name}.txt`).trimEnd().split('\n');
  const height = Math.max(info.length * LINE, art.length * ART_LINE) + 36;
  const artTop = (height - art.length * ART_LINE) / 2 + 8, infoTop = (height - info.length * LINE) / 2 + 15;
  const artRows = art.map((l, i) => {
    const pad = l.length - l.trimStart().length;
    return l.trim() && text(14 + pad * ART_CHAR, artTop + i * ART_LINE, [['', l.trim().replace(/ /g, '\u00a0')]], ART_CHAR, 'a');
  }).filter(Boolean);
  const infoRows = info.map((l, i) => l && text(INFO_X, infoTop + i * LINE, l, CHAR)).filter(Boolean);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height.toFixed(0)}" viewBox="0 0 ${WIDTH} ${height.toFixed(0)}">
<style>
text{font:14px ui-monospace,SFMono-Regular,Consolas,"Liberation Mono",Menlo,monospace;fill:${t.fg};white-space:pre}
.a{font-size:7.55px}.k{fill:${t.k}}.v{fill:${t.v}}.d{fill:${t.d}}.add{fill:${t.add}}.del{fill:${t.del}}
</style>
<rect width="100%" height="100%" rx="15" fill="${t.bg}"/>
${artRows.join('\n')}
${infoRows.join('\n')}
</svg>
`;
}

const stats = await getStats(config.user);
console.log(stats);
const info = lines(stats);
for (const name of ['dark', 'light']) writeFileSync(new URL(`${name}.svg`, import.meta.url), render(name, info));
