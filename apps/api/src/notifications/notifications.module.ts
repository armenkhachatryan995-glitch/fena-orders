import { Module } from '@nestjs/common';
import { ENV, type Env } from '../config/config.module';
import { QueuesModule } from '../queues/queues.module';
import { EmailRetryModule } from './email-retry.module';
import { EmailProcessor } from './email.processor';
import { EmailSweep } from './email.sweep';
import { MAILER, SmtpMailer } from './mailer';
import { NotificationsService } from './notifications.service';

/**
 * Sending of emails: the job processor, the mailer and the sweep that queues
 * unsent emails again. Worker process only.
 */
@Module({
  imports: [QueuesModule, EmailRetryModule],
  providers: [
    {
      provide: MAILER,
      inject: [ENV],
      useFactory: (env: Env) =>
        new SmtpMailer({ host: env.SMTP_HOST, port: env.SMTP_PORT, from: env.MAIL_FROM }),
    },
    NotificationsService,
    EmailProcessor,
    EmailSweep,
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
