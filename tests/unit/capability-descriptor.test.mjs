import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importTypeScriptModule } from '../../scripts/lib/bundle-ts.mjs';

const [{ createCapabilityDescriptor }, { CapabilityRegistry }] = await Promise.all([
  importTypeScriptModule('src/main/kernel/capability-descriptor.ts'),
  importTypeScriptModule('src/main/kernel/capability-registry.ts', { platform: 'node' })
]);

test('shared descriptors retain exact schema identities across declaration, registration and invocation', async () => {
  const inputSchema = { parse: value => `${value}:parsed` };
  const outputSchema = { parse: value => ({ result: value }) };
  const descriptor = createCapabilityDescriptor('fixture.read', inputSchema, outputSchema);
  assert.deepEqual(Object.keys(descriptor), ['name', 'version', 'inputSchema', 'outputSchema']);
  assert.equal(descriptor.version, '1.0.0');
  assert.equal(descriptor.inputSchema, inputSchema);
  assert.equal(descriptor.outputSchema, outputSchema);
  assert.equal(Object.hasOwn(descriptor, 'effectReceipt'), false);

  const registry = new CapabilityRegistry();
  registry.declare('fixture', descriptor);
  assert.throws(() => registry.register('fixture', { ...descriptor, effectReceipt: 'handler' }, async input => input),
    /capability_descriptor_mismatch/u);
  assert.throws(() => registry.register('fixture',
    createCapabilityDescriptor('fixture.read', { ...inputSchema }, outputSchema), async input => input),
  /capability_descriptor_mismatch/u);
  assert.throws(() => registry.register('fixture',
    createCapabilityDescriptor('fixture.read', inputSchema, { ...outputSchema }), async input => input),
  /capability_descriptor_mismatch/u);
  registry.register('fixture', createCapabilityDescriptor('fixture.read', inputSchema, outputSchema), async input => input);
  assert.deepEqual(await registry.invoke('fixture.read', 'source'), { result: 'source:parsed' });
  assert.equal(registry.list()[0], descriptor);
});
