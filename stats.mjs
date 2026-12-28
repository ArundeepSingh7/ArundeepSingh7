import { rename, unlink, writeFile } from 'node:fs/promises';

const user = process.env.GH_USER || 'ArundeepSingh7';
const token = process.env.GITHUB_TOKEN?.trim() || '';
const headers = {
  Accept: 'application/vnd.github+json',
  'User-Agent': 'profile-stats-generator',
  'X-GitHub-Api-Version': '2022-11-28',
};
if (token) headers.Authorization = `Bearer ${token}`;

const MAX_RETRIES = 3;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_WAIT_MS = 90_000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const jitter = max => Math.floor(Math.random() * max);
let lastSearchAt = 0;
let searchMinIntervalMs = token ? 2250 : 6250;
const resourceResetAt = new Map();

function redact(text) {
  let out = String(text ?? '');
  if (token) out = out.split(token).join('[REDACTED]');
  out = out.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]');
  out = out.replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)\b/g, '[REDACTED]');
  return out.replace(/\s+/g, ' ').trim().slice(0, 240);
}

function parseRetryAfterMs(value) {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) return Math.ceil(Number(trimmed) * 1000);
  const ts = Date.parse(trimmed);
  return Number.isFinite(ts) ? Math.max(0, ts - Date.now()) : null;
}

function parseResetMs(value) {
  if (!value || !/^\d+$/.test(value.trim())) return null;
  const ms = Number(value.trim()) * 1000;
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

function formatMeta(response, safePath, message, docUrl) {
  const parts = [`auth=${token ? 'present' : 'absent'}`];
  const resource = response.headers.get('x-ratelimit-resource');
  const limit = response.headers.get('x-ratelimit-limit');
  const remaining = response.headers.get('x-ratelimit-remaining');
  const used = response.headers.get('x-ratelimit-used');
  const reset = response.headers.get('x-ratelimit-reset');
  const retryAfter = response.headers.get('retry-after');
  const requestId = response.headers.get('x-github-request-id');
  const permissions = response.headers.get('x-accepted-github-permissions');
  if (resource) parts.push(`resource=${resource}`);
  if (limit) parts.push(`limit=${limit}`);
  if (remaining) parts.push(`remaining=${remaining}`);
  if (used) parts.push(`used=${used}`);
  const resetMs = parseResetMs(reset);
  if (resetMs) parts.push(`reset=${new Date(resetMs).toISOString()}`);
  if (retryAfter) parts.push(`retry-after=${retryAfter}`);
  if (requestId) parts.push(`request-id=${requestId}`);
  if (permissions) parts.push(`permissions=${permissions}`);
  if (docUrl) parts.push(`docs=${redact(docUrl)}`);
  const detail = message ? `: "${redact(message)}"` : '';
  return `GitHub API ${response.status} for ${safePath} (${parts.join(', ')})${detail}`;
}

function updateRateLimitState(response, isSearch) {
  const resource = response.headers.get('x-ratelimit-resource') || (isSearch ? 'search' : 'core');
  const limit = Number(response.headers.get('x-ratelimit-limit'));
  const remaining = response.headers.get('x-ratelimit-remaining');
  const resetMs = parseResetMs(response.headers.get('x-ratelimit-reset'));
  if (isSearch && Number.isFinite(limit) && limit > 0) {
    searchMinIntervalMs = Math.max(token ? 2000 : 6000, Math.ceil(60_000 / limit) + 250);
  }
  if (remaining === '0' && resetMs) {
    resourceResetAt.set(resource, resetMs + 1000);
  }
}

async function paceRequest(safePath, isSearch) {
  const resource = isSearch ? 'search' : 'core';
  const resetAt = resourceResetAt.get(resource) || 0;
  if (resetAt > Date.now()) {
    const waitMs = resetAt - Date.now();
    if (waitMs > MAX_WAIT_MS) {
      throw new Error(`GitHub API ${resource} rate limit exhausted for ${safePath} (resets at ${new Date(resetAt).toISOString()}, wait ${waitMs}ms exceeds ${MAX_WAIT_MS}ms cap)`);
    }
    console.error(`[github-api] Waiting ${waitMs}ms for ${resource} rate limit reset before ${safePath}`);
    await sleep(waitMs);
    resourceResetAt.delete(resource);
  }
  if (isSearch && lastSearchAt > 0) {
    const gap = searchMinIntervalMs - (Date.now() - lastSearchAt);
    if (gap > 0) await sleep(gap);
  }
}

async function get(path) {
  const safePath = path.split('?')[0];
  const isSearch = safePath.startsWith('/search/');
  for (let attempt = 1; ; attempt++) {
    await paceRequest(safePath, isSearch);
    let response;
    try {
      response = await fetch(`https://api.github.com${path}`, {
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      if (isSearch) lastSearchAt = Date.now();
      if (attempt <= MAX_RETRIES) {
        const waitMs = 1000 * 2 ** (attempt - 1) + jitter(500);
        console.error(`[github-api] Retry ${attempt}/${MAX_RETRIES} for ${safePath} after network error (${redact(error?.message)}); waiting ${waitMs}ms`);
        await sleep(waitMs);
        continue;
      }
      throw new Error(`GitHub API network error for ${safePath} after ${MAX_RETRIES} retries: ${redact(error?.message)}`);
    }
    if (isSearch) lastSearchAt = Date.now();
    if (response.ok) {
      updateRateLimitState(response, isSearch);
      try {
        return await response.json();
      } catch (error) {
        throw new Error(`GitHub API invalid JSON for ${safePath}: ${redact(error?.message)}`);
      }
    }
    const rawBody = await response.text().catch(() => '');
    let parsed = null;
    try { parsed = rawBody ? JSON.parse(rawBody) : null; } catch {}
    const message = parsed?.message || rawBody;
    const msgLower = String(message).toLowerCase();
    const meta = formatMeta(response, safePath, message, parsed?.documentation_url);
    if (response.status === 401) throw new Error(meta);
    const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'));
    const resetMs = parseResetMs(response.headers.get('x-ratelimit-reset'));
    const remaining = response.headers.get('x-ratelimit-remaining');
    const isSecondary = retryAfterMs !== null
      || msgLower.includes('secondary rate limit')
      || msgLower.includes('abuse detection');
    const isPrimary = !isSecondary && (remaining === '0' || msgLower.includes('rate limit exceeded'));
    const isServerError = [500, 502, 503, 504].includes(response.status);
    if ((response.status === 403 || response.status === 429) && (isSecondary || isPrimary)) {
      let waitMs;
      if (retryAfterMs !== null) waitMs = retryAfterMs + jitter(1000);
      else if (isPrimary && resetMs) waitMs = Math.max(1000, resetMs - Date.now() + 1000) + jitter(500);
      else waitMs = 15_000 * 2 ** (attempt - 1) + jitter(1000);
      if (attempt <= MAX_RETRIES && waitMs <= MAX_WAIT_MS) {
        console.error(`[github-api] Retry ${attempt}/${MAX_RETRIES} after ${meta}; waiting ${waitMs}ms`);
        await sleep(waitMs);
        continue;
      }
      throw new Error(waitMs > MAX_WAIT_MS ? `${meta} (retry wait ${waitMs}ms exceeds ${MAX_WAIT_MS}ms cap)` : meta);
    }
    if (isServerError && attempt <= MAX_RETRIES) {
      const waitMs = retryAfterMs !== null ? retryAfterMs + jitter(500) : 1000 * 2 ** (attempt - 1) + jitter(500);
      if (waitMs <= MAX_WAIT_MS) {
        console.error(`[github-api] Retry ${attempt}/${MAX_RETRIES} after ${meta}; waiting ${waitMs}ms`);
        await sleep(waitMs);
        continue;
      }
    }
    throw new Error(meta);
  }
}

const isNonNegInt = value => Number.isInteger(value) && value >= 0;

async function search(endpoint, query, perPage = 1, page = 1) {
  const path = `/search/${endpoint}?per_page=${perPage}&page=${page}&q=${encodeURIComponent(query)}`;
  for (let attempt = 1; ; attempt++) {
    const result = await get(path);
    if (!isNonNegInt(result?.total_count)) {
      throw new Error(`GitHub search returned invalid total_count for /search/${endpoint}`);
    }
    if (!result.incomplete_results) return result;
    if (attempt <= MAX_RETRIES) {
      const waitMs = 2000 * 2 ** (attempt - 1) + jitter(500);
      console.error(`[github-api] Retry ${attempt}/${MAX_RETRIES} for /search/${endpoint} after incomplete_results; waiting ${waitMs}ms`);
      await sleep(waitMs);
      continue;
    }
    throw new Error(`GitHub search returned incomplete results for /search/${endpoint}`);
  }
}

function bucketMonthlyCommits(items, year, month) {
  const counts = Array(12).fill(0);
  for (const item of items) {
    const rawDate = item?.commit?.committer?.date;
    if (typeof rawDate !== 'string') return null;
    const parsed = new Date(rawDate);
    if (Number.isNaN(parsed.getTime())) return null;
    if (parsed.getUTCFullYear() === year) {
      const m = parsed.getUTCMonth();
      if (m >= 0 && m <= month) counts[m]++;
    }
  }
  return counts;
}

async function fetchCommitsAndMonthly(owner, sinceStr, year, month) {
  const query = `author:${owner} committer-date:>=${sinceStr}`;
  const first = await search('commits', query, 100, 1);
  const totalCount = first.total_count;
  let monthlyCounts = null;
  if (sinceStr <= `${year}-01-01`) {
    if (totalCount === 0) {
      monthlyCounts = Array(12).fill(0);
    } else if (Array.isArray(first.items) && totalCount <= 100 && first.items.length === totalCount) {
      monthlyCounts = bucketMonthlyCommits(first.items, year, month);
    } else if (Array.isArray(first.items) && totalCount <= 1000) {
      const totalPages = Math.ceil(totalCount / 100);
      if (totalPages - 1 < month + 1) {
        const seen = new Map();
        for (const item of first.items) {
          if (item?.sha) seen.set(item.sha, item);
        }
        let complete = seen.size === first.items.length;
        for (let page = 2; complete && page <= totalPages; page++) {
          const next = await search('commits', query, 100, page);
          if (next.total_count !== totalCount || !Array.isArray(next.items)) {
            complete = false;
            break;
          }
          for (const item of next.items) {
            if (!item?.sha) { complete = false; break; }
            seen.set(item.sha, item);
          }
        }
        if (complete && seen.size === totalCount) {
          monthlyCounts = bucketMonthlyCommits([...seen.values()], year, month);
        }
      }
    }
  }
  return { totalCount, monthlyCounts };
}

async function writeFileAtomic(filePath, content) {
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  try {
    await writeFile(tmpPath, content, 'utf8');
    await rename(tmpPath, filePath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

let stars = 0;
let forks = 0;
let repos = 0;
const languageRepos = [];
const profile = await get(`/users/${encodeURIComponent(user)}`);
if (!isNonNegInt(profile?.followers)) throw new Error('GitHub user profile returned invalid followers count');
for (let page = 1; ; page++) {
  const items = await get(`/users/${encodeURIComponent(user)}/repos?type=owner&per_page=100&page=${page}`);
  if (!Array.isArray(items)) throw new Error('GitHub repos endpoint returned non-array response');
  for (const repo of items) {
    if (!isNonNegInt(repo?.stargazers_count) || !isNonNegInt(repo?.forks_count) || typeof repo?.name !== 'string') {
      throw new Error('GitHub repos endpoint returned invalid repository metadata');
    }
    repos++;
    stars += repo.stargazers_count;
    forks += repo.forks_count;
    if (!repo.fork) languageRepos.push(repo.name);
  }
  if (items.length < 100) break;
}
const now = new Date();
const year = now.getUTCFullYear();
const month = now.getUTCMonth();
const since = new Date(now);
since.setUTCFullYear(since.getUTCFullYear() - 1);
const sinceStr = since.toISOString().slice(0, 10);
const prs = (await search('issues', `author:${user} type:pr`)).total_count;
const issues = (await search('issues', `author:${user} type:issue`)).total_count;
const { totalCount: commits, monthlyCounts } = await fetchCommitsAndMonthly(user, sinceStr, year, month);
const languageBytes = new Map();
for (const repo of languageRepos) {
  const languages = await get(`/repos/${encodeURIComponent(user)}/${encodeURIComponent(repo)}/languages`);
  if (!languages || typeof languages !== 'object' || Array.isArray(languages)) {
    throw new Error(`GitHub languages endpoint returned invalid data for ${repo}`);
  }
  for (const [name, bytes] of Object.entries(languages)) {
    if (!isNonNegInt(bytes)) throw new Error(`GitHub languages endpoint returned invalid byte count for ${repo}`);
    languageBytes.set(name, (languageBytes.get(name) || 0) + bytes);
  }
}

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
const statsSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="495" height="205" viewBox="0 0 495 205">
<rect width="495" height="205" rx="5" fill="#f5f1ea"/>
<g font-family="Segoe UI, Ubuntu, sans-serif" fill="#231f20">
<text x="25" y="36" font-size="18" font-weight="600" fill="#d97742">${escapeXml(user)}'s GitHub Stats</text>
${rows.map(([label, count], i) => `<text x="25" y="${65 + i * 26}" font-size="14">${label}</text><text x="300" y="${65 + i * 26}" font-size="14" font-weight="600">${count}</text>`).join('\n')}
${ring}
</g></svg>\n`;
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
  const pct = totalBytes ? (100 * bytes / totalBytes).toFixed(2) : '0.00';
  return `<circle cx="${x + 5}" cy="${y - 5}" r="5" fill="${color(name)}"/><text x="${x + 16}" y="${y}" font-size="12">${escapeXml(name)} ${pct}%</text>`;
}).join('');
const languagesSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="375" height="205" viewBox="0 0 375 205"><rect width="375" height="205" rx="5" fill="#f5f1ea"/><g font-family="Segoe UI, Ubuntu, sans-serif" fill="#231f20"><text x="25" y="36" font-size="20" font-weight="600" fill="#d97742">Most Used Languages</text>${bars}${legends}</g></svg>\n`;
await writeFileAtomic('stats.svg', statsSvg);
await writeFileAtomic('languages.svg', languagesSvg);
if (process.env.SHARED_STATS_FILE) {
  await writeFileAtomic(process.env.SHARED_STATS_FILE, JSON.stringify({
    user, year, month, since: sinceStr, prs, issues, commits, stars, forks, monthlyCounts,
  }) + '\n');
}
console.log(JSON.stringify({ stars, commits, prs, issues, repos, grade }));
