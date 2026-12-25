// Run in the application page to read its form. It never clicks, submits or
// returns what a password or other secret field holds. Evaluate this file once
// per page load (it throws if it cannot be installed), then:
//   tapjobForm.guard()               before the first change
//   await tapjobForm.inspect()       after every round of changes and uploads
//   tapjobForm.element(key, option)  the control behind a field of that reading,
//                                    wherever it is; `option` picks a radio button
//   tapjobForm.release()             when preparation is over, before handing on
// It reads open shadow roots and frames of the same origin too. The guard stops
// the form submission of all of those. It cannot stop a script that sends data
// by other means. A reading also says:
//   unreadable      parts it could not look into that show a sign of belonging to
//                   the application: such a form is for the person
//   unreadNotes     the other parts it could not look into, to compare with the page
//   completeForm    one form, not plainly for something else, was read with
//                   contact fields and its button to send them
//   mentionsResume  text on the page mentions a résumé or CV
// A tick box or radio button has the `question` it stands under, and any field
// the `section` around it: headings, bold text that stands as one, and the names of
// groups and of table rows. A field without a label gets the headers of its table
// cell or the text right before it. `unlabelled` says that the label is only a name
// in the page's code. `before` is the text between the control before and this one.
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
  // A control may have several labels, of which one may name another person. What is
  // said of a wrong value is none.
  const labelsOf = (el) => (/^(checkbox|radio|file)$/.test(el.type) ? [...el.labels ?? []].slice(0, 1) : [...el.labels ?? []].filter((one, i) => i === 0 || (visible(one) && !one.matches('[class*="error" i], [class*="invalid" i], [role="alert"]'))))
    .map(ownText).filter((said, i, all) => said && all.indexOf(said) === i).join(' ');
  const labelOf = (el) => labelsOf(el) || given(el) || hostLabel(el.getRootNode().host)
    || el.getAttribute('placeholder') || el.name || '';
  // Words for comparing: no accents, case, punctuation or joined-up names.
  const plain = (...said) => said.join(' ').normalize('NFKD').replace(/\p{M}/gu, '').replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const RESUME = /resume|curriculum|vitae|lebenslauf|\bcvs?\b/;
  const FILES = /upload|attach|dropzone|\bfiles?\b|\bfile ?(drop|input|pick|select|field)/;
  const APPLICATION = /application|applicant|\bapply|apply\b|\bjob ?app|\bcandidates?\b/;
  const telling = (words) => [RESUME, FILES, APPLICATION].some((sign) => sign.test(words));
  // Hosts that serve application forms, by name or by what they call themselves.
  const APPLICANT_HOST = new RegExp(`(^|\\.)(${[
    'greenhouse\\.io', 'lever\\.co', 'ashbyhq\\.com', 'workable\\.com', 'smartrecruiters\\.com', 'myworkday(jobs|site)?\\.com', 'icims\\.com',
    'jobvite\\.com', 'taleo\\.net', 'bamboohr\\.com', 'breezy\\.hr', 'recruitee\\.com', 'teamtailor\\.com', 'applytojob\\.com', 'personio\\.(com|de)',
    'successfactors\\.(com|eu)', 'oraclecloud\\.com', 'ultipro\\.com', 'adp\\.com', 'paylocity\\.com', 'rippling\\.com', 'jazz\\.co', 'pinpointhq\\.com',
  ].join('|')})$|(^|[.-])(careers?|jobs?|recruit\w*|hiring|talent|apply)([.-]|$)`, 'i');

  // Who else offers to sign in or to fill a form. The host alone decides, and
  // only for a frame no larger than their buttons.
  const PROVIDER = /(^|\.)(linkedin\.com|indeed\.com|facebook\.com|xing\.com|seek\.(com|com\.au|co\.nz))$|^(accounts\.google\.com|appleid\.apple\.com)$/;
  // Both the size on the page and the one before any scaling.
  const sizesOf = (el) => { const { width, height } = el.getBoundingClientRect(); return { across: [width, el.offsetWidth], down: [height, el.offsetHeight] }; };
  const buttonSized = (el) => { const { across, down } = sizesOf(el); return Math.max(...across) <= 420 && Math.max(...down) <= 64; };
  // Whether a frame has its size and can be seen. Until then nobody knows what it
  // will be.
  const drawn = (el) => {
    const { across, down } = sizesOf(el);
    return Math.min(...across) >= 20 && Math.min(...down) >= 16 && pathOf(el).every((one) => (one === el || one.matches(isFrame)
      ? one.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      : getComputedStyle(one).overflow === 'visible' || (one.clientWidth >= 20 && one.clientHeight >= 16)));
  };

  const up = (el) => {
    const root = el.getRootNode();
    return root === document ? null : root.host ?? root.defaultView?.frameElement ?? null;
  };
  // The form around an element, also from inside a component or frame.
  const formAround = (el) => {
    for (let at = el; at; at = up(at)) if (at.closest('form')) return at.closest('form');
    return null;
  };
  // Some sites put the whole page in one form, menu and footer included.
  const wholePage = (form) => ['nav, [role="navigation"]', 'footer, [role="contentinfo"]'].every((part) => form.querySelector(part));
  const isFrame = 'iframe, frame, object, embed';
  const CONTROLS = 'input, select, textarea';

  // A frame: the document in it, or `part`, what is known of one that cannot be
  // read. A challenge is reported as `captcha` instead.
  const frameOf = (el) => {
    const embedded = el.localName === 'object' || el.localName === 'embed';
    const address = el.localName === 'object' ? el.data : el.src;
    let url = null;
    try { url = new URL(address, el.baseURI); } catch { /* no address */ }
    if (!/^https?:$/.test(url?.protocol)) url = null;
    let doc = null;
    try { doc = el.contentDocument; } catch { /* not ours to read */ }
    const wanted = el.hasAttribute('srcdoc') || (address && !/^(about:blank|javascript:)/i.test(address));
    if (doc && doc.readyState === 'complete' && !(wanted && doc.URL === 'about:blank')) return { doc };
    if (!doc && embedded && (!address || /^(image|video|audio)\/|pdf/i.test(el.type))) return {};
    // Only the site and path: trackers carry the address of this page in the rest.
    const from = url ? `${url.hostname} ${url.pathname}` : '';
    const signs = telling(plain(from, el.getAttribute('name') ?? '', el.id, el.title, given(el)))
      || (url !== null && url.host !== location.host && APPLICANT_HOST.test(url.hostname));
    if (!signs && /captcha|challenge|turnstile/i.test(from)) return {};
    const provider = url !== null && PROVIDER.test(url.hostname);
    if (provider && doc === null && drawn(el) && buttonSized(el)) {
      return { part: { el, button: true, name: `a sign-in or autofill button from ${url.host}: never press it` } };
    }
    return { part: { el, signs, pending: doc !== null || (provider && !drawn(el)), frame: true, name: `a frame${url ? ` from ${url.host}` : ''}` } };
  };

  // Whether a component without an open shadow root keeps a closed one. The
  // browser tells once per element, and not when the component asked first. A
  // component that asks later is given the same answer, so nothing breaks.
  const internals = new WeakMap();
  const keepsClosed = (el, definition) => {
    if (definition.formAssociated === true) return true;
    if (!internals.has(el)) {
      let own = null;
      try {
        own = HTMLElement.prototype.attachInternals.call(el);
        Object.defineProperty(el, 'attachInternals', { configurable: true, value: () => { delete el.attachInternals; return own; } });
      } catch { /* not told */ }
      internals.set(el, own);
    }
    return internals.get(el)?.shadowRoot !== null;
  };
  // A component whose inside cannot be read, or is not there yet.
  const componentOf = (el) => {
    if (!el.localName.includes('-') || el.shadowRoot || !(el instanceof el.ownerDocument.defaultView.HTMLElement)) return null;
    const definition = el.ownerDocument.defaultView.customElements.get(el.localName);
    if (definition && !keepsClosed(el, definition)) return null;
    // Its own names, and its label when it holds no more than that.
    const named = plain(el.localName, el.getAttribute('name') ?? '', el.id, el.title, given(el), el.getAttribute('label') ?? '');
    const inside = el.textContent.trim();
    const said = inside.length <= 200 ? plain(inside) : '';
    const holdsControls = [...el.querySelectorAll(CONTROLS)].some((control) => control.type !== 'hidden');
    const name = `the component <${el.localName}>`;
    if (definition) {
      if (holdsControls && definition.formAssociated === true) return null;
      return { el, name, signs: !holdsControls && (telling(named) || telling(said)), beside: holdsControls };
    }
    // Some frameworks leave their own tags undefined for good. Another counts
    // when it is empty, or shows nothing but a label, and names what it is for.
    if (holdsControls || el.querySelector('button, a, [role="button"]') || el.closest('[ng-version], [ng-app], .ng-scope')) return null;
    const signs = inside ? [RESUME, FILES].some((sign) => sign.test(`${named} ${said}`)) : telling(named);
    return signs ? { el, name, signs, pending: true } : null;
  };

  // Everything this script can read, in the order of the page, and the parts it
  // cannot.
  const look = () => {
    const seen = { scopes: [], controls: [], buttons: [], parts: [], shown: new Set() };
    let at = 0;
    const walk = (scope, shown) => {
      seen.scopes.push(scope);
      if (shown) seen.shown.add(scope);
      for (const el of scope.querySelectorAll('*')) {
        at += 1;
        if (el.matches('button, input[type="submit"], input[type="image"], input[type="button"], [role="button"]')) seen.buttons.push({ el, shown, at });
        else if (el.matches(CONTROLS)) seen.controls.push({ el, scope, shown, at });
        const { doc, part = componentOf(el) } = el.matches(isFrame) ? frameOf(el) : {};
        if (part) seen.parts.push({ ...part, at, shown });
        if (el.shadowRoot) walk(el.shadowRoot, shown);
        else if (doc) walk(doc, shown && visible(el) && el.clientWidth > 1 && el.clientHeight > 1);
      }
    };
    walk(document, true);
    return seen;
  };

  // What a button does, by its words: send this form, serve another purpose or
  // neither.
  const OTHER = /\b(subscribe|unsubscribe|sign ?(up|in)|log ?(in|on)|search|newsletter|alerts?|notify|refer|accept\w*|cookies?|talent (community|network|pool)|contact us|get in touch|demo)\b|\bapply (filters?|coupon|code)\b/;
  const purpose = (el) => {
    let words = plain(text(el) || el.value || given(el));
    for (let host = up(el); !words && host && !host.matches(isFrame); host = up(host)) words = plain(text(host) || hostLabel(host));
    if (OTHER.test(words) && !(APPLICATION.test(words) && !/\bapply (filters?|coupon|code)\b/.test(words))) return { words, other: true };
    const named = /\b(submit|send|apply|next|continue|finish|complete|review|proceed)\b|application/.test(words);
    const typed = /^(submit|image)$/.test(el.type) && (el.form ?? formAround(el)) && !FILES.test(words) && !/\b(add|remove|delete|cancel|close|back|previous|choose|browse)\b/.test(words);
    return { words, send: named || Boolean(typed) };
  };
  const contact = ({ el, shown }) => {
    if (!shown || !visible(el)) return null;
    const words = plain(labelOf(el), el.name, el.id, el.getAttribute('autocomplete') ?? '', el.getAttribute('placeholder') ?? '');
    if (el.type === 'file') return RESUME.test(words) ? 'resume' : null;
    if (el.type === 'email' || /\be ?mail\b|courriel/.test(words)) return 'email';
    if (el.type === 'tel' || /\b(phone|mobile|telephone)\b/.test(words)) return 'phone';
    return /name\b|\bnom\b|prenom|nombre/.test(words) && !/\b(user|company|employer|school|business|file|organi[sz]ation) ?name/.test(words) ? 'name' : null;
  };
  const holds = (fields, kinds = new Set(fields.map((f) => f.contact))) => [['name', 'email'], ['name', 'phone'], ['resume', 'email'], ['resume', 'phone'], ['resume', 'name']]
    .some((pair) => pair.every((kind) => kinds.has(kind)));
  // An element and everything around it, also outside its component or frame.
  const pathOf = (el) => {
    const path = [];
    for (let at = el; at; at = at.parentElement ?? up(at)) path.push(at);
    return path;
  };
  const REGION = 'dialog, [role="dialog"], aside, footer, nav, [role="contentinfo"], [role="navigation"]';
  const MARGIN = 'footer, nav, [role="contentinfo"], [role="navigation"]';
  const regionOf = (el, kind = REGION) => pathOf(el).find((one) => one.matches(kind)) ?? null;

  // Forms for something else say so in their heading or their text.
  const NEWS = /\b(newsletters?|subscrib\w*|job alerts?|alerts|talent (community|network|pool)|refer a friend|wait ?list|mailing list|stay in touch|(request|book|get|see|schedule) (a |your )?demo)\b/;
  const KIND = new RegExp(`${NEWS.source}|\\b(contact us|get in touch|demo|sign ?in|log ?in|search|refer)\\b`);
  const OWN = /application|\bapply|applicant|candidate|linked ?in|git ?hub|portfolio|cover letter|salary|compensation|sponsor|authori[sz]ed to work|work authori|notice period|start date|hiring|recruit/;
  const ticks = (el) => /^(checkbox|radio)$/.test(el.type);
  const ownWords = (fields, buttons) => fields.some((f) => f.contact === 'resume')
    || OWN.test(plain(...fields.filter((f) => !ticks(f.el)).map((f) => labelOf(f.el)), ...buttons.map((b) => b.words)));
  // Whether some controls and buttons are plainly for something else than an
  // application. `parts` are the elements with their text. Labels and the text
  // beside a tick box are left out: an application may offer a newsletter.
  const elsewhere = ({ fields, buttons, parts, about = '', before = null }) => {
    const first = fields[0]?.el ?? null;
    const margins = fields.filter((f) => f.contact).map((f) => regionOf(f.el, MARGIN));
    const inMargin = margins.length > 0 && margins.every(Boolean);
    const earlier = (node) => !first || first.getRootNode() !== node.getRootNode() || Boolean(node.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING);
    const headings = [];
    const lead = [];
    const rest = [];
    for (const part of parts) {
      const walk = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const node = walk.currentNode;
        const parent = node.parentElement;
        if (!node.data.trim() || parent.getClientRects().length === 0 || parent.closest('label, button, script, style, option, textarea, [role="button"]')) continue;
        const beside = parent !== part && [parent, parent.parentElement].some((one) => one !== part && one.querySelectorAll(CONTROLS).length === 1 && ticks(one.querySelector(CONTROLS)));
        // A menu or footer inside the form speaks for itself, not for the form.
        if (beside || (!inMargin && parent.closest(MARGIN) && part.contains(parent.closest(MARGIN)))) continue;
        if (!earlier(node)) rest.push(node.data);
        else if (parent.closest('h1, h2, h3, h4, h5, h6, legend, [role="heading"]')) headings.push(node.data);
        else lead.push(node.data);
      }
    }
    if (before?.matches('h2, h3, h4, h5, h6, [role="heading"]')) headings.unshift(text(before));
    else if (before?.matches('p, div') && !before.querySelector(`${CONTROLS}, h1`)) lead.unshift(text(before));
    const title = plain(...headings);
    const own = ownWords(fields, buttons) || OWN.test(title);
    if (buttons.some((b) => b.other) && !buttons.some((b) => b.send)) return true;
    if (NEWS.test(title) && !APPLICATION.test(title)) return true;
    if (own) return false;
    const letter = fields.some((f) => f.el.localName === 'textarea' && /^(your )?(message|enquiry|inquiry)\b|how can we help/.test(plain(labelOf(f.el))));
    return inMargin || letter || KIND.test(title) || KIND.test(plain(...lead)) || NEWS.test(plain(...rest)) || OTHER.test(about);
  };

  // Controls and buttons by the form they are in. Without one they belong
  // together within a side part of the page, or else within its document.
  // `application` is false for a form that is plainly for something else, and
  // `complete` says that this one form asks who someone is and has the button to
  // send it.
  const formsOf = ({ controls, buttons }) => {
    const forms = new Map();
    const group = (key) => forms.get(key) ?? forms.set(key, { key, fields: [], buttons: [] }).get(key);
    const keyOf = (el) => el.form ?? formAround(el) ?? regionOf(el) ?? el.ownerDocument;
    for (const c of controls) if (c.el.type !== 'hidden') group(keyOf(c.el)).fields.push({ ...c, contact: contact(c) });
    for (const b of buttons) if (b.shown && visible(b.el)) group(keyOf(b.el)).buttons.push({ ...b, ...purpose(b.el) });
    const previous = (el) => el.previousElementSibling ?? (el.parentElement?.matches('body') ? null : el.parentElement?.previousElementSibling) ?? null;
    for (const one of forms.values()) {
      one.isForm = one.key.localName === 'form';
      if (one.isForm) {
        const about = plain(...['id', 'name', 'class', 'role', 'aria-label'].map((name) => one.key.getAttribute(name) ?? ''));
        one.application = !elsewhere({ ...one, parts: [one.key], about, before: previous(one.key) });
        one.complete = one.application && holds(one.fields) && one.buttons.some((b) => b.send);
        continue;
      }
      // The closest container of a button that also holds the contact fields,
      // from a little before the first of them up to the button.
      const sets = one.buttons.filter((b) => b.send).flatMap((b) => {
        for (const container of pathOf(b.el)) {
          const fields = one.fields.filter((f) => f.at < b.at && pathOf(f.el).includes(container));
          if (!holds(fields)) continue;
          // Spread over the page itself, they may have nothing to do with each
          // other, unless the button or a label speaks of an application.
          if (container.matches('body, html') && !ownWords(fields, [b])) return [];
          const parts = [...container.children];
          const place = (el) => parts.findIndex((part) => pathOf(el).includes(part));
          const from = Math.max(0, Math.min(...fields.filter((f) => f.contact).map((f) => place(f.el))) - 3);
          return [{ fields, buttons: [b], parts: parts.slice(from, place(b.el) + 1) }];
        }
        return [];
      });
      one.complete = sets.some((set) => !elsewhere(set));
      one.application = one.complete || !sets.length;
    }
    return forms;
  };

  // Which parts that were not read belong to the application, or may: those in
  // its form or between its fields and its button, those that point to one, and,
  // while no complete form was read, any with room for one.
  const judge = (seen) => {
    const forms = formsOf(seen);
    const ours = [...forms.values()].filter((one) => one.application);
    const sends = ours.flatMap((one) => one.buttons.filter((b) => b.send));
    const complete = ours.some((one) => one.complete);
    const spans = ours.flatMap((one) => {
      const isForm = one.isForm && !wholePage(one.key);
      const fields = isForm ? one.fields : one.fields.filter((f) => f.contact || f.el.type === 'file' || required(f.el));
      if (!fields.length) return [];
      const [first, last] = [fields[0], fields.at(-1)];
      const own = one.buttons.filter((b) => b.send && b.at > first.at).at(-1);
      const end = own ?? sends.find((b) => b.at > last.at);
      return end ? [[first.at, end.at]] : [];
    });
    const roomy = (el) => {
      const { width, height } = el.getBoundingClientRect();
      // A frame may have its width before it knows its height.
      return visible(el) && width >= 200 && (height >= 100 || (el.clientHeight <= 1 && el.matches(isFrame)));
    };
    const blocks = ({ el, at, signs, beside, button, shown }) => {
      if (beside || button) return false;
      const form = formAround(el);
      return signs || (form && !wholePage(form) && (forms.get(form)?.application ?? true)) || spans.some(([start, end]) => start < at && at < end) || (!complete && shown && roomy(el));
    };
    const unreadable = new Set();
    const unreadNotes = new Set();
    for (const part of seen.parts) {
      const yet = part.pending ? ` that is not ${part.frame ? 'loaded' : 'ready'} yet` : '';
      if (blocks(part)) unreadable.add(`${part.name}${yet}${yet && ': scroll to it and read again'}`);
      else unreadNotes.add(`${part.name}${yet}`);
    }
    return { unreadable: [...unreadable], unreadNotes: [...unreadNotes], completeForm: complete };
  };

  // Whether anything the person can see mentions a résumé. "Resume later" and
  // "resume your application" do not.
  const mentions = ({ scopes, shown, buttons, controls }) => {
    const parts = scopes.filter((scope) => shown.has(scope)).flatMap((scope) => (scope.body ? [scope.body] : [...scope.children]).filter(visible).map((el) => el.innerText));
    const labels = [...buttons, ...controls].filter((c) => c.shown && visible(c.el)).map(({ el }) => `${labelOf(el)} ${given(el)}`);
    return [...parts, ...labels].some((said) => /\bresumes?\b|curriculum vitae|\bcvs?\b|lebenslauf/.test(plain(String(said)
      .replace(/\b(save|pause|stop) (and|&) resume\b|\bresume (later|your|my|this|the|an|applying|editing|where)\b/gi, ' '))));
  };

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

  // What stands around a field, in the words of the page. `parts` are the texts
  // and controls of one document or shadow root in order, without the labels.
  const GROUP = 'fieldset, [role="group"], [role="radiogroup"]';
  const partsOf = (scope) => {
    const parts = [];
    const walk = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const node = walk.currentNode;
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.matches(`${CONTROLS}, button`) && node.type !== 'hidden') parts.push({ node, control: true });
      } else if (node.data.trim() && node.parentElement && !node.parentElement.closest('script, style, noscript, select, textarea, button') && visible(node.parentElement)) {
        const label = node.parentElement.closest('label');
        if (!label?.control && !label?.querySelector(CONTROLS)) parts.push({ node, said: node.data.replace(/\s+/g, ' ').trim() });
      }
    }
    return parts;
  };
  const short = (said) => said.slice(-2000);
  const nameOf = (group) => text(group.querySelector(':scope > legend, :scope > summary, :scope > caption')) || given(group);
  const groupsOf = (el) => pathOf(el).filter((one) => one !== el && one.matches(GROUP));
  // The text right before a run of boxes or radio buttons, and the names of the
  // groups around them.
  const questionOf = (el, parts) => {
    const groups = groupsOf(el);
    const area = groups[0] ?? el.form ?? el.getRootNode();
    const same = ({ node }) => node.type === el.type && (el.type === 'checkbox' || node.name === el.name);
    let at = parts.findIndex(({ node }) => node === el);
    while (at > 0 && parts[at - 1].control && same(parts[at - 1]) && area.contains(parts[at - 1].node)) at -= 1;
    const first = parts[at]?.node;
    const said = [];
    while (at > 0 && !parts[at - 1].control && area.contains(parts[at - 1].node)) said.unshift(parts[at -= 1].said);
    const before = said.join(' ');
    return { first, question: short([...groups.map(nameOf).filter((name) => name && !before.includes(name)).reverse(), before].join(' ').trim()) };
  };
  // What is worked out once for each reading.
  let once = new Map();
  const remember = (what, node, make) => {
    if (!once.has(what)) once.set(what, new Map());
    const all = once.get(what);
    if (!all.has(node)) all.set(node, make());
    return all.get(node);
  };
  const controlsIn = (one) => [...one.querySelectorAll(CONTROLS)].filter((el) => el.type !== 'hidden');
  const holdsControl = (one) => remember('holds', one, () => controlsIn(one).length > 0
    || [...one.querySelectorAll('*')].some((el) => (el.shadowRoot && holdsControl(el.shadowRoot)) || (el.matches('iframe, frame') && visible(el))));
  // Where the form is: its element, or else the smallest part around all controls
  // and what stands beside that.
  const areaOf = (el) => {
    const form = el.form ?? el.closest('form');
    if (form && !wholePage(form)) return form;
    const scope = form ?? el.getRootNode();
    return remember('area', scope, () => {
      const all = controlsIn(scope).filter((one) => visible(one) && !regionOf(one));
      let at = all[0]?.parentElement ?? null;
      while (at && !all.every((one) => at.contains(one))) at = at.parentElement;
      const around = at?.parentElement;
      return !at ? scope : around && !around.matches('body, html') ? around : at;
    });
  };

  // A title that is only bold: a short text alone on its line, which is no label
  // and no question of the control after it.
  const isTick = (el) => el?.type === 'checkbox' || el?.type === 'radio';
  const ownLabel = (el) => { const said = labelOf(el); return said === el.name ? '' : said; };
  const NO_TITLE = 'label, legend, summary, caption, th, a, h1, h2, h3, h4, h5, h6, [role="heading"]';
  const linesOf = (scope) => {
    const lines = [];
    let line = null;
    const add = (item) => {
      if (!line) lines.push(line = []);
      line.push(item);
    };
    const visit = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.data.trim() && node.parentElement) add({ el: node.parentElement, said: node.data.replace(/\s+/g, ' ').trim() });
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || node.matches('script, style, noscript, template')) return;
      if (node.matches(`${CONTROLS}, button`)) {
        if (node.type !== 'hidden' && visible(node)) add({ el: node, control: true });
        return;
      }
      const { display, visibility } = getComputedStyle(node);
      if (display === 'none') return;
      const apart = node.localName === 'br' || !/^(inline|contents)/.test(display);
      if (apart) line = null;
      if (visibility !== 'hidden') node.childNodes.forEach(visit);
      if (apart) line = null;
    };
    (scope.body ?? scope).childNodes.forEach(visit);
    return lines;
  };
  const boldTitles = (scope) => remember('bold', scope, () => {
    const named = new Set([...scope.querySelectorAll('[aria-labelledby]')].filter((one) => one.matches(CONTROLS)).flatMap((one) => one.getAttribute('aria-labelledby').split(' ')));
    // A bold text on the line of a control without a label stands before it as well.
    const apart = (line) => {
      const at = line.findIndex((item) => item.control);
      return at > 0 && !isTick(line[at].el) && !line[at].el.matches('button') && !ownLabel(line[at].el) ? [line.slice(0, at), line.slice(at)] : [line];
    };
    const rows = linesOf(scope).flatMap(apart).map((line) => {
      const said = line.map((item) => item.said).join(' ');
      const [{ el }] = line;
      const strong = line.every((item) => !item.control && !item.el.closest(NO_TITLE)) && said.length <= 80 && /\p{L}/u.test(said) && !/\.$/.test(said)
        && Number(getComputedStyle(el).fontWeight) >= 600 && !pathOf(el).some((one) => named.has(one.id));
      return { line, title: strong && !FIELD.test(plain(said)) && !NOTICE.test(said), strong, el, said };
    });
    const items = rows.flatMap((row) => (row.strong ? [row] : row.line));
    // It is the label or question of the next control when that has none and the
    // fields after it cannot be under the same title.
    const labels = (at) => {
      const next = items[at + 1];
      if (!next?.control || (!isTick(next.el) && (ownLabel(next.el) || headsOf(next.el).length))) return false;
      // Before a control that takes text, more fields in the same block may be under it.
      if (!isTick(next.el)) {
        const block = pathOf(next.el).find((one) => one.contains(items[at].el));
        return !controlsIn(block).some((one) => next.el.compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING);
      }
      let last = at + 1;
      // All of one run, with the words beside the last of them.
      for (let i = last + 1; i < items.length && (!items[i].control || items[i].el.type === next.el.type); i += 1) if (items[i].control) last = i;
      if (items[last + 1] && !items[last + 1].control && !items[last + 1].strong) last += 1;
      const after = items[last + 1];
      return !after || (!after.control && !after.el.closest('label')) || after.el.matches('button');
    };
    // A question over tick boxes ends with the next bold text, whatever that is.
    return items.map((item, at) => (item.title && !labels(at) ? { ...item, until: isTick(items[at + 1]?.el) ? items.find((one, i) => i > at && one.strong)?.el : null } : null)).filter(Boolean);
  });

  // The cells of a table by row and column, also where one spans several.
  const gridOf = (table) => remember('grid', table, () => {
    const grid = [...table.rows].map(() => []);
    [...table.rows].forEach((row, y) => {
      let x = 0;
      for (const cell of row.cells) {
        while (grid[y][x]) x += 1;
        for (let down = 0; down < Math.max(cell.rowSpan, 1) && grid[y + down]; down += 1) for (let across = 0; across < Math.min(cell.colSpan, 100); across += 1) grid[y + down][x + across] = cell;
      }
    });
    return grid;
  });
  // Any short text in a table without header cells.
  const isHead = (cell) => Boolean(cell) && !holdsControl(cell) && text(cell) !== ''
    && (cell.localName === 'th' || (!cell.closest('table').querySelector('th') && text(cell).length <= 60 && !/\.$/.test(text(cell))));
  // The headers over and beside a control in a table: the nearest of its row and of
  // its column, and those right before them.
  const headsOf = (el) => {
    const cell = el.closest('td, th');
    const table = cell?.closest('table');
    if (!table || el.closest('table') !== table) return [];
    return remember('heads', cell, () => {
      const grid = gridOf(table);
      const y = grid.findIndex((row) => row.includes(cell));
      if (y < 0) return [];
      const x = grid[y].indexOf(cell);
      const heads = new Set();
      let at = x - 1;
      while (at >= 0 && !isHead(grid[y][at])) at -= 1;
      for (; at >= 0 && isHead(grid[y][at]); at -= 1) heads.add(grid[y][at]);
      const over = (row) => isHead(grid[row]?.[x]) && grid[row].every((one) => !one || !holdsControl(one));
      let up = y - 1;
      while (up >= 0 && !over(up)) up -= 1;
      for (; up >= 0 && over(up); up -= 1) heads.add(grid[up][x]);
      return [...heads].reverse();
    });
  };
  // The name of a field and no more. Any other header over several fields, or alone in
  // its row or block, says whose they are, in whatever words.
  const FIELD = /^(your |the )?(((full|first|middle|last|legal|full legal|preferred|given|family|company) )?name|e ?mail( address)?|((home|mobile|cell|work|primary|contact) )?(phone|mobile|telephone)( number)?|((current|home|street|mailing|postal) )?address|((start|end|today s) )?date|street|city|town|state|province|zip( code)?|post(al )?code|country|(current |present |most recent )?(company|employer)|(job |current )?title|position|relation(ship)?|gender|sex|race|ethnicity|(desired |expected )?salary|website|linkedin|years?|from|to|account|signed in as)$/;
  // A sentence that something is not asked is no title of what follows.
  const NOTICE = /\b(is|are|will) not (be )?(required|needed|necessary|requested|checked|contacted)\b/i;
  const over = (el) => headsOf(el).filter((head) => !FIELD.test(plain(text(head)))
    && (head.colSpan > 1 || head.rowSpan > 1 || gridOf(head.closest('table')).some((row) => row.includes(head) && row.every((one) => !one || one === head || !text(one) && !holdsControl(one)))
      || controlsIn(head.closest('table')).filter((one) => headsOf(one).includes(head)).length > 1));

  // The label of a control that has none: the headers of its cell, or the text
  // right before it, first within the parts that hold no other control.
  const foundLabel = (el, parts) => {
    const heads = headsOf(el);
    if (heads.length) {
      const apart = over(el);
      const own = heads.filter((head) => !apart.includes(head));
      if (own.length) return own.map(text).join(': ');
    }
    const at = parts.findIndex(({ node }) => node === el);
    const before = [];
    for (let i = at - 1; i >= 0 && !parts[i].control; i -= 1) before.unshift(parts[i]);
    const area = el.form ?? el.getRootNode();
    // What stands in a part around the control before is not about this one.
    let other = parts[at - 1 - before.length]?.node;
    while (other?.parentElement && !other.parentElement.contains(el)) other = other.parentElement;
    const near = before.filter(({ node }) => area.contains(node) && !other?.contains(node));
    const say = (all) => all.map(({ said }) => said).join(' ').slice(0, 300);
    for (let box = el.parentElement; box && box !== area && controlsIn(box).length === 1; box = box.parentElement) {
      const inside = near.filter(({ node }) => box.contains(node) && !node.parentElement.closest(HEADING));
      if (inside.length) return say(inside);
    }
    const last = near.at(-1);
    if (!last) return heads.map(text).join(': ');
    // From its bold label on, with a hint after that.
    const titles = boldTitles(el.getRootNode());
    const label = near.findLastIndex(({ node }) => Number(getComputedStyle(node.parentElement).fontWeight) >= 600 && !titles.some((one) => one.el.contains(node)) && !node.parentElement.closest(HEADING));
    if (label >= 0) return say(near.slice(label));
    let block = last.node.parentElement;
    while (block.parentElement && /^inline/.test(getComputedStyle(block).display)) block = block.parentElement;
    return say(block.contains(el) ? [last] : near.filter(({ node }) => block.contains(node)));
  };

  // The text between the control before and this one, for whoever judges the page.
  const textBefore = (el, parts) => {
    const said = [];
    for (let i = parts.findIndex(({ node }) => node === el) - 1; i >= 0 && !parts[i].control; i -= 1) said.unshift(parts[i].said);
    return said.join(' ').slice(-160);
  };

  // The part of the page a field is in: every heading it stands under, from the
  // widest to the nearest, then the names of the groups around it. A heading counts
  // inside its own box, and ends the ones before it of its own level or below,
  // except one of a box around its own. A shadow root or frame goes on where its
  // element stands. Bold titles are the lowest headings, by the size of their
  // letters, and so is the legend of a group without a field.
  const HEADING = 'h1, h2, h3, h4, h5, h6, [role="heading"]';
  const BOX = `${GROUP}, section, article, details, form, [role="region"], [role="tabpanel"]`;
  const levelOf = (one) => Number(one.getAttribute('aria-level')) || Number(/^H([1-6])$/.exec(one.tagName)?.[1]) || 2;
  // Only a box that holds a field ends with its heading: the fields of one without
  // may follow it. Not so away from the form, and where it shows a value, such as
  // "Email address" with the address of the account.
  const SHOWN = /^(your |the )?((full |first |last |legal |user )?name|e ?mail( address)?|(phone|mobile|telephone)( number)?|address|account|signed in as)$/;
  const boxOf = (heading, said, area) => pathOf(heading).slice(1).find((one) => one.matches(REGION)
    || (one.matches(BOX) && (holdsControl(one) || (text(one) !== said && (!area.contains(one) || SHOWN.test(plain(said))))))) ?? null;
  const shownHeadings = (scope) => [...scope.querySelectorAll(HEADING)].filter((one) => visible(one) && text(one));
  const headingsOf = (el) => {
    const outside = up(el);
    const area = areaOf(el);
    const scope = el.getRootNode();
    const all = remember('headings', scope, () => [
      ...shownHeadings(scope).map((one) => ({ one, said: text(one), level: levelOf(one) })),
      ...[...scope.querySelectorAll('fieldset > legend')].filter((one) => visible(one) && text(one) && !one.querySelector(HEADING) && !holdsControl(one.parentElement)).map((one) => ({ one, said: text(one), level: 6.5, near: true })),
      ...boldTitles(scope).map(({ el: one, said, until }) => ({ one, said, until, level: 7 + 1 / (1 + parseFloat(getComputedStyle(one).fontSize)), near: true })),
    ].sort((a, b) => (a.one.compareDocumentPosition(b.one) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)));
    return [...(outside ? headingsOf(outside) : []), ...all.filter(({ one, near, until }) => one.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING && (!near || area.contains(one))
      && !(until && until.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))
      .map((heading) => ({ ...heading, box: boxOf(heading.one, heading.said, area) }))];
  };
  // The title of the page: its first heading of level 1, unless fields of the form
  // stand before it. It names the page, not a part of the form, so it is given
  // apart, with the title of the document: an employer may be called "Partner".
  const titleOf = (el, headings) => {
    const doc = el.ownerDocument;
    const all = [...shownHeadings(doc), ...headings.filter(({ one, near }) => !near && one.ownerDocument === doc).map(({ one }) => one)];
    const title = all.find((one) => levelOf(one) === 1 && !regionOf(one));
    const first = [...el.form?.elements ?? []].find((one) => one.matches(CONTROLS) && one.type !== 'hidden' && visible(one));
    return title && first && first.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING ? null : title;
  };
  const NAMED = `${GROUP}, [role="region"], section, details, table, [aria-label], [aria-labelledby]`;
  const placeOf = (el) => {
    const path = pathOf(el);
    const headings = headingsOf(el);
    const pages = path.filter((one) => one === el || one.matches('iframe, frame'));
    const titles = new Set(pages.map((one) => titleOf(one, headings)));
    const pageTitle = pages.map((one) => one.ownerDocument.title);
    const open = [];
    for (const { one, box, said, level } of headings) {
      const closed = box && !path.includes(box);
      // A banner around the title does not close it. A part with fields does.
      if (titles.has(one) && !(closed && holdsControl(box))) pageTitle.unshift(said);
      if (closed) continue;
      const around = pathOf(one);
      const ended = (was) => was.level >= level && !(was.box && was.box !== box && !was.box.matches('form') && around.includes(was.box));
      open.splice(0, open.length, ...open.filter((was) => !ended(was)), ...(titles.has(one) ? [] : [{ one, box, said, level }]));
    }
    const names = [...path.filter((one) => one !== el && one.matches(NAMED)).map(nameOf).reverse(), ...over(el).map(text)];
    const list = (all) => [...new Set(all.map((said) => said.replace(/\s+/g, ' ').trim().slice(0, 1000)).filter(Boolean))];
    return { section: list([...open.map(({ said }) => said), ...names]).join(' · '), pageTitle: list(pageTitle) };
  };
  // Options with one name and different values behind it: `mixed` names them.
  const mixed = (field, options) => {
    const values = new Map();
    for (const [label, value] of options) values.set(label, (values.get(label) ?? new Set()).add(value));
    const names = [...values].filter(([, all]) => all.size > 1).map(([label]) => label);
    if (names.length) field.mixed = names;
  };
  // Whether a hidden control only waits: 'row' for one in the pattern for a new row,
  // beside its "Add" button or named as one, and 'answer' for one that follows a
  // choice and appears with it. A part that is reached by going on is neither.
  const PATTERN = /template|prototype|\bclone|__\w+__|\{\{|%index%|\$index/i;
  const STEP = /(^|[^a-z])(step|page|tab|panel|wizard|slide|screen)/i;
  const names = (one) => `${one.id} ${one.getAttribute('class') ?? ''} ${one.getAttribute('name') ?? ''}`;
  const waits = (el, seen) => {
    const area = areaOf(el);
    const path = pathOf(el).filter((one) => area.contains(one) && one !== area);
    const root = path.filter((one) => { const css = getComputedStyle(one); return css.display === 'none' || css.visibility === 'hidden'; }).at(-1);
    if (!root || seen.buttons.some((b) => root.contains(b.el) && purpose(b.el).send)) return '';
    if (path.some((one) => PATTERN.test(names(one)))) return 'row';
    const shown = remember('shown', el.getRootNode(), () => [...seen.controls.filter(({ el: one }) => one.type !== 'hidden'), ...seen.buttons]
      .filter(({ el: one, shown: open }) => open && visible(one)).sort((a, b) => a.at - b.at));
    const follows = (one) => Boolean(root.compareDocumentPosition(one) & Node.DOCUMENT_POSITION_FOLLOWING);
    const next = shown.find((one) => follows(one.el))?.el;
    const before = shown.filter((one) => !follows(one.el) && area.contains(one.el)).map((one) => one.el);
    const button = (one) => one?.matches('button, input[type="button"], [role="button"]');
    const adds = (one) => button(one) && /\b(add|another)\b/.test(plain(text(one) || one.value || given(one)));
    if (adds(next) || adds(before.at(-1))) return 'row';
    const said = /^if\b/.test(plain(labelOf(el)));
    const goesOn = shown.some((one) => button(one.el) && area.contains(one.el) && /^(next|continue|save and continue|next step|proceed)\b/.test(plain(text(one.el) || one.el.value || given(one.el))));
    if (root.matches('[role="tabpanel"]') || STEP.test(names(root)) || (goesOn && !said) || controlsIn(root).length > 6) return '';
    const choice = (one) => one?.localName === 'select' || isTick(one);
    return choice(before.filter((one) => !button(one)).at(-1)) || (said && before.some(choice)) ? 'answer' : '';
  };
  const untouched = (el) => (el.localName === 'select' ? [...el.options].every((o, i, all) => o.selected === (all.some((one) => one.defaultSelected) ? o.defaultSelected : i === 0))
    : isTick(el) ? el.checked === el.defaultChecked : el.value === el.defaultValue);
  // The pattern of a date that a text box shows inside.
  const DATES = /\b(mm|dd|yyyy)[/.\- ]+(mm|dd|yyyy)\b/i;
  const submits = (el) => ['onchange', 'oninput', 'onblur'].some((name) => /submit/i.test(el.getAttribute(name) ?? '')
    || /submit/i.test(el.form?.getAttribute(name) ?? ''));
  const digest = async (file) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');

  const inspect = async () => {
    const seen = look();
    const { scopes, controls } = seen;
    if (guarding) scopes.forEach(cover);
    const reading = new Map();
    const fields = [];
    once = new Map();
    // Radio buttons belong together within one document or shadow root.
    const groups = new Map(scopes.map((scope) => [scope, new Set()]));
    const skip = ['hidden', 'submit', 'button', 'reset', 'image'];
    const keys = new Set();
    const unique = (name, index) => {
      const key = name && !keys.has(name) ? name : `${name || 'field'}#${index}`;
      keys.add(key);
      return key;
    };
    // Boxes of one run have one `group`.
    const around = new Map(scopes.map((scope) => [scope, partsOf(scope)]));
    const runs = [];
    let index = 0;
    for (const { el, scope, shown } of controls) {
      const known = groups.get(scope);
      index += 1;
      // An upload that is switched off is still there: report it as out of reach.
      const off = el.disabled;
      if (skip.includes(el.type) || (off && el.type !== 'file')) continue;
      const beside = isTick(el) || el.type === 'file' || ownLabel(el) ? '' : foundLabel(el, around.get(scope));
      const field = {
        key: el.type === 'radio' && known.has(el.name) ? '' : unique(el.type === 'radio' ? el.name : el.id || el.name, index), label: beside || labelOf(el), type: el.tagName === 'SELECT' ? 'select' : el.type,
        required: required(el) && !off, visible: shown && visible(el) && !off, submitsForm: submits(el),
      };
      const { section, pageTitle } = placeOf(el);
      const before = textBefore(el, around.get(scope));
      if (before && before !== field.label) field.before = before;
      if (section) field.section = section;
      if (pageTitle.length) field.pageTitle = pageTitle;
      if (el.type === 'radio' || el.type === 'checkbox') {
        const { first, question } = questionOf(el, around.get(scope));
        if (question) field.question = question;
        if (el.type === 'checkbox') {
          if (!runs.includes(first)) runs.push(first);
          field.group = runs.indexOf(first);
        }
      }
      if (!field.visible && !off && el.type !== 'file' && !(shown && visible(el))) {
        field.waits = waits(el, seen);
        if (!field.waits) delete field.waits;
        // A follow-up keeps what stands in a list. Its other defaults may matter.
        else if ((field.waits === 'row' || el.localName === 'select') && untouched(el)) field.untouched = true;
      }
      if (DATES.test(el.getAttribute('placeholder') ?? '')) field.format = el.getAttribute('placeholder');
      if (!beside && field.label === el.name) field.unlabelled = true;
      if (el.type === 'radio') {
        const name = el.name || field.key;
        if (known.has(name)) continue;
        known.add(name);
        const all = el.name ? controls.filter((c) => c.scope === scope && c.el.type === 'radio' && c.el.name === el.name).map((c) => c.el) : [el];
        reading.set(field.key, all);
        Object.assign(field, {
          key: field.key, label: text(el.closest('fieldset')?.querySelector('legend')) || name, options: all.map(labelOf),
          required: all.some(required), visible: shown && all.some(visible), submitsForm: all.some(submits),
          // Every heading any of them stands under.
          ...(all.some((r) => placeOf(r).section) && { section: [...new Set(all.map((r) => placeOf(r).section).filter(Boolean))].join(' · ') }),
          value: all.filter((r) => r.checked).map(labelOf)[0] ?? '', canClear: false,
        });
        if (field.label === name) field.unlabelled = true;
        else delete field.unlabelled;
        mixed(field, all.map((r) => [labelOf(r), r.value]));
        if (all.some((r) => secretField(r, field.label))) Object.assign(field, { secret: true, value: '', hasValue: all.some((r) => r.checked) });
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
        mixed(field, [...el.options].filter((o) => o.value !== '').map((o) => [o.label, o.value]));
      } else {
        field.value = el.value;
        if (el.maxLength > 0) field.maxLength = el.maxLength;
      }
      if (!reading.has(field.key)) reading.set(field.key, [el]);
      fields.push(field);
    }
    const captcha = scopes.some((scope) => [...scope.querySelectorAll(CAPTCHA)].some((el) => !unattended(el)));
    found = reading;
    return { url: location.href, fields, captcha, guardTripped: tripped, ...judge(seen), mentionsResume: mentions(seen) };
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
