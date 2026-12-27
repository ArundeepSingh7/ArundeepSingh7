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

const days = (await calendar()).filter(d => d.date && d.contributionCount >= 0)
  .sort((a, b) => a.date.localeCompare(b.date));
if (!days.length) throw new Error('Empty contribution calendar');
const weeks = new Map();
for (const day of days) {
  const date = new Date(day.date + 'T00:00:00Z');
  const sunday = new Date(date);
  sunday.setUTCDate(date.getUTCDate() - date.getUTCDay());
  const key = sunday.toISOString().slice(0, 10);
  weeks.set(key, (weeks.get(key) || 0) + day.contributionCount);
}
const data = [...weeks.entries()];
const max = Math.max(4, ...data.map(([, count]) => count));
const step = Math.ceil(max / 4);
const ceiling = step * 4;
const x = i => 62 + i * 804 / Math.max(1, data.length - 1);
const y = n => 199 - n * 120 / ceiling;
const points = data.map(([, n], i) => `${x(i).toFixed(1)} ${y(n).toFixed(1)}`);
const line = 'M' + points.join(' L');
const area = `${line} L${x(data.length - 1)} 199 L62 199 Z`;
let grid = '';
for (let i = 0; i <= 4; i++) {
  const value = step * i, pos = y(value);
  grid += `<path d="M62 ${pos} H866" stroke="#dfd1c5" stroke-dasharray="3 5"/><text x="49" y="${pos + 4}" text-anchor="end" font-size="11" fill="#665b54">${value}</text>`;
}
let labels = '';
for (const i of [...new Set([0, Math.round((data.length - 1) / 4), Math.round((data.length - 1) / 2), Math.round((data.length - 1) * .75), data.length - 1])]) {
  const label = new Date(data[i][0] + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  labels += `<text x="${x(i)}" y="222" text-anchor="${i === 0 ? 'start' : i === data.length - 1 ? 'end' : 'middle'}" font-size="12" fill="#665b54">${label}</text>`;
}
const total = days.reduce((sum, d) => sum + d.contributionCount, 0);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="250" viewBox="0 0 900 250">
<defs><linearGradient id="fill" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#d97742" stop-opacity=".35"/><stop offset="1" stop-color="#d97742" stop-opacity=".025"/></linearGradient></defs>
<rect width="900" height="250" rx="12" fill="#f5f1ea"/>
<g font-family="Segoe UI,Arial,sans-serif">
<text x="30" y="35" font-size="22" font-weight="600" fill="#231f20">GitHub Activity</text>
<text x="870" y="34" text-anchor="end" font-size="13" fill="#80553f">${total} contributions · weekly totals</text>
${grid}<path d="${area}" fill="url(#fill)"/><path d="${line}" fill="none" stroke="#d97742" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>${labels}
</g></svg>\n`;
await writeFile('activity.svg', svg);
