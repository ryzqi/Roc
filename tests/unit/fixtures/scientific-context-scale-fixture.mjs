import assert from 'node:assert/strict';

/** Synthetic in-memory scaling only; these blocks do not represent a parsed PDF. */
export function scaleScientificContextPaper(paper, extraParagraphs) {
  assert.ok(Number.isSafeInteger(extraParagraphs) && extraParagraphs >= 0);
  const template = paper.ir.blocks.find(block => block.kind === 'paragraph');
  const annotation = paper.ir.structure.blocks.find(block => block.blockId === template?.blockId);
  const pivot = paper.ir.blocks.findIndex(block => block.kind === 'table');
  assert.ok(template && annotation && pivot >= 0);
  const paragraphs = Array.from({length: extraParagraphs}, (_, index) => {
    const blockId = `scale-paragraph-${index}`, id = `block:scale:${index}`;
    const role = ['experimental_setup', 'limitation', 'result'][index % 3];
    const text = `${blockId}: ${role === 'experimental_setup' ? 'Dataset C uses batch size 32.' :
      role === 'limitation' ? 'The method cannot handle long sequences.' : 'The reported F1 improves.'}`;
    return {...template, id, blockId, originalId: blockId, text,
      sourceLocator: {...template.sourceLocator, blockId, objectId: id, parentBlockId: blockId},
      semantic: {...template.semantic, roles: [{...template.semantic.roles[0], role}]}};
  });
  const middle = Math.floor(extraParagraphs / 2);
  return {...paper, ir: {...paper.ir,
    blocks: [...paper.ir.blocks.slice(0, pivot), ...paragraphs.slice(0, middle),
      paper.ir.blocks[pivot], ...paragraphs.slice(middle), ...paper.ir.blocks.slice(pivot + 1)],
    structure: {...paper.ir.structure, blocks: [...paper.ir.structure.blocks,
      ...paragraphs.map(block => ({...annotation, blockId: block.blockId, semantic: block.semantic}))]}}};
}
