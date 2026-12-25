// Run in the application page to read its form. It never clicks, submits or
// returns what a password or other secret field holds. Evaluate this file once
// per page load (it throws if it cannot be installed), then:
//   tapjobForm.guard()          before the first change
//   await tapjobForm.inspect()  after every round of changes and uploads
//   tapjobForm.release()        when preparation is over, before handing on
// The guard stops the page's own form submission. It cannot stop a script
// that sends data by other means.
(() => {
  let tripped = 0;
  let restore = null;

  const guard = () => {
    if (restore) return;
    const proto = HTMLFormElement.prototype;
    const { submit, requestSubmit } = proto;
    const block = () => { tripped += 1; };
    proto.submit = block;
    proto.requestSubmit = block;
    const stop = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      tripped += 1;
    };
    const enter = (event) => {
      if (event.key === 'Enter' && event.target.tagName !== 'TEXTAREA') event.preventDefault();
    };
    window.addEventListener('submit', stop, true);
    window.addEventListener('keydown', enter, true);
    restore = () => {
      proto.submit = submit;
      proto.requestSubmit = requestSubmit;
      window.removeEventListener('submit', stop, true);
      window.removeEventListener('keydown', enter, true);
      restore = null;
    };
  };

  const text = (node) => (node?.innerText ?? '').replace(/\s+/g, ' ').trim();
  // A label that wraps a box or a list would repeat what it holds.
  const ownText = (node) => {
    if (!node?.querySelector?.('select, textarea')) return text(node);
    const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const parts = [];
    while (walk.nextNode()) if (!walk.currentNode.parentElement.closest('select, textarea')) parts.push(walk.currentNode.data);
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  };
  const labelOf = (el) => ownText(el.labels?.[0]) || el.getAttribute('aria-label')
    || (el.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => text(document.getElementById(id))).join(' ').trim()
    || el.getAttribute('placeholder') || el.name || '';
  const SECRET = /pass(word|code|phrase|port)|verification|one.?time|\botp\b|\bpin\b|\bssn\b|social.?(security|insurance)|national.?(id|insurance)|tax.?(payer)?.?(id|number)|government|driver.?s?.?licen[cs]e|date.?of.?birth|birth.?date|\bbank|\biban\b|routing.?number|(credit|debit).?card|card.?number|\bcvv\b|security.?(code|question|answer)|(sign|log).?in.?(link|code)|magic.?link|(recovery|backup|access|auth\w*) code|cookie|session|token|secret/i;
  const PRIVATE_AUTOCOMPLETE = /password|one-time-code|\bcc-|\bbday/i;
  // A value that is itself a secret, whatever the field is called.
  const SECRET_VALUE = /^\s*\d{3}-\d{2}-\d{4}\s*$|[?&#](token|code|key|auth|otp|sig)=/i;
  const secretField = (el, label) => el.type === 'password' || PRIVATE_AUTOCOMPLETE.test(el.getAttribute('autocomplete') ?? '')
    || SECRET.test(`${label} ${el.name} ${el.id} ${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('placeholder') ?? ''}`.replace(/[_-]+/g, ' '))
    || (el.type !== 'checkbox' && el.type !== 'radio' && SECRET_VALUE.test(el.value));
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const CAPTCHA = 'iframe[src*="captcha" i], iframe[src*="challenge" i], .g-recaptcha, .h-captcha, .cf-turnstile, [class*="captcha" i]';
  // Badge and invisible widgets ask nothing of anyone before the send. Whatever
  // is not positively one of them counts as a challenge the person must solve.
  const unattended = (el) => Boolean(el.closest('.grecaptcha-badge, :is(.g-recaptcha, .h-captcha)[data-size="invisible"]'))
    || el.matches('button.g-recaptcha[data-sitekey][data-callback], button.h-captcha[data-sitekey][data-callback]')
    || (el.tagName === 'IFRAME' && (/[?&#]size=invisible(&|$)/.test(el.src) || (/\/bframe\?|[#&]frame=challenge(&|$)/.test(el.src) && !visible(el))))
    || (el.matches('textarea.g-recaptcha-response') && !visible(el));
  const required = (el) => el.required || el.getAttribute('aria-required') === 'true';
  const submits = (el) => ['onchange', 'oninput', 'onblur'].some((name) => /submit/i.test(el.getAttribute(name) ?? '')
    || /submit/i.test(el.form?.getAttribute(name) ?? ''));
  const digest = async (file) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');

  const inspect = async () => {
    const fields = [];
    const groups = new Set();
    const skip = ['hidden', 'submit', 'button', 'reset', 'image'];
    const keys = new Set();
    const unique = (name, index) => {
      const key = name && !keys.has(name) ? name : `${name || 'field'}#${index}`;
      keys.add(key);
      return key;
    };
    let index = 0;
    for (const el of document.querySelectorAll('input, select, textarea')) {
      index += 1;
      // An upload that is switched off is still there: report it as out of reach.
      const off = el.disabled;
      if (skip.includes(el.type) || (off && el.type !== 'file')) continue;
      const field = {
        key: el.type === 'radio' && groups.has(el.name) ? '' : unique(el.type === 'radio' ? el.name : el.id || el.name, index), label: labelOf(el), type: el.tagName === 'SELECT' ? 'select' : el.type,
        required: required(el) && !off, visible: visible(el) && !off, submitsForm: submits(el),
      };
      if (el.type === 'radio') {
        const name = el.name || field.key;
        if (groups.has(name)) continue;
        groups.add(name);
        const all = el.name ? [...document.getElementsByName(el.name)] : [el];
        Object.assign(field, {
          key: field.key, label: text(el.closest('fieldset')?.querySelector('legend')) || name, options: all.map(labelOf),
          required: all.some(required), visible: all.some(visible), submitsForm: all.some(submits),
          value: all.filter((r) => r.checked).map(labelOf)[0] ?? '', canClear: false,
        });
        if (secretField(el, field.label)) Object.assign(field, { secret: true, value: '', hasValue: all.some((r) => r.checked) });
      } else if (el.type === 'checkbox') Object.assign(field, { checked: el.checked }, secretField(el, field.label) && { secret: true });
      else if (el.type !== 'file' && secretField(el, field.label)) {
        const empty = el.tagName === 'SELECT' ? [...el.selectedOptions].every((o) => o.value === '') : el.value === '';
        Object.assign(field, { secret: true, value: '', hasValue: !empty });
        if (el.tagName === 'SELECT') Object.assign(field, { options: [], canClear: [...el.options].some((o) => o.value === '') });
      } else if (el.type === 'file') {
        field.accept = el.accept;
        field.files = await Promise.all([...el.files].map(async (f) => ({ name: f.name, digest: await digest(f) })));
      } else if (el.tagName === 'SELECT' && el.multiple) {
        field.options = [...el.options].map((o) => o.label);
        field.value = [...el.selectedOptions].map((o) => o.label).join(', ');
      } else if (el.tagName === 'SELECT') {
        Object.assign(field, {
          options: [...el.options].filter((o) => o.value !== '').map((o) => o.label),
          value: el.value === '' ? '' : el.selectedOptions[0]?.label ?? '',
          canClear: [...el.options].some((o) => o.value === ''),
        });
      } else {
        field.value = el.value;
        if (el.maxLength > 0) field.maxLength = el.maxLength;
      }
      fields.push(field);
    }
    const captcha = [...document.querySelectorAll(CAPTCHA)].some((el) => !unattended(el));
    return { url: location.href, fields, captcha, guardTripped: tripped };
  };

  // The page may already use the name; it must not stand in for this script,
  // and cannot replace it afterwards.
  const api = Object.freeze({ guard, inspect, release: () => restore?.() });
  try {
    Object.defineProperty(window, 'tapjobForm', { value: api, writable: false, configurable: false });
  } catch {
    throw new Error('tapjobForm is already taken on this page. Reload it, or treat the form as unchecked.');
  }
})();
