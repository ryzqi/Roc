import {ToolInputParsingException} from '@langchain/core/tools';
import {Validator} from '@langchain/core/utils/json_schema';
import {interopSafeParseAsync, isInteropZodError, isInteropZodSchema} from '@langchain/core/utils/types';
import {isRecord} from '../../../shared/records';

/** Validate the actual executable contract before reserving an effect.
 * Keep the approved wire arguments intact: the tool still owns defaults and
 * transforms, and PreparedToolEffect continues to bind the original input.
 * Never infer non-execution from an exception raised by the handler itself.
 */
export async function validateToolInputBeforeEffect(tool: unknown, args: unknown): Promise<void> {
  if (!isRecord(tool) || !('schema' in tool)) return;
  const schema = tool.schema;
  if (isInteropZodSchema(schema)) {
    const parsed = await interopSafeParseAsync(schema, args);
    if (!parsed.success) {
      // The installed Zod 4 interop helper also returns control-flow exceptions
      // as failures. Only actual validation issues become model feedback.
      if (!isInteropZodError(parsed.error)) throw parsed.error;
      const details = parsed.error.issues.map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('\n');
      throw new ToolInputParsingException(`Received tool input did not match expected schema\n${details}`);
    }
    return;
  }
  if (isRecord(schema) || typeof schema === 'boolean') {
    // Same validator and default draft as StructuredTool.call in the installed
    // LangChain runtime. Remote JSON Schema remains data, never executable code.
    const result = new Validator(schema as ConstructorParameters<typeof Validator>[0]).validate(args);
    if (!result.valid) {
      const details = result.errors.map(error => `${error.instanceLocation}: ${error.error}`).join('\n');
      throw new ToolInputParsingException(`Received tool input did not match expected schema\n${details}`);
    }
  }
}
