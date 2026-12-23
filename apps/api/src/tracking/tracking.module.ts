import { Module } from '@nestjs/common';
import { RecordsModule } from '../records/index.js';
import { ReceiptTools } from './receipt-tools.js';

/** Registers receipt tracking on the global MCP tool registry. */
@Module({
  imports: [RecordsModule],
  providers: [ReceiptTools],
})
export class TrackingModule {}
