import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import electronPath from 'electron';
import { _electron } from './fixtures/electron.mjs';
import { buildViteRenderer } from './fixtures/build-vite-renderer.mjs';

let directory, app, page;
before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'roc-tiptap-roundtrip-'));
  await buildViteRenderer({ directory, script: `
    import {Editor} from '@tiptap/react';
    import StarterKit from '@tiptap/starter-kit';
    import {Markdown} from '@tiptap/markdown';
    import {TableKit} from '@tiptap/extension-table';
    import {Mathematics} from '@tiptap/extension-mathematics';
    window.roundtrip = async content => {
      const element = document.createElement('div'); document.body.append(element);
      const editor = new Editor({element, extensions: [StarterKit, Markdown, TableKit, Mathematics.configure({katexOptions:{trust:false,maxExpand:1000}})], content, contentType:'markdown'});
      try {
        // Apply the same trailing-caret transaction used after content commands.
        editor.view.dispatch(editor.state.tr);
        const original = editor.getJSON(), markdown = editor.getMarkdown();
        editor.commands.setContent(markdown, {contentType:'markdown',emitUpdate:false});
        const reparsed = editor.getJSON();
        editor.commands.setContent(original, {emitUpdate:false});
        const restored = editor.getMarkdown();
        const before = editor.getJSON();
        editor.chain().focus('end').insertContent(' roundtrip edit').run();
        editor.commands.undo(); const undone = editor.getJSON();
        editor.commands.redo(); const redone = editor.getText();
        return {original,reparsed,markdown,restored,before,undone,redone};
      } finally {editor.destroy();element.remove();}
    };
  `, style: '' });
  await writeFile(join(directory, 'main.cjs'), `const {app,BrowserWindow}=require('electron');
app.setPath('userData',${JSON.stringify(join(directory,'data'))});app.whenReady().then(()=>new BrowserWindow({show:false}).loadFile(${JSON.stringify(join(directory,'index.html'))}));`);
  app = await _electron.launch({executablePath:electronPath,args:[join(directory,'main.cjs')]});
  page = await app.firstWindow(); await page.waitForFunction(()=>typeof window.roundtrip==='function');
});
after(async () => {try {await app?.close();} finally {if(directory)await rm(directory,{recursive:true,force:true});}});
for (const [name, content] of [
  ['empty',''],
  ['unicode and escaped content','# 标题 & symbols\n\n中文 **加粗** with &lt;escaped&gt; & unicode α β.\n\n> quoted source'],
  ['table','| Name | Value |\n| --- | --- |\n| alpha | 3 |\n| beta | 4 |'],
  ['code','```ts\nconst text = "a < b & c";\n```'],
  ['math','Inline $E=mc^2$.\n\n$$\n\\frac{a}{b}\n$$']
]) test(`Markdown → JSON → editor → Markdown preserves ${name} and history`, async () => {
  const result = await page.evaluate(content=>window.roundtrip(content),content);
  assert.deepEqual(result.reparsed,result.original);
  assert.equal(result.restored,result.markdown);
  assert.deepEqual(result.undone,result.before);
  assert.match(result.redone,/roundtrip edit/);
  if(name==='math') {assert.match(JSON.stringify(result.original),/inlineMath/);assert.match(JSON.stringify(result.original),/blockMath/);}
});
