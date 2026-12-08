import type { MailMessage, Mailer } from '../../src/notifications/mailer';

/**
 * Stands in for the SMTP server. Records what was sent and can be told to
 * fail or to hold a send until the test lets it go.
 */
export class FakeMailer implements Mailer {
  /** Messages the "server" accepted. */
  readonly sent: MailMessage[] = [];
  /** Every call, accepted or not. */
  calls = 0;
  /** Called on every send before it is accepted; throw here to fail the send. */
  beforeSend: (message: MailMessage, call: number) => Promise<void> | void = () => undefined;

  async send(message: MailMessage): Promise<void> {
    this.calls += 1;
    await this.beforeSend(message, this.calls);
    this.sent.push(message);
  }

  /** The first `count` sends fail with `error`; later ones are accepted. */
  failTimes(count: number, error = 'SMTP connection refused'): void {
    this.beforeSend = (_message, call) => {
      if (call <= count) throw new Error(error);
    };
  }

  failAlways(error = 'SMTP connection refused'): void {
    this.failTimes(Number.POSITIVE_INFINITY, error);
  }

  recover(): void {
    this.beforeSend = () => undefined;
  }

  /**
   * Makes the next send wait. `entered` resolves once a send is inside the
   * mailer; it is accepted only after `release()`, or rejected with `fail()`.
   */
  holdNextSend(): { entered: Promise<void>; release: () => void; fail: (error: string) => void } {
    let signalEntered!: () => void;
    const entered = new Promise<void>((resolve) => (signalEntered = resolve));
    let release!: () => void;
    let fail!: (error: string) => void;
    const gate = new Promise<void>((resolve, reject) => {
      release = resolve;
      fail = (error) => reject(new Error(error));
    });
    this.beforeSend = async () => {
      this.beforeSend = () => undefined;
      signalEntered();
      await gate;
    };
    return { entered, release, fail };
  }
}
