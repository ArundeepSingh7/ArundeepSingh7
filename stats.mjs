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
for (let page = 1; ; page++) {
  const items = await get(`/users/${encodeURIComponent(user)}/repos?type=owner&per_page=100&page=${page}`);
  for (const repo of items) {
    repos++;
    stars += repo.stargazers_count;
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
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="495" height="205" viewBox="0 0 495 205">
<rect width="495" height="205" rx="5" fill="#f5f1ea"/>
<g font-family="Segoe UI, Ubuntu, sans-serif" fill="#231f20">
<text x="25" y="36" font-size="18" font-weight="600" fill="#d97742">${escapeXml(user)}'s GitHub Stats</text>
${rows.map(([label, count], i) => `<text x="25" y="${65 + i * 26}" font-size="14">${label}</text><text x="300" y="${65 + i * 26}" font-size="14" font-weight="600">${count}</text>`).join('\n')}
</g></svg>`;
await writeFile('stats.svg', svg + '\n');
console.log(JSON.stringify({ stars, commits, prs, issues, repos }));
