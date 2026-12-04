import { type Transporter, createTransport } from 'nodemailer';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  /**
   * The same for every attempt to send the same email (the notification id).
   * A real email provider would be given it as an idempotency key and would
   * drop a repeat; over plain SMTP it can only travel along as the Message-ID.
   */
  idempotencyKey: string;
}

/**
 * Sends one email. Resolves when the mail server has accepted the message and
 * rejects otherwise; it never retries by itself, the email job does that.
 */
export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

/** Injection token: `@Inject(MAILER) mailer: Mailer`. Tests put a fake behind it. */
export const MAILER = Symbol('MAILER');

export interface SmtpConfig {
  host: string;
  port: number;
  from: string;
}

/**
 * How long each step of an SMTP conversation may take. Without them a mail
 * server that accepts the connection and then says nothing would hold the
 * email job (and its claim on the notification) for nodemailer's defaults of
 * minutes. With them a dead server is a failed attempt within seconds, and
 * the job's backoff takes over.
 */
export interface SmtpTimeouts {
  /** To open the TCP connection. */
  connectionMs: number;
  /** For the server's greeting after the connection is open. */
  greetingMs: number;
  /** Of silence on the open connection, at any later point. */
  socketMs: number;
}

export const SMTP_TIMEOUTS: SmtpTimeouts = {
  connectionMs: 5_000,
  greetingMs: 5_000,
  socketMs: 10_000,
};

/**
 * The real mailer: plain SMTP through nodemailer. Locally the server is
 * Mailpit, which accepts everything and shows it in its web inbox.
 */
export class SmtpMailer implements Mailer {
  private readonly transport: Transporter;
  private readonly from: string;

  constructor(config: SmtpConfig, timeouts: SmtpTimeouts = SMTP_TIMEOUTS) {
    this.from = config.from;
    // Creating the transport opens no connection; each send opens its own.
    this.transport = createTransport({
      host: config.host,
      port: config.port,
      // Mailpit speaks plain SMTP. A production relay would need TLS and
      // credentials here (or, better, a provider's HTTP API).
      secure: false,
      connectionTimeout: timeouts.connectionMs,
      greetingTimeout: timeouts.greetingMs,
      socketTimeout: timeouts.socketMs,
    });
  }

  async send(message: MailMessage): Promise<void> {
    const domain = this.from.slice(this.from.indexOf('@') + 1);
    await this.transport.sendMail({
      from: this.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      messageId: `<${message.idempotencyKey}@${domain}>`,
    });
  }
}
