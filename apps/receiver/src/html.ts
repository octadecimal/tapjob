import {
  type ControlledPosting,
  type OrdinaryFields,
  type SubmissionReceipt,
} from './contracts.js';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderDocument(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} · Simulated Practice Employer</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #f6f3ff;
      --card: #ffffff;
      --muted: #ece8f9;
      --fg: #1b1533;
      --muted-fg: #645f78;
      --primary: #8b6cff;
      --primary-fg: #1b1533;
      --link: #5b3fd6;
      --border: #dcd6ee;
      --border-strong: #8e87a6;
      --success: #1f7a3a;
      --warning: #8a5a00;
      --destructive: #c2334d;
      --ring: #5b3fd6;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #1b1533;
        --card: #251e42;
        --muted: #2e2650;
        --fg: #f6f3ff;
        --muted-fg: #a9a3bd;
        --primary: #8b6cff;
        --primary-fg: #1b1533;
        --link: #b3a1ff;
        --border: #322a52;
        --border-strong: #7a7296;
        --success: #5fd083;
        --warning: #f2c063;
        --destructive: #ff8096;
        --ring: #b3a1ff;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--fg);
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      font-size: 1rem;
      line-height: 1.5;
    }
    main {
      max-width: 40rem;
      margin: 0 auto;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .banner {
      background: var(--muted);
      border: 1px solid var(--border-strong);
      border-radius: 12px;
      padding: 12px 16px;
      font-size: 0.875rem;
    }
    .banner strong {
      display: block;
      margin-bottom: 4px;
    }
    .panel {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    h1 {
      margin: 0;
      font-size: 1.5rem;
      line-height: 1.2;
      font-weight: 700;
      overflow-wrap: anywhere;
    }
    h2 {
      margin: 0;
      font-size: 1.125rem;
      line-height: 1.3;
      font-weight: 700;
    }
    p { margin: 0; overflow-wrap: anywhere; }
    .sub {
      color: var(--muted-fg);
      font-size: 0.875rem;
    }
    .chip {
      display: inline-flex;
      align-items: center;
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 0.75rem;
      font-weight: 600;
      background: var(--muted);
      width: fit-content;
    }
    .chip-open { color: var(--success); }
    .chip-closed { color: var(--destructive); }
    .chip-changed { color: var(--warning); }
    .meta {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
      gap: 8px;
      background: var(--muted);
      border-radius: 10px;
      padding: 12px;
      font-size: 0.875rem;
    }
    .meta dt { color: var(--muted-fg); font-weight: 600; font-size: 0.75rem; }
    .meta dd { margin: 0; font-weight: 600; overflow-wrap: anywhere; }
    a { color: var(--link); }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 44px;
      min-width: 44px;
      padding: 10px 16px;
      border-radius: 12px;
      font-size: 1rem;
      font-weight: 600;
      text-decoration: none;
      cursor: pointer;
      border: 1px solid transparent;
    }
    .btn-primary {
      background: var(--primary);
      color: var(--primary-fg);
    }
    .btn-outline {
      background: transparent;
      color: var(--fg);
      border-color: var(--border-strong);
    }
    .btn:focus-visible, input:focus-visible, select:focus-visible, a:focus-visible {
      outline: 3px solid var(--ring);
      outline-offset: 2px;
    }
    .field {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    label {
      font-size: 0.875rem;
      font-weight: 600;
    }
    input[type="text"],
    input[type="email"],
    input[type="tel"],
    input[type="file"],
    select {
      width: 100%;
      min-height: 44px;
      padding: 10px 12px;
      font-size: 1rem;
      border-radius: 12px;
      border: 1px solid var(--border-strong);
      background: var(--card);
      color: var(--fg);
    }
    .alert-error {
      border: 1px solid var(--destructive);
      border-radius: 12px;
      padding: 12px;
      color: var(--destructive);
      font-size: 0.875rem;
    }
    .alert-ok {
      border: 1px solid var(--success);
      border-radius: 12px;
      padding: 12px;
      color: var(--success);
      font-size: 0.875rem;
    }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 0.875rem;
      overflow-wrap: anywhere;
    }
  </style>
</head>
<body>
  <main>
    <div class="banner" role="note" data-testid="synthetic-banner">
      <strong>Simulated Practice Employer — Not a Real Job Application</strong>
      This isolated mock form accepts synthetic practice data only and sends nothing to any real employer.
    </div>
    ${body}
  </main>
</body>
</html>`;
}

function stateChip(posting: ControlledPosting): string {
  const label =
    posting.state === 'open'
      ? 'Open'
      : posting.state === 'closed'
        ? 'Closed'
        : 'Changed — recheck required';
  const cls =
    posting.state === 'open'
      ? 'chip-open'
      : posting.state === 'closed'
        ? 'chip-closed'
        : 'chip-changed';
  return `<span class="chip ${cls}" data-testid="posting-state">${escapeHtml(label)}</span>`;
}

export function renderHomePage(postings: readonly ControlledPosting[]): string {
  const items = postings
    .map(
      (posting) => `<article class="panel">
      ${stateChip(posting)}
      <h2>${escapeHtml(posting.title)}</h2>
      <p>${escapeHtml(posting.employer)} · ${escapeHtml(posting.location)}</p>
      <p class="sub">${escapeHtml(posting.paySummary)} · ${escapeHtml(posting.facts.schedule)} · Version ${escapeHtml(posting.postingVersion)}</p>
      <a class="btn btn-primary" href="/jobs/${encodeURIComponent(posting.postingId)}">View practice posting</a>
    </article>`,
    )
    .join('\n');

  return renderDocument(
    'Controlled Practice Postings',
    `<header class="panel">
      <h1>Controlled Practice Postings</h1>
      <p class="sub">Fictional openings served locally for isolated Tapjob rehearsals. Control and evidence routes are private and not served here.</p>
    </header>
    ${items}`,
  );
}

export function renderPostingPage(posting: ControlledPosting): string {
  const workplaceLabel =
    posting.facts.workplaceType === 'in_person'
      ? 'In person'
      : posting.facts.workplaceType === 'hybrid'
        ? 'Hybrid'
        : 'Remote';

  return renderDocument(
    `${posting.title} at ${posting.employer}`,
    `<p><a href="/">Back to practice postings</a></p>
    <article class="panel">
      ${stateChip(posting)}
      <h1>${escapeHtml(posting.title)}</h1>
      <p><strong>${escapeHtml(posting.employer)}</strong> · ${escapeHtml(posting.location)}</p>
      <p>${escapeHtml(posting.description)}</p>
      <dl class="meta">
        <div><dt>Pay</dt><dd>${escapeHtml(posting.paySummary)}</dd></div>
        <div><dt>Schedule</dt><dd>${escapeHtml(posting.facts.schedule)}</dd></div>
        <div><dt>Workplace</dt><dd>${escapeHtml(workplaceLabel)}</dd></div>
        <div><dt>Overnight shifts</dt><dd>${posting.facts.overnightShifts ? 'Yes' : 'No'}</dd></div>
        <div><dt>Sunday shifts</dt><dd>${posting.facts.sundayShifts ? 'Yes' : 'No'}</dd></div>
        <div><dt>Posting version</dt><dd data-testid="posting-version">${escapeHtml(posting.postingVersion)}</dd></div>
      </dl>
      ${
        posting.state === 'closed'
          ? `<div class="alert-error" role="alert">This fictional opening is closed and no longer accepts submissions.</div>`
          : `<a class="btn btn-primary" href="/jobs/${encodeURIComponent(posting.postingId)}/apply">Open practice application form</a>`
      }
    </article>`,
  );
}

export interface RenderApplyFormOptions {
  readonly posting: ControlledPosting;
  readonly attemptRef?: string;
  readonly blockError?: string;
  readonly validationErrors?: readonly string[];
  readonly values?: Partial<OrdinaryFields>;
}

export function renderApplyFormPage(options: RenderApplyFormOptions): string {
  const { posting, attemptRef, blockError, validationErrors, values } = options;

  const errorBlock =
    blockError !== undefined
      ? `<div class="alert-error" role="alert" data-testid="form-blocked-error">${escapeHtml(blockError)}</div>`
      : validationErrors !== undefined && validationErrors.length > 0
        ? `<div class="alert-error" role="alert" data-testid="form-validation-error">${validationErrors.map((e) => `<p>${escapeHtml(e)}</p>`).join('')}</div>`
        : '';

  const disabledAttr = blockError !== undefined ? 'disabled' : '';

  return renderDocument(
    `Apply: ${posting.title}`,
    `<p><a href="/jobs/${encodeURIComponent(posting.postingId)}">Back to posting details</a></p>
    <section class="panel">
      ${stateChip(posting)}
      <h1>Simulated Practice Form: ${escapeHtml(posting.title)}</h1>
      <p class="sub">${escapeHtml(posting.employer)} · ${escapeHtml(posting.location)} · Version <span data-testid="posting-version">${escapeHtml(posting.postingVersion)}</span></p>
      ${errorBlock}
      <form method="post" action="/jobs/${encodeURIComponent(posting.postingId)}/apply" enctype="multipart/form-data" class="panel" style="border:none;padding:0">
        <input type="hidden" name="attemptRef" value="${escapeHtml(attemptRef ?? '')}">

        <div class="field">
          <label for="fullName">Full name</label>
          <input id="fullName" name="fullName" type="text" required maxlength="120" value="${escapeHtml(values?.fullName ?? '')}" ${disabledAttr}>
        </div>

        <div class="field">
          <label for="email">Email address</label>
          <input id="email" name="email" type="email" required maxlength="160" value="${escapeHtml(values?.email ?? '')}" ${disabledAttr}>
        </div>

        <div class="field">
          <label for="phone">Phone number</label>
          <input id="phone" name="phone" type="tel" required maxlength="32" value="${escapeHtml(values?.phone ?? '')}" ${disabledAttr}>
        </div>

        <div class="field">
          <label for="location">City and state</label>
          <input id="location" name="location" type="text" required maxlength="120" value="${escapeHtml(values?.location ?? '')}" ${disabledAttr}>
        </div>

        <div class="field">
          <label for="workAuthorization">Are you authorized to work without sponsorship?</label>
          <input id="workAuthorization" name="workAuthorization" type="text" required maxlength="120" value="${escapeHtml(values?.workAuthorization ?? '')}" ${disabledAttr}>
        </div>

        <div class="field">
          <label for="saturdayAvailability">Can you work Saturdays?</label>
          <input id="saturdayAvailability" name="saturdayAvailability" type="text" required maxlength="120" value="${escapeHtml(values?.saturdayAvailability ?? '')}" ${disabledAttr}>
        </div>

        <div class="field">
          <label for="resume">Synthetic resume PDF</label>
          <input id="resume" name="resume" type="file" accept="application/pdf,.pdf" required ${disabledAttr}>
          <span class="sub">Upload a synthetic PDF only (max 2 MiB). Held in memory for review and discarded after completion, cancellation, or expiry.</span>
        </div>

        <button class="btn btn-primary" type="submit" ${disabledAttr}>Record practice submission for review</button>
      </form>
    </section>`,
  );
}

export function renderSubmissionConfirmationPage(
  posting: ControlledPosting,
  receipt: SubmissionReceipt,
): string {
  return renderDocument(
    'Practice Submission Recorded for Review',
    `<section class="panel">
      <div class="alert-ok" role="status" data-testid="submission-status">
        <strong>Simulated submission recorded for Tapjob review.</strong>
        Nothing was sent to any employer. Complete or cancel this practice review in Tapjob.
      </div>
      <h1>Ready for Independent Review</h1>
      <p>${escapeHtml(posting.title)} at ${escapeHtml(posting.employer)} (Version <span data-testid="posting-version">${escapeHtml(receipt.postingVersion)}</span>)</p>
      <dl class="meta">
        <div><dt>Receipt ID</dt><dd><code data-testid="receipt-id">${escapeHtml(receipt.receiptId)}</code></dd></div>
        <div><dt>Attempt reference</dt><dd><code data-testid="attempt-ref">${escapeHtml(receipt.attemptRef)}</code></dd></div>
        <div><dt>Received at</dt><dd>${escapeHtml(receipt.receivedAt)}</dd></div>
        <div><dt>Outbound delivery</dt><dd data-testid="outbound-delivery">None (simulated only)</dd></div>
      </dl>
      <a class="btn btn-outline" href="/jobs/${encodeURIComponent(posting.postingId)}">Return to practice posting</a>
    </section>`,
  );
}

export function renderErrorPage(title: string, message: string): string {
  return renderDocument(
    title,
    `<section class="panel">
      <h1>${escapeHtml(title)}</h1>
      <div class="alert-error" role="alert">${escapeHtml(message)}</div>
      <a class="btn btn-outline" href="/">Return to practice postings</a>
    </section>`,
  );
}
