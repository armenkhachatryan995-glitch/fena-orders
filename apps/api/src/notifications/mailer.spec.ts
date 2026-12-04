import { type AddressInfo, type Server, type Socket, createServer } from 'node:net';
import { SmtpMailer } from './mailer';

const message = {
  to: 'alice@example.test',
  subject: 'Your order',
  text: 'Thank you',
  html: '<p>Thank you</p>',
  idempotencyKey: 'notification-1',
};

describe('SmtpMailer', () => {
  let server: Server;
  let sockets: Socket[];
  let port: number;

  const listen = async (onConnection: (socket: Socket) => void): Promise<void> => {
    server = createServer((socket) => {
      sockets.push(socket);
      onConnection(socket);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  };
  const mailer = () =>
    new SmtpMailer(
      { host: '127.0.0.1', port, from: 'orders@example.test' },
      { connectionMs: 300, greetingMs: 300, socketMs: 300 },
    );

  beforeEach(() => {
    sockets = [];
  });

  afterEach(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });

  it('fails the send instead of hanging when the server accepts the connection and stays silent', async () => {
    await listen(() => undefined);
    const startedAt = Date.now();

    await expect(mailer().send(message)).rejects.toThrow(/timeout|Greeting never received/i);

    expect(Date.now() - startedAt).toBeLessThan(3_000);
  });

  it('fails the send when the server goes silent in the middle of the conversation', async () => {
    await listen((socket) => socket.write('220 fake ESMTP\r\n')); // greets, then nothing
    const startedAt = Date.now();

    await expect(mailer().send(message)).rejects.toThrow();

    expect(Date.now() - startedAt).toBeLessThan(3_000);
  });

  it('delivers the message with sender, recipient, both bodies and a stable Message-ID', async () => {
    let received = '';
    // The smallest SMTP server that accepts one message.
    await listen((socket) => {
      let inData = false;
      socket.write('220 fake ESMTP\r\n');
      socket.on('data', (chunk) => {
        const data = chunk.toString();
        received += data;
        if (inData) {
          if (data.endsWith('\r\n.\r\n')) {
            inData = false;
            socket.write('250 queued\r\n');
          }
          return;
        }
        const command = data.slice(0, 4).toUpperCase();
        if (command === 'EHLO') socket.write('250 fake\r\n');
        else if (command === 'DATA') {
          inData = true;
          socket.write('354 go ahead\r\n');
        } else if (command === 'QUIT') socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      });
    });

    await mailer().send(message);

    expect(received).toContain('MAIL FROM:<orders@example.test>');
    expect(received).toContain('RCPT TO:<alice@example.test>');
    expect(received).toContain('Subject: Your order');
    expect(received).toContain('Message-ID: <notification-1@example.test>');
    expect(received).toContain('text/plain');
    expect(received).toContain('text/html');
  });
});
