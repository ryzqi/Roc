import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { generateToolInventory, repositoryRoot, serializeInventory } from '../evaluation/lib/tool-exposure/inventory.mjs';

const args = process.argv.slice(2);
if (args.some(arg => arg !== '--check') || args.length > 1) {
  console.error('Usage: node scripts/generate-tool-inventory.mjs [--check]');
  process.exitCode = 2;
} else {
  const output = join(repositoryRoot, 'evaluation/reports/tool-inventory.json');
  const report = await generateToolInventory();
  const serialized = serializeInventory(report);
  if (args.includes('--check')) {
    const existing = await readFile(output, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (existing !== serialized) {
      console.error('Tool inventory is stale or missing. Run node scripts/generate-tool-inventory.mjs');
      process.exitCode = 1;
    } else console.log('Tool inventory matches production factories and fixtures.');
  } else {
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, serialized);
    console.log(`Wrote evaluation/reports/tool-inventory.json: ${report.counts.implementations} implementations, ${report.counts.scenarios} scenarios.`);
  }
}
