import {readFile} from 'node:fs/promises';
import {evaluateSearchQuality,corpusSchema} from './lib/search-quality.mjs';
const args=process.argv.slice(2);
const corpus=corpusSchema.parse(JSON.parse(await readFile(new URL('../evaluation/corpora/search/queries.json',import.meta.url),'utf8')));
if(args.length===1&&args[0]==='--check') {
  process.stdout.write(`Validated ${corpus.queries.length} fixed search queries. No network requests.\n`);
} else if(args.length===1&&!args[0].startsWith('--')) {
  const observations=JSON.parse(await readFile(args[0],'utf8'));
  process.stdout.write(JSON.stringify(evaluateSearchQuality(corpus,observations),null,2)+'\n');
} else {
  process.stderr.write('Usage: node scripts/evaluate-search-quality.mjs --check | observations.json\n');
  process.exitCode=2;
}
