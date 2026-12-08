import nodemailer from 'nodemailer';
import type { Mailer } from '../../application/ports.js';
import type { Config } from '../config.js';
export class SmtpMailer implements Mailer {
  private readonly transport;
  constructor(private readonly config: Config) {
    this.transport = nodemailer.createTransport({
      host: config.SMTP_HOST,
      port: config.SMTP_PORT,
      secure: config.SMTP_SECURE,
      requireTLS: config.MAIL_MODE === 'smtp' && !config.SMTP_SECURE,
      auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASSWORD } : undefined,
      connectionTimeout: 5000,
      greetingTimeout: 5000,
      socketTimeout: 10000,
      disableFileAccess: true,
      disableUrlAccess: true,
      logger: false,
      debug: false,
    });
  }
  async sendPasswordReset(email: string, token: string) {
    const link = new URL(this.config.RESET_PASSWORD_URL);
    link.hash = new URLSearchParams({ token }).toString();
    const result = await this.transport.sendMail({
      from: this.config.MAIL_FROM,
      to: { address: email, name: '' },
      subject: 'Redefinição de senha — Almoxarifado',
      text: `Para redefinir sua senha, acesse: ${link.toString()}\nO link expira em ${this.config.RESET_TOKEN_MINUTES} minutos e só pode ser usado uma vez. Se você não solicitou, ignore esta mensagem.`,
    });
    if (result.rejected.length > 0 || result.accepted.length === 0)
      throw new Error('SMTP delivery rejected');
  }
}
