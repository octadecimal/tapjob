// Run in the application page to read its form. It never clicks, submits or
// returns what a password or other secret field holds. Evaluate this file once
// per page load (it throws if it cannot be installed), then:
//   tapjobForm.guard()               before the first change
//   await tapjobForm.inspect()       after every round of changes and uploads
//   tapjobForm.element(key, option)  the control behind a field of that reading,
//                                    wherever it is; `option` picks a radio button
//   tapjobForm.release()             when preparation is over, before handing on
// It reads open shadow roots and frames of the same origin too, and lists in
// `unreadable` what it could not look into. The guard stops the form submission
// of all of those. It cannot stop a script that sends data by other means.
(() => {
  let tripped = 0;
  let guarding = false;
  // What the guard changed: listeners by target, originals by form prototype.
  const targets = new Set();
  const originals = new Map();
  // The controls behind the last reading, by key.
  let found = new Map();

  const block = () => { tripped += 1; };
  const stop = (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    tripped += 1;
  };
  const enter = (event) => {
    if (event.key === 'Enter' && event.composedPath()[0]?.tagName !== 'TEXTAREA') event.preventDefault();
  };
  // A submit event never leaves its shadow root, and a frame has a window of
  // its own. Covering one twice changes nothing.
  const cover = (scope) => {
    const target = scope.defaultView ?? scope;
    target.addEventListener('submit', stop, true);
    target.addEventListener('keydown', enter, true);
    targets.add(target);
    const proto = scope.defaultView?.HTMLFormElement.prototype;
    if (!proto || originals.has(proto)) return;
    originals.set(proto, { submit: proto.submit, requestSubmit: proto.requestSubmit });
    proto.submit = block;
    proto.requestSubmit = block;
  };
  const guard = () => {
    guarding = true;
    look().scopes.forEach(cover);
  };
  const release = () => {
    guarding = false;
    for (const target of targets) {
      target.removeEventListener('submit', stop, true);
      target.removeEventListener('keydown', enter, true);
    }
    for (const [proto, before] of originals) Object.assign(proto, before);
    targets.clear();
    originals.clear();
  };

  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  // No room for a form: the size of a tag or tracking frame, both ways. A form
  // frame may start without a height, but not without a width.
  const speck = (el) => {
    const { width, height } = getComputedStyle(el);
    return [width, height].every((size) => size.endsWith('px') && parseFloat(size) <= 1);
  };
  // Frames that hold no application form: challenges, which `captcha` reports,
  // video, maps, tags and the button to sign in with Google.
  const NO_FORM = new RegExp(`^(${[
    'www\\.google\\.com/(recaptcha|maps)', 'www\\.recaptcha\\.net/recaptcha', '([\\w-]+\\.)*hcaptcha\\.com', 'challenges\\.cloudflare\\.com',
    '(www\\.)?youtube(-nocookie)?\\.com/embed', 'player\\.vimeo\\.com', 'fast\\.wistia\\.(com|net)',
    'www\\.googletagmanager\\.com', '([\\w-]+\\.)*doubleclick\\.net', 'accounts\\.google\\.com/gsi',
  ].join('|')})/`);

  // A frame: the document in it, or what to say when that cannot be read.
  const frameOf = (el) => {
    const address = el.localName === 'object' ? el.data : el.src;
    let url = null;
    try { url = new URL(address, el.baseURI); } catch { /* no address */ }
    const name = `a frame${/^https?:$/.test(url?.protocol) ? ` from ${url.host}` : ''}`;
    let doc = null;
    try { doc = el.contentDocument; } catch { /* not ours to read */ }
    if (doc) {
      const wanted = el.hasAttribute('srcdoc') || (address && !/^(about:blank|javascript:)/i.test(address));
      const loaded = doc.readyState === 'complete' && !(wanted && doc.URL === 'about:blank');
      return loaded ? { doc } : speck(el) ? {} : { unread: `${name} that is not loaded` };
    }
    const nothing = el.localName === 'object' || el.localName === 'embed' ? !address || /^(image|video|audio)\/|pdf/i.test(el.type) : false;
    const harmless = nothing || speck(el) || (/^https?:$/.test(url?.protocol) && NO_FORM.test(`${url.hostname}${url.pathname}`));
    return harmless ? {} : { unread: name };
  };

  // A component that keeps its inside closed: a form control without anything
  // to read in it, or one that shows something while nothing in it is shown.
  const closed = (el) => {
    const definition = el.localName.includes('-') && el.ownerDocument.defaultView?.customElements.get(el.localName);
    if (!definition || el.shadowRoot) return false;
    if (definition.formAssociated === true) return !el.querySelector('input, select, textarea');
    const box = el.getBoundingClientRect();
    if (!visible(el) || box.width <= 1 || box.height <= 1) return false;
    return ![...el.childNodes].some((node) => {
      if (node.nodeType === Node.ELEMENT_NODE) return node.getClientRects().length > 0;
      if (node.nodeType !== Node.TEXT_NODE || !node.data.trim()) return false;
      const range = node.ownerDocument.createRange();
      range.selectNodeContents(node);
      return range.getClientRects().length > 0;
    });
  };

  // Everything this script can read, in the order of the page.
  const look = () => {
    const seen = { scopes: [], controls: [], unreadable: new Set() };
    const walk = (scope, shown) => {
      seen.scopes.push(scope);
      for (const el of scope.querySelectorAll('*')) {
        if (el.matches('input, select, textarea')) seen.controls.push({ el, scope, shown });
        if (el.shadowRoot) walk(el.shadowRoot, shown);
        else if (closed(el)) seen.unreadable.add(`the component <${el.localName}>`);
        if (el.matches('iframe, frame, object, embed')) {
          const { doc, unread } = frameOf(el);
          if (doc) walk(doc, shown && visible(el) && !speck(el));
          else if (unread) seen.unreadable.add(unread);
        }
      }
    };
    walk(document, true);
    return seen;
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
  const given = (el) => el.getAttribute('aria-label')
    || (el.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => text(el.getRootNode().getElementById?.(id))).join(' ').trim();
  // A component may carry the label for the control inside it.
  const hostLabel = (host) => {
    if (!host) return '';
    const outside = host.getRootNode();
    const named = host.id && [...outside.querySelectorAll('label[for]')].find((label) => label.htmlFor === host.id);
    return ownText(named || host.closest('label')) || given(host) || host.getAttribute('label') || hostLabel(outside.host);
  };
  const labelOf = (el) => ownText(el.labels?.[0]) || given(el) || hostLabel(el.getRootNode().host)
    || el.getAttribute('placeholder') || el.name || '';
  const SECRET = /pass(word|code|phrase|port)|verification|one.?time|\botp\b|\bpin\b|\bssn\b|social.?(security|insurance)|national.?(id|insurance)|tax.?(payer)?.?(id|number)|government|driver.?s?.?licen[cs]e|date.?of.?birth|birth.?date|\bbank|\biban\b|routing.?number|(credit|debit).?card|card.?number|\bcvv\b|security.?(code|question|answer)|(sign|log).?in.?(link|code)|magic.?link|(recovery|backup|access|auth\w*) code|cookie|session|token|secret/i;
  const PRIVATE_AUTOCOMPLETE = /password|one-time-code|\bcc-|\bbday/i;
  // A value that is itself a secret, whatever the field is called.
  const SECRET_VALUE = /^\s*\d{3}-\d{2}-\d{4}\s*$|[?&#](token|code|key|auth|otp|sig)=/i;
  const secretField = (el, label) => el.type === 'password' || PRIVATE_AUTOCOMPLETE.test(el.getAttribute('autocomplete') ?? '')
    || SECRET.test(`${label} ${el.name} ${el.id} ${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('placeholder') ?? ''}`.replace(/[_-]+/g, ' '))
    || (el.type !== 'checkbox' && el.type !== 'radio' && SECRET_VALUE.test(el.value));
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
    const { scopes, controls, unreadable } = look();
    if (guarding) scopes.forEach(cover);
    const reading = new Map();
    const fields = [];
    // Radio buttons belong together within one document or shadow root.
    const groups = new Map(scopes.map((scope) => [scope, new Set()]));
    const skip = ['hidden', 'submit', 'button', 'reset', 'image'];
    const keys = new Set();
    const unique = (name, index) => {
      const key = name && !keys.has(name) ? name : `${name || 'field'}#${index}`;
      keys.add(key);
      return key;
    };
    let index = 0;
    for (const { el, scope, shown } of controls) {
      const known = groups.get(scope);
      index += 1;
      // An upload that is switched off is still there: report it as out of reach.
      const off = el.disabled;
      if (skip.includes(el.type) || (off && el.type !== 'file')) continue;
      const field = {
        key: el.type === 'radio' && known.has(el.name) ? '' : unique(el.type === 'radio' ? el.name : el.id || el.name, index), label: labelOf(el), type: el.tagName === 'SELECT' ? 'select' : el.type,
        required: required(el) && !off, visible: shown && visible(el) && !off, submitsForm: submits(el),
      };
      if (el.type === 'radio') {
        const name = el.name || field.key;
        if (known.has(name)) continue;
        known.add(name);
        const all = el.name ? controls.filter((c) => c.scope === scope && c.el.type === 'radio' && c.el.name === el.name).map((c) => c.el) : [el];
        reading.set(field.key, all);
        Object.assign(field, {
          key: field.key, label: text(el.closest('fieldset')?.querySelector('legend')) || name, options: all.map(labelOf),
          required: all.some(required), visible: shown && all.some(visible), submitsForm: all.some(submits),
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
      if (!reading.has(field.key)) reading.set(field.key, [el]);
      fields.push(field);
    }
    const captcha = scopes.some((scope) => [...scope.querySelectorAll(CAPTCHA)].some((el) => !unattended(el)));
    found = reading;
    return { url: location.href, fields, captcha, guardTripped: tripped, unreadable: [...unreadable] };
  };

  // Null when the control has gone since that reading: read the form again.
  const element = (key, option) => {
    if (guarding) look().scopes.forEach(cover);
    const all = found.get(key) ?? [];
    const el = option === undefined ? all[0] : all.find((one) => labelOf(one) === option);
    return el?.isConnected && el.ownerDocument.defaultView ? el : null;
  };

  // The page may already use the name; it must not stand in for this script,
  // and cannot replace it afterwards.
  const api = Object.freeze({ guard, inspect, element, release });
  try {
    Object.defineProperty(window, 'tapjobForm', { value: api, writable: false, configurable: false });
  } catch {
    throw new Error('tapjobForm is already taken on this page. Reload it, or treat the form as unchecked.');
  }
})();
