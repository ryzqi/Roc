function object(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {return null;}
}
const callsAt = (responses, index) => responses[index]?.body?.choices?.[0]?.message?.tool_calls ?? [];
const exposedAt = (requests, index, name) =>
  requests[index]?.body?.tools?.some(tool => tool.function?.name === name) === true;
function replyAt(requests, index, id) {
  const body = requests[index]?.body?.messages?.find(message => message.role === 'tool' &&
    message.tool_call_id === id)?.content;
  return typeof body === 'string' ? body :
    Array.isArray(body) ? body.map(block => block?.type === 'text' ? block.text : '').join('') : '';
}

/** Verify execution followed the actual listed/selected group, not just a name in a prompt or manifest. */
export function verifySelectedAuthoring(requests, responses, {requireBrowse}) {
  const frames = requests.map((_, i) => i);
  const selectors = index => callsAt(responses, index).filter(call =>
    typeof call.id === 'string' && call.function?.name === 'select_tools' && exposedAt(requests, index, 'select_tools'));
  return frames.some(selection => !exposedAt(requests, selection, 'edit_file') && selectors(selection).some(select => {
    const selected = object(select.function.arguments);
    if (selected?.group !== 'authoring') return false;
    if (requireBrowse && !frames.slice(0, selection).some(index =>
      !exposedAt(requests, index, 'edit_file') && selectors(index).some(list => {
        if (object(list.function.arguments)?.group !== 'list') return false;
        const receipt = object(replyAt(requests, selection, list.id));
        return receipt?.selectionChanged === false && receipt.referenceOnly === true && Array.isArray(receipt.groups) &&
          receipt.groups.some(group => group?.group === selected.group && Array.isArray(group.tools) &&
            group.tools.some(tool => tool?.name === 'edit_file'));
      }))) return false;
    return frames.slice(selection + 1).some(index =>
      replyAt(requests, index, select.id).startsWith('已选择 authoring 扩展；') && exposedAt(requests, index, 'edit_file') &&
      callsAt(responses, index).some(call => call.function?.name === 'edit_file'));
  }));
}
