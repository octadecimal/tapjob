import { z } from 'zod';
import { isLoopbackHostname } from '../identity/index.js';
import {
  ReceiverClientError,
  receiverAttemptEvidenceSchema,
  receiverAttemptHandleSchema,
  receiverAttemptLifecycleResultSchema,
  receiverCompleteAttemptResultSchema,
  receiverControlledPostingSchema,
  receiverReviewFailureReasonSchema,
  receiverVerifyReceiptResultSchema,
  type ControlledReceiverPort,
  type HttpReceiverConfig,
  type ReceiverAttemptEvidence,
  type ReceiverAttemptHandle,
  type ReceiverAttemptLifecycleResult,
  type ReceiverCompleteAttemptResult,
  type ReceiverControlledPosting,
  type ReceiverCreateAttemptInput,
  type ReceiverVerifyReceiptResult,
} from './forms.types.js';

const MIN_CHANNEL_TOKEN_LENGTH = 16;
const DEFAULT_RECEIVER_TIMEOUT_MS = 5_000;

const receiverErrorBodySchema = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
  failureReasons: z.array(receiverReviewFailureReasonSchema).optional(),
});

function validateOriginUrl(rawUrl: string, label: string, requireLoopback: boolean): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${label} must be a valid absolute http(s) URL.`);
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0
  ) {
    throw new Error(`${label} must be a clean http(s) origin without credentials, query, or hash.`);
  }
  const loopback = isLoopbackHostname(parsed.hostname);
  if (requireLoopback && !loopback) {
    throw new Error(
      `${label} must target a loopback address (127.0.0.1, localhost, or ::1); got "${parsed.hostname}".`,
    );
  }
  if (!loopback && parsed.protocol !== 'https:') {
    throw new Error(`${label} must use HTTPS outside loopback.`);
  }
  return parsed.origin;
}

export class UnconfiguredControlledReceiverClient implements ControlledReceiverPort {
  public readonly isConfigured = false;

  public getPublicOrigin(): string {
    throw new ReceiverClientError(
      'RECEIVER_UNAVAILABLE',
      503,
      'Controlled synthetic receiver is not configured for this server.',
      { isTransportFailure: true },
    );
  }

  public getPosting(_postingId: string): Promise<ReceiverControlledPosting | null> {
    return Promise.reject(
      new ReceiverClientError(
        'RECEIVER_UNAVAILABLE',
        503,
        'Controlled synthetic receiver is not configured for this server.',
        { isTransportFailure: true },
      ),
    );
  }

  public createAttempt(_input: ReceiverCreateAttemptInput): Promise<ReceiverAttemptHandle> {
    return Promise.reject(
      new ReceiverClientError(
        'RECEIVER_UNAVAILABLE',
        503,
        'Controlled synthetic receiver is not configured for this server.',
        { isTransportFailure: true },
      ),
    );
  }

  public getEvidence(_attemptRef: string): Promise<ReceiverAttemptEvidence> {
    return Promise.reject(
      new ReceiverClientError(
        'RECEIVER_UNAVAILABLE',
        503,
        'Controlled synthetic receiver is not configured for this server.',
        { isTransportFailure: true },
      ),
    );
  }

  public verifyReceipt(
    _attemptRef: string,
    _receiptId: string,
  ): Promise<ReceiverVerifyReceiptResult> {
    return Promise.reject(
      new ReceiverClientError(
        'RECEIVER_UNAVAILABLE',
        503,
        'Controlled synthetic receiver is not configured for this server.',
        { isTransportFailure: true },
      ),
    );
  }

  public completeAttempt(
    _attemptRef: string,
    _receiptId: string,
  ): Promise<ReceiverCompleteAttemptResult> {
    return Promise.reject(
      new ReceiverClientError(
        'RECEIVER_UNAVAILABLE',
        503,
        'Controlled synthetic receiver is not configured for this server.',
        { isTransportFailure: true },
      ),
    );
  }

  public cancelAttempt(_attemptRef: string): Promise<ReceiverAttemptLifecycleResult> {
    return Promise.reject(
      new ReceiverClientError(
        'RECEIVER_UNAVAILABLE',
        503,
        'Controlled synthetic receiver is not configured for this server.',
        { isTransportFailure: true },
      ),
    );
  }

  public supersedeAttempt(_attemptRef: string): Promise<ReceiverAttemptLifecycleResult> {
    return Promise.reject(
      new ReceiverClientError(
        'RECEIVER_UNAVAILABLE',
        503,
        'Controlled synthetic receiver is not configured for this server.',
        { isTransportFailure: true },
      ),
    );
  }
}

export class HttpControlledReceiverClient implements ControlledReceiverPort {
  public readonly isConfigured = true;
  private readonly publicOrigin: string;
  private readonly channelOrigin: string;
  private readonly channelToken: string;
  private readonly timeoutMs: number;

  public constructor(config: HttpReceiverConfig) {
    this.publicOrigin = validateOriginUrl(config.publicUrl, 'TAPJOB_RECEIVER_PUBLIC_URL', false);
    this.channelOrigin = validateOriginUrl(config.channelUrl, 'TAPJOB_RECEIVER_CHANNEL_URL', true);
    const trimmedToken = config.channelToken.trim();
    if (trimmedToken.length < MIN_CHANNEL_TOKEN_LENGTH) {
      throw new Error(
        `Receiver channel token must be at least ${String(MIN_CHANNEL_TOKEN_LENGTH)} characters.`,
      );
    }
    this.channelToken = trimmedToken;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_RECEIVER_TIMEOUT_MS;
  }

  public getPublicOrigin(): string {
    return this.publicOrigin;
  }

  public async getPosting(postingId: string): Promise<ReceiverControlledPosting | null> {
    const url = `${this.publicOrigin}/postings/${encodeURIComponent(postingId)}`;
    const response = await this.performFetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (response.status === 404) {
      return null;
    }
    const raw = await this.parseJsonOrThrow(response);
    return this.parseReceiverPayload(receiverControlledPostingSchema, raw);
  }

  public async createAttempt(input: ReceiverCreateAttemptInput): Promise<ReceiverAttemptHandle> {
    const url = `${this.channelOrigin}/channel/attempts`;
    const response = await this.performFetch(url, {
      method: 'POST',
      headers: this.channelHeaders(true),
      body: JSON.stringify(input),
    });
    const raw = await this.parseJsonOrThrow(response);
    return this.parseReceiverPayload(receiverAttemptHandleSchema, raw);
  }

  public async getEvidence(attemptRef: string): Promise<ReceiverAttemptEvidence> {
    const url = `${this.channelOrigin}/channel/attempts/${encodeURIComponent(attemptRef)}/evidence`;
    const response = await this.performFetch(url, {
      method: 'GET',
      headers: this.channelHeaders(false),
    });
    const raw = await this.parseJsonOrThrow(response);
    return this.parseReceiverPayload(receiverAttemptEvidenceSchema, raw);
  }

  public async verifyReceipt(
    attemptRef: string,
    receiptId: string,
  ): Promise<ReceiverVerifyReceiptResult> {
    const url = `${this.channelOrigin}/channel/attempts/${encodeURIComponent(attemptRef)}/verify`;
    const response = await this.performFetch(url, {
      method: 'POST',
      headers: this.channelHeaders(true),
      body: JSON.stringify({ receiptId }),
    });
    const raw = await this.parseJsonOrThrow(response);
    return this.parseReceiverPayload(receiverVerifyReceiptResultSchema, raw);
  }

  public async completeAttempt(
    attemptRef: string,
    receiptId: string,
  ): Promise<ReceiverCompleteAttemptResult> {
    const url = `${this.channelOrigin}/channel/attempts/${encodeURIComponent(attemptRef)}/complete`;
    const response = await this.performFetch(url, {
      method: 'POST',
      headers: this.channelHeaders(true),
      body: JSON.stringify({ receiptId }),
    });
    const raw = await this.parseJsonOrThrow(response);
    return this.parseReceiverPayload(receiverCompleteAttemptResultSchema, raw);
  }

  public async cancelAttempt(attemptRef: string): Promise<ReceiverAttemptLifecycleResult> {
    const url = `${this.channelOrigin}/channel/attempts/${encodeURIComponent(attemptRef)}/cancel`;
    const response = await this.performFetch(url, {
      method: 'POST',
      headers: this.channelHeaders(false),
    });
    const raw = await this.parseJsonOrThrow(response);
    return this.parseReceiverPayload(receiverAttemptLifecycleResultSchema, raw);
  }

  public async supersedeAttempt(attemptRef: string): Promise<ReceiverAttemptLifecycleResult> {
    const url = `${this.channelOrigin}/channel/attempts/${encodeURIComponent(attemptRef)}/supersede`;
    const response = await this.performFetch(url, {
      method: 'POST',
      headers: this.channelHeaders(false),
    });
    const raw = await this.parseJsonOrThrow(response);
    return this.parseReceiverPayload(receiverAttemptLifecycleResultSchema, raw);
  }

  private parseReceiverPayload<T>(schema: z.ZodType<T>, raw: unknown): T {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      throw new ReceiverClientError(
        'RECEIVER_UNAVAILABLE',
        502,
        'Controlled receiver returned a malformed response payload.',
        { isTransportFailure: true },
      );
    }
    return parsed.data;
  }

  private channelHeaders(hasJsonBody: boolean): Record<string, string> {
    return {
      Accept: 'application/json',
      Authorization: `Bearer ${this.channelToken}`,
      ...(hasJsonBody ? { 'Content-Type': 'application/json' } : {}),
    };
  }

  private async performFetch(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetch(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new ReceiverClientError(
        'RECEIVER_UNAVAILABLE',
        503,
        'Could not reach the controlled synthetic receiver.',
        { isTransportFailure: true },
      );
    }
  }

  private async parseJsonOrThrow(response: Response): Promise<unknown> {
    const isServerError = response.status >= 500;
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      if (!response.ok) {
        throw new ReceiverClientError(
          isServerError ? 'RECEIVER_UNAVAILABLE' : 'RECEIVER_ERROR',
          response.status,
          `Controlled receiver returned HTTP ${String(response.status)}.`,
          { isTransportFailure: isServerError },
        );
      }
      throw new ReceiverClientError(
        'RECEIVER_UNAVAILABLE',
        502,
        'Controlled receiver returned an unreadable response.',
        { isTransportFailure: true },
      );
    }

    if (!response.ok) {
      const errorBody = receiverErrorBodySchema.safeParse(parsed);
      const code =
        isServerError
          ? 'RECEIVER_UNAVAILABLE'
          : errorBody.success && errorBody.data.code !== undefined
            ? errorBody.data.code
            : 'RECEIVER_ERROR';
      const message =
        errorBody.success && errorBody.data.message !== undefined
          ? errorBody.data.message
          : `Controlled receiver rejected the request (HTTP ${String(response.status)}).`;
      const failureReasons =
        errorBody.success && errorBody.data.failureReasons !== undefined
          ? errorBody.data.failureReasons
          : undefined;
      throw new ReceiverClientError(code, response.status, message, {
        ...(isServerError ? { isTransportFailure: true } : {}),
        ...(failureReasons !== undefined ? { failureReasons } : {}),
      });
    }

    return parsed;
  }
}

export function resolveReceiverClientFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): ControlledReceiverPort {
  const publicUrl = env.TAPJOB_RECEIVER_PUBLIC_URL?.trim();
  const channelUrl = env.TAPJOB_RECEIVER_CHANNEL_URL?.trim();
  const channelToken = env.TAPJOB_RECEIVER_CHANNEL_TOKEN?.trim();

  if (
    publicUrl !== undefined &&
    publicUrl.length > 0 &&
    channelUrl !== undefined &&
    channelUrl.length > 0 &&
    channelToken !== undefined &&
    channelToken.length > 0
  ) {
    return new HttpControlledReceiverClient({
      publicUrl,
      channelUrl,
      channelToken,
    });
  }

  return new UnconfiguredControlledReceiverClient();
}
