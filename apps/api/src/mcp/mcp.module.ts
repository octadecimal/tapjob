import { type DynamicModule, Global, Module } from '@nestjs/common';
import { RecordsModule } from '../records/index.js';
import { McpConnectionController } from './mcp-connection.controller.js';
import { McpEndpointController } from './mcp-endpoint.controller.js';
import { McpGuidanceService } from './mcp-guidance.service.js';
import { McpOAuthController } from './mcp-oauth.controller.js';
import { MCP_MODULE_OPTIONS, McpOAuthService } from './mcp-oauth.service.js';
import { McpServerService } from './mcp-server.service.js';
import { McpToolRegistry } from './mcp-tool-registry.js';
import { McpWellKnownController } from './mcp-well-known.controller.js';
import type { McpModuleOptions } from './mcp.types.js';

@Global()
@Module({})
export class McpModule {
  public static forRoot(options?: McpModuleOptions): DynamicModule {
    return {
      module: McpModule,
      global: true,
      imports: [RecordsModule],
      controllers: [
        McpWellKnownController,
        McpOAuthController,
        McpEndpointController,
        McpConnectionController,
      ],
      providers: [
        {
          provide: MCP_MODULE_OPTIONS,
          useValue: options ?? {},
        },
        McpGuidanceService,
        McpToolRegistry,
        McpOAuthService,
        McpServerService,
      ],
      exports: [McpGuidanceService, McpToolRegistry, McpOAuthService, McpServerService],
    };
  }
}
