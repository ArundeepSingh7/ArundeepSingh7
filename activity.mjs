import { readFile, writeFile } from 'node:fs/promises';

async function calendar() {
  if (process.argv[2]) return JSON.parse(await readFile(process.argv[2], 'utf8'));
  const query = 'query($login:String!){user(login:$login){contributionsCollection{contributionCalendar{weeks{contributionDays{date contributionCount}}}}}}';
  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, 'Content-Type': 'application/json',
      'User-Agent': 'profile-activity-graph' },
    body: JSON.stringify({ query, variables: { login: process.env.GH_USER || 'ArundeepSingh7' } }),
  });
  if (!response.ok) throw new Error(`GitHub GraphQL returned ${response.status}`);
  const body = await response.json();
  if (body.errors) throw new Error(JSON.stringify(body.errors));
  return body.data.user.contributionsCollection.contributionCalendar.weeks.flatMap(w => w.contributionDays);
}

const days = (await calendar()).filter(d => d.date && Number.isInteger(d.contributionCount) && d.contributionCount >= 0);
if (!days.length) throw new Error('Empty contribution calendar');
const now = new Date();
const months = Array.from({ length: 12 }, (_, i) => {
  const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + i, 1));
  return { key: date.toISOString().slice(0, 7), date, count: 0 };
});
const lookup = new Map(months.map(m => [m.key, m]));
for (const day of days) {
  const month = lookup.get(day.date.slice(0, 7));
  if (month && day.date <= now.toISOString().slice(0, 10)) month.count += day.contributionCount;
}
const total = months.reduce((sum, m) => sum + m.count, 0);
const max = Math.max(1, ...months.map(m => m.count));
const ceiling = Math.ceil(max / 4) * 4;
const baseline = 270, height = 124;
let grid = '', bars = '';
for (let i = 0; i <= 4; i++) {
  const y = baseline - i * height / 4;
  grid += `<path d="M55 ${y} H871" stroke="#e1d6cc" stroke-width="1"/><text x="44" y="${y + 4}" text-anchor="end" font-size="11" fill="#75665b">${ceiling * i / 4}</text>`;
}
for (const [i, m] of months.entries()) {
  const x = 66 + i * 68, h = m.count * height / ceiling, top = baseline - h;
  const label = m.date.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
  const year = m.date.getUTCFullYear();
  bars += `<rect x="${x}" y="146" width="42" height="124" rx="5" fill="#eee5dc"/>
<rect x="${x}" y="${top}" width="42" height="${h}" rx="5" fill="url(#${i === 11 ? 'current' : 'bar'})"/>
<text x="${x + 21}" y="${top - 7}" text-anchor="middle" font-size="12" font-weight="600" fill="#4d382b">${m.count}</text>
<text x="${x + 21}" y="292" text-anchor="middle" font-size="12" fill="${i === 11 ? '#b94f20' : '#665b54'}">${label}</text>
<text x="${x + 21}" y="307" text-anchor="middle" font-size="10" fill="#817166">${year}</text>`;
}
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="326" viewBox="0 0 900 326">
<defs>
<linearGradient id="bar" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#e9a273"/><stop offset="1" stop-color="#cb7040"/></linearGradient>
<linearGradient id="current" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#f39b5d"/><stop offset="1" stop-color="#b84e22"/></linearGradient>
</defs>
<rect width="900" height="326" rx="12" fill="#f5f1ea"/>
<path d="M12 0 H888 Q900 0 900 12 V84 H0 V12 Q0 0 12 0Z" fill="#282320"/>
<g font-family="Segoe UI,Arial,sans-serif">
<text x="28" y="36" font-size="24" font-weight="600" fill="#fff5eb">GitHub Activity</text>
<text x="28" y="61" font-size="14" fill="#dec4b2">Monthly contributions · last 12 calendar months</text>
<text x="870" y="38" text-anchor="end" font-size="28" font-weight="700" fill="#f2a16d">${total}</text>
<text x="870" y="61" text-anchor="end" font-size="12" fill="#dec4b2">Total contributions</text>
${grid}${bars}
</g></svg>\n`;
await writeFile('activity.svg', svg);
