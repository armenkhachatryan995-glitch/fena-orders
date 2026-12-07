import { InjectQueue } from '@nestjs/bullmq';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { DomainError } from '../common/domain-error';
import { ENV, type Env } from '../config/config.module';
import { TimeoutError, withTimeout } from '../common/with-timeout';
import { type EmailRetryOutcome, EmailRetryService } from '../notifications/email-retry.service';
import { EMAIL_FAILURE_MODE_SETTING } from '../notifications/email-types';
import { PrismaService } from '../prisma/prisma.service';
import { QUEUE } from '../queues/queue-names';
import {
  JOB_STATES,
  type JobCountsDto,
  type JobDto,
  type OutboxOverviewDto,
  type QueueDto,
  type QueuesOverviewDto,
  type SystemEmailDto,
  type SystemOverviewDto,
} from './dto/system.dto';

const OUTBOX_ROWS_SHOWN = 50;
const EMAILS_SHOWN = 50;
const JOBS_SHOWN_PER_QUEUE = 20;
/**
 * Longest the overview waits for Redis. While Redis is down a BullMQ call
 * does not fail, it waits (see `withTimeout`); the page should then still
 * show what the database knows, with the queues marked unavailable.
 */
const REDIS_TIMEOUT_MS = 2_000;

/**
 * What the demo "System" page shows and switches. Reads the outbox and the
 * emails from the database and the jobs from Redis. This is the one place
 * where the API process talks to Redis, which is why the module exists only
 * when `ENABLE_SYSTEM_TOOLS=true`.
 */
@Injectable()
export class SystemService {
  private readonly logger = new Logger(SystemService.name);
  private readonly queues: Queue[];

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly emailRetry: EmailRetryService,
    @InjectQueue(QUEUE.orderExpiry) orderExpiry: Queue,
    @InjectQueue(QUEUE.email) email: Queue,
    @InjectQueue(QUEUE.refund) refund: Queue,
  ) {
    this.queues = [orderExpiry, email, refund];
  }

  async overview(): Promise<SystemOverviewDto> {
    const [emailFailureMode, outbox, queues, emails] = await Promise.all([
      this.emailFailureMode(),
      this.outboxOverview(),
      this.queuesOverview(),
      this.recentEmails(),
    ]);
    return { emailFailureMode, mailInboxUrl: this.env.MAILPIT_UI_URL, outbox, queues, emails };
  }

  /** The worker reads the setting before every send, so the switch works at once. */
  async setEmailFailureMode(enabled: boolean): Promise<void> {
    const value = enabled ? 'on' : 'off';
    await this.prisma.systemSetting.upsert({
      where: { key: EMAIL_FAILURE_MODE_SETTING },
      create: { key: EMAIL_FAILURE_MODE_SETTING, value },
      update: { value },
    });
  }

  /** Queues the unsent confirmation email of the order again. */
  async retryEmail(orderId: string): Promise<void> {
    let outcome: EmailRetryOutcome;
    try {
      outcome = await this.emailRetry.retryFailed(orderId);
    } catch (error) {
      if (!(error instanceof TimeoutError)) throw error;
      throw new DomainError(
        'SERVICE_BUSY',
        'The queue did not answer in time; the retry was not confirmed, try again',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    if (outcome === 'not_found') {
      // The code keeps its name: it is part of the published error list.
      throw new DomainError(
        'FAILED_EMAIL_NOT_FOUND',
        'This order has no confirmation email that is still to be sent',
        HttpStatus.NOT_FOUND,
      );
    }
    if (outcome === 'order_refunded') {
      throw new DomainError(
        'EMAIL_RETRY_NOT_NEEDED',
        'The order was refunded before its confirmation went out; it will not be sent',
        HttpStatus.CONFLICT,
      );
    }
    if (outcome === 'already_queued') {
      // 409 and not 202: nothing was queued by this request, and the caller
      // should be able to tell. Repeating the request later is safe.
      throw new DomainError(
        'EMAIL_RETRY_NOT_NEEDED',
        'A job for this email is already waiting or running; try again if it fails',
        HttpStatus.CONFLICT,
      );
    }
  }

  private async emailFailureMode(): Promise<boolean> {
    const setting = await this.prisma.systemSetting.findUnique({
      where: { key: EMAIL_FAILURE_MODE_SETTING },
    });
    return setting?.value === 'on';
  }

  private async outboxOverview(): Promise<OutboxOverviewDto> {
    const [unpublished, deadLettered, events] = await Promise.all([
      // The relay's own definition of "waiting": neither published nor given up on.
      this.prisma.outboxEvent.count({ where: { publishedAt: null, failedAt: null } }),
      this.prisma.outboxEvent.count({ where: { failedAt: { not: null } } }),
      this.prisma.outboxEvent.findMany({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: OUTBOX_ROWS_SHOWN,
      }),
    ]);
    return { unpublished, deadLettered, events };
  }

  private async recentEmails(): Promise<SystemEmailDto[]> {
    const rows = await this.prisma.emailNotification.findMany({
      // Newest first: a notification is created by the payment.
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: EMAILS_SHOWN,
      select: {
        orderId: true,
        type: true,
        status: true,
        attempts: true,
        lastError: true,
        sentAt: true,
        lastActivityAt: true,
        order: { select: { customer: { select: { email: true } } } },
      },
    });
    return rows.map(({ order, ...email }) => ({ ...email, recipient: order.customer.email }));
  }

  private async queuesOverview(): Promise<QueuesOverviewDto> {
    try {
      const queues = await withTimeout(
        Promise.all(this.queues.map((queue) => this.describeQueue(queue))),
        REDIS_TIMEOUT_MS,
      );
      return { redis: 'ok', queues };
    } catch (error) {
      // The reads abandoned by a timeout are only reads: harmless when they
      // are answered late.
      this.logger.warn(
        `Queues not shown: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { redis: 'unavailable', queues: [] };
    }
  }

  private async describeQueue(queue: Queue): Promise<QueueDto> {
    const [counts, jobsByState] = await Promise.all([
      queue.getJobCounts(...JOB_STATES),
      // State by state, so that each job comes with its state and no second
      // round trip per job is needed. Each list is newest first.
      Promise.all(
        JOB_STATES.map(async (state) =>
          (await queue.getJobs([state], 0, JOBS_SHOWN_PER_QUEUE - 1)).map((job) =>
            toJobDto(job, state),
          ),
        ),
      ),
    ]);
    const jobs = jobsByState
      .flat()
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, JOBS_SHOWN_PER_QUEUE);
    return {
      name: queue.name as QueueDto['name'],
      // Only the states shown (BullMQ adds `paused` of its own accord).
      counts: Object.fromEntries(
        JOB_STATES.map((state) => [state, counts[state] ?? 0]),
      ) as unknown as JobCountsDto,
      jobs,
    };
  }
}

function toJobDto(job: Job, state: JobDto['state']): JobDto {
  return {
    id: job.id ?? '',
    name: job.name,
    state,
    data: job.data,
    attemptsMade: job.attemptsMade,
    maxAttempts: job.opts.attempts ?? 1,
    failedReason: job.failedReason || null,
    createdAt: new Date(job.timestamp),
    processedAt: job.processedOn ? new Date(job.processedOn) : null,
    finishedAt: job.finishedOn ? new Date(job.finishedOn) : null,
  };
}
