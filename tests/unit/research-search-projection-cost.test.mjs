import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import Database from 'better-sqlite3';
import {fileURLToPath} from 'node:url';
import {Converter} from 'opencc-js/t2cn';
import {pinyin} from 'pinyin-pro';

// Count actual transliterations at the SQLite callback seam without exposing
// test instrumentation from the production normalizer.
const {outputFiles} = await build({
  stdin: {contents: `export {registerSearchFunctions, searchMatchScore} from './src/main/plugins/research/search-normalization';
    export {calls} from 'pinyin-pro';`, resolveDir: process.cwd()},
  bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent',
  plugins: [{name: 'count-transliterations', setup(builder) {
    builder.onResolve({filter: /^pinyin-pro$/}, () => ({path: 'pinyin-pro', namespace: 'counted-pinyin'}));
    builder.onLoad({filter: /.*/, namespace: 'counted-pinyin'}, () => ({
      contents: `import {pinyin as actual} from ${JSON.stringify(fileURLToPath(import.meta.resolve('pinyin-pro')))};
        let count = 0;
        export function pinyin(...args) {count++; return actual(...args);}
        export const calls = () => count;`,
      resolveDir: process.cwd()
    }));
  }}]
});
const {registerSearchFunctions, searchMatchScore, calls} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

test('full pinyin matches and long misses avoid unused initials without changing short-query matches', () => {
  let before = calls();
  assert.equal(searchMatchScore('全拼命中避免額外計算16327', 'quanpin'), 1);
  assert.equal(calls() - before, 1, 'a full pinyin match needs only its full projection');
  before = calls();
  assert.equal(searchMatchScore('長查詢未命中避免額外計算17493', 'stillunmatched'), 0);
  assert.equal(calls() - before, 1, 'long queries never use initials');
  before = calls();
  assert.equal(searchMatchScore('北京大學語言模型74912', 'bjdx'), 1);
  assert.equal(calls() - before, 2, 'short initials queries still compute both required projections');
  before = calls();
  assert.equal(searchMatchScore('北京大學語言模型74912', 'bjdx'), 1);
  assert.equal(calls() - before, 0, 'the warm initials projection remains reusable');
});

test('SQL scans reuse equal-width numeric projections beyond the whole-document cache capacity', () => {
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE originals(content TEXT NOT NULL)');
    const insert = db.prepare('INSERT INTO originals VALUES (?)');
    db.transaction(() => {
      for (let index = 0; index < 2_200; index++) insert.run(JSON.stringify({
        id: `paper-${index}`, title: `注意力機制 Multi‑Agent ${index}`, authors: ['作者'], revision: index
      }));
    })();
    registerSearchFunctions(db);
    const statement = db.prepare('SELECT COUNT(*) FROM originals WHERE roc_search_match(content,?)>0').pluck();
    const before = calls();
    assert.equal(statement.get('zhuyili'), 2_200);
    assert.equal(statement.get('unmatched'), 0);
    assert.equal(statement.get('zz'), 2_200);
    assert.ok(calls() - before <= 24, `equal-width metadata variants caused ${calls() - before} transliterations`);
    db.prepare('UPDATE originals SET content=?').run(JSON.stringify({title: '图神经网络'}));
    assert.equal(statement.get('zhuyili'), 0);
    assert.equal(statement.get('tushenjing'), 2_200);
  } finally {db.close();}
});

test('phonetic reuse retains the existing whole-document cache capacity for distinct titles', () => {
  const numerals = '零一二三四五六七八九';
  const texts = Array.from({length: 1_200}, (_, index) => JSON.stringify({
    id: `distinct-${index}`, title: `獨立注意力機制${[...String(index)].map(digit => numerals[Number(digit)]).join('')}`
  }));
  for (const text of texts) assert.equal(searchMatchScore(text, 'zhuyili'), 1);
  const before = calls();
  for (const text of texts) assert.equal(searchMatchScore(text, 'zhuyili'), 1);
  assert.equal(calls() - before, 0, 'template aliases must not halve the capacity for distinct source projections');
});

test('projection reuse preserves whole-string transliteration, polyphonic context and literal barriers', () => {
  const simplify = Converter({from: 't', to: 'cn'});
  const fold = text => text.normalize('NFKC').toLowerCase().replace(/\u00ad/gu, '')
    .replace(/[\p{Dash_Punctuation}\u2212]/gu, '-').replace(/\s+/gu, ' ').trim();
  const compact = text => text.replace(/[-\s]/gu, '');
  const options = {toneType: 'none', type: 'array', nonZh: 'consecutive', v: true};
  const phrases = ['重慶銀行行長', '長大後重新出發', '音樂與快樂', '朝陽便宜研究', '一模一樣',
    '乾隆與乾燥', '阿Q正傳', '綠色女兒', '西安注意力機制', '𠀀模型', 'café naïve µ模型', 'İSTANBUL Straße模型'];
  const separators = ['0', '123', '"', ',', ':', '{', '}', '[', ']', '１２，', '\\u4e00', '🙂'];
  let comparisons = 0;
  for (const phrase of phrases) for (const separator of separators) {
    const text = JSON.stringify({title: `${phrase}${separator}圖神經網絡`, authors: [phrase], revision: 123});
    const folded = fold(text), canonical = simplify(folded), compacted = compact(canonical);
    // The reference deliberately transliterates the entire original string, as
    // the pre-optimization matcher did, rather than reproducing the numeric template.
    const full = compact(pinyin(canonical, options).join(''));
    const initials = compact(pinyin(canonical, {...options, pattern: 'first'}).join(''));
    const left = pinyin(simplify(fold(phrase)), options).join('');
    const queries = new Set(['unmatched', 'chongqing', 'zhongqing', 'yinhang', 'yinxing', 'zhangda', 'changda',
      'yinyue', 'yinle', 'lvse', 'lǜ sè', 'tushenjing', `${left}tushenjingwangluo`, '图神经网络', separator,
      ...(full.match(/[a-zv]{2,}/gu) ?? []), ...(initials.match(/[a-zv]{2,8}/gu) ?? [])]);
    for (const query of queries) {
      const needle = fold(query), normalized = simplify(needle);
      const plain = normalized.normalize('NFD').replace(/u\u0308/gu, 'v').replace(/\p{Mark}/gu, '');
      const key = compact(plain);
      const phonetic = /^[a-zv\s-]+$/u.test(plain) && key.length >= 2;
      const expected = folded.includes(needle) ? 4 : canonical.includes(normalized) ? 3
        : compact(normalized) && compacted.includes(compact(normalized)) ? 2
          : phonetic && (full.includes(key) || key.length <= 8 && initials.includes(key)) ? 1 : 0;
      assert.equal(searchMatchScore(text, query), expected, JSON.stringify({phrase, separator, query}));
      comparisons++;
    }
  }
  assert.ok(comparisons > 3_000);
});
