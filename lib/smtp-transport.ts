import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { connect as connectTls, type TLSSocket } from "node:tls";
import type { NotificationEnvelope } from "./notification-provider";
import { inspectSmtpConfiguration, type SmtpConfiguration } from "./smtp-config";
import { NOTIFICATION_WORKER_MESSAGE_TIMEOUT_MS } from "./notification-worker";

type Socket = ReturnType<typeof createConnection> | TLSSocket;
export type SmtpConnector = (configuration: SmtpConfiguration) => Promise<Socket>;
type SmtpError = Error & { smtpCode?: number };

function smtpError(message: string, code?: number): SmtpError {
  const error = new Error(message) as SmtpError;
  error.smtpCode = code;
  return error;
}

class ReplyReader {
  private buffer = "";
  private lines: string[] = [];
  private waiters: Array<(line: string) => void> = [];
  private failure?: Error;
  private readonly onData = (chunk: Buffer) => {
    this.buffer += chunk.toString("utf8");
    const pieces = this.buffer.split("\r\n");
    this.buffer = pieces.pop() ?? "";
    for (const line of pieces) {
      const waiter = this.waiters.shift();
      if (waiter) waiter(line); else this.lines.push(line);
    }
  };
  private readonly onError = (error: Error) => { this.failure = error; this.flushFailure(); };
  private readonly onClose = () => { this.failure ??= new Error("SMTP connection closed unexpectedly"); this.flushFailure(); };

  constructor(private readonly socket: Socket) {
    socket.on("data", this.onData);
    socket.on("error", this.onError);
    socket.on("close", this.onClose);
  }

  private flushFailure() {
    while (this.waiters.length) this.waiters.shift()!(this.failure?.message ?? "SMTP connection failed");
  }

  private readLine() {
    if (this.lines.length) return Promise.resolve(this.lines.shift()!);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise<string>(resolve => this.waiters.push(resolve));
  }

  async readReply() {
    const lines: string[] = [];
    for (let index = 0; index < 20; index++) {
      const line = await this.readLine();
      lines.push(line);
      const match = line.match(/^(\d{3})([ -])/);
      if (!match) throw smtpError("SMTP server returned an invalid response");
      if (match[2] === " ") return { code: Number(match[1]), text: lines.join("\n") };
    }
    throw smtpError("SMTP server returned an oversized response");
  }

  dispose() {
    this.socket.off("data", this.onData);
    this.socket.off("error", this.onError);
    this.socket.off("close", this.onClose);
  }
}

function assertCode(reply: { code: number; text: string }, accepted: number[]) {
  if (!accepted.includes(reply.code)) throw smtpError(`SMTP server rejected a delivery step (${reply.code})`, reply.code);
}

function write(socket: Socket, value: string) {
  return new Promise<void>((resolve, reject) => socket.write(value, error => error ? reject(error) : resolve()));
}

function safeHeader(value: string) { return value.replace(/[\r\n]/g, " ").trim(); }
function encodeHeader(value: string) {
  const characters = Array.from(safeHeader(value));
  if (!characters.length) return "";
  const words: string[] = [];
  let chunk = "";
  let bytes = 0;
  for (const character of characters) {
    const characterBytes = Buffer.byteLength(character, "utf8");
    if (bytes && bytes + characterBytes > 45) {
      words.push(`=?UTF-8?B?${Buffer.from(chunk, "utf8").toString("base64")}?=`);
      chunk = "";
      bytes = 0;
    }
    chunk += character;
    bytes += characterBytes;
  }
  if (chunk) words.push(`=?UTF-8?B?${Buffer.from(chunk, "utf8").toString("base64")}?=`);
  return words.join("\r\n ");
}
function encodeBody(value: string) { return Buffer.from(value.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64").match(/.{1,76}/g)?.join("\r\n") ?? ""; }
function wrapBase64(value: string) { return value.match(/.{1,76}/g)?.join("\r\n") ?? ""; }
function formatAddress(name: string, address: string) { return `${encodeHeader(name)} <${address}>`; }
function smtpSender(config: SmtpConfiguration, sender: NotificationEnvelope["sender"], allowUnverifiedTest = false) {
  if (sender === "apparel") {
    if (!allowUnverifiedTest && process.env.MADHOUSE_APPAREL_EMAIL_SENDER_VERIFIED !== "true") throw smtpError("Madhouse Apparel sender is not verified");
    const address = process.env.MADHOUSE_APPAREL_EMAIL_FROM?.trim() ?? "";
    if (address.toLowerCase() !== "contact@madhousegym.online") throw smtpError("Madhouse customer email must use the verified Madhouse Gym sender identity");
    return { address, name: "Madhouse Gym" };
  }
  return config.from[sender] ?? { address: "privacy@r12.live", name: "R12" };
}

function buildMessage(config: SmtpConfiguration, envelope: NotificationEnvelope, allowUnverifiedTest = false) {
  const recipient = envelope.recipientEmail.trim().toLowerCase();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(recipient)) throw smtpError("Recipient email address is invalid");
  const configuredFrom = smtpSender(config, envelope.sender, allowUnverifiedTest);
  const address = envelope.sender === "apparel" ? "contact@madhousegym.online" : envelope.senderAddress?.trim() || configuredFrom.address;
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address) || /[\r\n]/.test(address)) throw smtpError("SMTP sender address is invalid");
  const from = envelope.sender === "apparel"
    ? { address, name: "Madhouse Gym" }
    : { address, name: envelope.senderName?.trim() || configuredFrom.name };
  const replyTo = envelope.sender === "apparel"
    ? { name: "Madhouse Gym", address: "contact@madhousegym.online" }
    : envelope.replyTo;
  if (replyTo && (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(replyTo.address) || /[\r\n]/.test(replyTo.name))) {
    throw smtpError("Reply-to address is invalid");
  }
  const boundary = `${envelope.sender === "apparel" ? "madhouse" : "r12"}-${randomUUID()}`;
  const mixedBoundary = `${boundary}-mixed`;
  const attachments = envelope.attachments ?? [];
  if (attachments.length > 4 || attachments.some(item => item.contentType !== "application/pdf" || !/^[A-Za-z0-9 _.-]{1,120}\.pdf$/i.test(item.filename) || !Buffer.isBuffer(item.content))
      || attachments.reduce((total, item) => total + item.content.length, 0) > 12_000_000) throw smtpError("Email attachments are invalid or too large");
  let host = envelope.sender === "apparel" ? "madhousegym.online" : "the-road-to-12.vercel.app";
  if (envelope.sender !== "apparel") {
    try { if (process.env.R12_APP_BASE_URL) host = new URL(process.env.R12_APP_BASE_URL).hostname; } catch { /* use stable fallback; never let a malformed display URL block delivery */ }
  }
  return [
    `From: ${formatAddress(from.name, from.address)}`,
    ...(replyTo ? [`Reply-To: ${formatAddress(replyTo.name, replyTo.address)}`] : []),
    `To: <${recipient}>`,
    `Subject: ${encodeHeader(envelope.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@${host}>`,
    "MIME-Version: 1.0",
    `Content-Type: ${attachments.length ? `multipart/mixed; boundary="${mixedBoundary}"` : `multipart/alternative; boundary="${boundary}"`}`,
    "",
    ...(attachments.length ? [`--${mixedBoundary}`, `Content-Type: multipart/alternative; boundary="${boundary}"`, ""] : []),
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    encodeBody(envelope.text),
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    encodeBody(envelope.html),
    `--${boundary}--`,
    ...(attachments.length ? attachments.flatMap(item => [`--${mixedBoundary}`, `Content-Type: ${item.contentType}; name="${item.filename}"`, `Content-Disposition: attachment; filename="${item.filename}"`, "Content-Transfer-Encoding: base64", "", wrapBase64(item.content.toString("base64"))]) : []),
    ...(attachments.length ? [`--${mixedBoundary}--`] : []),
    "",
  ].join("\r\n");
}

async function connectedSocket(config: SmtpConfiguration): Promise<Socket> {
  if (config.secure) {
    return new Promise((resolve, reject) => {
      const socket = connectTls({ host: config.host, port: config.port, servername: config.host });
      socket.setTimeout(NOTIFICATION_WORKER_MESSAGE_TIMEOUT_MS, () => socket.destroy(new Error("SMTP connection timed out")));
      socket.once("secureConnect", () => resolve(socket));
      socket.once("error", reject);
    });
  }
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: config.host, port: config.port });
    socket.setTimeout(NOTIFICATION_WORKER_MESSAGE_TIMEOUT_MS, () => socket.destroy(new Error("SMTP connection timed out")));
    socket.once("connect", () => resolve(socket));
    socket.once("error", reject);
  });
}

async function command(socket: Socket, reader: ReplyReader, value: string, accepted: number[]) {
  await write(socket, `${value}\r\n`);
  const reply = await reader.readReply();
  assertCode(reply, accepted);
  return reply;
}

async function sendSmtpMessageInternal(envelope: NotificationEnvelope, configuration?: SmtpConfiguration, connector: SmtpConnector = connectedSocket, allowUnverifiedTest = false) {
  const recipient = envelope.recipientEmail.trim().toLowerCase();
  const verificationTest = allowUnverifiedTest && envelope.sender === "apparel" && recipient === "contact@madhousegym.online";
  if (allowUnverifiedTest && !verificationTest) throw smtpError("Apparel verification test recipient is restricted");
  const profile = envelope.sender === "apparel" ? "apparel" : "r12";
  const config = configuration ?? inspectSmtpConfiguration(process.env, profile).configuration;
  if (!config) throw smtpError("SMTP configuration is incomplete");
  let socket: Socket | undefined;
  let reader: ReplyReader | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    socket = await connector(config);
    deadline = setTimeout(() => socket?.destroy(new Error("SMTP message deadline exceeded")), NOTIFICATION_WORKER_MESSAGE_TIMEOUT_MS);
    reader = new ReplyReader(socket);
    assertCode(await reader.readReply(), [220]);
    let hello = await command(socket, reader, `EHLO ${safeHeader(config.host)}`, [250]);
    if (!config.secure) {
      await command(socket, reader, "STARTTLS", [220]);
      reader.dispose();
      socket.pause();
      const upgraded = await new Promise<TLSSocket>((resolve, reject) => {
        const secure = connectTls({ socket: socket as Socket, host: config.host, servername: config.host });
        secure.setTimeout(NOTIFICATION_WORKER_MESSAGE_TIMEOUT_MS, () => secure.destroy(new Error("SMTP TLS handshake timed out")));
        secure.once("secureConnect", () => resolve(secure));
        secure.once("error", reject);
      });
      socket = upgraded;
      socket.resume();
      reader = new ReplyReader(socket);
      hello = await command(socket, reader, `EHLO ${safeHeader(config.host)}`, [250]);
    }
    const authCapabilities = hello.text.toUpperCase();
    if (authCapabilities.includes("PLAIN")) {
      const plain = Buffer.from(`\0${config.username}\0${config.password}`, "utf8").toString("base64");
      const response = await command(socket, reader, `AUTH PLAIN ${plain}`, [235, 334]);
      if (response.code === 334) await command(socket, reader, plain, [235]);
    } else if (authCapabilities.includes("LOGIN")) {
      await command(socket, reader, "AUTH LOGIN", [334]);
      await command(socket, reader, Buffer.from(config.username, "utf8").toString("base64"), [334]);
      await command(socket, reader, Buffer.from(config.password, "utf8").toString("base64"), [235]);
    } else {
      throw smtpError("SMTP server does not advertise a supported AUTH mechanism");
    }
    await command(socket, reader, `MAIL FROM:<${smtpSender(config, envelope.sender, verificationTest).address}>`, [250]);
    await command(socket, reader, `RCPT TO:<${recipient}>`, [250, 251]);
    await command(socket, reader, "DATA", [354]);
    const message = buildMessage(config, envelope, verificationTest).replace(/\n\./g, "\n..");
    await write(socket, `${message.replace(/\r\n$/, "")}\r\n.\r\n`);
    const sent = await reader.readReply();
    assertCode(sent, [250]);
    try { await command(socket, reader, "QUIT", [221]); } catch { /* accepted mail remains sent if QUIT fails */ }
    return { provider: "smtp", reference: sent.text.match(/\b([A-Za-z0-9_-]{6,})\b/)?.[1] ?? `smtp-${randomUUID()}` };
  } catch (error) {
    const source = error as SmtpError;
    const code = source.smtpCode;
    const retryable = typeof code === "number" ? code >= 400 && code < 500 : true;
    throw Object.assign(new Error("SMTP delivery failed"), {
      deliveryCode: typeof code === "number" ? `smtp_${code}` : "smtp_transport_error",
      retryable,
    });
  } finally {
    if (deadline) clearTimeout(deadline);
    reader?.dispose();
    socket?.destroy();
  }
}

/** Normal notification delivery; Madhouse Apparel remains gated by sender verification. */
export async function sendSmtpMessage(envelope: NotificationEnvelope, configuration?: SmtpConfiguration, connector: SmtpConnector = connectedSocket) {
  return sendSmtpMessageInternal(envelope, configuration, connector);
}

/** Fixed-recipient transport verification. This sends no order and does not enable the sender gate. */
export async function sendMadhouseApparelVerificationEmail(connector: SmtpConnector = connectedSocket) {
  const envelope: NotificationEnvelope = {
    id: `apparel-smtp-test-${randomUUID()}`,
    recipientEmail: "contact@madhousegym.online",
    sender: "apparel",
    senderName: "Madhouse Gym",
    senderAddress: "contact@madhousegym.online",
    replyTo: { name: "Madhouse Gym", address: "contact@madhousegym.online" },
    subject: "[TEST] Madhouse Apparel email delivery verification",
    text: "MADHOUSE APPAREL\n\nThis is a test email to verify SpaceMail SMTP delivery. No customer order was created, no payment was taken, and no order update was sent.\n\nMadhouse Gym",
    html: "<!doctype html><html><body style=\"font-family:Arial,sans-serif;background:#111;color:#f6f1fa;padding:24px\"><main style=\"max-width:560px;margin:auto;padding:24px;border:1px solid #8252aa;background:#19151e\"><p style=\"color:#c084fc;font-weight:bold;letter-spacing:2px\">MADHOUSE APPAREL</p><h1>Email delivery test</h1><p>This test verifies the Madhouse Apparel SpaceMail connection.</p><p>No customer order was created, no payment was taken, and no order update was sent.</p><p style=\"color:#bdb3c6;font-size:13px\">Madhouse Gym</p></main></body></html>",
  };
  const configuration = inspectSmtpConfiguration(process.env, "apparel").configuration;
  if (!configuration) throw smtpError("Madhouse Apparel SMTP configuration is incomplete");
  return sendSmtpMessageInternal(envelope, configuration, connector, true);
}
