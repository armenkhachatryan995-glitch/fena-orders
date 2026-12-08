import {
  type EmailFailureSetting,
  type EmailRetry,
  type EmailStatus,
  type Job,
  JOB_STATES,
  type JobState,
  type OutboxEvent,
  type OutboxOverview,
  type QueueOverview,
  type QueuesOverview,
  type SystemEmail,
  type SystemOverview,
} from '@fena/shared';
import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';
import { QUEUE, type QueueName } from '../../queues/queue-names';

/** Body of `PUT /system/email-failure`, and its answer. */
export class EmailFailureDto implements EmailFailureSetting {
  @ApiProperty({ description: 'True: every email send fails on purpose until switched off.' })
  @IsBoolean()
  enabled!: boolean;
}

export class EmailRetryDto implements EmailRetry {
  @ApiProperty({ format: 'uuid' })
  orderId!: string;

  @ApiProperty({ enum: ['pending'], description: 'The email is queued again.' })
  status!: 'pending';
}

export class OutboxEventDto implements OutboxEvent {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'order.paid' })
  type!: string;

  @ApiProperty({ type: Object, example: { orderId: '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b' } })
  payload!: unknown;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty({ type: Date, nullable: true, description: 'When the relay added the job.' })
  publishedAt!: Date | null;

  @ApiProperty({ description: 'Enqueues that failed (Redis down); the row is retried.' })
  attempts!: number;

  @ApiProperty({
    type: Date,
    nullable: true,
    description: 'Set on a dead letter: a row that can never be delivered and is skipped.',
  })
  failedAt!: Date | null;

  @ApiProperty({ type: String, nullable: true })
  lastError!: string | null;
}

export class OutboxOverviewDto implements OutboxOverview {
  @ApiProperty({ description: 'Rows waiting for the relay (all of them, not only those listed).' })
  unpublished!: number;

  @ApiProperty({ description: 'Rows the relay gave up on (all of them).' })
  deadLettered!: number;

  @ApiProperty({ type: [OutboxEventDto], description: 'The 50 newest rows, newest first.' })
  events!: OutboxEventDto[];
}

export class JobCountsDto implements Record<JobState, number> {
  @ApiProperty()
  waiting!: number;

  @ApiProperty()
  delayed!: number;

  @ApiProperty()
  active!: number;

  @ApiProperty()
  completed!: number;

  @ApiProperty()
  failed!: number;
}

export class JobDto implements Job {
  @ApiProperty({ example: 'email-3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b' })
  id!: string;

  @ApiProperty({ example: 'send-order-confirmation' })
  name!: string;

  @ApiProperty({ enum: JOB_STATES })
  state!: JobState;

  @ApiProperty({ type: Object, example: { orderId: '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b' } })
  data!: unknown;

  @ApiProperty({ description: 'Attempts that have finished.' })
  attemptsMade!: number;

  @ApiProperty({ description: 'Attempts the job may use before it stays failed.' })
  maxAttempts!: number;

  @ApiProperty({ type: String, nullable: true, description: 'Error of the latest failed attempt.' })
  failedReason!: string | null;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty({ type: Date, nullable: true, description: 'Start of the latest attempt.' })
  processedAt!: Date | null;

  @ApiProperty({ type: Date, nullable: true })
  finishedAt!: Date | null;
}

export class QueueDto implements QueueOverview {
  @ApiProperty({ enum: Object.values(QUEUE) })
  name!: QueueName;

  @ApiProperty({ type: JobCountsDto })
  counts!: JobCountsDto;

  @ApiProperty({ type: [JobDto], description: 'The 20 newest jobs, newest first.' })
  jobs!: JobDto[];
}

export class QueuesOverviewDto implements QueuesOverview {
  @ApiProperty({
    enum: ['ok', 'unavailable'],
    description: '`unavailable`: Redis did not answer in time; `queues` is then empty.',
  })
  redis!: 'ok' | 'unavailable';

  @ApiProperty({ type: [QueueDto] })
  queues!: QueueDto[];
}

export class SystemEmailDto implements SystemEmail {
  @ApiProperty({ format: 'uuid' })
  orderId!: string;

  @ApiProperty({ example: 'order_confirmation' })
  type!: string;

  @ApiProperty({ enum: ['pending', 'sent', 'failed'] })
  status!: EmailStatus;

  @ApiProperty({ description: 'Send attempts made so far.' })
  attempts!: number;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Raw error of the latest failed send. Not part of the customer API.',
  })
  lastError!: string | null;

  @ApiProperty({ type: Date, nullable: true })
  sentAt!: Date | null;

  @ApiProperty({
    type: Date,
    description:
      'Creation, latest send attempt or latest automatic retry. An unsent email is queued again by itself once this is EMAIL_SWEEP_AFTER_SECONDS ago.',
  })
  lastActivityAt!: Date;

  @ApiProperty({ example: 'alice@example.test', description: 'Not part of the customer API.' })
  recipient!: string;
}

export class SystemOverviewDto implements SystemOverview {
  @ApiProperty({ description: 'Whether email sends fail on purpose right now.' })
  emailFailureMode!: boolean;

  @ApiProperty({
    example: 'http://localhost:8025',
    description: 'Where a browser opens the fake inbox (MAILPIT_UI_URL).',
  })
  mailInboxUrl!: string;

  @ApiProperty({ type: OutboxOverviewDto })
  outbox!: OutboxOverviewDto;

  @ApiProperty({ type: QueuesOverviewDto })
  queues!: QueuesOverviewDto;

  @ApiProperty({
    type: [SystemEmailDto],
    description: 'The 50 emails of the most recently paid orders.',
  })
  emails!: SystemEmailDto[];
}
