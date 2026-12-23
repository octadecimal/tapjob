import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Request, Response } from 'express';
import { z, ZodError } from 'zod';
import { RecordsService } from '../records/index.js';
import { McpGuidanceService } from './mcp-guidance.service.js';
import { McpOAuthService } from './mcp-oauth.service.js';
import { McpToolRegistry } from './mcp-tool-registry.js';
import {
  McpError,
  type McpToolExecutionContext,
  type VerifiedMcpGrant,
} from './mcp.types.js';

function buildServerInstructionsText(guidance: ReturnType<McpGuidanceService['getCurrentGuidance']>): string {
  return [
    `Tapjob Runtime Guidance v${String(guidance.version)} (updated ${guidance.updatedAt}):`,
    guidance.summary,
    ...guidance.instructions.map((line, index) => `${String(index + 1)}. ${line}`),
    `Outage handling: ${guidance.outageGuidance}`,
  ].join('\n');
}

function formatToolErrorResult(error: unknown): CallToolResult {
  if (error instanceof McpError) {
    const payload = {
      error: error.oauthError,
      code: error.code,
      message: error.message,
      ...(error.requiredScopes !== undefined ? { requiredScopes: error.requiredScopes } : {}),
    };
    return {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify(payload) }],
    };
  }
  if (error instanceof ZodError) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            error: 'invalid_request',
            code: 'INVALID_REQUEST',
            message: error.message,
          }),
        },
      ],
    };
  }
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          error: 'server_error',
          code: 'SERVER_ERROR',
          message: 'An unexpected error occurred while executing the Tapjob tool.',
        }),
      },
    ],
  };
}

@Injectable()
export class McpServerService implements OnModuleInit {
  public constructor(
    @Inject(McpToolRegistry)
    private readonly toolRegistry: McpToolRegistry,
    @Inject(McpGuidanceService)
    private readonly guidanceService: McpGuidanceService,
    @Inject(McpOAuthService)
    private readonly oauthService: McpOAuthService,
    @Inject(RecordsService)
    private readonly recordsService: RecordsService,
  ) {}

  public onModuleInit(): void {
    this.registerCoreSlice6Tools();
  }

  private registerCoreSlice6Tools(): void {
    if (this.toolRegistry.getTool('tapjob_get_guidance') === undefined) {
      this.toolRegistry.registerTool({
        name: 'tapjob_get_guidance',
        title: 'Read Current Tapjob Guidance',
        description:
          'Returns the centrally maintained Tapjob runtime instructions, server rules, and outage handling guidance, and confirms an authenticated readback.',
        requiredScopes: ['tapjob:guidance:read'],
        inputShape: {},
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
        handler: (_input, context) => {
          const guidance = this.guidanceService.getCurrentGuidance();
          context.recordAuthenticatedReadback(guidance.version);
          const verifiedAt = new Date().toISOString();
          return {
            summaryText: `Tapjob runtime guidance v${String(guidance.version)} verified for ${context.participant.displayName ?? context.participant.participantId}.`,
            data: {
              guidance,
              participantId: context.participant.participantId,
              displayName: context.participant.displayName ?? null,
              authSource: context.participant.authSource,
              grantId: context.grantId,
              verifiedAt,
            },
          };
        },
      });
    }

    if (this.toolRegistry.getTool('tapjob_verify_connection') === undefined) {
      this.toolRegistry.registerTool({
        name: 'tapjob_verify_connection',
        title: 'Verify Private Tapjob Connection',
        description:
          'Confirms that this private ChatGPT connection is authenticated to an active Tapjob account and records verified readback.',
        requiredScopes: ['tapjob:guidance:read'],
        inputShape: {},
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
        handler: (_input, context) => {
          context.recordAuthenticatedReadback();
          const verifiedAt = new Date().toISOString();
          return {
            summaryText: `Connected to Tapjob for ${context.participant.displayName ?? context.participant.participantId}.`,
            data: {
              connected: true,
              participantId: context.participant.participantId,
              displayName: context.participant.displayName ?? null,
              role: context.participant.role,
              authSource: context.participant.authSource,
              grantId: context.grantId,
              clientId: context.clientId,
              scopes: context.scopes,
              guidanceVersion: context.currentGuidance.version,
              guidanceUpdatedAt: context.currentGuidance.updatedAt,
              verifiedAt,
              serverRulesEnforced: true,
            },
          };
        },
      });
    }

    if (this.toolRegistry.getTool('tapjob_get_account_state') === undefined) {
      this.toolRegistry.registerTool({
        name: 'tapjob_get_account_state',
        title: 'Read Account-Scoped Tapjob State',
        description:
          'Reads the authenticated participant’s dashboard counts, saved openings, and application records directly from Tapjob.',
        requiredScopes: ['tapjob:account:read'],
        inputShape: {
          limit: z.number().int().min(1).max(50).optional(),
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
        handler: (input, context) => {
          const participantId = context.participant.participantId;
          const counts = this.recordsService.getDashboardCounts(participantId);
          const allRecords = this.recordsService.listRecords(participantId);
          const limit = input.limit ?? 20;
          const records = allRecords.slice(0, limit).map((record) => ({
            id: record.id,
            postingId: record.postingId,
            title: record.title,
            employer: record.employer,
            status: record.status,
            revision: record.revision,
            isSimulated: record.isSimulated,
            lastCheckedAt: record.lastCheckedAt,
            updatedAt: record.updatedAt,
          }));

          context.recordAuthenticatedReadback();
          const readAt = new Date().toISOString();

          return {
            summaryText: `Read ${String(records.length)} record(s) for ${context.participant.displayName ?? participantId}.`,
            data: {
              participant: {
                participantId,
                displayName: context.participant.displayName ?? null,
                role: context.participant.role,
                authSource: context.participant.authSource,
              },
              counts,
              records,
              guidanceVersion: context.currentGuidance.version,
              readAt,
            },
          };
        },
      });
    }

    if (this.toolRegistry.getTool('tapjob_check_prerequisites') === undefined) {
      this.toolRegistry.registerTool({
        name: 'tapjob_check_prerequisites',
        title: 'Check Server-Enforced Prerequisites',
        description:
          'Verifies that current runtime guidance has been read and account rules are satisfied. Skipped checks cannot bypass server enforcement.',
        requiredScopes: ['tapjob:account:read'],
        inputShape: {
          skipChecks: z.boolean().optional(),
        },
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
        },
        requireCurrentGuidanceRead: true,
        handler: (_input, context) => {
          context.recordAuthenticatedReadback();
          return {
            summaryText: `All Tapjob server prerequisites are satisfied (guidance v${String(context.currentGuidance.version)}).`,
            data: {
              prerequisitesSatisfied: true,
              guidanceVersionRead: context.guidanceReadVersion,
              currentGuidanceVersion: context.currentGuidance.version,
              activeAccountVerified: true,
              authSource: context.participant.authSource,
              serverRulesEnforced: true,
            },
          };
        },
      });
    }
  }

  public async handleHttpRequest(
    req: Request,
    res: Response,
    verifiedGrant: VerifiedMcpGrant,
  ): Promise<void> {
    const currentGuidance = this.guidanceService.getCurrentGuidance();
    const server = new McpServer(
      {
        name: 'tapjob-private-mcp',
        version: '0.1.0',
      },
      {
        instructions: buildServerInstructionsText(currentGuidance),
      },
    );

    // Track guidance reads within this request while always reloading latest DB state.
    let latestGuidanceReadVersion = verifiedGrant.guidanceReadVersion;

    const buildContext = (): McpToolExecutionContext => {
      // Defensive fresh verification of active grant + active account before every tool/resource action.
      this.oauthService.assertGrantCurrentlyActive(
        verifiedGrant.grantId,
        verifiedGrant.resource,
        verifiedGrant.participant.participantId,
      );

      const freshGuidance = this.guidanceService.getCurrentGuidance();
      return {
        grantId: verifiedGrant.grantId,
        clientId: verifiedGrant.clientId,
        participant: verifiedGrant.participant,
        scopes: verifiedGrant.scopes,
        resource: verifiedGrant.resource,
        verifiedAt: new Date().toISOString(),
        currentGuidance: freshGuidance,
        guidanceReadVersion: latestGuidanceReadVersion,
        assertFreshActiveGrant: () => {
          this.oauthService.assertGrantCurrentlyActive(
            verifiedGrant.grantId,
            verifiedGrant.resource,
            verifiedGrant.participant.participantId,
          );
        },
        recordAuthenticatedReadback: (guidanceVersion?: number) => {
          this.oauthService.recordAuthenticatedReadback(verifiedGrant.grantId, guidanceVersion);
          if (guidanceVersion !== undefined) {
            latestGuidanceReadVersion = Math.max(latestGuidanceReadVersion ?? 0, guidanceVersion);
          }
        },
      };
    };

    // Register centrally maintained runtime guidance as an MCP resource as well.
    server.registerResource(
      'tapjob-runtime-guidance',
      'tapjob://guidance/current',
      {
        title: 'Current Tapjob Runtime Guidance',
        description: 'Centrally maintained instructions and server rules for Tapjob.',
        mimeType: 'application/json',
      },
      (uri) => {
        const context = buildContext();
        if (!context.scopes.includes('tapjob:guidance:read')) {
          throw new McpError(
            'INSUFFICIENT_SCOPE',
            'Scope tapjob:guidance:read is required to read Tapjob guidance.',
            { requiredScopes: ['tapjob:guidance:read'] },
          );
        }
        const liveGuidance = this.guidanceService.getCurrentGuidance();
        context.recordAuthenticatedReadback(liveGuidance.version);
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: 'application/json',
              text: JSON.stringify(liveGuidance),
            },
          ],
        };
      },
    );

    for (const tool of this.toolRegistry.listTools()) {
      server.registerTool(
        tool.name,
        {
          title: tool.title,
          description: `${tool.description} (Required scopes: ${tool.requiredScopes.join(', ')})`,
          inputSchema: tool.inputSchema,
          ...(tool.annotations !== undefined ? { annotations: tool.annotations } : {}),
        },
        async (args) => {
          try {
            const context = buildContext();
            const result = await this.toolRegistry.executeTool(tool.name, args, context);
            return {
              ...(result.isError === true ? { isError: true } : {}),
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    summary: result.summaryText,
                    ...result.data,
                  }),
                },
              ],
            };
          } catch (error) {
            return formatToolErrorResult(error);
          }
        },
      );
    }

    const transport = new StreamableHTTPServerTransport({
      enableJsonResponse: true,
    });

    res.on('close', () => {
      void transport.close();
      void server.close();
    });

    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  }
}
