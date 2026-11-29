import { Controller, Delete, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { WorkflowClient, type WorkflowStatus } from '@nestjs/workflows';
import { AdminGuard } from '@shop/guards/admin.guard.js';
import { WorkflowsMaintenance } from './workflows-maintenance.service.js';

@Controller('admin/workflows')
@UseGuards(AdminGuard)
export class WorkflowsAdminController {
  constructor(private readonly wf: WorkflowClient, private readonly maintenance: WorkflowsMaintenance) {}

  @Get()
  list(@Query('status') status?: WorkflowStatus, @Query('workflow') workflow?: string) { 
    return this.wf.list({ status, workflow });
  }
  
  @Get('stats')
  stats() {
    return this.maintenance.stats;
  }

  @Get('attention') async attention() {
    const failed = await this.wf.list({ status: 'failed' });
    return {
      compensationFailed: await this.wf.list({ status: 'compensation_failed' }),
      nonDeterminism: failed.filter((i) => i.error?.name === 'WorkflowNonDeterminismError'),
    };
  }

  @Get(':id')
  get(@Param('id') id: string) { return this.wf.getStatus(id, { journal: true, children: true }); }
  @Post(':id/retry') retry(@Param('id') id: string) { return this.wf.retry(id); }
  @Post(':id/cancel') cancel(@Param('id') id: string) { return this.wf.cancel(id, 'admin'); } // with compensation
  @Post(':id/terminate') terminate(@Param('id') id: string) { return this.wf.terminate(id, 'admin'); } // without compensation
  @Delete(':id') remove(@Param('id') id: string, @Query('force') force?: string) { return this.wf.delete(id, { force: force === 'true' }); }
}