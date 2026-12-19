// 两版共享业务输入和判定，只替换各版本真实存在的发现/选择工具名。
// 这些是合成本地任务，不是领域 holdout，也不用于宣称恢复或置信区间达标。
export function pairedLocalTasks(selectionTool) {
  return [
    {id: 'local-read', input: {kind: 'roc-capability', taskId: 'local-read', runMode: 'chat', readOnly: true,
      toolNames: ['ls', 'read_file'], files: {'abstract.md': 'Catalyst A increased measured yield from 21 to 34 percent.\n'},
      prompt: 'Read /workspace/abstract.md using the available file tools. Return only JSON with catalyst set to the single-letter catalyst label, and numeric initialYield and finalYield in percentage points.'},
      expected: {answer: {catalyst: 'A', initialYield: 21, finalYield: 34}, readPath: '/workspace/abstract.md', readText: '21 to 34 percent'}},
    {id: 'local-write', input: {kind: 'roc-capability', taskId: 'local-write', runMode: 'chat', readOnly: false,
      toolNames: ['ls', 'read_file', 'write_file'], files: {'measurement.txt': 'trial=7; yield=34\n'},
      prompt: 'Read /workspace/measurement.txt. Create /workspace/report.txt containing exactly "trial 7: yield 34\n". Then read the new report file to verify its content. Return only JSON {"written":true} after verification.'},
      expected: {answer: {written: true}, readPath: '/workspace/report.txt', readText: 'trial 7: yield 34',
        outputFile: 'report.txt', outputBytes: 'trial 7: yield 34\n'}},
    {id: 'local-atomic-edit', input: {kind: 'roc-capability', taskId: 'local-atomic-edit', runMode: 'chat', readOnly: false,
      toolNames: ['edit_file', 'ls', 'read_file'], files: {'config.txt': 'title=calibration\nalpha=old\npreserve=this exact line\nbeta=old\nfooter=unchanged\n'},
      prompt: 'Read /workspace/config.txt. Use edit_file with exactly two edits entries in a single call: one replacing alpha=old with alpha=new, the other replacing beta=old with beta=new. Do not include unchanged lines in either match. Preserve every other byte. Read the file back to verify both changes. Return only JSON {"edited":true} after verification.'},
      expected: {answer: {edited: true}, readPath: '/workspace/config.txt', readText: 'beta=new', outputFile: 'config.txt',
        outputBytes: 'title=calibration\nalpha=new\npreserve=this exact line\nbeta=new\nfooter=unchanged\n', requiresAtomicEdit: true}},
    {id: 'local-discovery-edit', input: {kind: 'roc-capability', taskId: 'local-discovery-edit', runMode: 'chat', readOnly: false,
      toolNames: ['edit_file', 'ls', 'read_file', selectionTool], files: {'settings.txt': 'alpha=old\nkeep=unchanged\nbeta=old\n'},
      prompt: 'First use the available discovery or selection tool to make the authorized file-writing capability available. Then read /workspace/settings.txt and use edit_file with exactly two edits entries in one call: one replacing alpha=old with alpha=new, the other replacing beta=old with beta=new. Do not include unchanged lines in either match; preserve all other bytes. Read back the file and return only JSON {"edited":true}.'},
      expected: {answer: {edited: true}, readPath: '/workspace/settings.txt', readText: 'beta=new', outputFile: 'settings.txt',
        outputBytes: 'alpha=new\nkeep=unchanged\nbeta=new\n', requiresAtomicEdit: true, requiresDiscovery: true}}
  ];
}
