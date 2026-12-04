import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put } from '@nestjs/common';
import {
  ApiAcceptedResponse,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { EmailFailureDto, EmailRetryDto, SystemOverviewDto } from './dto/system.dto';
import { SystemService } from './system.service';

/**
 * Demo tooling for the reviewer, not part of the customer API: it shows
 * internals (customer emails, raw mail errors, job payloads) and has no
 * authentication. It exists only when `ENABLE_SYSTEM_TOOLS=true`; with the
 * flag off the module is not registered and every route here is a 404.
 */
@ApiTags('system (demo tooling, not customer API)')
@Controller('system')
export class SystemController {
  constructor(private readonly system: SystemService) {}

  @Get('overview')
  @ApiOperation({
    summary: 'Demo tool: outbox rows, queue jobs, emails and the failure switch',
    description:
      'Only available when ENABLE_SYSTEM_TOOLS=true. Shows what happens behind the API: the ' +
      'outbox, the jobs in Redis and the state of every email. When Redis does not answer ' +
      'the rest is still returned, with `queues.redis: "unavailable"`.',
  })
  @ApiOkResponse({ type: SystemOverviewDto })
  overview(): Promise<SystemOverviewDto> {
    return this.system.overview();
  }

  @Put('email-failure')
  @ApiOperation({
    summary: 'Demo tool: make email sending fail on purpose',
    description:
      'Only available when ENABLE_SYSTEM_TOOLS=true. While enabled, the worker fails every ' +
      'send with "Simulated email outage", so retries, backoff and the failed state can be ' +
      'watched. Payments are not affected.',
  })
  @ApiOkResponse({ type: EmailFailureDto })
  @ApiUnprocessableEntityResponse({ description: 'VALIDATION_FAILED.' })
  async setEmailFailure(@Body() body: EmailFailureDto): Promise<EmailFailureDto> {
    await this.system.setEmailFailureMode(body.enabled);
    return { enabled: body.enabled };
  }

  @Post('emails/:orderId/retry')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Demo tool: retry a confirmation email that was not sent',
    description:
      'Only available when ENABLE_SYSTEM_TOOLS=true. Puts the email of the order back in the ' +
      'queue with a full set of attempts. Works for every email that is not sent and has no ' +
      'job waiting or running: one that used up its attempts (`failed`), and one that is ' +
      'still `pending` although its job failed or is gone from Redis.',
  })
  @ApiAcceptedResponse({ type: EmailRetryDto })
  @ApiNotFoundResponse({
    description: 'FAILED_EMAIL_NOT_FOUND: the order has no email, or it was sent.',
  })
  @ApiConflictResponse({
    description:
      'EMAIL_RETRY_NOT_NEEDED: a job for the email is waiting or running; nothing was changed.',
  })
  @ApiServiceUnavailableResponse({
    description:
      'SERVICE_BUSY: Redis did not answer in time. The status of the email was not changed. ' +
      'The request to Redis is not cancelled, so the job may still be queued when Redis is ' +
      'back; repeating the retry is safe either way.',
  })
  async retryEmail(@Param('orderId') orderId: string): Promise<EmailRetryDto> {
    await this.system.retryEmail(orderId);
    return { orderId, status: 'pending' };
  }
}
