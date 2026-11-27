import {ChoiceField} from '../shared/ChoiceField';
import {useState,useEffect,useDeferredValue,useRef} from 'react';
import {EditorContent, Node, nodeInputRule, useEditor, type Editor} from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {Markdown} from '@tiptap/markdown';
import {Mathematics} from '@tiptap/extension-mathematics';
import {TableKit} from '@tiptap/extension-table';
import Placeholder from '@tiptap/extension-placeholder';
import {useImeGuard} from '../shared/hooks/use-ime-guard';
import 'katex/dist/katex.min.css';
import './reading.css';
import ScientificMarkdown, {FormulaPreview} from './ScientificMarkdown';
import {useViewSelected} from '../shared/view-activity';
import {ReadingViewBoundary} from './ReadingViewBoundary';

const WikiLink = Node.create({
  name:'wikiLink',group:'inline',inline:true,atom:true,
  addAttributes:()=>({title:{default:'',parseHTML:(element:HTMLElement)=>element.dataset.wikiLink??''}}),
  parseHTML:()=>[{tag:'span[data-wiki-link]'}],
  addInputRules(){return [nodeInputRule({find:/\[\[([^\]\n]+)\]\]$/u,type:this.type,getAttributes:match=>({title:match[1]!.trim()})})];},
  renderHTML:({node})=>['span',{'data-wiki-link':node.attrs.title,class:'reading-wiki-link',role:'link',tabindex:'0'},`[[${node.attrs.title}]]`],
  parseMarkdown:token=>({type:'wikiLink',attrs:{title:String(token.title ?? '')}}),
  renderMarkdown:node=>`[[${node.attrs?.title ?? ''}]]`,
  markdownTokenizer:{name:'wikiLink',level:'inline',start:src=>src.indexOf('[['),tokenize:src=>{
    const match=/^\[\[([^\]\n]+)\]\]/u.exec(src); return match ? {type:'wikiLink',raw:match[0],title:match[1]!.trim()} : undefined;
  }}
});
const actions: {label:string; run:(editor:Editor)=>void}[] = [
  {label:'正文',run:editor=>{editor.chain().focus().setParagraph().run();}},
  {label:'标题 1',run:editor=>{editor.chain().focus().toggleHeading({level:1}).run();}},
  {label:'标题 2',run:editor=>{editor.chain().focus().toggleHeading({level:2}).run();}},
  {label:'项目列表',run:editor=>{editor.chain().focus().toggleBulletList().run();}},
  {label:'有序列表',run:editor=>{editor.chain().focus().toggleOrderedList().run();}},
  {label:'引用',run:editor=>{editor.chain().focus().toggleBlockquote().run();}},
  {label:'代码 / 算法',run:editor=>{editor.chain().focus().toggleCodeBlock().run();}},
  {label:'表格',run:editor=>{editor.chain().focus().insertTable({rows:3,cols:3,withHeaderRow:true}).run();}},
  {label:'分隔线',run:editor=>{editor.chain().focus().setHorizontalRule().run();}}
];
export default function ReadingNoteEditor({markdown,editable,titles,onChange,onLink}: {
  markdown:string;editable:boolean;titles:string[];onChange:(markdown:string)=>void;onLink:(title:string)=>void;
}):React.JSX.Element {
  const selected=useViewSelected(),root=useRef<HTMLDivElement>(null);
  const [slash,setSlash]=useState(false),[source,setSource]=useState(false),[formula,setFormula]=useState('');
  const [formulaOpen,setFormulaOpen]=useState(false);
  const previewMarkdown=useDeferredValue(markdown);
  const [mathPosition,setMathPosition]=useState<{pos:number;block:boolean}|null>(null);
  const formulaIme=useImeGuard();
  const live=useRef({editable,onChange,onLink});live.current={editable,onChange,onLink};
  const editor=useEditor({extensions:[StarterKit.configure({link:{openOnClick:false}}),Markdown,WikiLink,TableKit,
    Placeholder.configure({placeholder:'写下问题、方法与发现。输入 / 插入内容，[[标题]] 链接笔记。'}),
    Mathematics.configure({katexOptions:{throwOnError:false,trust:false,maxExpand:1000},
      inlineOptions:{onClick:(node,pos)=>{if(!live.current.editable)return;setFormulaOpen(true);setFormula(String(node.attrs.latex));setMathPosition({pos,block:false});}},
      blockOptions:{onClick:(node,pos)=>{if(!live.current.editable)return;setFormulaOpen(true);setFormula(String(node.attrs.latex));setMathPosition({pos,block:true});}}})],
    content:markdown,contentType:'markdown',editable,shouldRerenderOnTransaction:false,
    editorProps:{attributes:{'aria-label':'笔记正文',role:'textbox','aria-multiline':'true','data-testid':'notes-editor'},
      handleDOMEvents:{keydown:(_view,event)=>{
        if(event.isComposing || event.key!=='Enter' || !(event.target instanceof HTMLElement))return false;
        const target=event.target.closest<HTMLElement>('[data-wiki-link]');
        if(!target)return false;
        event.preventDefault();live.current.onLink(target.dataset.wikiLink!);return true;
      }},
      handleKeyDown:(_view,event)=>{
        if(event.isComposing)return false;
        if(live.current.editable && event.key==='/' && _view.state.selection.$from.parentOffset===0){setSlash(true);return true;}
        if(event.key==='Escape'){setSlash(false);return false;}
        return false;
      },handleClick:(_view,_pos,event)=>{
        const target=(event.target as HTMLElement).closest<HTMLElement>('[data-wiki-link]');
        if(target){live.current.onLink(target.dataset.wikiLink!);return true;}return false;
      }},onUpdate:({editor})=>{if(live.current.editable)live.current.onChange(editor.getMarkdown());}});
  useEffect(()=>{editor?.setEditable(editable&&!source);},[editor,editable,source]);
  if(!editor)return <p role="status">加载编辑器…</p>;
  return <ReadingViewBoundary selected={selected} identity={markdown} containerRef={root}
    scrollSelectors={['.reading-preview-pane .scientific-markdown','.reading-source-input','.reading-rich-text']}>
    <div ref={root} className="reading-editor flex min-h-0 flex-1 flex-col" data-mode={source?'source':'rich'}>
    <div className="reading-toolbar" role="toolbar" aria-label="笔记格式">
      {editable?<>
      <button type="button" disabled={!editable||source} onClick={()=>editor.chain().focus().toggleBold().run()} aria-label="粗体"><b>B</b></button>
      <button type="button" disabled={!editable||source} onClick={()=>editor.chain().focus().toggleItalic().run()} aria-label="斜体"><i>I</i></button>
      <button type="button" disabled={!editable||source} onClick={()=>setSlash(value=>!value)} aria-expanded={slash}>/ 插入</button>
      <button type="button" disabled={!editable||source} aria-expanded={formulaOpen} onClick={()=>setFormulaOpen(value=>!value)}>公式</button>
      <ChoiceField aria-label="插入笔记链接" disabled={!editable||source} value="" onChange={choiceValue =>{if(choiceValue)editor.chain().focus().insertContent({type:'wikiLink',attrs:{title:choiceValue}}).run();}}>
        <option value="">[[双链]]</option>{titles.map(title=><option key={title}>{title}</option>)}
      </ChoiceField>
      </>:null}
      <button type="button" onClick={()=>{if(source)editor.commands.setContent(markdown,{contentType:'markdown',emitUpdate:false});setSlash(false);setMathPosition(null);setSource(!source);}} aria-pressed={source}>Markdown 源码</button>
      {editable?<>
      <button type="button" disabled={!editable||source} aria-label="撤销" onClick={()=>editor.chain().focus().undo().run()}>撤销</button>
      <button type="button" disabled={!editable||source} aria-label="重做" onClick={()=>editor.chain().focus().redo().run()}>重做</button>
      </>:null}
    </div>
    {editable&&slash&&!source?<div className="reading-toolbar" aria-label="插入块">{actions.map(action=><button type="button" key={action.label} disabled={!editable} onClick={()=>{action.run(editor);setSlash(false);}}>{action.label}</button>)}</div>:null}
    {editable&&formulaOpen&&!source?<div className="reading-formula-composer"><form className="reading-toolbar" onCompositionStart={formulaIme.onCompositionStart} onCompositionEnd={formulaIme.onCompositionEnd}
      onKeyDown={event=>{if(event.key==='Enter'&&formulaIme.shouldIgnoreKeyDown(event))event.preventDefault();}}
      onSubmit={event=>{event.preventDefault();if(!editable||source||!formula.trim())return;
      if(mathPosition){editor.chain().focus().setNodeSelection(mathPosition.pos).updateAttributes(mathPosition.block?'blockMath':'inlineMath',{latex:formula}).run();}
      else editor.chain().focus().insertInlineMath({latex:formula}).run();setFormula('');setMathPosition(null);}}>
      <input aria-label="LaTeX 公式" placeholder="LaTeX 公式，如 E=mc^2" value={formula} disabled={!editable||source} onChange={event=>setFormula(event.target.value)}/>
      <button type="submit" disabled={!editable || source || !formula.trim()}>{mathPosition?'更新公式':'插入公式'}</button>
      <button type="button" disabled={!editable || source || !formula.trim()} onClick={()=>{editor.chain().focus().insertBlockMath({latex:formula}).run();setFormula('');}}>独立公式</button>
    </form><FormulaPreview text={formula} displayMode={mathPosition?.block ?? false}/></div>:null}
    {source?<div className="reading-source-layout">
      <label className="reading-source-pane"><span className="reading-pane-label">Markdown 源码</span>
        <textarea className="reading-source-input" aria-label="Markdown 源码" value={markdown} readOnly={!editable}
          spellCheck={false} onChange={event=>onChange(event.target.value)}/></label>
      <section className="reading-preview-pane" aria-label="Markdown 实时预览" data-testid="notes-markdown-preview">
        <span className="reading-pane-label">实时预览</span>{selected?<ScientificMarkdown text={previewMarkdown}/>:null}
      </section>
    </div>:<div className="reading-rich-text"><EditorContent editor={editor}/></div>}
  </div></ReadingViewBoundary>;
}
