import { writeFile } from 'node:fs/promises';

const user = process.env.GH_USER || 'ArundeepSingh7';
const headers = {
  Accept: 'application/vnd.github+json',
  'User-Agent': 'profile-stats-generator',
  'X-GitHub-Api-Version': '2022-11-28',
};
if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

async function get(path) {
  const response = await fetch(`https://api.github.com${path}`, { headers });
  if (!response.ok) throw new Error(`GitHub API ${response.status}: ${path}`);
  return response.json();
}

async function search(endpoint, query) {
  const result = await get(`/search/${endpoint}?per_page=1&q=${encodeURIComponent(query)}`);
  if (result.incomplete_results || !Number.isInteger(result.total_count)) {
    throw new Error('GitHub search returned incomplete results');
  }
  return result.total_count;
}

let stars = 0;
let repos = 0;
const languageRepos = [];
const profile = await get(`/users/${encodeURIComponent(user)}`);
for (let page = 1; ; page++) {
  const items = await get(`/users/${encodeURIComponent(user)}/repos?type=owner&per_page=100&page=${page}`);
  for (const repo of items) {
    repos++;
    stars += repo.stargazers_count;
    if (!repo.fork) languageRepos.push(repo.name);
  }
  if (items.length < 100) break;
}
const since = new Date();
since.setUTCFullYear(since.getUTCFullYear() - 1);
const [prs, issues, commits] = await Promise.all([
  search('issues', `author:${user} type:pr`),
  search('issues', `author:${user} type:issue`),
  search('commits', `author:${user} committer-date:>=${since.toISOString().slice(0, 10)}`),
]);

const escapeXml = value => String(value).replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
})[c]);
const rows = [
  ['Total Stars Earned', stars],
  ['Public Commits (last year)', commits],
  ['Total Public PRs', prs],
  ['Total Public Issues', issues],
  ['Public Repositories', repos],
];
// Public-data rank estimate, based on the weighted CDF approach in
// github-readme-stats (MIT): https://github.com/anuraghazra/github-readme-stats
// Review contributions are omitted because this generator uses public REST data.
const exponential = x => 1 - 2 ** -x;
const logarithmic = x => x / (1 + x);
const score = (2 * exponential(commits / 250) + 3 * exponential(prs / 50)
  + exponential(issues / 25) + 4 * logarithmic(stars / 50)
  + logarithmic(profile.followers / 10)) / 11;
const percentile = 100 * (1 - score);
const thresholds = [1, 12.5, 25, 37.5, 50, 62.5, 75, 87.5, 100];
const levels = ['S', 'A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C'];
const grade = levels[thresholds.findIndex(t => percentile <= t)] || 'C';
const circumference = 2 * Math.PI * 40;
const ring = `<g transform="translate(424 105)">
<circle r="40" fill="none" stroke="#ead5c7" stroke-width="6"/>
<circle r="40" fill="none" stroke="#d97742" stroke-width="6" stroke-linecap="round" transform="rotate(-90)" stroke-dasharray="${circumference}" stroke-dashoffset="${circumference * (1 - score)}"/>
<text text-anchor="middle" y="8" font-size="26" font-weight="700" fill="#231f20">${grade}</text>
<title>Estimated public activity rank</title></g>`;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="495" height="205" viewBox="0 0 495 205">
<rect width="495" height="205" rx="5" fill="#f5f1ea"/>
<g font-family="Segoe UI, Ubuntu, sans-serif" fill="#231f20">
<text x="25" y="36" font-size="18" font-weight="600" fill="#d97742">${escapeXml(user)}'s GitHub Stats</text>
${rows.map(([label, count], i) => `<text x="25" y="${65 + i * 26}" font-size="14">${label}</text><text x="300" y="${65 + i * 26}" font-size="14" font-weight="600">${count}</text>`).join('\n')}
${ring}
</g></svg>`;
await writeFile('stats.svg', svg + '\n');
const languageBytes = new Map();
for (const repo of languageRepos) {
  const languages = await get(`/repos/${encodeURIComponent(user)}/${encodeURIComponent(repo)}/languages`);
  for (const [name, bytes] of Object.entries(languages)) {
    languageBytes.set(name, (languageBytes.get(name) || 0) + bytes);
  }
}
const top = [...languageBytes].sort((a, b) => b[1] - a[1]).slice(0, 6);
const totalBytes = top.reduce((sum, [, bytes]) => sum + bytes, 0);
const colors = { Python: '#3572a5', TypeScript: '#3178c6', JavaScript: '#f1e05a',
  CSS: '#563d7c', HTML: '#e34c26', Shell: '#89e051', 'Jupyter Notebook': '#da5b0b',
  Batchfile: '#c1e046', Java: '#b07219', C: '#555555', 'C++': '#f34b7d' };
const color = name => colors[name] || '#8b949e';
let offset = 25;
const bars = top.map(([name, bytes]) => {
  const width = totalBytes ? 325 * bytes / totalBytes : 0;
  const bar = `<rect x="${offset}" y="64" width="${width}" height="9" fill="${color(name)}"/>`;
  offset += width;
  return bar;
}).join('');
const legends = top.map(([name, bytes], i) => {
  const x = 25 + Math.floor(i / 3) * 165, y = 105 + (i % 3) * 26;
  return `<circle cx="${x + 5}" cy="${y - 5}" r="5" fill="${color(name)}"/><text x="${x + 16}" y="${y}" font-size="12">${escapeXml(name)} ${(100 * bytes / totalBytes).toFixed(2)}%</text>`;
}).join('');
await writeFile('languages.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="375" height="205" viewBox="0 0 375 205"><rect width="375" height="205" rx="5" fill="#f5f1ea"/><g font-family="Segoe UI, Ubuntu, sans-serif" fill="#231f20"><text x="25" y="36" font-size="20" font-weight="600" fill="#d97742">Most Used Languages</text>${bars}${legends}</g></svg>\n`);
console.log(JSON.stringify({ stars, commits, prs, issues, repos, grade }));
