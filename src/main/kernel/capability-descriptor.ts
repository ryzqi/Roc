import type { CapabilityDescriptor, CapabilitySchema } from './types';

export function createCapabilityDescriptor<TName extends string, TInput, TOutput>(
  name: TName,
  inputSchema: CapabilitySchema<TInput>,
  outputSchema: CapabilitySchema<TOutput>
): CapabilityDescriptor<TInput, TOutput> & { readonly name: TName } {
  return {
    name,
    version: '1.0.0',
    inputSchema,
    outputSchema
  };
}
