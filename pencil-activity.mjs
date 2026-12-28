import { readFile, rename, unlink, writeFile } from 'node:fs/promises';

const user = process.env.GH_USER || 'ArundeepSingh7';
const token = process.env.GITHUB_TOKEN?.trim() || '';
const headers = {
  Accept: 'application/vnd.github+json',
  'User-Agent': 'profile-pencil-activity',
  'X-GitHub-Api-Version': '2022-11-28',
};
if (token) headers.Authorization = 'Bearer ' + token;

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
  const parts = ['auth=' + (token ? 'present' : 'absent')];
  const resource = response.headers.get('x-ratelimit-resource');
  const limit = response.headers.get('x-ratelimit-limit');
  const remaining = response.headers.get('x-ratelimit-remaining');
  const used = response.headers.get('x-ratelimit-used');
  const reset = response.headers.get('x-ratelimit-reset');
  const retryAfter = response.headers.get('retry-after');
  const requestId = response.headers.get('x-github-request-id');
  const permissions = response.headers.get('x-accepted-github-permissions');
  if (resource) parts.push('resource=' + resource);
  if (limit) parts.push('limit=' + limit);
  if (remaining) parts.push('remaining=' + remaining);
  if (used) parts.push('used=' + used);
  const resetMs = parseResetMs(reset);
  if (resetMs) parts.push('reset=' + new Date(resetMs).toISOString());
  if (retryAfter) parts.push('retry-after=' + retryAfter);
  if (requestId) parts.push('request-id=' + requestId);
  if (permissions) parts.push('permissions=' + permissions);
  if (docUrl) parts.push('docs=' + redact(docUrl));
  const detail = message ? ': "' + redact(message) + '"' : '';
  return 'GitHub API ' + response.status + ' for ' + safePath + ' (' + parts.join(', ') + ')' + detail;
}

function updateRateLimitState(response, resource) {
  const effectiveResource = response.headers.get('x-ratelimit-resource') || resource;
  const limit = Number(response.headers.get('x-ratelimit-limit'));
  const remaining = response.headers.get('x-ratelimit-remaining');
  const resetMs = parseResetMs(response.headers.get('x-ratelimit-reset'));
  if (resource === 'search' && Number.isFinite(limit) && limit > 0) {
    searchMinIntervalMs = Math.max(token ? 2000 : 6000, Math.ceil(60_000 / limit) + 250);
  }
  if (remaining === '0' && resetMs) {
    resourceResetAt.set(effectiveResource, resetMs + 1000);
  }
}

async function paceRequest(safePath, resource) {
  const resetAt = resourceResetAt.get(resource) || 0;
  if (resetAt > Date.now()) {
    const waitMs = resetAt - Date.now();
    if (waitMs > MAX_WAIT_MS) {
      throw new Error('GitHub API ' + resource + ' rate limit exhausted for ' + safePath + ' (resets at ' + new Date(resetAt).toISOString() + ', wait ' + waitMs + 'ms exceeds ' + MAX_WAIT_MS + 'ms cap)');
    }
    console.error('[github-api] Waiting ' + waitMs + 'ms for ' + resource + ' rate limit reset before ' + safePath);
    await sleep(waitMs);
    resourceResetAt.delete(resource);
  }
  if (resource === 'search' && lastSearchAt > 0) {
    const gap = searchMinIntervalMs - (Date.now() - lastSearchAt);
    if (gap > 0) await sleep(gap);
  }
}

async function api(path, body) {
  const safePath = path.split('?')[0];
  const isSearch = safePath.startsWith('/search/');
  const resource = safePath === '/graphql' ? 'graphql' : (isSearch ? 'search' : 'core');
  for (let attempt = 1; ; attempt++) {
    await paceRequest(safePath, resource);
    let r;
    try {
      r = await fetch('https://api.github.com' + path, {
        headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
        ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      if (isSearch) lastSearchAt = Date.now();
      if (attempt <= MAX_RETRIES) {
        const waitMs = 1000 * 2 ** (attempt - 1) + jitter(500);
        console.error('[github-api] Retry ' + attempt + '/' + MAX_RETRIES + ' for ' + safePath + ' after network error (' + redact(error?.message) + '); waiting ' + waitMs + 'ms');
        await sleep(waitMs);
        continue;
      }
      throw new Error('GitHub API network error for ' + safePath + ' after ' + MAX_RETRIES + ' retries: ' + redact(error?.message));
    }
    if (isSearch) lastSearchAt = Date.now();
    if (r.ok) {
      updateRateLimitState(r, resource);
      let data;
      try {
        data = await r.json();
      } catch (error) {
        throw new Error('GitHub API invalid JSON for ' + safePath + ': ' + redact(error?.message));
      }
      if (resource === 'graphql' && Array.isArray(data?.errors) && data.errors.length > 0) {
        const errMsg = data.errors.map(e => e?.message || e?.type || 'unknown').join('; ');
        const isRateLimited = data.errors.some(e => e?.type === 'RATE_LIMITED' || /rate limit/i.test(e?.message || ''));
        if (isRateLimited && attempt <= MAX_RETRIES) {
          const retryAfterMs = parseRetryAfterMs(r.headers.get('retry-after'));
          const resetMs = parseResetMs(r.headers.get('x-ratelimit-reset'));
          const waitMs = retryAfterMs !== null
            ? retryAfterMs + jitter(1000)
            : (resetMs && resetMs > Date.now() && resetMs - Date.now() + 1000 <= MAX_WAIT_MS
              ? resetMs - Date.now() + 1000 + jitter(500)
              : 15_000 * 2 ** (attempt - 1) + jitter(1000));
          if (waitMs <= MAX_WAIT_MS) {
            console.error('[github-api] Retry ' + attempt + '/' + MAX_RETRIES + ' for ' + safePath + ' after GraphQL rate limit ("' + redact(errMsg) + '"); waiting ' + waitMs + 'ms');
            await sleep(waitMs);
            continue;
          }
        }
        throw new Error('Contribution query failed: ' + redact(errMsg));
      }
      return data;
    }
    const rawBody = await r.text().catch(() => '');
    let parsed = null;
    try { parsed = rawBody ? JSON.parse(rawBody) : null; } catch {}
    const message = parsed?.message || rawBody;
    const msgLower = String(message).toLowerCase();
    const meta = formatMeta(r, safePath, message, parsed?.documentation_url);
    if (r.status === 401) throw new Error(meta);
    const retryAfterMs = parseRetryAfterMs(r.headers.get('retry-after'));
    const resetMs = parseResetMs(r.headers.get('x-ratelimit-reset'));
    const remaining = r.headers.get('x-ratelimit-remaining');
    const isSecondary = retryAfterMs !== null
      || msgLower.includes('secondary rate limit')
      || msgLower.includes('abuse detection');
    const isPrimary = !isSecondary && (remaining === '0' || msgLower.includes('rate limit exceeded'));
    const isServerError = [500, 502, 503, 504].includes(r.status);
    if ((r.status === 403 || r.status === 429) && (isSecondary || isPrimary)) {
      let waitMs;
      if (retryAfterMs !== null) waitMs = retryAfterMs + jitter(1000);
      else if (isPrimary && resetMs) waitMs = Math.max(1000, resetMs - Date.now() + 1000) + jitter(500);
      else waitMs = 15_000 * 2 ** (attempt - 1) + jitter(1000);
      if (attempt <= MAX_RETRIES && waitMs <= MAX_WAIT_MS) {
        console.error('[github-api] Retry ' + attempt + '/' + MAX_RETRIES + ' after ' + meta + '; waiting ' + waitMs + 'ms');
        await sleep(waitMs);
        continue;
      }
      throw new Error(waitMs > MAX_WAIT_MS ? meta + ' (retry wait ' + waitMs + 'ms exceeds ' + MAX_WAIT_MS + 'ms cap)' : meta);
    }
    if (isServerError && attempt <= MAX_RETRIES) {
      const waitMs = retryAfterMs !== null ? retryAfterMs + jitter(500) : 1000 * 2 ** (attempt - 1) + jitter(500);
      if (waitMs <= MAX_WAIT_MS) {
        console.error('[github-api] Retry ' + attempt + '/' + MAX_RETRIES + ' after ' + meta + '; waiting ' + waitMs + 'ms');
        await sleep(waitMs);
        continue;
      }
    }
    throw new Error(meta);
  }
}

const isNonNegInt = value => Number.isInteger(value) && value >= 0;

async function searchRaw(endpoint, q, perPage = 1, page = 1) {
  const path = '/search/' + endpoint + '?per_page=' + perPage + '&page=' + page + '&q=' + encodeURIComponent(q);
  for (let attempt = 1; ; attempt++) {
    const r = await api(path);
    if (!isNonNegInt(r?.total_count)) throw new Error('Invalid search response for /search/' + endpoint);
    if (!r.incomplete_results) return r;
    if (attempt <= MAX_RETRIES) {
      const waitMs = 2000 * 2 ** (attempt - 1) + jitter(500);
      console.error('[github-api] Retry ' + attempt + '/' + MAX_RETRIES + ' for /search/' + endpoint + ' after incomplete_results; waiting ' + waitMs + 'ms');
      await sleep(waitMs);
      continue;
    }
    throw new Error('Incomplete search for /search/' + endpoint);
  }
}

async function search(endpoint, q) {
  return (await searchRaw(endpoint, q, 1, 1)).total_count;
}

function bucketMonthlyCommits(items, year, month) {
  const result = Array(12).fill(0);
  for (const item of items) {
    const rawDate = item?.commit?.committer?.date;
    if (typeof rawDate !== 'string') return null;
    const parsed = new Date(rawDate);
    if (Number.isNaN(parsed.getTime())) return null;
    if (parsed.getUTCFullYear() === year) {
      const m = parsed.getUTCMonth();
      if (m >= 0 && m <= month) result[m]++;
    }
  }
  return result;
}

async function fetchMonthlyCommits(owner, year, month, todayStr) {
  const rangeQuery = 'author:' + owner + ' committer-date:' + year + '-01-01..' + todayStr;
  const first = await searchRaw('commits', rangeQuery, 100, 1);
  const totalCount = first.total_count;
  if (totalCount === 0) return Array(12).fill(0);
  if (Array.isArray(first.items) && totalCount <= 100 && first.items.length === totalCount) {
    const bucketed = bucketMonthlyCommits(first.items, year, month);
    if (bucketed) return bucketed;
  } else if (Array.isArray(first.items) && totalCount <= 1000) {
    const totalPages = Math.ceil(totalCount / 100);
    if (totalPages - 1 < month + 1) {
      const seen = new Map();
      for (const item of first.items) {
        if (item?.sha) seen.set(item.sha, item);
      }
      let complete = seen.size === first.items.length;
      for (let page = 2; complete && page <= totalPages; page++) {
        const next = await searchRaw('commits', rangeQuery, 100, page);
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
        const bucketed = bucketMonthlyCommits([...seen.values()], year, month);
        if (bucketed) return bucketed;
      }
    }
  }
  const fallback = Array(12).fill(0);
  for (let m = 0; m <= month; m++) {
    const start = new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 10);
    const end = new Date(Date.UTC(year, m + 1, 0)).toISOString().slice(0, 10);
    fallback[m] = await search('commits', 'author:' + owner + ' committer-date:' + start + '..' + end);
  }
  return fallback;
}

async function readSharedStats(year, month) {
  const filePath = process.env.SHARED_STATS_FILE;
  if (!filePath) return null;
  try {
    const data = JSON.parse(await readFile(filePath, 'utf8'));
    if (data?.user === user && data?.year === year && data?.month === month) return data;
  } catch (error) {
    console.error('[github-api] Ignoring shared stats cache: ' + redact(error?.message));
  }
  return null;
}

async function writeFileAtomic(filePath, content) {
  const tmpPath = filePath + '.tmp.' + process.pid + '.' + Date.now();
  try {
    await writeFile(tmpPath, content, 'utf8');
    await rename(tmpPath, filePath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}

const now = new Date(), year = now.getUTCFullYear(), month = now.getUTCMonth();
const todayStr = now.toISOString().slice(0, 10);
const counts = Array(12).fill(0);
let prs, issues, reviews, stars = 0, forks = 0, contributions;
if (process.argv[2] === '--test') {
  counts.splice(0, 12, 0, 0, 1, 0, 3, 0, 8, 2, 0, 4, 0, 25);
  prs = 2; issues = 0; reviews = 0; stars = 0; forks = 1; contributions = 76;
} else {
  const shared = await readSharedStats(year, month);
  if (Array.isArray(shared?.monthlyCounts) && shared.monthlyCounts.length === 12 && shared.monthlyCounts.every(isNonNegInt)) {
    counts.splice(0, 12, ...shared.monthlyCounts);
  } else {
    counts.splice(0, 12, ...(await fetchMonthlyCommits(user, year, month, todayStr)));
  }
  prs = isNonNegInt(shared?.prs) ? shared.prs : await search('issues', 'author:' + user + ' type:pr');
  issues = isNonNegInt(shared?.issues) ? shared.issues : await search('issues', 'author:' + user + ' type:issue');
  if (isNonNegInt(shared?.stars) && isNonNegInt(shared?.forks)) {
    stars = shared.stars;
    forks = shared.forks;
  } else {
    for (let page = 1; ; page++) {
      const repos = await api('/users/' + encodeURIComponent(user) + '/repos?type=owner&per_page=100&page=' + page);
      if (!Array.isArray(repos)) throw new Error('GitHub repos endpoint returned non-array response');
      for (const repo of repos) {
        if (!isNonNegInt(repo?.stargazers_count) || !isNonNegInt(repo?.forks_count)) {
          throw new Error('GitHub repos endpoint returned invalid repository metadata');
        }
        stars += repo.stargazers_count;
        forks += repo.forks_count;
      }
      if (repos.length < 100) break;
    }
  }
  const result = await api('/graphql', {
    query: 'query($login:String!){user(login:$login){contributionsCollection{totalPullRequestReviewContributions contributionCalendar{totalContributions}}}}',
    variables: { login: user }
  });
  if (result.errors || !result.data?.user) throw new Error('Contribution query failed');
  reviews = result.data.user.contributionsCollection.totalPullRequestReviewContributions;
  contributions = result.data.user.contributionsCollection.contributionCalendar.totalContributions;
}

if (!counts.every(isNonNegInt) || ![prs, issues, reviews, stars, forks, contributions].every(isNonNegInt)) {
  throw new Error('Invalid profile activity metrics; refusing to overwrite activity.svg');
}

const defs = await readFile('pencil-defs.txt', 'utf8');
if (!defs.includes('</defs>')) throw new Error('pencil-defs.txt missing </defs>');
const max = Math.max(1, ...counts), x = i => 30 + 65*i, y = i => 240 - 50*counts[i]/max;
let masks = '', strokes = '', shade = '', motion = 'M30 ' + y(0), lengths = [0], labels = '';
const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const segments = [];
for (let i=1; i<=month; i++) {
  const a=x(i-1), b=x(i), m=(a+b)/2, ya=y(i-1), yb=y(i);
  const d='M'+a+' '+ya+' C'+m+' '+ya+','+m+' '+yb+','+b+' '+yb;
  motion+=' C'+m+' '+ya+','+m+' '+yb+','+b+' '+yb;
  let len=0,px=a,py=ya;
  for(let j=1;j<=80;j++){
    const t=j/80,q=1-t,xx=q*q*q*a+3*q*q*t*m+3*q*t*t*m+t*t*t*b;
    const yy=q*q*q*ya+3*q*q*t*ya+3*q*t*t*yb+t*t*t*yb;
    len+=Math.hypot(xx-px,yy-py);px=xx;py=yy;
  }
  len=Math.ceil(len)+1; lengths.push(lengths.at(-1)+len);
  const start=(i-1)/12,end=i/12;
  masks+='<mask id="p'+i+'" maskUnits="userSpaceOnUse" x="0" y="0" width="790" height="310"><path d="'+d+'" fill="none" stroke="white" stroke-width="12" stroke-linecap="round" stroke-dasharray="'+len+' '+len+'" stroke-dashoffset="'+len+'"><animate attributeName="stroke-dashoffset" values="'+len+';'+len+';0;0" keyTimes="0;'+start+';'+end+';1" dur="12s" repeatCount="indefinite"/></path></mask>';
  let ink='';
  for(let k=0;k<14;k++){
    const off=(k-6.5)*.20;
    const dash=[3+(i*3+k*5)%7,1+(i+k)%3,5+(i*7+k*3)%9,1+(i*2+k)%3];
    const period=dash.reduce((a,b)=>a+b,0), phase=(i*11+k*7)%period;
    ink+='<path d="'+d+'" transform="translate(0 '+off+')" stroke="'+(k%3===0?'#79563c':'#c87937')+'" stroke-width="'+(k%4===0?'.7':'.38')+'" opacity=".32" stroke-dasharray="'+dash.join(' ')+'" stroke-dashoffset="'+phase+'"/>';
  }
  strokes+='<g mask="url(#p'+i+')" fill="none" stroke-linecap="round">'+ink+'</g>';
  const area=d+' L'+b+' 240 H'+a+' Z';
  shade+='<g opacity="0"><path d="'+area+'" fill="url(#fadeShade)"/><path d="'+area+'" fill="url(#graphite)" mask="url(#softHatch)" opacity=".82"/><animate attributeName="opacity" values="0;0;1;1" keyTimes="0;'+start+';'+end+';1" dur="12s" repeatCount="indefinite"/></g>';
  segments.push(d);
}
for(let i=0;i<12;i++){
  labels+='<text x="'+x(i)+'" y="258" font-size="11" text-anchor="middle" fill="#796652">'+monthNames[i]+'</text>';
  if(i<=month) labels+='<g opacity="0"><text x="'+x(i)+'" y="'+(y(i)-10)+'" font-size="12" text-anchor="middle" fill="#99501e">'+counts[i]+'</text><animate attributeName="opacity" values="0;0;1;1" keyTimes="0;'+Math.max(.00001,i/12-.00001)+';'+Math.max(.00002,i/12)+';1" dur="12s" repeatCount="indefinite"/></g>';
}
const total=lengths.at(-1)||1;
const keyPoints=lengths.map(v=>v/total).concat(1).join(';');
const keyTimes=Array.from({length:lengths.length},(_,i)=>i/12).concat(1).join(';');
const cx=657,cy=90,R=42, point=(r,i)=>[cx+r*Math.cos(-Math.PI/2+i*2*Math.PI/5),cy+r*Math.sin(-Math.PI/2+i*2*Math.PI/5)];
const polygon=r=>Array.from({length:5},(_,i)=>point(r,i).join(',')).join(' ');
let grid='';
for(let j=1;j<=4;j++)grid+='<polygon points="'+polygon(R*j/4)+'" fill="none" stroke="#bda587" stroke-dasharray="3 3"/>';
for(let i=0;i<5;i++){const [a,b]=point(R,i);grid+='<path d="M'+cx+' '+cy+' L'+a+' '+b+'" stroke="#bda587"/>'}
const metrics=[counts.reduce((a,b)=>a+b,0),prs,forks,reviews,issues];
const cap=Math.max(1,...metrics);
const shape=metrics.map((v,i)=>point(5+34*Math.sqrt(v/cap),i).join(',')).join(' ');
const names=['Commits','PRs','Forks','Reviews','Issues'];
const pos=[[657,35,'middle'],[707,81,'start'],[687,143,'start'],[627,143,'end'],[607,81,'end']];
const radarLabels=names.map((n,i)=>'<text x="'+pos[i][0]+'" y="'+pos[i][1]+'" text-anchor="'+pos[i][2]+'" font-size="11" font-weight="600" fill="#74421e">'+n+' · '+metrics[i]+'</text>').join('');
// The pencil leans with the local curve slope while the drawn data stays exact.
const angles=[],rotationTimes=[];
for(let i=0;i<month;i++)for(const t of [0,.25,.5,.75]){
  const slope=(y(i+1)-y(i))*6*t*(1-t)/65;
  angles.push((40+Math.atan(slope)*180/Math.PI*.65+Math.sin(i*2.31+t*9)*1.5).toFixed(2));
  rotationTimes.push(((i+t)/12).toFixed(5));
}
angles.push(40,40);rotationTimes.push(Math.max(.00001,month/12),1);
const motionSvg='<g><animateMotion dur="12s" repeatCount="indefinite" calcMode="linear" keyPoints="'+keyPoints+'" keyTimes="'+keyTimes+'" path="'+motion+'"/><g><animateTransform attributeName="transform" type="rotate" values="'+angles.join(';')+'" keyTimes="'+rotationTimes.join(';')+'" dur="12s" repeatCount="indefinite"/><g transform="scale(.95)"><path d="M0 0 L-8 -3 L-8 3Z" fill="#a66532"/><path d="M-8 -3 H-25 V3 H-8Z" fill="#dc843c" stroke="#a65a26"/></g></g></g>';
const svg='<svg xmlns="http://www.w3.org/2000/svg" width="790" height="310" viewBox="0 0 790 310">'+
 defs.replace('</defs>',masks+'</defs>')+
 '<rect x="1" y="1" width="788" height="308" rx="13" fill="#fffaf0" stroke="#cdbda5"/>'+
 '<rect x="1" y="1" width="788" height="308" rx="13" fill="url(#paperShade)"/>'+
 '<rect x="3" y="3" width="784" height="304" rx="11" filter="url(#paper)" opacity=".065"/>'+
 '<rect x="2" y="2" width="786" height="306" fill="url(#paperWeave)" opacity=".6" rx="12"/>'+
 shade+'<g font-family="Georgia,serif"><text x="30" y="34" font-size="23" fill="#74421e">Commit Trail</text>'+
 '<path d="M30 240 H760" stroke="#c6b398"/>'+strokes+labels+motionSvg+
 grid+'<polygon points="'+shape+'" fill="#d9833b" fill-opacity=".22" stroke="#c46b27" stroke-width="1.7" filter="url(#rough)"/>'+
 radarLabels+'<text x="30" y="291" font-size="16" fill="#74421e">'+contributions+' contributions</text><text x="230" y="291" font-size="16" fill="#74421e">'+stars+' stars</text></g></svg>\n';
await writeFileAtomic('activity.svg',svg);
