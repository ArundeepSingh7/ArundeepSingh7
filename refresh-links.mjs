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
const updated = readme.replace(marker, `<!-- stats-cards-start -->\n${images.join('\n')}\n<!-- stats-cards-end -->`);
if (updated !== readme) await writeFile('README.md', updated);
