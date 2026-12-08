import type { Queue } from 'bullmq';
import type { Env } from '../config/env';
import type { PrismaService } from '../prisma/prisma.service';
import { EmailRetryService } from './email-retry.service';

/**
 * The race between two callers (the sweep and a manual retry) on a finished
 * job: both see it completed, the first removes it and adds a new one, a
 * worker starts that one, and the second caller's `remove()` then fails
 * because the job is locked. The stubbed queue plays exactly that order.
 */
describe('EmailRetryService, two callers on a finished job', () => {
  const env = { EMAIL_MAX_ATTEMPTS: 3, EMAIL_BACKOFF_MS: 0 } as Env;
  const prisma = {
    emailNotification: {
      count: jest.fn().mockResolvedValue(1),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    order: { count: jest.fn().mockResolvedValue(1) },
  } as unknown as PrismaService;

  const lockedError = new Error(
    'Job email-1 could not be removed because it is locked by another worker',
  );

  const serviceWith = (stateAfterRemoveFails: string) => {
    const finished = {
      getState: jest.fn().mockResolvedValue('completed'),
      remove: jest.fn().mockRejectedValue(lockedError),
    };
    const theOthersJob = { getState: jest.fn().mockResolvedValue(stateAfterRemoveFails) };
    const queue = {
      getJob: jest.fn().mockResolvedValueOnce(finished).mockResolvedValueOnce(theOthersJob),
      add: jest.fn(),
    };
    return { service: new EmailRetryService(prisma, env, queue as unknown as Queue), queue };
  };

  it('answers already_queued when the other caller has queued a job that is running now', async () => {
    const { service, queue } = serviceWith('active');

    await expect(service.retryFailed('5b0e9a64-1f0c-4c55-9d4e-2a1f3c7b8e90')).resolves.toBe(
      'already_queued',
    );
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('still fails when the job could not be removed for another reason', async () => {
    const { service } = serviceWith('completed');

    await expect(service.retryFailed('5b0e9a64-1f0c-4c55-9d4e-2a1f3c7b8e90')).rejects.toBe(
      lockedError,
    );
  });
});
