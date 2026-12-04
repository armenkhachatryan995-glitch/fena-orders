import { Module } from '@nestjs/common';
import { ENV, type Env } from '../config/config.module';
import { QueuesModule } from '../queues/queues.module';
import { EmailProcessor } from './email.processor';
import { MAILER, SmtpMailer } from './mailer';
import { NotificationsService } from './notifications.service';

/** Sending of emails: the job processor and the mailer. Worker process only. */
@Module({
  imports: [QueuesModule],
  providers: [
    {
      provide: MAILER,
      inject: [ENV],
      useFactory: (env: Env) =>
        new SmtpMailer({ host: env.SMTP_HOST, port: env.SMTP_PORT, from: env.MAIL_FROM }),
    },
    NotificationsService,
    EmailProcessor,
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
