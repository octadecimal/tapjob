import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  McpError,
  type McpRegisteredToolDefinition,
  type McpToolAnnotations,
  type McpToolExecutionContext,
  type McpToolExecutionResult,
} from './mcp.types.js';
import type { McpScope } from '@tapjob/shared';

export interface InternalRegisteredTool {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly requiredScopes: readonly McpScope[];
  readonly inputShape: z.ZodRawShape;
  readonly inputSchema: z.ZodObject<z.ZodRawShape>;
  readonly annotations?: McpToolAnnotations;
  readonly requireCurrentGuidanceRead: boolean;
  readonly checkPrerequisites?: (context: McpToolExecutionContext) => void;
  readonly invoke: (
    rawInput: unknown,
    context: McpToolExecutionContext,
  ) => Promise<McpToolExecutionResult>;
}

const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;

@Injectable()
export class McpToolRegistry {
  private readonly tools = new Map<string, InternalRegisteredTool>();

  public registerTool<TInput extends z.ZodRawShape>(
    definition: McpRegisteredToolDefinition<TInput>,
  ): void {
    if (!TOOL_NAME_PATTERN.test(definition.name)) {
      throw new Error(`Invalid MCP tool name: "${definition.name}"`);
    }
    if (this.tools.has(definition.name)) {
      throw new Error(`MCP tool "${definition.name}" is already registered.`);
    }
    if (definition.requiredScopes.length === 0) {
      throw new Error(`MCP tool "${definition.name}" must declare at least one required scope.`);
    }

    const inputSchema = z.object(definition.inputShape).strict();
    const internal: InternalRegisteredTool = {
      name: definition.name,
      title: definition.title,
      description: definition.description,
      requiredScopes: [...definition.requiredScopes],
      inputShape: definition.inputShape,
      inputSchema,
      ...(definition.annotations !== undefined ? { annotations: definition.annotations } : {}),
      requireCurrentGuidanceRead: definition.requireCurrentGuidanceRead === true,
      ...(definition.checkPrerequisites !== undefined
        ? { checkPrerequisites: definition.checkPrerequisites }
        : {}),
      invoke: async (rawInput: unknown, context: McpToolExecutionContext) => {
        const parsed = inputSchema.parse(rawInput ?? {});
        const result = await definition.handler(parsed, context);
        if (definition.outputSchema !== undefined && result.isError !== true) {
          return {
            ...result,
            data: definition.outputSchema.parse(result.data),
          };
        }
        return result;
      },
    };

    this.tools.set(definition.name, internal);
  }

  public unregisterTool(name: string): void {
    this.tools.delete(name);
  }

  public getTool(name: string): InternalRegisteredTool | undefined {
    return this.tools.get(name);
  }

  public listTools(): readonly InternalRegisteredTool[] {
    return [...this.tools.values()];
  }

  public async executeTool(
    name: string,
    rawInput: unknown,
    context: McpToolExecutionContext,
  ): Promise<McpToolExecutionResult> {
    const tool = this.tools.get(name);
    if (tool === undefined) {
      throw new McpError('NOT_FOUND', `Unknown MCP tool "${name}".`);
    }

    if (context.participant.authSource !== 'mcp_grant') {
      throw new McpError(
        'INVALID_TOKEN',
        'MCP tool execution requires an authenticated MCP grant.',
      );
    }

    context.assertFreshActiveGrant();

    const grantedScopeSet = new Set<string>(context.scopes);
    const missingScopes = tool.requiredScopes.filter((scope) => !grantedScopeSet.has(scope));
    if (missingScopes.length > 0) {
      throw new McpError(
        'INSUFFICIENT_SCOPE',
        `This connection is missing required scope(s): ${missingScopes.join(', ')}.`,
        { requiredScopes: missingScopes },
      );
    }

    if (
      tool.requireCurrentGuidanceRead &&
      context.guidanceReadVersion !== context.currentGuidance.version
    ) {
      throw new McpError(
        'PREREQUISITE_FAILED',
        `Current Tapjob guidance (v${String(context.currentGuidance.version)}) must be read via tapjob_get_guidance before running "${name}". Skipped checks cannot bypass server rules.`,
      );
    }

    if (tool.checkPrerequisites !== undefined) {
      tool.checkPrerequisites(context);
    }

    return await tool.invoke(rawInput, context);
  }
}
