import { type Server } from 'node:http';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { ReceiverError } from './contracts.js';
import {
  renderApplyFormPage,
  renderErrorPage,
  renderHomePage,
  renderPostingPage,
  renderSubmissionConfirmationPage,
} from './html.js';
import { parseMultipartApplication } from './multipart.js';
import { ReceiverStore, constantTimeEquals } from './store.js';

export const MIN_CHANNEL_TOKEN_LENGTH = 16;

export interface CreateReceiverAppsOptions {
  readonly channelToken: string;
  readonly now?: () => number;
  readonly revision?: string;
  readonly sweepIntervalMs?: number;
}

export interface ControlledReceiverApps {
  readonly publicApp: Express;
  readonly channelApp: Express;
  readonly store: ReceiverStore;
  readonly dispose: () => void;
}

export interface StartReceiverServersOptions extends CreateReceiverAppsOptions {
  readonly publicHost?: string;
  readonly publicPort?: number;
  readonly channelHost?: string;
  readonly channelPort?: number;
}

export interface RunningReceiverServers {
  readonly publicUrl: string;
  readonly channelUrl: string;
  readonly publicPort: number;
  readonly channelPort: number;
  readonly store: ReceiverStore;
  readonly close: () => Promise<void>;
}

function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

function applySecurityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'unsafe-inline'; form-action 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
  next();
}

function wantsJson(req: Request): boolean {
  const accept = req.headers.accept ?? '';
  return accept.includes('application/json');
}

function sendErrorResponse(req: Request, res: Response, err: unknown): void {
  const receiverError =
    err instanceof ReceiverError
      ? err
      : new ReceiverError('VALIDATION_ERROR', 500, 'Unexpected receiver error.');

  if (wantsJson(req) || req.path.startsWith('/channel/') || req.path.startsWith('/postings')) {
    res.status(receiverError.statusCode).json({
      code: receiverError.code,
      message: receiverError.message,
      ...(receiverError.details !== undefined ? { details: receiverError.details } : {}),
    });
    return;
  }

  res
    .status(receiverError.statusCode)
    .type('html')
    .send(renderErrorPage('Submission Rejected', receiverError.message));
}

function readSingleParam(value: string | string[] | undefined): string {
  if (typeof value === 'string') {
    return value;
  }
  return value?.[0] ?? '';
}

function createChannelAuthMiddleware(expectedToken: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    // Reject query-string tokens so credentials never leak into URLs or access logs.
    if (req.query.token !== undefined || req.query.access_token !== undefined) {
      res.status(401).json({
        code: 'UNAUTHORIZED',
        message: 'Channel token must be sent in the Authorization Bearer header.',
      });
      return;
    }

    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      res.status(401).json({
        code: 'UNAUTHORIZED',
        message: 'Missing Authorization Bearer token.',
      });
      return;
    }

    const supplied = authHeader.slice('Bearer '.length).trim();
    if (supplied.length === 0 || !constantTimeEquals(supplied, expectedToken)) {
      res.status(401).json({
        code: 'UNAUTHORIZED',
        message: 'Invalid channel token.',
      });
      return;
    }

    next();
  };
}

export function createReceiverApps(options: CreateReceiverAppsOptions): ControlledReceiverApps {
  if (options.channelToken.trim().length < MIN_CHANNEL_TOKEN_LENGTH) {
    throw new Error(
      `Receiver channel token must be at least ${String(MIN_CHANNEL_TOKEN_LENGTH)} characters.`,
    );
  }

  const store = new ReceiverStore(options.now !== undefined ? { now: options.now } : undefined);
  const revision = options.revision ?? 'unknown';

  const sweepMs = options.sweepIntervalMs ?? 30_000;
  const sweepTimer = setInterval(() => {
    store.purgeExpired();
  }, sweepMs);
  sweepTimer.unref();

  // --- Public Form & Controlled Posting Surface (NO control or evidence routes) ---
  const publicApp = express();
  publicApp.disable('x-powered-by');
  publicApp.use(applySecurityHeaders);

  publicApp.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'tapjob-receiver',
      syntheticOnly: true,
      outboundDeliveryEnabled: false,
      revision,
    });
  });

  publicApp.get('/postings', (_req, res) => {
    res.json({
      syntheticOnly: true,
      postings: store.listPostings(),
    });
  });

  publicApp.get('/postings/:postingId', (req, res) => {
    const postingId = readSingleParam(req.params.postingId);
    const posting = store.getPosting(postingId);
    if (posting === undefined) {
      res.status(404).json({ code: 'NOT_FOUND', message: 'Posting not found.' });
      return;
    }
    res.json(posting);
  });

  publicApp.get('/', (_req, res) => {
    res.type('html').send(renderHomePage(store.listPostings()));
  });

  publicApp.get('/jobs/:postingId', (req, res) => {
    const postingId = readSingleParam(req.params.postingId);
    const posting = store.getPosting(postingId);
    if (posting === undefined) {
      res.status(404).type('html').send(renderErrorPage('Opening Not Found', 'Unknown posting.'));
      return;
    }
    res.type('html').send(renderPostingPage(posting));
  });

  publicApp.get('/jobs/:postingId/apply', (req, res) => {
    const postingId = readSingleParam(req.params.postingId);
    const posting = store.getPosting(postingId);
    if (posting === undefined) {
      res.status(404).type('html').send(renderErrorPage('Opening Not Found', 'Unknown posting.'));
      return;
    }

    const attemptQuery =
      typeof req.query.attempt === 'string' ? req.query.attempt.trim() : undefined;
    const inspection = store.inspectAttemptForForm(postingId, attemptQuery);

    if (!inspection.ok) {
      res
        .status(inspection.statusCode)
        .type('html')
        .send(
          renderApplyFormPage({
            posting,
            ...(attemptQuery !== undefined ? { attemptRef: attemptQuery } : {}),
            blockError: inspection.message,
          }),
        );
      return;
    }

    res
      .status(200)
      .type('html')
      .send(
        renderApplyFormPage({
          posting,
          attemptRef: inspection.attemptRef,
        }),
      );
  });

  publicApp.post('/jobs/:postingId/apply', async (req, res) => {
    const postingId = readSingleParam(req.params.postingId);
    const posting = store.getPosting(postingId);

    try {
      const parsed = await parseMultipartApplication(req);
      const result = store.submitForm({
        postingId,
        attemptRef: parsed.attemptRef,
        fields: parsed.fields,
        file: parsed.file,
      });

      if (wantsJson(req)) {
        res.status(201).json({
          receipt: result.receipt,
          postingId: result.posting.postingId,
          postingVersion: result.posting.postingVersion,
        });
        return;
      }

      res
        .status(201)
        .type('html')
        .send(renderSubmissionConfirmationPage(result.posting, result.receipt));
    } catch (err) {
      if (
        !wantsJson(req) &&
        posting !== undefined &&
        err instanceof ReceiverError &&
        (err.code === 'VALIDATION_ERROR' ||
          err.code === 'MISSING_FILE' ||
          err.code === 'INVALID_PDF' ||
          err.code === 'UNEXPECTED_FIELD')
      ) {
        res
          .status(err.statusCode)
          .type('html')
          .send(
            renderApplyFormPage({
              posting,
              validationErrors: err.details ?? [err.message],
            }),
          );
        return;
      }
      sendErrorResponse(req, res, err);
    }
  });

  // --- Private Authenticated Tapjob Control & Evidence Channel ---
  const channelApp = express();
  channelApp.disable('x-powered-by');
  channelApp.use(applySecurityHeaders);
  channelApp.use(express.json({ limit: '64kb' }));
  channelApp.use('/channel', createChannelAuthMiddleware(options.channelToken));

  channelApp.get('/channel/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'tapjob-receiver-channel',
      syntheticOnly: true,
      outboundDeliveryEnabled: false,
      revision,
    });
  });

  channelApp.post('/channel/postings/:postingId/state', (req, res) => {
    try {
      const postingId = readSingleParam(req.params.postingId);
      const updated = store.updatePostingState(postingId, req.body);
      res.status(200).json(updated);
    } catch (err) {
      sendErrorResponse(req, res, err);
    }
  });

  channelApp.post('/channel/attempts', (req, res) => {
    try {
      const handle = store.createAttempt(req.body);
      res.status(201).json(handle);
    } catch (err) {
      sendErrorResponse(req, res, err);
    }
  });

  channelApp.get('/channel/attempts/:attemptRef/evidence', (req, res) => {
    try {
      const attemptRef = readSingleParam(req.params.attemptRef);
      const evidence = store.getEvidence(attemptRef);
      res.status(200).json(evidence);
    } catch (err) {
      sendErrorResponse(req, res, err);
    }
  });

  channelApp.post('/channel/attempts/:attemptRef/verify', (req, res) => {
    try {
      const attemptRef = readSingleParam(req.params.attemptRef);
      const result = store.verifyReceipt(attemptRef, req.body);
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof ReceiverError && err.code === 'RECEIPT_MISMATCH') {
        res.status(409).json({
          code: err.code,
          message: err.message,
          verified: false,
          failureReasons: ['RECEIPT_MISMATCH'],
        });
        return;
      }
      sendErrorResponse(req, res, err);
    }
  });

  channelApp.post('/channel/attempts/:attemptRef/complete', (req, res) => {
    try {
      const attemptRef = readSingleParam(req.params.attemptRef);
      const result = store.completeAttempt(attemptRef);
      res.status(200).json(result);
    } catch (err) {
      sendErrorResponse(req, res, err);
    }
  });

  channelApp.post('/channel/attempts/:attemptRef/cancel', (req, res) => {
    try {
      const attemptRef = readSingleParam(req.params.attemptRef);
      const result = store.cancelAttempt(attemptRef);
      res.status(200).json(result);
    } catch (err) {
      sendErrorResponse(req, res, err);
    }
  });

  channelApp.post('/channel/attempts/:attemptRef/supersede', (req, res) => {
    try {
      const attemptRef = readSingleParam(req.params.attemptRef);
      const result = store.supersedeAttempt(attemptRef);
      res.status(200).json(result);
    } catch (err) {
      sendErrorResponse(req, res, err);
    }
  });

  channelApp.post('/channel/cleanup/expire', (_req, res) => {
    const purgedCount = store.purgeExpired();
    res.status(200).json({ purgedCount });
  });

  const dispose = (): void => {
    clearInterval(sweepTimer);
    store.disposeAll();
  };

  return { publicApp, channelApp, store, dispose };
}

async function listenAsync(app: Express, port: number, host: string): Promise<Server> {
  return await new Promise<Server>((resolve, reject) => {
    const server = app.listen(port, host, () => {
      resolve(server);
    });
    server.once('error', reject);
  });
}

async function closeServerAsync(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err !== undefined) {
        reject(err);
        return;
      }
      resolve();
    });
  });
}

function getBoundPort(server: Server): number {
  const addr = server.address();
  if (addr === null || typeof addr === 'string') {
    throw new Error('Receiver server is not bound to a TCP port.');
  }
  return addr.port;
}

export async function startReceiverServers(
  options: StartReceiverServersOptions,
): Promise<RunningReceiverServers> {
  const publicHost = options.publicHost ?? '127.0.0.1';
  const publicPort = options.publicPort ?? 0;
  const channelHost = options.channelHost ?? '127.0.0.1';
  const channelPort = options.channelPort ?? 0;

  if (!isLoopbackHost(channelHost)) {
    throw new Error(
      `Private receiver channel must bind to loopback only (got ${channelHost}).`,
    );
  }

  const apps = createReceiverApps(options);
  let publicServer: Server | undefined;
  let channelServer: Server | undefined;

  try {
    publicServer = await listenAsync(apps.publicApp, publicPort, publicHost);
    channelServer = await listenAsync(apps.channelApp, channelPort, channelHost);
  } catch (err) {
    if (publicServer !== undefined) {
      await closeServerAsync(publicServer);
    }
    if (channelServer !== undefined) {
      await closeServerAsync(channelServer);
    }
    apps.dispose();
    throw err;
  }

  const boundPublicPort = getBoundPort(publicServer);
  const boundChannelPort = getBoundPort(channelServer);

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    await Promise.all([closeServerAsync(publicServer), closeServerAsync(channelServer)]);
    apps.dispose();
  };

  return {
    publicUrl: `http://${publicHost}:${String(boundPublicPort)}`,
    channelUrl: `http://${channelHost}:${String(boundChannelPort)}`,
    publicPort: boundPublicPort,
    channelPort: boundChannelPort,
    store: apps.store,
    close,
  };
}
