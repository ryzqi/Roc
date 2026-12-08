// Read an exported existing agent_calls row. No storage, counters, or new ledger.
export function extractModelExposure(row) {
  if (row.kind !== 'model') return null;
  const envelope = typeof row.envelope_json === 'string' ? JSON.parse(row.envelope_json) : row.envelope_json;
  if (envelope === null || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new Error('tool_exposure_envelope_invalid');
  }
  const identity = { runId: row.run_id, callId: row.call_id ?? row.id };
  if (envelope.visibleTools === undefined) return { ...identity, observed: false, count: null, visibleTools: null };
  if (!Array.isArray(envelope.visibleTools) || envelope.visibleTools.some(tool =>
    typeof tool?.name !== 'string' || typeof tool.schemaHash !== 'string')) {
    throw new Error('tool_exposure_visible_tools_invalid');
  }
  return { ...identity, observed: true, count: envelope.visibleTools.length, visibleTools: envelope.visibleTools };
}
