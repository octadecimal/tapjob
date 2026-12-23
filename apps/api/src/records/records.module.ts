import { Module } from '@nestjs/common';
import { RecordsService } from './records.service.js';

@Module({
  providers: [RecordsService],
  exports: [RecordsService],
})
export class RecordsModule {}
