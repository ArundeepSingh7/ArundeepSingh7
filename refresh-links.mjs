import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const repo = process.env.GITHUB_REPOSITORY || 'ArundeepSingh7/ArundeepSingh7';
const branch = 'main';
const cards = [['stats.svg', 'GitHub public stats'], ['streak.svg', 'Contribution streak'],
  ['languages.svg', 'Most used languages']];
const images = [];
for (const [file, alt] of cards) {
  const hash = createHash('sha256').update(await readFile(file)).digest('hex').slice(0, 16);
  images.push(`<img src="https://raw.githubusercontent.com/${repo}/${branch}/${file}?v=${hash}" height="165" alt="${alt}"/>`);
}
const readme = await readFile('README.md', 'utf8');
const marker = /<!-- stats-cards-start -->[\s\S]*?<!-- stats-cards-end -->/;
if (!marker.test(readme)) throw new Error('Stats card markers missing from README');
let updated = readme.replace(marker, `<!-- stats-cards-start -->\n${images.join('\n')}\n<!-- stats-cards-end -->`);
const visualsMarker = /<!-- visuals-start -->[\s\S]*?<!-- visuals-end -->/;
if (!visualsMarker.test(updated)) throw new Error('Visuals markers missing from README');
const visuals = [];
for (const [file, alt] of [['activity.svg', 'Weekly GitHub contribution activity'], ['neural-network.svg', 'Animated neural network']]) {
  const hash = createHash('sha256').update(await readFile(file)).digest('hex').slice(0, 16);
  visuals.push(`<img src="https://raw.githubusercontent.com/${repo}/${branch}/${file}?v=${hash}" width="100%" alt="${alt}"/>`);
}
updated = updated.replace(visualsMarker, `<!-- visuals-start -->\n${visuals.join('\n')}\n<!-- visuals-end -->`);
if (updated !== readme) await writeFile('README.md', updated);
