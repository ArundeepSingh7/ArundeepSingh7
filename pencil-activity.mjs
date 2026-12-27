import { readFile, writeFile } from 'node:fs/promises';

const user = process.env.GH_USER || 'ArundeepSingh7';
const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'profile-pencil-activity' };
if (process.env.GITHUB_TOKEN) headers.Authorization = 'Bearer ' + process.env.GITHUB_TOKEN;
async function api(path, body) {
  const r = await fetch('https://api.github.com' + path, {
    headers: body ? { ...headers, 'Content-Type': 'application/json' } : headers,
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {})
  });
  if (!r.ok) throw new Error('GitHub API ' + r.status + ' for ' + path);
  return r.json();
}
async function search(endpoint, q) {
  const r = await api('/search/' + endpoint + '?per_page=1&q=' + encodeURIComponent(q));
  if (r.incomplete_results || !Number.isInteger(r.total_count)) throw new Error('Incomplete search');
  return r.total_count;
}
const now = new Date(), year = now.getUTCFullYear(), month = now.getUTCMonth();
const counts = Array(12).fill(0);
let prs, issues, reviews, stars = 0, forks = 0, contributions;
if (process.argv[2] === '--test') {
  counts.splice(0, 12, 0, 0, 1, 0, 3, 0, 8, 2, 0, 4, 0, 25);
  prs = 2; issues = 0; reviews = 0; stars = 0; forks = 1; contributions = 76;
} else {
  for (let m = 0; m <= month; m++) {
    const start = new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 10);
    const end = new Date(Date.UTC(year, m + 1, 0)).toISOString().slice(0, 10);
    counts[m] = await search('commits', 'author:' + user + ' committer-date:' + start + '..' + end);
  }
  prs = await search('issues', 'author:' + user + ' type:pr');
  issues = await search('issues', 'author:' + user + ' type:issue');
  for (let page = 1; ; page++) {
    const repos = await api('/users/' + encodeURIComponent(user) + '/repos?type=owner&per_page=100&page=' + page);
    for (const repo of repos) { stars += repo.stargazers_count; forks += repo.forks_count; }
    if (repos.length < 100) break;
  }
  const result = await api('/graphql', {
    query: 'query($login:String!){user(login:$login){contributionsCollection{totalPullRequestReviewContributions contributionCalendar{totalContributions}}}}',
    variables: { login: user }
  });
  if (result.errors || !result.data?.user) throw new Error('Contribution query failed');
  reviews = result.data.user.contributionsCollection.totalPullRequestReviewContributions;
  contributions = result.data.user.contributionsCollection.contributionCalendar.totalContributions;
}

const defs = await readFile('pencil-defs.txt', 'utf8');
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
    ink+='<path d="'+d+'" transform="translate(0 '+off+')" stroke="'+(k%3===0?'#79563c':'#c87937')+'" stroke-width="'+(k%4===0?'.7':'.38')+'" opacity=".32" stroke-dasharray="'+dash.join(' ')+'" stroke-dashoffset="'+phase+'"><animate attributeName="stroke-dashoffset" from="'+phase+'" to="'+(phase+period)+'" dur="'+(7+i%4)+'s" repeatCount="indefinite"/></path>';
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
 shade+'<g font-family="Georgia,serif">'+
 '<path d="M30 240 H760" stroke="#c6b398"/>'+strokes+labels+motionSvg+
 grid+'<polygon points="'+shape+'" fill="#d9833b" fill-opacity=".22"/><polygon points="'+shape+'" fill="url(#graphite)" stroke="#c46b27" stroke-width="1.7" filter="url(#rough)"/>'+
 radarLabels+'<text x="30" y="291" font-size="16" fill="#74421e">'+contributions+' contributions</text><text x="230" y="291" font-size="16" fill="#74421e">'+stars+' stars</text></g></svg>\n';
await writeFile('activity.svg',svg);
