import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { type ResolvedAddress, validateAndResolveHost } from '@/utils/ssrf';
import { isAllowedSmtpPort, isValidTwilioAccountSid } from '@/utils/validationPrimitives';
import { buildPinnedSmtpNetOptions, buildPinnedSmtpTlsOptions } from './smtpSocket';
import {
  StationeryCardConfig,
  parseStationeryCardDirective,
  renderStationeryCardHtml,
  stripStationeryCardDirective,
} from '../template';
import { DispatchResult, TestConnectionInput } from '../types';

const DEFAULT_SMTP_TIMEOUT_MS = 5_000;
const DEFAULT_PROVIDER_HTTP_TIMEOUT_MS = 5_000;
const DEFAULT_SMTP_POOL_MAX_CONNECTIONS = 5;
const DEFAULT_SMTP_QUIT_TIMEOUT_MS = 1_000;
const HTML_ENTITY_OR_SPECIAL_REGEX = /&(?:amp|lt|gt|quot|#39|#x27);|[&<>"']/g;

const HTML_CHAR_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * Renders themed HTML stationery cards for `[CARD:save-the-date]` and `[CARD:formal-invitation]`
 * templates, or escapes unsafe HTML characters without double-escaping existing standard entities
 * and converts blank lines into `<p>...</p>` blocks and single line breaks into `<br />` tags.
 */
export function formatEmailHtmlBody(
  body: string,
  appConfig?: StationeryCardConfig | null
): string {
  if (!body) return '';

  const cardDirective = parseStationeryCardDirective(body);
  if (cardDirective) {
    return renderStationeryCardHtml(cardDirective.variant, cardDirective.content, appConfig);
  }

  const escaped = body.replace(HTML_ENTITY_OR_SPECIAL_REGEX, (match) =>
    match.length === 1 ? (HTML_CHAR_MAP[match] ?? match) : match
  );

  const normalized = escaped.replace(/\r\n?/g, '\n');
  const paragraphs = normalized.split(/\n{2,}/);

  return paragraphs
    .map((paragraph) => `<p>${paragraph.replace(/\n/g, '<br />')}</p>`)
    .join('');
}

function sanitizeSmtpHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function normalizeSmtpHost(host?: string | null): string {
  if (typeof host !== 'string') return '';
  return host.trim().replace(/^\[|\]$/g, '').trim().toLowerCase();
}

function resolveSniServername(host: string): string | undefined {
  const clean = host.replace(/^\[|\]$/g, '').trim();
  if (!clean || net.isIP(clean) !== 0) {
    return undefined;
  }
  return clean;
}

function resolveValidatedSmtpPort(rawPort: unknown): number | null {
  if (
    rawPort === undefined ||
    rawPort === null ||
    (typeof rawPort === 'string' && rawPort.trim() === '')
  ) {
    return 587;
  }
  if (typeof rawPort === 'string') {
    const trimmed = rawPort.trim();
    if (!/^\d+$/.test(trimmed)) {
      return null;
    }
    const parsed = Number(trimmed);
    return isAllowedSmtpPort(parsed) ? parsed : null;
  }
  if (typeof rawPort === 'number') {
    return isAllowedSmtpPort(rawPort) ? rawPort : null;
  }
  return null;
}

function encodeMimeHeaderIfNeeded(value: string): string {
  const clean = sanitizeSmtpHeaderValue(value);
  if (/^[\x20-\x7E]*$/.test(clean)) {
    return clean;
  }
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function extractSafeEnvelopeAddress(rawAddress: string): string {
  const sanitized = rawAddress.replace(/[\r\n]+/g, '').trim();
  const angleMatch = sanitized.match(/<([^<>]+)>/);
  const candidate = (angleMatch ? angleMatch[1] : sanitized).trim();
  if (!candidate || /[\s<>[\]\r\n\0]/.test(candidate) || !candidate.includes('@')) {
    throw new Error(`Invalid SMTP envelope address: ${candidate || 'empty'}`);
  }
  return candidate;
}

function unescapeHtmlEntitiesForPlainText(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&middot;/g, '·');
}

function htmlToPlainText(html: string): string {
  const withLinks = html.replace(
    /<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi,
    (_m, href, label) => {
      const cleanLabel = String(label).replace(/<[^>]+>/g, '').trim();
      const cleanHref = unescapeHtmlEntitiesForPlainText(String(href).trim());
      if (!cleanHref || cleanLabel === cleanHref) return cleanLabel;
      return `${cleanLabel} (${cleanHref})`;
    }
  );
  const stripped = withLinks
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|h[1-6]|li)>/gi, '\n\n')
    .replace(/<td[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '');
  return unescapeHtmlEntitiesForPlainText(stripped)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function dotStuffMimePayload(mimeContent: string): string {
  const crlfNormalized = mimeContent.replace(/\r\n?/g, '\n').replace(/\n/g, '\r\n');
  return crlfNormalized
    .split('\r\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n');
}

function buildMultipartMimeMessage(params: {
  from: string;
  to: string;
  subject: string;
  textBody: string;
  htmlBody: string;
  ehloHost: string;
}): string {
  const boundary = `=_wedding_mime_${crypto.randomBytes(12).toString('hex')}`;
  const cleanFrom = sanitizeSmtpHeaderValue(params.from);
  const cleanTo = sanitizeSmtpHeaderValue(params.to);
  const encodedSubject = encodeMimeHeaderIfNeeded(params.subject || '');
  const cleanEhlo = sanitizeSmtpHeaderValue(params.ehloHost).replace(/[^a-zA-Z0-9.-]/g, '') || 'localhost';
  const messageId = `<${crypto.randomUUID()}@${cleanEhlo}>`;

  const lines = [
    `From: ${cleanFrom}`,
    `To: ${cleanTo}`,
    `Subject: ${encodedSubject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="utf-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    params.textBody.replace(/\r\n?/g, '\n'),
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="utf-8"',
    'Content-Transfer-Encoding: 8bit',
    '',
    params.htmlBody.replace(/\r\n?/g, '\n'),
    '',
    `--${boundary}--`,
  ];

  return dotStuffMimePayload(lines.join('\r\n'));
}

interface SmtpResponse {
  code: number;
  lines: string[];
}

class SmtpSocketSession {
  private socket: net.Socket | tls.TLSSocket;
  private rawSocket: net.Socket | null;
  private lineQueue: string[] = [];
  private partialLine = '';
  private pendingResolve: ((line: string) => void) | null = null;
  private pendingReject: ((err: Error) => void) | null = null;
  private terminalError: Error | null = null;
  private detachFn: (() => void) | null = null;

  constructor(initialSocket: net.Socket | tls.TLSSocket, rawSocket: net.Socket | null) {
    this.socket = initialSocket;
    this.rawSocket = rawSocket;
    this.attachListeners(initialSocket);
  }

  private attachListeners(sock: net.Socket | tls.TLSSocket): void {
    const onData = (chunk: Buffer | string) => {
      this.partialLine += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      let newlineIdx = this.partialLine.indexOf('\n');
      while (newlineIdx !== -1) {
        let line = this.partialLine.slice(0, newlineIdx);
        this.partialLine = this.partialLine.slice(newlineIdx + 1);
        if (line.endsWith('\r')) {
          line = line.slice(0, -1);
        }
        if (this.pendingResolve) {
          const resolve = this.pendingResolve;
          this.pendingResolve = null;
          this.pendingReject = null;
          resolve(line);
        } else {
          this.lineQueue.push(line);
        }
        newlineIdx = this.partialLine.indexOf('\n');
      }
    };

    const onError = (err: Error) => {
      this.terminalError = err;
      if (this.pendingReject) {
        const reject = this.pendingReject;
        this.pendingResolve = null;
        this.pendingReject = null;
        reject(err);
      }
    };

    const onClose = () => {
      if (!this.terminalError) {
        this.terminalError = new Error('SMTP connection closed unexpectedly by server');
      }
      if (this.pendingReject) {
        const reject = this.pendingReject;
        this.pendingResolve = null;
        this.pendingReject = null;
        reject(this.terminalError);
      }
    };

    sock.on('data', onData);
    sock.on('error', onError);
    sock.on('close', onClose);
    sock.on('end', onClose);

    this.detachFn = () => {
      sock.removeListener('data', onData);
      sock.removeListener('error', onError);
      sock.removeListener('close', onClose);
      sock.removeListener('end', onClose);
    };
  }

  async nextLine(timeoutMs: number): Promise<string> {
    if (this.lineQueue.length > 0) {
      return this.lineQueue.shift()!;
    }
    if (this.terminalError) {
      throw this.terminalError;
    }

    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingResolve = null;
        this.pendingReject = null;
        const err = new Error('SMTP connection timed out');
        this.terminalError = err;
        this.destroy();
        reject(err);
      }, timeoutMs);

      this.pendingResolve = (line: string) => {
        clearTimeout(timer);
        resolve(line);
      };
      this.pendingReject = (err: Error) => {
        clearTimeout(timer);
        reject(err);
      };
    });
  }

  async readResponse(timeoutMs: number): Promise<SmtpResponse> {
    const collected: string[] = [];
    const deadline = Date.now() + timeoutMs;

    while (true) {
      const remaining = Math.max(1, deadline - Date.now());
      const line = await this.nextLine(remaining);
      collected.push(line);

      const multiMatch = line.match(/^(\d{3})-(.*)$/);
      if (multiMatch) {
        continue;
      }

      const finalMatch = line.match(/^(\d{3})(?: (.*))?$/);
      if (finalMatch) {
        return {
          code: Number(finalMatch[1]),
          lines: collected,
        };
      }

      throw new Error('Invalid SMTP server response');
    }
  }

  async writeCommand(rawPayload: string, timeoutMs: number): Promise<void> {
    if (this.terminalError) {
      throw this.terminalError;
    }
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const err = new Error('SMTP write timed out');
        this.terminalError = err;
        this.destroy();
        reject(err);
      }, timeoutMs);

      this.socket.write(rawPayload, 'utf8', (err) => {
        clearTimeout(timer);
        if (err) {
          this.terminalError = err;
          reject(err);
        } else {
          resolve();
        }
      });
    });
  }

  async upgradeToTls(
    host: string,
    rejectUnauthorized: boolean,
    timeoutMs: number
  ): Promise<void> {
    if (this.detachFn) {
      this.detachFn();
      this.detachFn = null;
    }
    this.lineQueue = [];
    this.partialLine = '';
    this.terminalError = null;

    const underlying = this.rawSocket || (this.socket as net.Socket);
    const cleanPeerHost = host.trim().replace(/^\[|\]$/g, '');
    const tlsSock = tls.connect({
      socket: underlying,
      host: cleanPeerHost,
      servername: resolveSniServername(host),
      rejectUnauthorized,
    });

    this.socket = tlsSock;
    this.attachListeners(tlsSock);

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const err = new Error('SMTP STARTTLS handshake timed out');
        this.terminalError = err;
        this.destroy();
        reject(err);
      }, timeoutMs);

      const onSecure = () => {
        clearTimeout(timer);
        tlsSock.removeListener('error', onHandshakeErr);
        resolve();
      };
      const onHandshakeErr = (err: Error) => {
        clearTimeout(timer);
        tlsSock.removeListener('secureConnect', onSecure);
        reject(err);
      };

      tlsSock.once('secureConnect', onSecure);
      tlsSock.once('error', onHandshakeErr);
    });
  }

  isClosed(): boolean {
    return (
      this.terminalError !== null ||
      this.socket.destroyed ||
      this.socket.writableEnded ||
      !this.socket.writable
    );
  }

  async closeAndDestroy(gracePeriodMs = 50): Promise<void> {
    const targetSocket = this.rawSocket || this.socket;
    if (!targetSocket.destroyed) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            targetSocket.removeListener('close', finish);
            resolve();
          }
        };
        const timer = setTimeout(finish, gracePeriodMs);
        targetSocket.once('close', finish);
        try {
          this.socket.end();
        } catch {
          finish();
        }
      });
    }
    this.destroy();
  }

  destroy(): void {
    if (this.detachFn) {
      this.detachFn();
      this.detachFn = null;
    }
    try {
      this.socket.destroy();
    } catch {
      // Ignore socket teardown errors
    }
    if (this.rawSocket && this.rawSocket !== this.socket) {
      try {
        this.rawSocket.destroy();
      } catch {
        // Ignore underlying socket teardown errors
      }
    }
  }
}

function parseEhloCapabilities(lines: string[]): {
  supportsStartTls: boolean;
  authMechanisms: Set<string>;
} {
  let supportsStartTls = false;
  const authMechanisms = new Set<string>();

  for (const line of lines) {
    const stripped = line.replace(/^\d{3}[- ]/, '').trim();
    if (/^STARTTLS\b/i.test(stripped)) {
      supportsStartTls = true;
    }
    const authMatch = stripped.match(/^AUTH(?:=|\s+)(.+)$/i);
    if (authMatch) {
      for (const token of authMatch[1].split(/[\s=]+/)) {
        const upper = token.trim().toUpperCase();
        if (upper) {
          authMechanisms.add(upper);
        }
      }
    }
  }

  return { supportsStartTls, authMechanisms };
}

async function openSmtpSession(params: {
  host: string;
  resolved?: ResolvedAddress;
  port: number;
  secure: boolean;
  rejectUnauthorized: boolean;
  timeoutMs: number;
}): Promise<SmtpSocketSession> {
  const { host, port, secure, rejectUnauthorized, timeoutMs } = params;
  const resolved = params.resolved ?? (await validateAndResolveHost(host));
  const servername = resolveSniServername(host);

  if (secure) {
    const tlsSock = tls.connect(
      buildPinnedSmtpTlsOptions({
        resolved,
        port,
        servername,
        rejectUnauthorized,
      })
    );
    tlsSock.setTimeout(timeoutMs);
    const session = new SmtpSocketSession(tlsSock, null);

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        session.destroy();
        reject(new Error('SMTP TLS connection timed out'));
      }, timeoutMs);

      const onSecure = () => {
        clearTimeout(timer);
        tlsSock.removeListener('error', onErr);
        resolve();
      };
      const onErr = (err: Error) => {
        clearTimeout(timer);
        tlsSock.removeListener('secureConnect', onSecure);
        session.destroy();
        reject(err);
      };

      tlsSock.once('secureConnect', onSecure);
      tlsSock.once('error', onErr);
    });

    return session;
  }

  const rawSock = net.connect(
    buildPinnedSmtpNetOptions({
      resolved,
      port,
    })
  );
  rawSock.setTimeout(timeoutMs);
  const session = new SmtpSocketSession(rawSock, rawSock);

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      session.destroy();
      reject(new Error('SMTP connection timed out'));
    }, timeoutMs);

    const onConnect = () => {
      clearTimeout(timer);
      rawSock.removeListener('error', onErr);
      resolve();
    };
    const onErr = (err: Error) => {
      clearTimeout(timer);
      rawSock.removeListener('connect', onConnect);
      session.destroy();
      reject(err);
    };

    rawSock.once('connect', onConnect);
    rawSock.once('error', onErr);
  });

  return session;
}

async function authenticateSmtpSession(
  session: SmtpSocketSession,
  user: string,
  pass: string,
  authMechanisms: Set<string>,
  getTimeoutMs: () => number
): Promise<void> {
  const cleanUser = user.replace(/[\r\n]+/g, '');
  const cleanPass = pass.replace(/[\r\n]+/g, '');

  const runAuthLogin = async () => {
    await session.writeCommand('AUTH LOGIN\r\n', getTimeoutMs());
    const step1 = await session.readResponse(getTimeoutMs());
    if (step1.code !== 334) {
      throw new Error(`SMTP AUTH LOGIN rejected (${step1.code})`);
    }

    await session.writeCommand(
      `${Buffer.from(cleanUser, 'utf8').toString('base64')}\r\n`,
      getTimeoutMs()
    );
    const step2 = await session.readResponse(getTimeoutMs());
    if (step2.code !== 334) {
      throw new Error(`SMTP AUTH LOGIN username rejected (${step2.code})`);
    }

    await session.writeCommand(
      `${Buffer.from(cleanPass, 'utf8').toString('base64')}\r\n`,
      getTimeoutMs()
    );
    const step3 = await session.readResponse(getTimeoutMs());
    if (step3.code !== 235) {
      throw new Error(`SMTP authentication failed (${step3.code})`);
    }
  };

  const prefersLoginOnly =
    authMechanisms.size > 0 && !authMechanisms.has('PLAIN') && authMechanisms.has('LOGIN');

  if (prefersLoginOnly) {
    await runAuthLogin();
    return;
  }

  if (
    authMechanisms.size > 0 &&
    !authMechanisms.has('PLAIN') &&
    !authMechanisms.has('LOGIN')
  ) {
    throw new Error('SMTP server does not advertise AUTH PLAIN or AUTH LOGIN');
  }

  const plainToken = Buffer.from(`\0${cleanUser}\0${cleanPass}`, 'utf8').toString('base64');
  await session.writeCommand(`AUTH PLAIN ${plainToken}\r\n`, getTimeoutMs());
  let authResp = await session.readResponse(getTimeoutMs());

  if (authResp.code === 334) {
    await session.writeCommand(`${plainToken}\r\n`, getTimeoutMs());
    authResp = await session.readResponse(getTimeoutMs());
  }

  if (authResp.code === 235) {
    return;
  }

  if (
    (authResp.code === 504 || authResp.code === 500 || authResp.code === 502) &&
    (authMechanisms.has('LOGIN') || authMechanisms.size === 0)
  ) {
    await runAuthLogin();
    return;
  }

  throw new Error(`SMTP authentication failed (${authResp.code})`);
}

interface SmtpConnectionConfig {
  cleanHost: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  ehloHost: string;
  rejectUnauthorized: boolean;
}

interface SmtpDeliveryMessage {
  from: string;
  to: string;
  subject: string;
  textBody: string;
  htmlBody: string;
}

interface PooledSmtpSessionEntry {
  key: string;
  session: SmtpSocketSession;
  reused: boolean;
}

type EstablishSmtpSessionOutcome =
  | { ok: true; session: SmtpSocketSession }
  | { ok: false; result: DispatchResult };

interface SmtpSessionDeliveryOutcome {
  result: DispatchResult;
  evict: boolean;
  retryable: boolean;
}

function isRetryablePreDataTransportError(err: unknown, wasReused: boolean): boolean {
  if (wasReused) {
    return true;
  }
  if (!err || typeof err !== 'object') {
    return false;
  }
  const code = 'code' in err ? String((err as { code?: unknown }).code ?? '') : '';
  if (
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'ECONNABORTED' ||
    code === 'ERR_STREAM_PREMATURE_CLOSE' ||
    code === 'ERR_STREAM_WRITE_AFTER_END' ||
    code === 'ERR_SOCKET_CLOSED'
  ) {
    return true;
  }
  const msg = err instanceof Error ? err.message : '';
  return /closed unexpectedly/i.test(msg);
}

async function quitAndDestroySmtpSession(
  session: SmtpSocketSession,
  quitTimeoutMs: number
): Promise<void> {
  try {
    if (!session.isClosed()) {
      const boundedTimeoutMs = Math.min(DEFAULT_SMTP_QUIT_TIMEOUT_MS, Math.max(50, quitTimeoutMs));
      await session.writeCommand('QUIT\r\n', boundedTimeoutMs);
      await session.readResponse(boundedTimeoutMs);
      await session.closeAndDestroy();
      return;
    }
  } catch {
    // Ignore graceful QUIT close race once transaction or auth check succeeded
  } finally {
    session.destroy();
  }
}

async function establishAuthenticatedSmtpSession(
  config: SmtpConnectionConfig,
  getRemainingTimeoutMs: () => number,
  resolveHost?: (host: string) => Promise<ResolvedAddress>
): Promise<EstablishSmtpSessionOutcome> {
  let session: SmtpSocketSession | null = null;
  try {
    const resolved = resolveHost
      ? await resolveHost(config.cleanHost)
      : await validateAndResolveHost(config.cleanHost);

    session = await openSmtpSession({
      host: config.cleanHost,
      resolved,
      port: config.port,
      secure: config.secure,
      rejectUnauthorized: config.rejectUnauthorized,
      timeoutMs: getRemainingTimeoutMs(),
    });

    const greeting = await session.readResponse(getRemainingTimeoutMs());
    if (greeting.code !== 220) {
      session.destroy();
      return {
        ok: false,
        result: {
          success: false,
          error: `Unexpected SMTP greeting (${greeting.code})`,
        },
      };
    }

    await session.writeCommand(`EHLO ${config.ehloHost}\r\n`, getRemainingTimeoutMs());
    let ehloResp = await session.readResponse(getRemainingTimeoutMs());
    if (ehloResp.code === 500 || ehloResp.code === 502) {
      await session.writeCommand(`HELO ${config.ehloHost}\r\n`, getRemainingTimeoutMs());
      ehloResp = await session.readResponse(getRemainingTimeoutMs());
    }
    if (ehloResp.code !== 250) {
      session.destroy();
      return {
        ok: false,
        result: {
          success: false,
          error: `SMTP EHLO rejected (${ehloResp.code})`,
        },
      };
    }

    let capabilities = parseEhloCapabilities(ehloResp.lines);
    let isTlsEncrypted = config.secure;

    if (!config.secure) {
      if (!capabilities.supportsStartTls) {
        session.destroy();
        return {
          ok: false,
          result: {
            success: false,
            error: `SMTP server on port ${config.port} does not advertise STARTTLS`,
          },
        };
      }

      await session.writeCommand('STARTTLS\r\n', getRemainingTimeoutMs());
      const startTlsResp = await session.readResponse(getRemainingTimeoutMs());
      if (startTlsResp.code !== 220) {
        session.destroy();
        return {
          ok: false,
          result: {
            success: false,
            error: `SMTP STARTTLS rejected (${startTlsResp.code})`,
          },
        };
      }

      await session.upgradeToTls(
        config.cleanHost,
        config.rejectUnauthorized,
        getRemainingTimeoutMs()
      );
      isTlsEncrypted = true;

      await session.writeCommand(`EHLO ${config.ehloHost}\r\n`, getRemainingTimeoutMs());
      const postTlsEhlo = await session.readResponse(getRemainingTimeoutMs());
      if (postTlsEhlo.code !== 250) {
        session.destroy();
        return {
          ok: false,
          result: {
            success: false,
            error: `SMTP EHLO after STARTTLS rejected (${postTlsEhlo.code})`,
          },
        };
      }
      capabilities = parseEhloCapabilities(postTlsEhlo.lines);
    }

    const cleanUser = config.user.trim();
    const hasUser = cleanUser.length > 0;
    const hasPass = config.pass.trim().length > 0;

    if (hasUser || hasPass) {
      if (!hasUser) {
        session.destroy();
        return { ok: false, result: { success: false, error: 'SMTP Username required' } };
      }
      if (!hasPass) {
        session.destroy();
        return { ok: false, result: { success: false, error: 'SMTP Password required' } };
      }
      if (!isTlsEncrypted) {
        session.destroy();
        return {
          ok: false,
          result: {
            success: false,
            error: 'SMTP TLS or STARTTLS is required before authentication',
          },
        };
      }
      await authenticateSmtpSession(
        session,
        cleanUser,
        config.pass,
        capabilities.authMechanisms,
        getRemainingTimeoutMs
      );
    }

    return { ok: true, session };
  } catch (err: unknown) {
    session?.destroy();
    return {
      ok: false,
      result: {
        success: false,
        error: err instanceof Error && err.message ? err.message : 'SMTP connection failed',
      },
    };
  }
}

async function deliverSmtpMessageOnSession(params: {
  entry: PooledSmtpSessionEntry;
  message: SmtpDeliveryMessage;
  ehloHost: string;
  getRemainingTimeoutMs: () => number;
}): Promise<SmtpSessionDeliveryOutcome> {
  const { entry, message, ehloHost, getRemainingTimeoutMs } = params;
  const { session } = entry;
  const wasReused = entry.reused;

  let fromEnvelope: string;
  let toEnvelope: string;
  try {
    fromEnvelope = extractSafeEnvelopeAddress(message.from);
    toEnvelope = extractSafeEnvelopeAddress(message.to);
  } catch (err: unknown) {
    return {
      result: {
        success: false,
        error: err instanceof Error && err.message ? err.message : 'Invalid SMTP envelope address',
      },
      evict: false,
      retryable: false,
    };
  }

  let dataTerminatorWritten = false;

  try {
    if (entry.reused) {
      await session.writeCommand('RSET\r\n', getRemainingTimeoutMs());
      const rsetResp = await session.readResponse(getRemainingTimeoutMs());
      if (rsetResp.code !== 250) {
        return {
          result: {
            success: false,
            error: `SMTP RSET rejected (${rsetResp.code})`,
          },
          evict: true,
          retryable: true,
        };
      }
    }

    entry.reused = true;

    await session.writeCommand(`MAIL FROM:<${fromEnvelope}>\r\n`, getRemainingTimeoutMs());
    const mailFromResp = await session.readResponse(getRemainingTimeoutMs());
    if (mailFromResp.code !== 250) {
      const isTransientClose = mailFromResp.code === 421;
      return {
        result: {
          success: false,
          error: `SMTP MAIL FROM rejected (${mailFromResp.code})`,
        },
        evict: isTransientClose,
        retryable: isTransientClose,
      };
    }

    await session.writeCommand(`RCPT TO:<${toEnvelope}>\r\n`, getRemainingTimeoutMs());
    const rcptResp = await session.readResponse(getRemainingTimeoutMs());
    if (rcptResp.code !== 250 && rcptResp.code !== 251) {
      const isTransientClose = rcptResp.code === 421;
      return {
        result: {
          success: false,
          error: `SMTP RCPT TO rejected (${rcptResp.code})`,
        },
        evict: isTransientClose,
        retryable: isTransientClose,
      };
    }

    await session.writeCommand('DATA\r\n', getRemainingTimeoutMs());
    const dataResp = await session.readResponse(getRemainingTimeoutMs());
    if (dataResp.code !== 354) {
      const isTransientClose = dataResp.code === 421;
      return {
        result: {
          success: false,
          error: `SMTP DATA rejected (${dataResp.code})`,
        },
        evict: isTransientClose,
        retryable: isTransientClose,
      };
    }

    const mimePayload = buildMultipartMimeMessage({
      from: message.from,
      to: message.to,
      subject: message.subject,
      textBody: message.textBody,
      htmlBody: message.htmlBody,
      ehloHost,
    });

    const payloadTimeoutMs = getRemainingTimeoutMs();
    dataTerminatorWritten = true;
    await session.writeCommand(`${mimePayload}\r\n.\r\n`, payloadTimeoutMs);
    const queuedResp = await session.readResponse(getRemainingTimeoutMs());
    if (queuedResp.code !== 250) {
      return {
        result: {
          success: false,
          error: `SMTP message rejected (${queuedResp.code})`,
        },
        evict: queuedResp.code === 421,
        retryable: false,
      };
    }

    return {
      result: { success: true },
      evict: false,
      retryable: false,
    };
  } catch (err: unknown) {
    return {
      result: {
        success: false,
        error: err instanceof Error && err.message ? err.message : 'SMTP connection failed',
      },
      evict: true,
      retryable: !dataTerminatorWritten && isRetryablePreDataTransportError(err, wasReused),
    };
  }
}

class SmtpConnectionPool {
  private readonly maxConnections: number;
  private inUseSlots = 0;
  private readonly waitQueue: Array<{
    resolve: () => void;
    reject: (err: Error) => void;
  }> = [];
  private readonly idleSessions: PooledSmtpSessionEntry[] = [];
  private readonly allSessions = new Set<PooledSmtpSessionEntry>();
  private readonly resolvedHosts = new Map<string, Promise<ResolvedAddress>>();
  private closed = false;
  private closePromise: Promise<void> | null = null;

  constructor(maxConnections = DEFAULT_SMTP_POOL_MAX_CONNECTIONS) {
    this.maxConnections =
      Number.isInteger(maxConnections) && maxConnections > 0
        ? maxConnections
        : DEFAULT_SMTP_POOL_MAX_CONNECTIONS;
  }

  isClosed(): boolean {
    return this.closed;
  }

  private resolveHost(cleanHost: string): Promise<ResolvedAddress> {
    const cacheKey = normalizeSmtpHost(cleanHost) || cleanHost;
    let pending = this.resolvedHosts.get(cacheKey);
    if (!pending) {
      pending = validateAndResolveHost(cleanHost);
      this.resolvedHosts.set(cacheKey, pending);
    }
    return pending;
  }

  private acquireSlot(): Promise<void> {
    if (this.closed) {
      return Promise.reject(new Error('SMTP connection pool is closed'));
    }
    if (this.inUseSlots < this.maxConnections) {
      this.inUseSlots += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      this.waitQueue.push({ resolve, reject });
    });
  }

  private releaseSlot(): void {
    while (this.waitQueue.length > 0) {
      const nextWaiter = this.waitQueue.shift()!;
      if (this.closed) {
        nextWaiter.reject(new Error('SMTP connection pool is closed'));
        continue;
      }
      nextWaiter.resolve();
      return;
    }
    this.inUseSlots = Math.max(0, this.inUseSlots - 1);
  }

  private evictSession(entry: PooledSmtpSessionEntry): void {
    this.allSessions.delete(entry);
    entry.session.destroy();
  }

  private checkoutIdleSession(connectionKey: string): PooledSmtpSessionEntry | null {
    while (this.idleSessions.length > 0) {
      const candidate = this.idleSessions.shift()!;
      if (candidate.session.isClosed() || candidate.key !== connectionKey) {
        this.evictSession(candidate);
        continue;
      }
      return candidate;
    }
    return null;
  }

  async send(params: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    pass: string;
    ehloHost?: string;
    rejectUnauthorized: boolean;
    timeoutMs: number;
    message: SmtpDeliveryMessage;
  }): Promise<DispatchResult> {
    try {
      extractSafeEnvelopeAddress(params.message.from);
      extractSafeEnvelopeAddress(params.message.to);
    } catch (err: unknown) {
      return {
        success: false,
        error: err instanceof Error && err.message ? err.message : 'Invalid SMTP envelope address',
      };
    }

    const cleanHost = sanitizeSmtpHeaderValue(params.host);
    const ehloHost =
      sanitizeSmtpHeaderValue(params.ehloHost || 'wedding.local').replace(/[^a-zA-Z0-9.-]/g, '') ||
      'wedding.local';
    const connectionConfig: SmtpConnectionConfig = {
      cleanHost,
      port: params.port,
      secure: params.secure,
      user: params.user,
      pass: params.pass,
      ehloHost,
      rejectUnauthorized: params.rejectUnauthorized,
    };
    const connectionKey = `${normalizeSmtpHost(cleanHost)}:${params.port}:${params.secure ? 'tls' : 'starttls'}:${params.user.trim()}`;

    try {
      await this.acquireSlot();
    } catch (err: unknown) {
      return {
        success: false,
        error: err instanceof Error && err.message ? err.message : 'SMTP connection pool is closed',
      };
    }

    try {
      const createTimeoutBudget = () => {
        const deadlineMs = Date.now() + params.timeoutMs;
        return (): number => {
          const remaining = deadlineMs - Date.now();
          if (remaining <= 0) {
            throw new Error(`SMTP transaction timed out after ${params.timeoutMs}ms`);
          }
          return remaining;
        };
      };

      let getRemainingTimeoutMs = createTimeoutBudget();
      let entry = this.checkoutIdleSession(connectionKey);
      if (!entry) {
        if (this.closed) {
          return { success: false, error: 'SMTP connection pool is closed' };
        }
        const established = await establishAuthenticatedSmtpSession(
          connectionConfig,
          getRemainingTimeoutMs,
          (targetHost) => this.resolveHost(targetHost)
        );
        if (!established.ok) {
          return established.result;
        }
        entry = {
          key: connectionKey,
          session: established.session,
          reused: false,
        };
        this.allSessions.add(entry);
        if (this.closed) {
          this.evictSession(entry);
          return { success: false, error: 'SMTP connection pool is closed' };
        }
      }

      let outcome = await deliverSmtpMessageOnSession({
        entry,
        message: params.message,
        ehloHost,
        getRemainingTimeoutMs,
      });

      if (outcome.evict) {
        this.evictSession(entry);
        entry = null;
      }

      if (!outcome.result.success && outcome.retryable && !this.closed) {
        getRemainingTimeoutMs = createTimeoutBudget();
        const reconnected = await establishAuthenticatedSmtpSession(
          connectionConfig,
          getRemainingTimeoutMs,
          (targetHost) => this.resolveHost(targetHost)
        );
        if (!reconnected.ok) {
          return reconnected.result;
        }
        entry = {
          key: connectionKey,
          session: reconnected.session,
          reused: false,
        };
        this.allSessions.add(entry);
        if (this.closed) {
          this.evictSession(entry);
          return { success: false, error: 'SMTP connection pool is closed' };
        }

        outcome = await deliverSmtpMessageOnSession({
          entry,
          message: params.message,
          ehloHost,
          getRemainingTimeoutMs,
        });

        if (outcome.evict) {
          this.evictSession(entry);
          entry = null;
        }
      }

      if (entry) {
        if (this.closed || entry.session.isClosed()) {
          this.evictSession(entry);
        } else {
          this.idleSessions.push(entry);
        }
      }

      return outcome.result;
    } finally {
      this.releaseSlot();
    }
  }

  async close(quitTimeoutMs = DEFAULT_SMTP_QUIT_TIMEOUT_MS): Promise<void> {
    if (this.closePromise) {
      return this.closePromise;
    }
    this.closed = true;

    while (this.waitQueue.length > 0) {
      const waiter = this.waitQueue.shift()!;
      waiter.reject(new Error('SMTP connection pool is closed'));
    }

    const idleToQuit = this.idleSessions.splice(0, this.idleSessions.length);
    const idleSet = new Set(idleToQuit);
    const activeToDestroy: PooledSmtpSessionEntry[] = [];
    for (const entry of this.allSessions) {
      if (!idleSet.has(entry)) {
        activeToDestroy.push(entry);
      }
    }
    this.allSessions.clear();

    this.closePromise = (async () => {
      for (const activeEntry of activeToDestroy) {
        activeEntry.session.destroy();
      }
      await Promise.allSettled(
        idleToQuit.map((idleEntry) =>
          quitAndDestroySmtpSession(idleEntry.session, quitTimeoutMs)
        )
      );
    })();

    return this.closePromise;
  }
}

async function executeSmtpTransaction(params: {
  mode: 'test' | 'send';
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  ehloHost?: string;
  rejectUnauthorized: boolean;
  timeoutMs: number;
  message?: SmtpDeliveryMessage;
}): Promise<DispatchResult> {
  const {
    mode,
    host,
    port,
    secure,
    user = '',
    pass = '',
    rejectUnauthorized,
    timeoutMs,
    message,
  } = params;
  const cleanHost = sanitizeSmtpHeaderValue(host);
  const ehloHost =
    sanitizeSmtpHeaderValue(params.ehloHost || 'wedding.local').replace(/[^a-zA-Z0-9.-]/g, '') ||
    'wedding.local';
  const deadlineMs = Date.now() + timeoutMs;
  const getRemainingTimeoutMs = (): number => {
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) {
      throw new Error(`SMTP transaction timed out after ${timeoutMs}ms`);
    }
    return remaining;
  };

  let session: SmtpSocketSession | null = null;
  try {
    const established = await establishAuthenticatedSmtpSession(
      {
        cleanHost,
        port,
        secure,
        user,
        pass,
        ehloHost,
        rejectUnauthorized,
      },
      getRemainingTimeoutMs
    );
    if (!established.ok) {
      return established.result;
    }
    session = established.session;

    if (mode === 'send' && message) {
      const delivery = await deliverSmtpMessageOnSession({
        entry: {
          key: '',
          session,
          reused: false,
        },
        message,
        ehloHost,
        getRemainingTimeoutMs,
      });
      if (!delivery.result.success) {
        return delivery.result;
      }
    }

    const activeSession = session;
    session = null;
    await quitAndDestroySmtpSession(activeSession, deadlineMs - Date.now());

    return { success: true };
  } catch (err: unknown) {
    return {
      success: false,
      error: err instanceof Error && err.message ? err.message : 'SMTP connection failed',
    };
  } finally {
    session?.destroy();
  }
}

type EmailBodyFormat = 'text' | 'html';

export interface EmailMessagePayload {
  to: string;
  from?: string;
  subject: string;
  body: string;
  text?: string;
  isHtml?: boolean;
  format?: EmailBodyFormat;
}

interface SmsMessagePayload {
  to: string;
  from?: string;
  body: string;
}

interface ResolvedEmailBodies {
  htmlBody: string;
  textBody: string;
  includePlainTextPart: boolean;
}

function resolveEmailBodies(
  payload: EmailMessagePayload,
  appConfig?: StationeryCardConfig | null
): ResolvedEmailBodies {
  const isExplicitHtml = payload.isHtml === true || payload.format === 'html';
  const htmlBody = isExplicitHtml
    ? payload.body
    : formatEmailHtmlBody(payload.body, appConfig);
  const textBody =
    typeof payload.text === 'string'
      ? payload.text
      : isExplicitHtml
        ? htmlToPlainText(payload.body)
        : unescapeHtmlEntitiesForPlainText(
          stripStationeryCardDirective(payload.body).replace(/\r\n?/g, '\n')
        );

  return {
    htmlBody,
    textBody,
    includePlainTextPart: isExplicitHtml || typeof payload.text === 'string',
  };
}

interface MessagingProvider {
  sendEmail(payload: EmailMessagePayload): Promise<DispatchResult>;
  sendSms(payload: SmsMessagePayload): Promise<DispatchResult>;
  testConnection(input: TestConnectionInput): Promise<DispatchResult>;
  close?(): Promise<void>;
}

export class MultiChannelMessagingProvider implements MessagingProvider {
  private config: any;
  private smtpPool: SmtpConnectionPool | null = null;

  constructor(appConfig: any) {
    this.config = appConfig || {};
  }

  /**
   * Activates a bounded dispatch-scoped SMTP session pool (max 5 concurrent connections)
   * with RSET session reuse and single-run DNS resolution caching.
   */
  enableSmtpPool(maxConnections = DEFAULT_SMTP_POOL_MAX_CONNECTIONS): void {
    if (!this.smtpPool || this.smtpPool.isClosed()) {
      this.smtpPool = new SmtpConnectionPool(maxConnections);
    }
  }

  /**
   * Gracefully closes and destroys all pooled SMTP sessions.
   */
  async close(): Promise<void> {
    const pool = this.smtpPool;
    this.smtpPool = null;
    if (pool) {
      await pool.close();
    }
  }

  async sendEmail(payload: EmailMessagePayload): Promise<DispatchResult> {
    const provider = (this.config.emailProvider || 'smtp').toLowerCase();
    const fromAddress =
      payload.from ||
      this.config.smtpFrom ||
      this.config.resendFrom ||
      this.config.sendgridFrom ||
      this.config.contactEmail ||
      'noreply@wedding.com';

    if (!payload.to || !payload.to.trim()) {
      return { success: false, error: 'Recipient email address is missing' };
    }

    try {
      if (provider === 'resend') {
        return await this.sendResendEmail({ ...payload, from: fromAddress });
      } else if (provider === 'sendgrid') {
        return await this.sendSendGridEmail({ ...payload, from: fromAddress });
      } else if (provider === 'smtp') {
        return await this.sendSmtpEmail({ ...payload, from: fromAddress });
      } else {
        // Simulation / disabled mode (e.g. emailProvider === 'none')
        return { success: true };
      }
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to dispatch email' };
    }
  }

  async sendSms(payload: SmsMessagePayload): Promise<DispatchResult> {
    const provider = (this.config.smsProvider || 'none').toLowerCase();
    const fromNumber = payload.from || this.config.twilioFromNumber || '+15550000000';

    if (!payload.to || !payload.to.trim()) {
      return { success: false, error: 'Recipient phone number is missing' };
    }

    try {
      if (provider === 'twilio') {
        return await this.sendTwilioSms({ ...payload, from: fromNumber });
      } else {
        // Fallback or test dispatch
        return { success: true };
      }
    } catch (err: any) {
      return { success: false, error: err.message || 'Failed to dispatch SMS' };
    }
  }

  private resolveEmailTimeoutMs(): number {
    const raw =
      this.config?.emailTimeoutMs ??
      this.config?.providerTimeoutMs ??
      this.config?.timeoutMs;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      return raw;
    }
    return DEFAULT_PROVIDER_HTTP_TIMEOUT_MS;
  }

  private resolveSmsTimeoutMs(): number {
    const raw =
      this.config?.smsTimeoutMs ??
      this.config?.twilioTimeoutMs ??
      this.config?.providerTimeoutMs ??
      this.config?.timeoutMs;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      return raw;
    }
    return DEFAULT_PROVIDER_HTTP_TIMEOUT_MS;
  }

  private isAbortOrTimeoutError(err: unknown): boolean {
    if (!err || typeof err !== 'object') {
      return false;
    }
    const name = 'name' in err ? (err as { name?: unknown }).name : undefined;
    if (name === 'TimeoutError' || name === 'AbortError') {
      return true;
    }
    const cause = 'cause' in err ? (err as { cause?: unknown }).cause : undefined;
    if (cause && typeof cause === 'object') {
      const causeName = 'name' in cause ? (cause as { name?: unknown }).name : undefined;
      return causeName === 'TimeoutError' || causeName === 'AbortError';
    }
    return false;
  }

  private async sendResendEmail(payload: EmailMessagePayload): Promise<DispatchResult> {
    const apiKey = this.config.resendApiKey;
    if (!apiKey) {
      return { success: false, error: 'Resend API Key is missing in settings' };
    }

    const timeoutMs = this.resolveEmailTimeoutMs();
    const { htmlBody, textBody, includePlainTextPart } = resolveEmailBodies(payload, this.config);

    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          from: payload.from,
          to: payload.to,
          subject: payload.subject,
          html: htmlBody,
          ...(includePlainTextPart ? { text: textBody } : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        const errText = await res.text();
        return { success: false, error: `Resend API error (${res.status}): ${errText}` };
      }

      return { success: true };
    } catch (err: unknown) {
      if (this.isAbortOrTimeoutError(err)) {
        return { success: false, error: `Resend API request timed out after ${timeoutMs}ms` };
      }
      throw err;
    }
  }

  private async sendSendGridEmail(payload: EmailMessagePayload): Promise<DispatchResult> {
    const apiKey = this.config.sendgridApiKey;
    if (!apiKey) {
      return { success: false, error: 'SendGrid API Key is missing in settings' };
    }

    const timeoutMs = this.resolveEmailTimeoutMs();
    const { htmlBody, textBody, includePlainTextPart } = resolveEmailBodies(payload, this.config);
    const content = includePlainTextPart
      ? [
        { type: 'text/plain', value: textBody },
        { type: 'text/html', value: htmlBody },
      ]
      : [{ type: 'text/html', value: htmlBody }];

    try {
      const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          personalizations: [{ to: [{ email: payload.to }] }],
          from: { email: payload.from },
          subject: payload.subject,
          content,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        const errText = await res.text();
        return { success: false, error: `SendGrid API error (${res.status}): ${errText}` };
      }

      return { success: true };
    } catch (err: unknown) {
      if (this.isAbortOrTimeoutError(err)) {
        return { success: false, error: `SendGrid API request timed out after ${timeoutMs}ms` };
      }
      throw err;
    }
  }

  private async sendSmtpEmail(payload: EmailMessagePayload): Promise<DispatchResult> {
    const host =
      typeof this.config.smtpHost === 'string' ? this.config.smtpHost.trim() : '';
    if (!host) {
      return { success: false, error: 'SMTP Host is missing in settings' };
    }

    const port = resolveValidatedSmtpPort(this.config.smtpPort);
    if (port === null) {
      return {
        success: false,
        error: 'SMTP Port must be 25, 465, 587, or 2525',
      };
    }
    const secure = Boolean(this.config.smtpSecure) || port === 465;
    const user =
      typeof this.config.smtpUser === 'string' ? this.config.smtpUser.trim() : '';
    const pass = this.resolveSecret(undefined, this.config.smtpPass);
    if (user && !pass) {
      return { success: false, error: 'SMTP Password is missing in settings' };
    }

    const rawSmtpTimeout =
      this.config?.smtpTimeoutMs ??
      this.config?.emailTimeoutMs ??
      this.config?.providerTimeoutMs ??
      this.config?.timeoutMs;
    const timeoutMs =
      typeof rawSmtpTimeout === 'number' && Number.isFinite(rawSmtpTimeout) && rawSmtpTimeout > 0
        ? rawSmtpTimeout
        : DEFAULT_SMTP_TIMEOUT_MS;
    const rejectUnauthorized = true;

    const { htmlBody, textBody } = resolveEmailBodies(payload, this.config);
    const message: SmtpDeliveryMessage = {
      from: payload.from || this.config.smtpFrom || this.config.contactEmail || 'noreply@wedding.com',
      to: payload.to,
      subject: payload.subject,
      textBody,
      htmlBody,
    };

    if (this.smtpPool && !this.smtpPool.isClosed()) {
      return this.smtpPool.send({
        host,
        port,
        secure,
        user,
        pass,
        rejectUnauthorized,
        timeoutMs,
        message,
      });
    }

    return executeSmtpTransaction({
      mode: 'send',
      host,
      port,
      secure,
      user,
      pass,
      rejectUnauthorized,
      timeoutMs,
      message,
    });
  }

  private async sendTwilioSms(payload: SmsMessagePayload): Promise<DispatchResult> {
    const accountSid = this.config.twilioAccountSid?.trim() ?? '';
    const authToken = this.config.twilioAuthToken;

    if (!accountSid || !authToken) {
      return { success: false, error: 'Twilio Account SID or Auth Token missing' };
    }

    if (!isValidTwilioAccountSid(accountSid)) {
      return { success: false, error: 'Invalid Twilio Account SID format' };
    }

    const timeoutMs = this.resolveSmsTimeoutMs();
    const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`;
    const credentials = Buffer.from(`${accountSid}:${authToken}`).toString('base64');

    const bodyParams = new URLSearchParams();
    bodyParams.append('To', payload.to);
    bodyParams.append('From', payload.from || '');
    bodyParams.append('Body', payload.body);

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: `Basic ${credentials}`,
        },
        body: bodyParams.toString(),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        const errText = await res.text();
        return { success: false, error: `Twilio API error (${res.status}): ${errText}` };
      }

      return { success: true };
    } catch (err: unknown) {
      if (this.isAbortOrTimeoutError(err)) {
        return { success: false, error: `Twilio API request timed out after ${timeoutMs}ms` };
      }
      throw err;
    }
  }

  private resolveSecret(inputSecret?: string | null, storedSecret?: string | null): string {
    if (typeof inputSecret === 'string' && inputSecret.trim().length > 0) {
      return inputSecret.trim();
    }
    if (typeof storedSecret === 'string' && storedSecret.trim().length > 0) {
      return storedSecret.trim();
    }
    return '';
  }

  async testConnection(input: TestConnectionInput): Promise<DispatchResult> {
    if (input.type === 'email') {
      const provider = (input.provider || this.config.emailProvider || 'smtp').toLowerCase();
      if (provider === 'resend') {
        const apiKey = this.resolveSecret(input.resendApiKey, this.config.resendApiKey);
        if (!apiKey) return { success: false, error: 'Resend API Key required' };
      } else if (provider === 'sendgrid') {
        const apiKey = this.resolveSecret(input.sendgridApiKey, this.config.sendgridApiKey);
        if (!apiKey) return { success: false, error: 'SendGrid API Key required' };
      } else if (provider === 'smtp') {
        const normalizedInputHost = normalizeSmtpHost(input.smtpHost);
        const normalizedStoredHost = normalizeSmtpHost(this.config.smtpHost);
        const host = input.smtpHost?.trim() || this.config.smtpHost?.trim();
        if (!host) return { success: false, error: 'SMTP Host required' };

        const rawPort =
          input.smtpPort !== undefined && input.smtpPort !== null
            ? input.smtpPort
            : this.config.smtpPort;
        const port = resolveValidatedSmtpPort(rawPort);
        if (port === null) {
          return {
            success: false,
            error: 'SMTP Port must be 25, 465, 587, or 2525',
          };
        }
        const explicitSecure =
          input.smtpSecure !== undefined && input.smtpSecure !== null
            ? Boolean(input.smtpSecure)
            : Boolean(this.config.smtpSecure);
        const secure = explicitSecure || port === 465;

        const userRaw =
          input.smtpUser !== undefined && input.smtpUser !== null
            ? input.smtpUser
            : this.config.smtpUser;
        const user = typeof userRaw === 'string' ? userRaw.trim() : '';
        const canReuseStoredPass =
          !normalizedInputHost || normalizedInputHost === normalizedStoredHost;
        const pass = this.resolveSecret(
          input.smtpPass,
          canReuseStoredPass ? this.config.smtpPass : undefined
        );
        if (user && !pass) return { success: false, error: 'SMTP Password required' };
        if (!user && pass) return { success: false, error: 'SMTP Username required' };

        const timeoutMs =
          typeof this.config.smtpTimeoutMs === 'number' && this.config.smtpTimeoutMs > 0
            ? this.config.smtpTimeoutMs
            : DEFAULT_SMTP_TIMEOUT_MS;
        const rejectUnauthorized = true;

        return executeSmtpTransaction({
          mode: 'test',
          host,
          port,
          secure,
          user,
          pass,
          rejectUnauthorized,
          timeoutMs,
        });
      }
      return { success: true };
    } else if (input.type === 'sms') {
      const accountSid = input.twilioAccountSid?.trim() || this.config.twilioAccountSid?.trim();
      const authToken = this.resolveSecret(input.twilioAuthToken, this.config.twilioAuthToken);
      if (!accountSid || !authToken) {
        return { success: false, error: 'Twilio Account SID and Auth Token required' };
      }
      if (!isValidTwilioAccountSid(accountSid)) {
        return { success: false, error: 'Invalid Twilio Account SID format' };
      }
      return { success: true };
    }
    return { success: false, error: 'Invalid connection test type' };
  }
}

