// Run in the application page to read its form. It never submits or returns what a
// password or other secret field holds, and clicks only choices that the page draws
// itself, in lists() and choose(). Evaluate this file once per page load (it throws
// if it cannot be installed), then:
//   tapjobForm.guard()               before the first change
//   await tapjobForm.lists()         opens and closes each list the page draws, once,
//                                    to learn its options
//   await tapjobForm.inspect()       after every round of changes and uploads
//   await tapjobForm.choose(key, value)  for a `drawn` field; returns what it shows then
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
// A star or "required" in or beside a label or title makes a field `required`, and is
// left out of the label. `invalid` is what the page says is wrong with a value.
// `drawn` marks a choice that is no control of the browser: a `list`, `buttons` or a
// `box`. One that opens has its `options` once these were seen, or else is `closed`, or
// a `search` that offers some only for what is typed (`offers`). One that still reads
// empty after `chose` choices has in `near` the lines that are new beside it. With `rows`
// these are only a country code that several of its options have. `tries` says in how many
// rounds something was entered in a field, and `ours` what was last chosen from here in
// a list that searches.
// `calendar` marks a text box that takes a day, with all that was `tried` there and, once
// its calendar was open, the words on that (`opened`).
// An upload comes with the text `beside` it, in its own part of the page, and is `working`
// while a bar there is not done or something turns. `shows` has the lines of the whole
// page, wherever it says what became of a file. What the text means is for whoever reads
// the page. `look` marks a field that nobody can see.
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
  // Files chosen here: the page may take them out of their control, or the control away.
  // The control → { at, was, lines, passed }: when, what turned beside it before, and the
  // lines the page showed before and since.
  const chosenFiles = new Map();
  const uploadsRead = new WeakMap(); // an upload → what the last reading that had it said, and what is around it
  const takes = (event) => {
    const el = event.composedPath()[0];
    if (el?.type === 'file' && el.files?.length) {
      const scopes = [...look().shown];
      chosenFiles.set(el, { at: Date.now(), was: turning(el), lines: new Set(linesShown(scopes)), passed: new Set() });
      watch(scopes);
    }
  };
  // Some say only for a moment that a file failed. All that shows since it was chosen is
  // noted, for some minutes.
  const watched = new Set();
  let noting = null;
  const watch = (scopes) => {
    for (const scope of scopes.filter((one) => !watched.has(one))) {
      watched.add(scope);
      new MutationObserver(() => {
        const files = [...chosenFiles.values()].filter(({ at }) => Date.now() - at < 180000);
        if (files.length) noting ??= setTimeout(() => {
          noting = null;
          for (const line of linesShown([...watched].filter((one) => one.host?.isConnected !== false))) for (const { lines, passed } of files) if (!lines.has(line) && passed.size < 100) passed.add(line);
        }, 300);
      }).observe(scope, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    }
  };
  // What was last typed in a control, before the page made something else of it, and all
  // that it held before words were typed there.
  const typing = new WeakMap();
  const earlier = new WeakMap();
  const inWords = (el) => /\p{L}{3}/u.test(typing.get(el) ?? '');
  const heldBefore = (el) => { if (!inWords(el)) earlier.set(el, (earlier.get(el) ?? new Set([el.defaultValue])).add(el.value)); };
  // What was entered in which field, by its key: a page may draw a control anew.
  const keyOf = (el) => [...found].find(([, all]) => all.includes(el))?.[0];
  const touched = new Set();
  const tries = new Map();
  const tried = new Map();
  const ours = new Map(); // a list → what was last chosen there from here
  const typed = (event) => {
    const el = event.composedPath()[0];
    const key = event.type !== 'focusin' && el ? keyOf(el) : undefined;
    if (key !== undefined) touched.add(key);
    if (key !== undefined && event.type === 'input' && el.localName === 'input' && el.value && !taking.get(el)?.size) tried.set(key, (tried.get(key) ?? new Set()).add(el.value));
    if (event.type === 'change') return;
    if (el?.localName !== 'input' || !/^(text|search|tel|url)$/.test(el.type)) return;
    // A page that takes an option may say so in the way typing does.
    if (event.type === 'input' && !taking.get(el)?.size) typing.set(el, el.value);
    heldBefore(el);
  };
  // An option that is pressed is taken when its list closes for it, on whichever event the
  // page waits for: then what stands there is no longer only typed. A list that closes
  // because its control lost the focus took nothing.
  const PRESSES = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
  const taking = new Map(); // a list → the presses on its options that are not settled
  const left = (event) => { for (const one of taking.get(event.composedPath()[0]) ?? []) one.left ||= isOpen(one.el); };
  const took = (event) => {
    const path = event.composedPath();
    for (const [el, { kind }] of drawn) {
      if (kind !== 'list' || !typing.has(el) || !optionsOf(el).some((one) => path.includes(one))) continue;
      const one = { el, left: false };
      taking.set(el, (taking.get(el) ?? new Set()).add(one));
      one.settled = comes(() => one.left || !isOpen(el), 400).then(() => {
        if (!one.left && !isOpen(el)) typing.delete(el);
        taking.get(el).delete(one);
      });
    }
  };
  const pressesDone = () => Promise.all([...taking.values()].flatMap((all) => [...all].map((one) => one.settled)));
  // A submit event never leaves its shadow root, and a frame has a window of
  // its own. Covering one twice changes nothing.
  const cover = (scope) => {
    const target = scope.defaultView ?? scope;
    target.addEventListener('submit', stop, true);
    target.addEventListener('keydown', enter, true);
    for (const name of ['input', 'change', 'focusin']) target.addEventListener(name, typed, true);
    target.addEventListener('blur', left, true);
    for (const name of PRESSES) target.addEventListener(name, took, true);
    for (const name of ['input', 'change']) target.addEventListener(name, takes, true);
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
      for (const name of ['input', 'focusin']) target.removeEventListener(name, typed, true);
      target.removeEventListener('blur', left, true);
      for (const name of PRESSES) target.removeEventListener(name, took, true);
      for (const name of ['input', 'change']) target.removeEventListener(name, takes, true);
    }
    for (const [proto, before] of originals) Object.assign(proto, before);
    targets.clear();
    originals.clear();
  };

  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const text = (node) => (node?.innerText ?? '').replace(/\s+/g, ' ').trim();
  const formOf = (el) => el.form ?? el.closest('form');
  // A label that wraps a box or a list would repeat what it holds. What stands in for a
  // picture is not to be seen.
  const ownText = (node) => {
    const inside = (one) => one.closest('select, textarea, script, style, svg :is(title, desc, metadata)') || [...roots.keys()].some((root) => root !== node && node.contains(root) && root.contains(one));
    if (!node?.querySelector?.('select, textarea') && ![...roots.keys()].some((root) => node?.contains(root))) return text(node);
    const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const parts = [];
    while (walk.nextNode()) if (!inside(walk.currentNode.parentElement)) parts.push(walk.currentNode.data);
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  };
  const given = (el) => el.getAttribute('aria-label')
    || (el.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => el.getRootNode().getElementById?.(id)).filter((one) => one && !el.contains(one)).map(text).join(' ').trim();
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
  const labelOf = (el) => labelsOf(el) || (drawn.get(el)?.spares ?? []).map(labelsOf).find(Boolean) || given(el) || hostLabel(el.getRootNode().host)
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
  const sized = (el) => {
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

  // Choices the page draws itself. What is found holds for one reading, and what was
  // seen in a list or chosen there for as long as the page is open.
  let drawn = new Map(); // the control → { kind, type, root, all, twin, spares, required, flat }, `flat` for a list that stands open
  let roots = new Map(); // what is drawn for it → the control, or null for what adds nothing
  let helpers = new Set(); // hidden controls that only carry what the drawn one shows
  let dials = new Map(); // a phone field → the list of country codes inside it
  let nameBoxes = new Map(); // a box only to read → the upload whose file it names
  const namesFor = new WeakMap(); // the same for as long as the page is open
  const known = new WeakMap(); // a list → { options, search, offers, tried, before, boxes }
  const picked = new WeakMap(); // a choice → { option, shows, look }, from what the page showed after it
  const plainLists = new WeakSet(); // lists that nothing in their code says are lists
  let leftOpen = null; // a list that would not close
  const typeOf = (el) => drawn.get(el)?.type ?? (el.localName === 'select' ? 'select' : el.type);
  const inOrder = (a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  const LIST = '[role="combobox"], [aria-haspopup="listbox"], input[aria-autocomplete="list"], input[aria-autocomplete="both"]';
  const TICKED = '[role="checkbox"], [role="switch"]';
  const DRAWABLE = `${LIST}, ${TICKED}, [role="radio"]`;
  // What stands in a control only to say what to do with it.
  const PROMPT = /^[\s\-\u2013\u2014.]*((please )?(select|choose|pick|search)( (one( of [\p{L} ]{1,30})?|options?|(an?|your|the) [\p{L} ]{1,20}|(all|any|as many|those|what|one or more)( (of (these|them)|that|which|as|may))* apply|one or more|from .{1,20}|here|below))?|(start|begin) typing( .{1,30})?|type to search|(please )?(type|enter|write)( (here|in|an?|the|your|answer|response|text|message|reply|comments?))*|your (answer|response)|(none|not|nothing) selected|(select|choose|pick|search|find|type|enter)( [\p{L} ,/]{1,40})?(\.{3}|\u2026))?[\s\-\u2013\u2014.\u2026:]*$/iu;
  // What only opens a list says so, and nothing else.
  const OPENS = /^[\s\-\u2013\u2014.]*(please )?(select|choose|pick)( (one|from (the )?list|(an?|your|the) (?!file|resume|cv\b|date|time|day|photo|image|document)[\p{L}]{2,20}( [\p{L}]{2,20})?))?[^\p{L}\p{N}]*$/iu;
  const RESULTS = /dropdown|results?\b|suggest|autocomplete|typeahead|options|menu|(^|[-_\s])pac-/i;
  const looksLikeList = (el) => {
    if (plainLists.has(el)) return true;
    if (el.localName !== 'input') return /^(div|span|button)$/.test(el.localName) && el.childElementCount <= 4 && el.textContent.length <= 60 && OPENS.test(el.textContent.trim());
    if (el.type !== 'text' && el.type !== 'search') return false;
    if (el.readOnly) return OPENS.test(el.placeholder) || OPENS.test(el.value) || /select|dropdown|combo/i.test(`${el.className} ${el.parentElement?.className}`);
    return /^(off|nope|new-password)$/.test(el.autocomplete) && [...el.parentElement?.children ?? []].some((one) => one !== el && !one.matches('label') && !one.querySelector(CONTROLS) && (one.type === 'hidden' || !text(one)) && RESULTS.test(one.getAttribute('class') ?? ''));
  };
  const CHIP = '[class*="multi-value" i], [class*="multivalue" i], [class*="chip" i]';
  const YES_NO = /^(yes|no|n\/?a|not sure|unsure|maybe|ja|nein|nee|oui|non|s[i\u00ed]|sim|n[a\u00e3]o)$/i;
  const STATES = ['aria-checked', 'aria-pressed', 'aria-selected'];
  // What the code says of a list, on its control or, in the older way, on a part around it.
  const about = (el, name) => el.getAttribute(name) ?? (el.localName === 'input' ? el.parentElement?.closest('[role="combobox"]')?.getAttribute(name) : null) ?? '';
  // A button that sends the form, or a link that leads away: never pressed here.
  const leads = (el) => {
    const link = el.closest('a[href]');
    const button = el.closest('button, input');
    return Boolean(link && !/^(#|javascript:)/i.test(link.getAttribute('href'))) || Boolean(button && /^(submit|image|reset)$/.test(button.type) && formAround(button));
  };
  // One whose words are for sending, accepting or signing in is never pressed.
  const SERVES = /\b(submit|send|apply|accept\w*|agree|sign ?(in|up|on)|log ?(in|on))\b|^((un)?subscribe|next|continue|finish)( step| page)?$/;
  // "All that apply" sends nothing.
  const toServe = (said) => SERVES.test(plain(said).replace(/\b(that|which|as|may|to you) apply\b/g, ' '));
  const serves = (el) => el.localName !== 'input' && !el.querySelector('input') && toServe(text(el) || given(el));
  // Whether a person can see an element, if need be after scrolling. One of no size, clear,
  // cut off by a part around it or off the page is not to be seen.
  const inSight = (el) => {
    if (!visible(el) || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const view = el.ownerDocument.defaultView;
    let { left, top, right, bottom } = el.getBoundingClientRect();
    if (right - left <= 1 || bottom - top <= 1) return false;
    let opacity = 1;
    let { position } = getComputedStyle(el);
    for (let at = el; at && at !== el.ownerDocument.documentElement; at = at.parentElement ?? at.getRootNode().host) {
      const css = getComputedStyle(at);
      opacity *= Number(css.opacity);
      if (/^rect\((0(px)?[, ]*){4}\)$/.test(css.clip) || /^inset\((50|100)%/.test(css.clipPath) || opacity < 0.05) return false;
      if (at === el || at.localName === 'body' || css.display === 'inline' || css.display === 'contents') continue;
      // A part cuts off what it holds, but not what is placed by a part further out.
      const holds = css.position !== 'static' || css.transform !== 'none';
      if ((position === 'absolute' && !holds) || (position === 'fixed' && css.transform === 'none')) continue;
      if (holds) position = css.position;
      const box = at.getBoundingClientRect();
      for (const [flow, across] of [[css.overflowX, true], [css.overflowY, false]]) {
        if (flow === 'visible') continue;
        const [from, to, start, end] = across ? [left, right, box.left, box.right] : [top, bottom, box.top, box.bottom];
        const scrolls = /auto|scroll/.test(flow);
        if (end - start <= 1 || (!scrolls && Math.min(to, end) - Math.max(from, start) <= 1)) return false;
        if (scrolls && to - start + (across ? at.scrollLeft : at.scrollTop) <= 1) return false;
        // What can be scrolled there is to be seen where that part is.
        if (across) [left, right] = [Math.max(left, box.left), Math.max(Math.min(right, box.right), Math.max(left, box.left) + 2)];
        else [top, bottom] = [Math.max(top, box.top), Math.max(Math.min(bottom, box.bottom), Math.max(top, box.top) + 2)];
        if (scrolls && across && left > box.right) [left, right] = [box.left, box.right];
        if (scrolls && !across && top > box.bottom) [top, bottom] = [box.top, box.bottom];
      }
    }
    return right + view.scrollX > 0 && bottom + view.scrollY > 0;
  };
  // A hidden control without words of its own, or that says that it is not for people.
  const spare = (el) => {
    if (el.type === 'file' || inSight(el)) return false;
    if (el.localName === 'select') return true;
    const said = [...el.labels ?? []].map((one) => one.textContent.trim()).join('') || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.getAttribute('placeholder');
    return !said || el.closest('[aria-hidden="true"]') !== null || (el.tabIndex < 0 && !visible(el));
  };
  const textsIn = (node) => {
    const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const all = [];
    while (walk.nextNode()) if (walk.currentNode.data.trim() && visible(walk.currentNode.parentElement)) all.push(walk.currentNode);
    return all;
  };
  const rectOf = (node) => { const range = node.ownerDocument.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect(); };
  // The color a part stands on.
  const behindOf = (el) => {
    for (let at = el; at; at = at.parentElement) { const { backgroundColor } = getComputedStyle(at); if (backgroundColor !== 'rgba(0, 0, 0, 0)') return backgroundColor; }
    return 'rgb(255, 255, 255)';
  };
  const OUTSIDE = '[role="listbox"], [role="option"], [aria-live], [role="log"], [role="status"], script, style';
  // All that is drawn for a list: the largest part around it that has no label, no
  // other control and no text but what it shows as its value.
  const rootOf = (el, controls) => {
    let root = el;
    const box = el.getBoundingClientRect();
    const typed = el.localName === 'input';
    // An input may be as narrow as what is typed, or put out of sight when nothing can be,
    // in a part that holds the value too.
    let room = el;
    while (room.parentElement && room.getBoundingClientRect().width < 20) room = room.parentElement;
    const end = Math.max(box.right, box.left + 12, room.getBoundingClientRect().right);
    // Drawn as one control.
    const isFramed = (at) => {
      const css = getComputedStyle(at);
      const filled = css.backgroundColor !== 'rgba(0, 0, 0, 0)' && css.backgroundColor !== behindOf(at.parentElement);
      return filled || parseFloat(css.borderTopWidth) > 0 || css.boxShadow !== 'none' || /control|select|combo|ctrl/i.test(at.getAttribute('class') ?? '');
    };
    const within = room !== el && (isFramed(room) || isFramed(room.parentElement));
    const named = (el.getAttribute('aria-labelledby') ?? '').split(' ').filter(Boolean);
    for (let at = el.parentElement; at && !at.matches('form, fieldset, li, section, article, body, td, th, [role="group"], [role="radiogroup"], [role="dialog"]'); at = at.parentElement) {
      const inside = (what) => [...at.querySelectorAll(what)].filter((one) => one !== el && !el.contains(one) && visible(one));
      if (inside('label, legend, h1, h2, h3, h4, h5, h6, [role="heading"]').length || inside('[id]').some((one) => named.includes(one.id))) break;
      if (controls.some((one) => one !== el && at.contains(one) && !spare(one)) || inside('button, [role="button"], [role="combobox"]').some((one) => !one.closest(CHIP) && one !== el.closest('[role="combobox"]') && !one.contains(el) && /[\p{L}\p{N}]/u.test(text(one)) && text(one).length > 1)) break;
      // Text before the input is its value only within what is drawn as one control.
      const framed = isFramed(at) || (within && room.contains(at));
      const own = (node) => {
        const said = rectOf(node);
        return typed && (node.parentElement.closest(CHIP) || (said.top < box.bottom && said.bottom > box.top && (framed || said.left >= box.left - 12) && said.left < end))
          || (text(node.parentElement.closest('button, [role="button"]')).length === 1);
      };
      if (!textsIn(at).every((node) => el.contains(node) || node.parentElement.closest(OUTSIDE) || rectOf(node).width <= 1 || own(node))) break;
      root = at;
    }
    return root;
  };
  // The hidden controls of one that is drawn: in it, or beside it with nothing else.
  const sparesOf = (root, own, controls) => {
    const found = new Set(controls.filter((one) => !own.includes(one) && root.contains(one)));
    for (let at = root.parentElement, i = 0; at && i < 3 && !at.matches('form, body'); at = at.parentElement, i += 1) {
      const inside = controls.filter((one) => !own.includes(one) && at.contains(one));
      if (!inside.every(spare) || [...at.querySelectorAll(DRAWABLE)].some((one) => !own.includes(one) && !root.contains(one) && !one.contains(root) && visible(one))) break;
      inside.forEach((one) => found.add(one));
    }
    return [...found];
  };
  const optionName = (el) => labelsOf(el) || given(el) || text(el);
  // The box or mark behind buttons that a page draws for it, also one with a label.
  const behind = (one) => spare(one) || (/^(checkbox|radio)$/.test(one.type) && !inSight(one));
  const ACTION = /\b(add|remove|upload|attach|browse|dropbox|drive|paste|manually|next|back|cancel|save|submit|send|apply|edit|delete|close|clear|sign|log|start|continue|view|open|download|copy|share|more|menu|show|hide|accept|reject|with|linkedin|indeed|google|search|ok)\b/i;
  // Words for what a button does beside the questions, and the few that make it one when
  // the question above has to be answered.
  const HELPS = /\b(auto ?fill|auto|skip|import|parse|use|try|chat|call|contact|create|register|join|learn|read|faqs?|help|dismiss|later|got it|expand|collapse|change|reset|undo|retry|play|print)\b/i;
  const HANDLES = /\b(add|remove|upload|attach|browse|dropbox|drive|paste|manually|file|save|clear|cancel|edit|delete|draw|undo|submit|send|next|back|linkedin|indeed)\b/i;
  // Whether a question right above must be answered (`must`), or ends as one (`asks`).
  const asksAbove = (el) => {
    for (let at = el, i = 0; at && i < 4 && !at.matches('form, body'); at = at.parentElement, i += 1) {
      let said = at.previousElementSibling;
      while (said && !visible(said)) said = said.previousElementSibling;
      if (said) return said.matches(`${CONTROLS}, button`) || said.querySelector(`${CONTROLS}, button`) ? '' : markOfLabel(said) === 'must' ? 'must' : /\?\s*$/.test(unmarked(text(said))) ? 'asks' : '';
    }
    return '';
  };
  // Whether a list says itself that it must be answered: in its code, its label or above.
  const insists = (el) => about(el, 'aria-required') === 'true' || el.required === true || asksAbove(el) === 'must'
    || [...el.labels ?? [], ...(el.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => el.getRootNode().getElementById?.(id)).filter((one) => one && one !== el)].some((one) => markOfLabel(one) === 'must');
  // Buttons that are the answers to one question.
  const pairs = (seen, controls, taken) => {
    const all = [...seen.choices.filter(({ el }) => el.matches('[role="radio"]') && el.localName !== 'input'), ...seen.buttons.filter(({ el }) => el.localName !== 'input' && !el.matches(DRAWABLE))]
      .filter(({ el, shown }) => shown && visible(el) && !taken(el) && !el.closest('[role="toolbar"], [role="listbox"], [role="menu"], [role="tablist"]') && !regionOf(el, MARGIN));
    const boxes = Map.groupBy(all, ({ el }) => {
      let box = el.closest('[role="radiogroup"]') ?? el.parentElement ?? el;
      for (let i = 0; i < 2 && box.parentElement && !box.matches('form, body, [role="radiogroup"]') && all.filter((one) => box.contains(one.el)).length < 2; i += 1) box = box.parentElement;
      return box;
    });
    return [...boxes].flatMap(([box, group]) => {
      const names = group.map(({ el }) => optionName(el));
      const inside = controls.filter((one) => box.contains(one));
      if (group.length < 2 || names.some((name) => !name || name.length > 200) || new Set(names).size < names.length || !inside.every(behind)) return [];
      const own = group.map(({ el }) => el);
      const spares = sparesOf(box, own, controls);
      const asks = asksAbove(own[0]) || (box.contains(own[0].previousElementSibling) ? '' : asksAbove(box));
      const answers = own.every((el) => el.matches('[role="radio"]')) || own.every((el) => STATES.some((state) => el.hasAttribute(state))) || names.every((name) => YES_NO.test(name))
        || (!own.some(leads) && !names.some((name) => ACTION.test(name)) && (spares.some((one) => ['checkbox', 'radio'].includes(one.type)) || (group.length <= 8 && asks && !names.some((name) => HELPS.test(name)))));
      // One that must be answered is never passed over, even when nothing here may press it.
      const needed = !answers && group.length <= 8 && asks === 'must' && !names.some((name) => HANDLES.test(name));
      const barred = needed && (own.some(leads) || names.some(toServe)) ? 'must' : '';
      return answers || needed ? [{ ...group[0], box, own, spares, barred }] : [];
    });
  };
  // The upload that a box only to read shows the name of its file for: the next one in the
  // part around it, when nothing else is there.
  const uploadOf = (el, controls) => {
    const reads = (one) => one.localName === 'input' && one.type === 'text' && one.readOnly;
    if (!reads(el)) return null;
    for (let at = el.parentElement, i = 0; at && i < 3 && !at.matches('form, body'); at = at.parentElement, i += 1) {
      const inside = controls.filter((one) => at.contains(one));
      const files = inside.filter((one) => one.type === 'file');
      if (files.length) return inside.every((one) => one.type === 'file' || reads(one)) ? files.find((one) => inside.indexOf(one) > inside.indexOf(el)) ?? files.at(-1) : null;
      if (inside.length > 1) return null;
    }
    return null;
  };
  // Finds them all, and makes them controls of this reading in place of their helpers.
  const draw = (seen) => {
    [drawn, roots, helpers, dials, nameBoxes] = [new Map(), new Map(), new Set(), new Map(), new Map()];
    const controls = seen.controls.map(({ el }) => el).filter((el) => el.type !== 'hidden');
    for (const el of controls) { const file = uploadOf(el, controls) ?? namesFor.get(el); if (file) { nameBoxes.set(el, file); namesFor.set(el, file); helpers.add(el); } }
    const added = [];
    const add = (one, el, info) => {
      const spares = info.spares.filter((other) => !drawn.has(other));
      spares.forEach((other) => helpers.add(other));
      drawn.set(el, { ...info, spares, twin: spares.find((other) => other.localName === 'select'), required: spares.some((other) => other.required || other.getAttribute('aria-required') === 'true') });
      if (!controls.includes(el)) added.push({ ...one, el });
    };
    // A menu outside the form, such as the language of the page, is none of its questions.
    const forms = controls.some((el) => el.type === 'email' && formAround(el));
    const menu = (el) => el.localName !== 'input' && !formAround(el) && (forms || el.closest('header, [role="banner"]'));
    const aside = (el) => regionOf(el, MARGIN) || (menu(el) && el.closest('header, [role="banner"]'));
    const elsewhere = (el) => formAround(el) && controls.some((other) => /^(email|file)$/.test(other.type) && formAround(other) && formAround(other) !== formAround(el));
    for (const one of seen.choices.filter(({ el, shown }) => shown && el.matches(LIST) && !el.matches('select, textarea') && visible(el))) {
      const el = one.el.localName === 'input' ? one.el : [...one.el.querySelectorAll('input')].find((inner) => !spare(inner)) ?? one.el;
      if (drawn.has(el)) continue;
      // One that is never pressed is left out only when nothing says that it must be
      // answered, or what it is for.
      const must = insists(el) || insists(one.el) || sparesOf(el, [el], controls).some((other) => other.required || other.getAttribute('aria-required') === 'true');
      if (!must && (el.disabled || aside(el) || menu(el))) continue;
      const never = el.disabled || aside(el) || serves(el) || leads(el);
      if (never && !must && !labelsOf(el) && !el.getAttribute('aria-labelledby')) continue;
      if (aside(el) && elsewhere(el)) continue;
      const barred = never ? (must ? 'must' : 'may') : '';
      const root = rootOf(el, controls);
      // The country code within a phone field goes with the number.
      if (el.localName !== 'input' && !labelsOf(el)) {
        let phone = null;
        for (let at = root.parentElement, i = 0; at && i < 3 && !phone; at = at.parentElement, i += 1) {
          const inside = controls.filter((other) => at.contains(other) && !spare(other));
          if (inside.length > 1) break;
          if (inside[0]?.type === 'tel' || /phone|mobile/i.test(`${inside[0]?.name} ${inside[0]?.id}`)) [phone] = inside;
        }
        if (phone && /\+\d|flag|country|dial|code/i.test(`${text(el)} ${given(el)} ${el.title} ${el.className} ${el.innerHTML.slice(0, 300)}`)) {
          roots.set(root, null);
          dials.set(phone, el);
          continue;
        }
      }
      roots.set(root, el);
      add(one, el, { kind: 'list', type: 'select', root, barred, spares: sparesOf(root, [el], controls) });
    }
    const taken = (el) => [...roots.keys()].some((root) => root.contains(el));
    for (const one of seen.choices.filter(({ plain, shown }) => plain && shown)) {
      const { el } = one;
      if (taken(el) || drawn.has(el) || helpers.has(el) || el.disabled || !inSight(el) || regionOf(el, MARGIN) || el.closest('label, [role="listbox"], [role="menu"], [role="option"]') || leads(el) || el.querySelector('a[href]') || (!formAround(el) && document.forms.length)) continue;
      // The largest part with these words that can be pressed.
      const pointed = getComputedStyle(el).cursor === 'pointer' || el.matches('button, input, [tabindex]');
      const wider = el.parentElement;
      if (!pointed || (el.localName !== 'input' && !plainLists.has(el) && wider?.matches('div, span, button') && looksLikeList(wider) && getComputedStyle(wider).cursor === 'pointer')) continue;
      plainLists.add(el);
      // One for sending or signing in is never pressed, and left out unless it must be answered.
      const barred = serves(el) ? 'must' : '';
      if (barred && asksAbove(el) !== 'must') continue;
      const root = el.localName === 'input' ? el : rootOf(el, controls);
      roots.set(root, el);
      add(one, el, { kind: 'list', type: 'select', plain: true, root, barred, spares: el.localName === 'input' ? [] : sparesOf(root, [el], controls) });
    }
    // A list that stands open by itself, with nothing that opens it.
    for (const one of seen.choices.filter(({ el, shown }) => shown && el.matches('[role="listbox"]') && visible(el) && !taken(el) && !drawn.has(el))) {
      const { el } = one;
      if (opensFor(el, seen)) continue;
      const must = insists(el);
      const ticks = controls.filter((other) => /^(checkbox|radio)$/.test(other.type) && el.contains(other) && inSight(other));
      if (ticks.length && ticks.length >= rowsIn(el).length) continue;
      if (!must && (!rowsIn(el).length || aside(el) || menu(el) || about(el, 'aria-disabled') === 'true')) continue;
      const barred = aside(el) || about(el, 'aria-disabled') === 'true' || rowsIn(el).some(leads) ? (must ? 'must' : 'may') : '';
      roots.set(el, el);
      add(one, el, { kind: 'list', type: 'select', flat: true, root: el, barred, spares: sparesOf(el, [el], controls) });
    }
    for (const { box, own, spares, barred, ...one } of pairs(seen, controls, taken)) {
      const first = own.find((el) => !el.disabled) ?? own[0];
      own.forEach((el) => roots.set(el, el === first ? el : null));
      add(one, first, { kind: 'buttons', type: 'radio', root: box, all: own, spares, barred });
    }
    for (const one of seen.choices.filter(({ el, shown }) => shown && el.matches(TICKED) && el.localName !== 'input' && visible(el) && !taken(el) && !el.closest('[role="listbox"]'))) {
      if (controls.some((other) => one.el.contains(other) && !spare(other))) continue;
      roots.set(one.el, one.el);
      add(one, one.el, { kind: 'box', type: 'checkbox', root: one.el, spares: sparesOf(one.el, [one.el], controls) });
    }
    seen.controls = [...seen.controls.filter(({ el }) => !helpers.has(el)), ...added].sort((a, b) => a.at - b.at);
    seen.buttons = seen.buttons.filter(({ el }) => !taken(el));
  };

  // Whether another control opens this list: one that names it, or one that is open now.
  const opensFor = (box, seen) => {
    const lists = [...drawn].filter(([, one]) => one.kind === 'list' && !one.flat).map(([el]) => el);
    return lists.some((el) => boxesOf(el).includes(box) || known.get(el)?.panel?.contains(box))
      || seen.choices.some(({ el }) => el.matches(LIST) && visible(el) && `${about(el, 'aria-controls')} ${about(el, 'aria-owns')}`.split(' ').includes(box.id || ' '))
      || (lists.some((el) => about(el, 'aria-expanded') === 'true' && !boxesOf(el).length) && [box, box.parentElement].some((one) => /^(absolute|fixed)$/.test(getComputedStyle(one).position)));
  };
  // The chips of a list, each with its own button that takes it out where there is one.
  const REMOVES = 'button, [role="button"], [aria-label*="remove" i], [class*="remove" i]';
  const chipsIn = ({ root, flat }) => {
    if (flat) return [];
    const all = [...root.querySelectorAll(CHIP)].filter(visible);
    const single = all.filter((one) => [...one.querySelectorAll(REMOVES)].filter((other) => !other.parentElement.closest(REMOVES)).length === 1);
    const from = single.length ? single : all;
    return from.filter((one) => chipName(one) && !from.some((other) => other !== one && other.contains(one)));
  };
  const chipName = (chip) => textsIn(chip).filter((node) => !chip.contains(node.parentElement.closest(REMOVES))).map((node) => node.data.trim()).join(' ').replace(/\s+/g, ' ').trim();
  // What a drawn choice shows as chosen.
  const isOn = (el) => STATES.some((state) => el.getAttribute(state) === 'true') || /^(on|checked|active)$/.test(el.dataset.state ?? '');
  // What is chosen in a list that stands open.
  const litIn = (el) => {
    const all = rowsIn(el);
    return all.some((one) => one.dataset.state || STATES.some((state) => one.hasAttribute(state))) ? all.filter(isOn) : all.filter((one) => /(^|[-_\s])(is[-_]?)?(active|selected|checked|chosen)(?=$|[-_\s])/i.test(one.className));
  };
  const shownIn = (el, { root, plain, flat }) => {
    if (flat) return litIn(el).map(optionName).join(', ');
    if (plain && el.localName !== 'input') { const said = text(el).replace(/[^\p{L}\p{N})\]!?.%+]+$/u, ''); return PROMPT.test(said) || OPENS.test(said) ? '' : said; }
    if (plain) return OPENS.test(el.value) || typing.get(el) === el.value ? '' : el.value;
    if (el.localName !== 'input') return el.hasAttribute('data-placeholder') || PROMPT.test(text(el)) ? '' : text(el);
    const chips = chipsIn({ root }).map(chipName).filter(Boolean);
    if (chips.length) return chips.join(', ');
    const hint = (el.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
    const said = textsIn(root).filter((node) => !el.contains(node) && !node.parentElement.closest(`${OUTSIDE}, button, [class*="placeholder" i]`) && !hint.includes(node.parentElement.id) && rectOf(node).width > 1).map((node) => node.data.replace(/\s+/g, ' ').trim()).join(' ');
    if (said && !PROMPT.test(said)) return said;
    // Some keep there only what is typed to search.
    // What was only typed is no choice.
    return el.closest('[data-value], [class*="input-container" i]') || typing.get(el) === el.value ? '' : el.value;
  };
  // Whether buttons look so that one may be chosen, with nothing to say which.
  const css = (el) => { const one = getComputedStyle(el); return [one.backgroundColor, one.backgroundImage, one.borderTopColor, one.color, one.boxShadow, one.opacity, one.fontWeight].join(); };
  const canPress = (el) => !el.disabled && !el.closest('[aria-disabled="true"]') && !leads(el);
  const alike = (info) => new Set(info.all.map(css)).size < 2;
  const unsure = (el, info = drawn.get(el)) => info.kind === 'buttons' && !info.barred && chosenIn(el, info) === '' && !info.all.some((one) => STATES.some((state) => one.hasAttribute(state))) && !alike(info);
  const mute = new WeakMap(); // a list → { was, value, times }: the lines around it before the first choice, and the last one
  const vague = new WeakMap(); // buttons → the answer that was pressed, and changed nothing that tells
  // The choices of a list that takes several, in the order it offers them.
  const severalIn = (el, info = drawn.get(el)) => Boolean(el.multiple || (info?.flat && (el.getAttribute('aria-multiselectable') === 'true' || litIn(el).length > 1)) || info?.twin?.multiple || known.get(el)?.several || (info && info.root.querySelector('[class*="multi-value" i], [class*="multivalue" i], [class*="is-multi" i], [class*="--multi" i]')));
  const inOrderOf = (el, names) => { const all = known.get(el)?.options ?? []; return [...names].sort((a, b) => all.indexOf(a) - all.indexOf(b)); };
  // The same as they are, for one that takes several.
  const allChosen = (el, info = drawn.get(el)) => {
    if (el.multiple) return [...el.selectedOptions].map((one) => one.label);
    if (info.flat) return litIn(el).map(optionName);
    const last = picked.get(el);
    const own = chipsIn(info).map(chipName);
    if (own.length) return inOrderOf(el, own);
    const shows = shownIn(el, info);
    if (last?.all && shows && last.shows === shows) return last.all;
    const { on } = known.get(el) ?? {};
    return on?.all.length && on.shows === shows ? on.all : shows ? [shows] : [];
  };
  const chosenIn = (el, info = drawn.get(el)) => {
    const last = picked.get(el);
    if (info.flat) return shownIn(el, info);
    if (info.kind === 'list') {
      const shows = shownIn(el, info);
      if (shows && last?.shows === shows && (last.sign === undefined || sameSign(last.sign, signOf(el, info)))) return last.option;
      const own = severalIn(el, info) ? chipsIn(info).map(chipName) : [];
      // A code that one option alone has is that option.
      const coded = own.length ? [] : ofCode(el, shows);
      return own.length ? inOrderOf(el, own).join(', ') : coded.length === 1 ? coded[0] : shows;
    }
    const named = (test) => { const on = info.all.filter(test); return on.length === 1 ? optionName(on[0]) : ''; };
    const byName = named(isOn) || named((one) => /(^|[-_\s])(is[-_]?)?(active|selected|checked|chosen)(?=$|[-_\s])/i.test(one.className));
    if (byName || info.all.some((one) => STATES.some((state) => one.hasAttribute(state)))) return byName;
    // Without a sign of its own, the one that changed when it was chosen here.
    const mine = last && info.all.find((one) => optionName(one) === last.option);
    return mine && css(mine) === last.look ? last.option : '';
  };

  // Closed, some lists show only a country code, which says nothing of the country. What
  // else changes with the choice does: a flag, a mark of the code or the value behind it.
  const CODE = /^\+\s?(\d+)$/;
  const withCode = (code, name) => new RegExp(`\\+\\s?${code}(?!\\d)`).test(name);
  // What a page says aloud changes with every key.
  const ALOUD = '[aria-live], [role="log"], [role="status"], [role="alert"]';
  const signOf = (el, info) => [...ownPart(el, info).querySelectorAll('*')].filter((one) => one !== el && !one.contains(el) && !one.closest(`[role="listbox"], [role="option"], script, style, ${ALOUD}`)).map((one) => {
    if (one.type === 'hidden' || one.localName === 'select') return one.value;
    if (one.matches('input, textarea')) return '';
    const all = [...one.attributes].filter(({ name }) => (one.textContent.trim() ? /^(title|alt|aria-label|data-.*)$/ : /^(?!id$|aria-(?!label)|tabindex$)/).test(name));
    return all.map(({ name, value }) => `${name}=${value}`).join(' ');
  }).filter(Boolean);
  const sameSign = (one, other) => one.length === other.length && one.every((said, i) => said === other[i]);
  // Whether one shows what neither the list at rest nor the open one did.
  const newSign = (then, ...before) => then.some((said) => !before.some((all) => all.includes(said)));
  const ofCode = (el, shows) => { const code = CODE.exec(shows)?.[1]; return code === undefined ? [] : (known.get(el)?.options ?? []).filter((one) => withCode(code, one)); };
  const codeOnly = (el, info) => CODE.test(chosenIn(el, info)) && (!known.get(el)?.options || ofCode(el, chosenIn(el, info)).length > 1);
  // The rows an opened list marks as chosen.
  const markedIn = async (el) => {
    const all = await open(el);
    const on = all.filter(isOn);
    return (on.length ? on : all.filter((one) => /(^|[-_\s])(is[-_]?)?(selected|checked|chosen)(?=$|[-_\s])/i.test(one.className))).map(optionName).join('\n');
  };
  // Where nothing but the code shows it, the opened list is looked at again at each reading.
  // Without the guard nothing is opened, so whoever reads the page has to look.
  // One that marks no row says nothing any more once a file went to the page.
  const lookAgain = async () => {
    for (const [el, info] of drawn) {
      const last = picked.get(el);
      if (!last?.plain) continue;
      if (!guarding) {
        picked.delete(el);
        if (!mute.has(el)) mute.set(el, { was: [], value: last.option, times: 1 });
        continue;
      }
      if (!last.marked) {
        if ([...chosenFiles.values()].some(({ at }) => at >= last.at)) picked.delete(el);
        continue;
      }
      if (stuck() || await markedIn(el) !== last.option) picked.delete(el);
      await shut(el);
    }
  };

  // Opening and choosing, as a click of the mouse does it.
  const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });
  const comes = async (what, ms) => {
    for (const end = Date.now() + ms; ;) {
      const found = what();
      if (found || Date.now() > end) return found;
      await pause(25);
    }
  };
  const press = (el) => {
    if (leads(el)) return;
    const view = el.ownerDocument.defaultView;
    const more = { bubbles: true, cancelable: true, composed: true, view, button: 0 };
    el.scrollIntoView({ block: 'nearest' });
    for (const [name, buttons] of [['pointerdown', 1], ['mousedown', 1], ['pointerup', 0], ['mouseup', 0]]) {
      const Kind = name.startsWith('pointer') ? view.PointerEvent : view.MouseEvent;
      const went = el.dispatchEvent(new Kind(name, { ...more, buttons, pointerType: 'mouse', isPrimary: true }));
      if (name === 'mousedown' && went && el.matches(`input, button, [tabindex]`)) el.focus();
    }
    el.click();
  };
  const rowsIn = (box) => [...box.querySelectorAll('[role="option"]')].filter((one) => inSight(one) && text(one));
  const optionsIn = (box) => rowsIn(box).filter((one) => !one.disabled && !one.closest('[aria-disabled="true"]'));
  // What opened near a plain list: rows of one kind with short words, in one part.
  const inPage = () => look().scopes.flatMap((scope) => [...scope.querySelectorAll('*')]);
  const linesIn = (panel) => [...panel.children].filter((one) => inSight(one) && text(one) && text(one).length <= 120 && !one.matches(`${CONTROLS}, script, style`) && !one.querySelector(CONTROLS) && !leads(one) && !one.querySelector('a[href]:not([href^="#"])'));
  // `parts` are where they have to be, when the list says so.
  const opened = (el, before, least, parts = []) => {
    const own = drawn.get(el).root.getBoundingClientRect();
    const fresh = inPage().filter((one) => !before.has(one) && inSight(one));
    const near = (panel) => { const box = panel.getBoundingClientRect(); return box.left < own.right && box.right > own.left && box.top < own.bottom + 80 && box.bottom > own.top - 80; };
    const panels = [...new Set(fresh.map((one) => one.parentElement).filter(Boolean))].filter((one) => { const pops = one.closest('dialog, [role="dialog"], table'); return (!pops || pops.contains(el)) && !el.contains(one) && near(one); });
    const rows = panels.map((panel) => linesIn(panel).filter((one) => fresh.includes(one))).filter((all) => all.length >= least && (!parts.length || all.every((one) => parts.some((part) => part.contains(one)))) && all.every((one) => one.localName === all[0].localName) && !all.some((one) => /^(ok|okay|cancel|close|done|accept|submit|send|save|continue)$/i.test(text(one))));
    return rows.sort((a, b) => b.length - a.length || (a[0].contains(b[0]) ? 1 : b[0].contains(a[0]) ? -1 : 0))[0] ?? [];
  };
  const boxesShown = () => look().scopes.flatMap((scope) => [...scope.querySelectorAll('[role="listbox"]')]).filter((box) => rowsIn(box).length);
  // The options that belong to a list: in the part it names, or else in what was not
  // there before it was opened. Never those of another list.
  const boxesOf = (el) => {
    const root = el.getRootNode();
    const ids = new Set(`${about(el, 'aria-controls')} ${about(el, 'aria-owns')}`.split(' ').filter(Boolean));
    const named = [...ids].map((id) => root.getElementById?.(id) ?? document.getElementById(id)).filter((one) => one && visible(one));
    const { before } = known.get(el) ?? {};
    return named.length ? named : before ? boxesShown().filter((one) => !before.includes(one)) : [];
  };
  const optionsOf = (el) => {
    if (drawn.get(el)?.flat) return optionsIn(el);
    const { panel } = known.get(el) ?? {};
    const rows = drawn.get(el)?.plain ? [] : boxesOf(el).flatMap(optionsIn);
    return rows.length ? rows : panel?.isConnected && inSight(panel) ? linesIn(panel) : [];
  };
  // Open is what shows its options, whatever the code says.
  const isOpen = (el) => (drawn.get(el)?.flat ? false : drawn.get(el)?.plain || known.get(el)?.panel ? optionsOf(el).length > 0 : boxesOf(el).some((box) => rowsIn(box).length > 0));
  const note = (el, more) => known.set(el, { ...known.get(el), ...more });
  // `least` is how many rows without a name make a list. One alone may be a word that there is
  // none, so it counts only for whoever looks for a choice by its name.
  const open = async (el, least = 2) => {
    if (leads(el) || drawn.get(el)?.barred) return [];
    const now = optionsOf(el);
    if (now.length || drawn.get(el)?.flat) return now;
    if (drawn.get(el)?.plain) {
      const was = new Set(inPage().filter(inSight));
      press(el);
      const rows = await comes(() => { const all = opened(el, was, 2); return all.length ? all : null; }, 500) ?? [];
      if (rows.length) note(el, { panel: rows[0].parentElement, opened: true });
      return rows;
    }
    note(el, { before: boxesShown(), opened: true });
    const was = new Set(inPage().filter(inSight));
    const there = () => { const all = optionsOf(el); return all.length ? all : null; };
    press(el);
    let all = await comes(there, 400);
    if (!all) {
      el.focus();
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, bubbles: true, cancelable: true, composed: true }));
      all = await comes(there, 400);
    }
    // Some do not say of their options that they are any. In a part that the list names,
    // only what is in it counts.
    const named = boxesOf(el);
    if (!all && about(el, 'aria-expanded') === 'true' && !named.some((box) => rowsIn(box).length)) {
      all = opened(el, was, named.length || known.get(el)?.panel ? least : 2, named);
      if (all.length) note(el, { panel: all[0].parentElement });
    }
    return all ?? [];
  };
  const shut = async (el) => {
    if (drawn.get(el)?.flat) return;
    // A window without the focus sends no event of its own.
    let left = false;
    el.addEventListener('blur', () => { left = true; }, { once: true });
    el.blur();
    if (!left) el.dispatchEvent(new FocusEvent('blur', { composed: true }));
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }));
    await pause(30);
    const maybe = () => isOpen(el) || about(el, 'aria-expanded') === 'true';
    if (maybe()) for (const name of ['pointerdown', 'mousedown', 'mouseup', 'click']) el.ownerDocument.body.dispatchEvent(new MouseEvent(name, { bubbles: true, cancelable: true }));
    // One that takes its time to close would open again at a press.
    await comes(() => !isOpen(el), 500);
    if (isOpen(el)) press(el);
    await pause(30);
    if (maybe()) for (const name of ['keydown', 'keyup']) el.dispatchEvent(new KeyboardEvent(name, { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true, composed: true }));
    await comes(() => !isOpen(el), 300);
    // One that was there before it was opened here stands in nobody's way.
    if (isOpen(el)) leftOpen = known.get(el)?.opened ? el : leftOpen;
    else note(el, { before: undefined });
    el.blur();
  };
  // A list that stays open stands in the way of every other.
  const stuck = () => {
    if (leftOpen && !(leftOpen.isConnected && isOpen(leftOpen))) leftOpen = null;
    return leftOpen !== null;
  };
  const canType = (el) => el.localName === 'input' && !el.readOnly && el.inputMode !== 'none';
  const closedLists = () => [...drawn].filter(([el, one]) => one.kind === 'list' && !one.flat && !one.twin && !one.barred && !known.get(el)?.options);
  const ready = () => {
    if (!guarding) throw new Error('Run tapjobForm.guard() first.');
    once = new Map();
    draw(look());
  };
  const lists = async () => {
    ready();
    for (const [el] of closedLists().filter(([one]) => !known.get(one)?.tried)) {
      if (stuck()) return;
      if (!el.isConnected) continue;
      const all = await open(el);
      // Some leave out of the list what is chosen already.
      const left = all.length ? chipsIn(drawn.get(el)).map(chipName).filter((one) => one && !all.some((other) => optionName(other) === one)) : [];
      if (all.length) note(el, { options: [...left, ...all.map(optionName)], several: all[0].closest('[role="listbox"]')?.getAttribute('aria-multiselectable') === 'true', on: { all: all.filter(isOn).map(optionName), shows: shownIn(el, drawn.get(el)) } });
      else note(el, { tried: true, search: canType(el) });
      await shut(el);
    }
  };
  const same = (a, b) => a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();
  const fitting = (all, value) => all.find((one) => same(optionName(one), value)) ?? null;
  const type = (el, value) => {
    el.focus();
    Object.getOwnPropertyDescriptor(el.ownerDocument.defaultView.HTMLInputElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: value, inputType: 'insertText' }));
  };
  // The offers for what is typed, once they are there.
  const offered = async (el, info, words, before, value) => {
    const was = info.plain && new Set(inPage().filter(inSight));
    const now = () => (info.plain ? opened(el, was, 1) : optionsOf(el));
    type(el, words);
    // What was there may be from before it was typed.
    await comes(() => { const all = now(); return fitting(all, value) || (all.length && all.map(optionName).join('\n') !== before); }, 3000);
    await pause(50);
    const all = now();
    if (info.plain && all.length) note(el, { panel: all[0].parentElement });
    return all;
  };
  const chooseSeveral = async (el, info, wanted) => {
    if (el.multiple || (info?.twin && !info.flat)) {
      const list = el.multiple ? el : info.twin;
      for (const one of list.options) one.selected = wanted.some((name) => same(name, one.label));
      for (const name of ['input', 'change']) list.dispatchEvent(new Event(name, { bubbles: true }));
      return;
    }
    const names = () => (info.flat ? allChosen(el, info) : chipsIn(info).map(chipName));
    const lit = (one) => (info.flat ? litIn(el).includes(one) : isOn(one));
    // The page may draw them all again after each.
    const extra = () => chipsIn(info).find((one) => !wanted.some((name) => same(name, chipName(one))));
    for (let i = chipsIn(info).length, chip = extra(); chip && i > 0; i -= 1, chip = extra()) {
      const was = names().length;
      press(chip.querySelector(REMOVES) ?? chip.lastElementChild ?? chip);
      await comes(() => names().length < was, 400);
    }
    for (const value of wanted.filter((name) => !names().some((one) => same(one, name)))) {
      // Many leave out what is chosen, so the last one stands alone.
      const option = fitting(await open(el, 1), value);
      if (!option) break;
      if (!lit(option)) press(option);
      await pause(50);
    }
    // Without a mark for each, the list itself has to say which are chosen, and what is
    // chosen beside them is taken back.
    picked.delete(el);
    if (!chipsIn(info).length) for (const one of (await open(el)).filter((other) => lit(other) && !wanted.some((name) => same(name, optionName(other))))) { press(one); await pause(50); }
    const says = async () => (await open(el)).filter(lit).map(optionName).sort().join('\n') === [...wanted].sort().join('\n');
    if (!chipsIn(info).length && await says()) picked.set(el, { option: inOrderOf(el, wanted).join(', '), all: inOrderOf(el, wanted), shows: shownIn(el, info) });
    await shut(el);
  };
  // The part of the page that is this list's alone.
  const ownPart = (el, info) => spotOf(el, info.root.contains(el) ? info.root : el);
  const chooseInList = async (el, info, value) => {
    if (Array.isArray(value)) return chooseSeveral(el, info, value);
    if (value === '') {
      const clear = info.root.querySelector('[aria-label*="clear" i], [class*="clear-indicator" i], [class*="clearIndicator" i]');
      if (clear) press(clear);
      return;
    }
    const last = mute.get(el);
    const sign = signOf(el, info);
    let coded = null;
    mute.set(el, { was: last?.was ?? linesShown([ownPart(el, info)]), value, times: last?.value === value ? last.times + 1 : 1 });
    let all = await open(el);
    const openSign = signOf(el, info);
    let option = fitting(all, value);
    // An offer may only come again for the words it came for.
    const words = [value, ...(known.get(el)?.offers?.some((one) => same(one, value)) ? [known.get(el).query] : [])];
    let wrote = '';
    for (let i = 0; !option && canType(el) && !info.barred && i < words.length; i += 1) {
      wrote = words[i];
      all = await offered(el, info, words[i], all.map(optionName).join('\n'), value);
      option = fitting(all, value);
      if (!option && i === 0 && words.length === 1) note(el, { offers: all.map(optionName).slice(0, 30), query: value });
    }
    if (option) {
      // What it is called there counts for what the page shows only when the page changed
      // to that, or says itself that this one is chosen.
      const [name, was] = [optionName(option), shownIn(el, info)];
      picked.delete(el);
      press(option);
      await comes(() => shownIn(el, info) !== was || (wrote && !isOpen(el)), 500);
      await pause(30);
      await pressesDone();
      // It took the option when it shows something else than what was typed, or closed.
      if (el.value !== wrote || !typing.has(el)) wrote = '';
      const now = shownIn(el, info);
      const code = CODE.exec(now)?.[1];
      const part = now !== '' && (code === undefined ? plain(name).includes(plain(now)) || plain(now).includes(plain(name)) : withCode(code, name));
      // A code alone is that of the option, and of another country with it.
      if (code !== undefined && withCode(code, name)) coded = { name, now, changed: now !== was };
      const says = async () => (await open(el)).filter((one) => isOn(one)).map(optionName).join() === name;
      if (now && !coded && !same(now, name) && ((now !== was && part) || (info.twin && same(info.twin.selectedOptions[0]?.label ?? '', name)) || await says())) picked.set(el, { option: name, shows: now });
    }
    const native = info.twin && [...info.twin.options].find((one) => same(one.label, value));
    if (!option && native) {
      info.twin.value = native.value;
      for (const name of ['input', 'change']) info.twin.dispatchEvent(new Event(name, { bubbles: true }));
    }
    await shut(el);
    // What was typed and led to no choice is taken out again.
    if (wrote && el.value === wrote) {
      type(el, '');
      await shut(el);
    }
    if (coded && shownIn(el, info) === coded.now) {
      const then = signOf(el, info);
      const told = newSign(then, sign, openSign) || (info.twin && same(info.twin.selectedOptions[0]?.label ?? '', coded.name));
      const row = told ? '' : await markedIn(el);
      if (!told) await shut(el);
      if (told || row === coded.name || (coded.changed && !row)) picked.set(el, { option: coded.name, shows: coded.now, sign: signOf(el, info), plain: !told, marked: row !== '', at: Date.now() });
    }
  };
  // The code beside a phone number, such as "+1 United States".
  const dialShown = (dial) => `${text(dial)} ${given(dial)} ${dial.title} ${/iti__([a-z]{2})\b/.exec(dial.innerHTML)?.[1]?.toUpperCase() ?? ''}`.replace(/\s+/g, ' ').trim();
  const chooseDial = async (dial, value) => {
    const [, code, country] = /^\+?(\d*)\s*(.*)$/.exec(value);
    const names = (one) => country && ` ${plain(optionName(one))} `.includes(` ${plain(country)} `);
    const coded = (one) => new RegExp(`\\+\\s?${code}(?!\\d)`).test(optionName(one));
    const all = await open(dial);
    const fits = all.filter(all.some((one) => /\+\s?\d/.test(optionName(one))) ? coded : names);
    const option = fits.length === 1 ? fits[0] : fits.filter(names).length === 1 ? fits.find(names) : null;
    if (option) { press(option); await pause(80); }
    await shut(dial);
    ready();
    return dial.isConnected ? dialShown(dial) : null;
  };
  // Presses a button and waits until it looks as it will.
  const pressed = async (el) => {
    press(el);
    el.blur();
    await pause(80);
    for (let i = 0, was = ''; i < 10 && was !== css(el); i += 1) { was = css(el); await pause(50); }
  };
  // Makes one choice in a drawn field and says what that shows afterwards: the name of
  // an option, '' for none, or for a box whether it is ticked. Null when the page drew the
  // control anew meanwhile: read the form again.
  const choose = async (key, value) => {
    ready();
    touched.add(key);
    const [el] = found.get(key) ?? [];
    if (dials.has(el)) return stuck() ? null : chooseDial(dials.get(el), value);
    const info = drawn.get(el);
    if (el?.multiple && el.isConnected && !stuck()) {
      await chooseSeveral(el, null, [value].flat());
      return el.isConnected ? allChosen(el) : null;
    }
    if (!info || !el.isConnected || stuck()) return null;
    if (info.barred && !info.twin) return chosenIn(el, info);
    if (info.kind === 'box') {
      if (isOn(el) !== (value === true)) press(el);
      await pause(50);
      ready();
      return drawn.has(el) ? isOn(el) : null;
    }
    if (info.kind === 'list') {
      ours.set(key, value);
      await chooseInList(el, info, value);
    }
    else {
      const now = chosenIn(el, info);
      const at = info.all.findIndex((one) => optionName(one) === (value || now) && canPress(one));
      if (at >= 0 && now !== value) {
        // Only the answer itself is ever pressed. What changes tells whether it is chosen.
        const [option, blind, looks] = [info.all[at], unsure(el, info), () => info.all.map(css)];
        const was = looks();
        await pressed(option);
        const then = looks();
        let sure = then[at] !== was[at];
        if (blind && sure) {
          // All alike now: it was chosen, and that took it back.
          const undone = alike(info);
          // Only it changed, so that may have been either way. Pressed once more, a choice
          // stays, and a switch goes back to what it was.
          if (undone || then.every((one, i) => i === at || one === was[i])) {
            await pressed(option);
            sure = css(option) === (undone ? was : then)[at];
          }
        }
        picked.delete(el);
        vague.delete(el);
        if (value && sure) picked.set(el, { option: value, look: css(option) });
        else if (value && blind) vague.set(el, value);
      }
    }
    await pause(30);
    ready();
    return !drawn.has(el) ? null : Array.isArray(value) ? allChosen(el) : chosenIn(el);
  };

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
    if (provider && doc === null && sized(el) && buttonSized(el)) {
      return { part: { el, button: true, name: `a sign-in or autofill button from ${url.host}: never press it` } };
    }
    return { part: { el, signs, pending: doc !== null || (provider && !sized(el)), frame: true, name: `a frame${url ? ` from ${url.host}` : ''}` } };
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
    const seen = { scopes: [], controls: [], buttons: [], choices: [], parts: [], shown: new Set() };
    let at = 0;
    const walk = (scope, shown) => {
      seen.scopes.push(scope);
      if (shown) seen.shown.add(scope);
      for (const el of scope.querySelectorAll('*')) {
        at += 1;
        if (el.matches('button, input[type="submit"], input[type="image"], input[type="button"], [role="button"]')) seen.buttons.push({ el, scope, shown, at });
        else if (el.matches(CONTROLS)) seen.controls.push({ el, scope, shown, at });
        if (el.matches(`${DRAWABLE}, [role="listbox"]`)) seen.choices.push({ el, scope, shown, at });
        else if (looksLikeList(el)) seen.choices.push({ el, scope, shown, at, plain: true });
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
  const ticks = (el) => /^(checkbox|radio)$/.test(typeOf(el));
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
  const required = (el) => el.required || el.getAttribute('aria-required') === 'true' || Boolean(drawn.get(el)?.required);

  // What the page says about whether a field must be filled: a star, or a word for it.
  const STARS = '*\uff0a\u2217\u204e\u2731\u2732\u2733\u273b\u273d\ufe61\u066d';
  const NEEDED = '(?:required|mandatory|obligatoire|erforderlich|pflichtfeld|obligatori[oa]|obbligatorio|obrigat[o\u00f3]rio|verplicht)';
  const SPARED = '(?:optional|if applicable|facultati[fv]e?|freiwillig|opcional|facoltativo|optioneel)';
  const MUST = new RegExp(`^\\s*[${STARS}]|[${STARS}]\\s*[:.?!]?\\s*(?:\\([^)]*\\)\\s*)?$|[:,\\u2013\\u2014-]\\s*${NEEDED}\\W*$|[${STARS}]\\s*[(\\[]?\\s*${NEEDED}|[(\\[]\\s*${NEEDED}\\s*[)\\]]|^\\W*${NEEDED}\\s*([.:\\u2013\\u2014-]|\\W*$)`, 'i');
  const MAY = new RegExp(`[(\\[]\\s*${SPARED}\\b[^)\\]]*[)\\]]|[,:\\u2013\\u2014-]\\s*${SPARED}\\W*$|^\\W*${SPARED}\\W*$`, 'i');
  const ONLY_MARK = new RegExp(`^[\\s(\\[]*(?:[${STARS}]\\s*)*(?:[${STARS}]|${NEEDED})[\\s)\\]${STARS}:]*$`, 'i');
  const ONLY_MAY = new RegExp(`^\\W*${SPARED}\\W*$`, 'i');
  // A mark that a field must be filled beats any that it may be left out.
  const markIn = (said) => (ONLY_MAY.test(said) ? 'may' : MUST.test(said) ? 'must' : MAY.test(said) ? 'may' : '');
  const strongest = (marks) => (marks.includes('must') ? 'must' : marks.includes('may') ? 'may' : '');
  // The same words without the mark.
  const unmarked = (said) => said.replace(new RegExp(`^\\W*${NEEDED}\\s*[.:]\\s*|[${STARS}]\\s*[(\\[]?\\s*${NEEDED}\\s*[)\\]]?|[(\\[]\\s*${NEEDED}\\s*[)\\]]|\\s*[,:\\u2013\\u2014-]\\s*${NEEDED}\\W*$`, 'gi'), ' ')
    .replace(new RegExp(`^[\\s${STARS}]+|[\\s${STARS}]+$|\\s*[${STARS}]+(?=\\s*[:?!.]?$)|\\s*[${STARS}]+(?=\\s*\\([^)]*\\)\\s*$)`, 'g'), '').replace(/\s+/g, ' ').trim();
  // Also a star that only the style of the page draws.
  const drawnMark = (one) => ['::before', '::after'].some((part) => { const { content } = getComputedStyle(one, part); return content && content !== 'none' && content !== 'normal' && markIn(content.replace(/^"|"$/g, '')) === 'must'; });
  const markOf = (nodes) => {
    const marks = new Set();
    for (const node of nodes) {
      marks.add(markIn(node.data));
      if (drawnMark(node.parentElement)) marks.add('must');
    }
    return strongest([...marks]);
  };
  const markOfLabel = (one) => (visible(one) ? ([...one.querySelectorAll('*')].some((inner) => !inner.childElementCount && !text(inner) && visible(inner) && drawnMark(inner)) && 'must') || markOf(textsIn(one).filter((node) => !node.parentElement.closest('select, textarea, button, [role="option"]'))) || markIn(ownText(one)) || (drawnMark(one) ? 'must' : '') : '');
  // The largest part of the page with this question and no other.
  const boxAround = (all) => {
    const area = areaOf(all[0]);
    let box = null;
    for (let at = all[0].parentElement; at && at !== area && !at.matches('form, body'); at = at.parentElement) {
      if (!controlsIn(at).every((one) => all.includes(one))) break;
      if (all.every((one) => at.contains(one))) box = at;
    }
    return box;
  };
  const isChoice = (all) => all.length > 1 || (drawn.get(all[0])?.kind === 'buttons');
  // A mark beside a control, after it on the same line, belongs to it.
  const markAfter = (el, parts, at = parts.findIndex(({ node }) => node === el)) => {
    const next = parts[at + 1];
    if (!next || next.control || !ONLY_MARK.test(next.said)) return null;
    const [own, said] = [(drawn.get(el)?.root ?? el).getBoundingClientRect(), rectOf(next.node)];
    return said.top < own.bottom && said.bottom > own.top && said.left >= own.right - 2 ? next.node : null;
  };
  // `all` are the controls of one question and `nodes` the texts its label was found in.
  const demand = (all, parts, nodes) => {
    const [el] = all;
    const alone = !isTick(el) || all.length === 1;
    const own = alone && !isChoice(all) ? [...el.labels ?? [], ...(drawn.get(el)?.spares ?? []).flatMap((one) => [...one.labels ?? []])] : [];
    const named = [el, isChoice(all) && el.closest('[role="radiogroup"], [role="group"], fieldset')].filter(Boolean)
      .flatMap((one) => (one.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => el.getRootNode().getElementById?.(id))).filter((one) => one && !one.contains(el));
    const marks = [...own, ...named].map(markOfLabel);
    if (alone && !isChoice(all)) marks.push(...[el.getAttribute('aria-label'), el.getAttribute('placeholder')].map((said) => markIn(said ?? '')));
    marks.push(markOf(nodes));
    // Beside the label, in the part of the page that is only this question's.
    const box = boxAround(all);
    const first = parts.findIndex(({ node }) => node === el);
    const after = parts.slice(0, first).findLast((one) => one.control);
    const behind = after && markAfter(after.node, parts);
    const beside = parts.filter(({ node, control }) => !control && !node.parentElement.closest('[role="option"]') && (box?.contains(node)));
    for (let i = first - 1; i >= 0 && !parts[i].control; i -= 1) if (parts[i].node !== behind && ONLY_MARK.test(parts[i].said) && !beside.includes(parts[i]) && nodes.length + own.length && near(parts[i].node, nodes[0] ?? own[0])) beside.push(parts[i]);
    marks.push(...beside.filter(({ said }) => ONLY_MARK.test(said) || (markIn(said) === 'may' && said.length < 40)).map(({ said }) => markIn(said)));
    if (all.some((one) => markAfter(one, parts))) marks.push('must');
    // The title of a group speaks for all in it.
    const group = groupsOf(el)[0];
    const title = group?.querySelector(':scope > legend');
    if (title && visible(title)) marks.push(markOfLabel(title));
    else if (group) marks.push(markIn(nameOf(group)));
    return strongest(marks);
  };
  // Whether two texts stand on one line.
  const near = (a, b) => {
    const [one, two] = [a, b].map((node) => (node.nodeType === Node.TEXT_NODE ? rectOf(node) : node.getBoundingClientRect()));
    return one.top < two.bottom && one.bottom > two.top;
  };
  // What the page says is wrong: with a control, in its own words where it has some.
  const complaint = (all) => {
    const [el] = all;
    const box = boxAround(all);
    const ids = `${el.getAttribute('aria-errormessage') ?? ''} ${el.getAttribute('aria-describedby') ?? ''}`.split(' ').map((id) => id && el.getRootNode().getElementById?.(id)).filter(Boolean);
    const said = [...ids.filter((one) => el.getAttribute('aria-errormessage')?.includes(one.id) || /error|invalid/i.test(`${one.id} ${one.className}`)), ...(box ? box.querySelectorAll('[role="alert"], [class*="error" i], [class*="invalid" i]') : [])]
      .filter((one) => visible(one) && !one.matches(`${CONTROLS}, label`) && !one.querySelector('label') && !controlsIn(one).length
        && (one.matches('[role="alert"]') || ids.includes(one) || [...one.classList].some((name) => /error|invalid/i.test(name) && !name.includes(':')))).map(text).find((one) => one && one.length <= 300) ?? '';
    const marked = all.some((one) => one.getAttribute('aria-invalid') === 'true') || Boolean(box?.matches('[aria-invalid="true"]'));
    const wrong = all.some((one) => one.validity && !one.validity.valid && !one.validity.valueMissing);
    return said || marked || wrong ? said || (wrong && el.validationMessage) || 'marked as wrong' : '';
  };

  // What stands around a field, in the words of the page. `parts` are the texts
  // and controls of one document or shadow root in order, without the labels.
  const GROUP = 'fieldset, [role="group"], [role="radiogroup"]';
  const partsOf = (scope) => {
    const parts = [];
    const walk = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => (roots.has(node.parentNode) || helpers.has(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
    while (walk.nextNode()) {
      const node = walk.currentNode;
      if (roots.has(node)) {
        if (roots.get(node)) parts.push({ node: roots.get(node), control: true });
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.matches(`${CONTROLS}, button`) && node.type !== 'hidden') parts.push({ node, control: true });
      } else if (node.data.trim() && node.parentElement && !node.parentElement.closest('script, style, noscript, select, textarea, button') && visible(node.parentElement)) {
        const label = node.parentElement.closest('label');
        if (!label?.control && !(label && holdsControl(label))) parts.push({ node, said: node.data.replace(/\s+/g, ' ').trim() });
      }
    }
    // What stands where the page took an upload away is still about that one, not the
    // next question.
    for (const el of chosenFiles.keys()) {
      const box = !el.isConnected && besideFile(el);
      const last = box ? parts.findLastIndex(({ node }) => box.contains(node)) : -1;
      if (last >= 0 && !controlsIn(box).some(counts)) parts.splice(last + 1, 0, { node: box, control: true });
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
    const area = groups[0] ?? formOf(el) ?? el.getRootNode();
    const same = ({ node }) => typeOf(node) === typeOf(el) && (typeOf(el) === 'checkbox' || (node.name === el.name && !drawn.has(el)));
    let at = parts.findIndex(({ node }) => node === el);
    // A word about one option stands between it and the next.
    const aside = (i, a, b) => !parts[i].control && (parts[i].node.parentElement.closest('small, [class*="desc" i], [class*="hint" i], [class*="help" i]') !== null || (Boolean(a?.name) && a.name === b?.name));
    const controlBefore = (i) => { let j = i - 1; while (j >= 0 && !parts[j].control) j -= 1; return j; };
    for (let to = controlBefore(at); to >= 0 && same(parts[to]) && area.contains(parts[to].node) && parts.slice(to + 1, at).every((one, i) => aside(to + 1 + i, parts[to].node, parts[at].node)); to = controlBefore(at)) at = to;
    const first = parts[at]?.node;
    const run = [];
    for (let i = at; i < parts.length && (!parts[i].control || (same(parts[i]) && area.contains(parts[i].node))); i += 1) if (parts[i].control) run.push(parts[i].node);
    const said = [];
    const other = partOf(parts[controlBefore(at)]?.node, el);
    while (at > 0 && !parts[at - 1].control && area.contains(parts[at - 1].node) && !other?.contains(parts[at - 1].node)) said.unshift(parts[at -= 1].said);
    const before = said.join(' ');
    return { first, run, question: short([...groups.map(nameOf).filter((name) => name && !before.replace(/\s/g, '').includes(name.replace(/\s/g, ''))).reverse(), before].join(' ').trim()) };
  };
  // What is worked out once for each reading.
  let once = new Map();
  const remember = (what, node, make) => {
    if (!once.has(what)) once.set(what, new Map());
    const all = once.get(what);
    if (!all.has(node)) all.set(node, make());
    return all.get(node);
  };
  const controlsIn = (one) => {
    const own = [...one.querySelectorAll(CONTROLS)].filter((el) => el.type !== 'hidden' && !helpers.has(el));
    const more = [...drawn.keys()].filter((el) => !own.includes(el) && one.contains(el));
    return more.length ? [...own, ...more].sort(inOrder) : own;
  };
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
  const isTick = (el) => Boolean(el) && ticks(el);
  const ownLabel = (el) => { const said = labelOf(el); return said === el.name || PROMPT.test(said) ? '' : said; };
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
      if (node.nodeType !== Node.ELEMENT_NODE || helpers.has(node) || node.matches('script, style, noscript, template')) return;
      if (roots.has(node)) {
        if (roots.get(node) && visible(node)) add({ el: roots.get(node), control: true });
        return;
      }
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
      for (let i = last + 1; i < items.length && (!items[i].control || typeOf(items[i].el) === typeOf(next.el)); i += 1) if (items[i].control) last = i;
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
  // right before it, first within the parts that hold no other control. `near` alone
  // takes no text from outside these. It comes with the texts it was found in.
  const blockOf = (node) => {
    let block = node.parentElement;
    while (block.parentElement && /^inline/.test(getComputedStyle(block).display)) block = block.parentElement;
    return block;
  };
  const NOTHING = { said: '', nodes: [] };
  const sayAll = (all) => ({ said: all.map(({ said }) => said).join(' ').slice(0, 300), nodes: all.map(({ node }) => node) });
  // A heading over more than this one question is a title of all of them.
  const headsMore = (all, parts, nodes) => {
    if (!nodes.length || !nodes.every((node) => node.parentElement.closest(HEADING))) return false;
    const from = parts.findIndex(({ node }) => node === all[0]);
    for (const { node, control } of parts.slice(from)) {
      if (!control && node.parentElement.closest(HEADING)) return false;
      if (control && !node.matches('button') && !all.includes(node)) return true;
    }
    return false;
  };
  // What stands before a control, up to the control before that, less its mark.
  const textsBefore = (el, parts) => {
    const at = parts.findIndex(({ node }) => node === el);
    const before = [];
    for (let i = at - 1; i >= 0 && !parts[i].control; i -= 1) before.unshift(parts[i]);
    const other = parts[at - 1 - before.length]?.node;
    const mark = other && markAfter(other, parts);
    return { before: before.filter(({ node }) => node !== mark), other };
  };
  // What stands in a part around the control before is not about this one.
  const partOf = (other, el) => {
    let at = other ?? null;
    while (at?.parentElement && !at.parentElement.contains(el)) at = at.parentElement;
    return at;
  };
  const foundLabel = (el, parts, near = false) => {
    const heads = headsOf(el);
    if (heads.length && !near) {
      const apart = over(el);
      const own = heads.filter((head) => !apart.includes(head));
      if (own.length) return { said: own.map(text).join(': '), nodes: own.flatMap(textsIn) };
    }
    const { before, other: last } = textsBefore(el, parts);
    const area = formOf(el) ?? el.getRootNode();
    const other = partOf(last, el);
    const close = before.filter(({ node }) => area.contains(node) && !other?.contains(node) && !node.parentElement.closest('nav, [role="tablist"]'));
    for (let box = (drawn.get(el)?.root ?? el).parentElement; box && box !== area && controlsIn(box).length === 1; box = box.parentElement) {
      // A heading in a part with nothing but this control and its hint is its title.
      const inside = close.filter(({ node }) => box.contains(node) && (!node.parentElement.closest(HEADING) || !box.matches(BOX)));
      const title = inside.filter(({ node }) => node.parentElement.closest(HEADING));
      const last = title.at(-1)?.node.parentElement.closest(HEADING);
      if (last) return sayAll(title.filter(({ node }) => last.contains(node)));
      if (inside.some(({ said }) => !ONLY_MARK.test(said))) return sayAll(inside);
    }
    if (near) return NOTHING;
    const end = close.findLast(({ said }) => !ONLY_MARK.test(said));
    if (!end) return { said: heads.map(text).join(': '), nodes: heads.flatMap(textsIn) };
    // From its bold label on, with a hint after that.
    const titles = boldTitles(el.getRootNode());
    const label = close.findLastIndex(({ node, said }) => !ONLY_MARK.test(said) && Number(getComputedStyle(node.parentElement).fontWeight) >= 600 && !titles.some((one) => one.el.contains(node)) && !node.parentElement.closest(HEADING));
    if (label >= 0) return sayAll(close.slice(label));
    const block = blockOf(end.node);
    const got = sayAll(block.contains(el) ? [end] : close.filter(({ node }) => block.contains(node)));
    return headsMore([el], parts, got.nodes) ? NOTHING : got;
  };
  // The question over radio buttons, boxes or drawn ones: the name of a group that is
  // only theirs, or else the text above them, with what says how to answer.
  const TELLS = /^\W*(please )?(select|choose|check|tick|pick|mark)\b.{0,80}$/i;
  const setLabel = (all, parts) => {
    const [el] = all;
    const only = (one) => controlsIn(one).every((other) => all.includes(other));
    const group = groupsOf(el)[0];
    const legend = group && only(group) && group.querySelector(':scope > legend');
    if (legend && text(legend)) return { said: text(legend), nodes: textsIn(legend) };
    if (group && only(group) && given(group)) return { said: given(group), nodes: [] };
    const carried = (drawn.get(el)?.spares ?? []).filter(labelsOf);
    if (carried.length) return { said: carried.map(labelsOf).join(' '), nodes: carried.flatMap((one) => [...one.labels]).flatMap(textsIn) };
    const area = formOf(el) ?? el.getRootNode();
    const { before: texts, other: last } = textsBefore(el, parts);
    const other = partOf(last, el);
    const before = texts.filter(({ node }) => area.contains(node) && !other?.contains(node));
    const says = (some) => some.some(({ said }) => !ONLY_MARK.test(said) && !TELLS.test(said));
    for (let box = el.parentElement; box && box !== area && only(box); box = box.parentElement) {
      const inside = before.filter(({ node }) => box.contains(node));
      if (!says(inside)) continue;
      if (inside.map(({ said }) => said).join(' ').length <= 300) return sayAll(inside);
      const block = blockOf(inside.find(({ said }) => !ONLY_MARK.test(said)).node);
      return sayAll(inside.filter(({ node }) => block.contains(node)));
    }
    let from = before.findLastIndex(({ said }) => !ONLY_MARK.test(said) && !TELLS.test(said));
    // Only what says how to answer may still carry the mark.
    if (from < 0) return { said: '', nodes: before.map(({ node }) => node) };
    const block = blockOf(before[from].node);
    while (from > 0 && block.contains(before[from - 1].node)) from -= 1;
    const got = sayAll(before.slice(from));
    return headsMore(all, parts, got.nodes) ? NOTHING : got;
  };
  // Words that only say how to give a file, and those that say what it fills.
  const ATTACHES = /\b(attach(ed)?|upload(ed)?|choose|browse|select|add|pick|drag|drop|replace|change|new|an?|the|your|or|and|to|here|files?|documents?|from|computer|device|click|dropbox|google drive|onedrive|enter manually|paste|accepted|supported|types?|formats?|max(imum)?|size|\d+ ?[mk]b|pdf|docx?|txt|rtf|odt|pages|it|this|no|chosen|selected|yet)\b/gi;
  const says = (said) => /\p{L}{2}/u.test(said.replace(ATTACHES, ' '));
  const AUTOFILL = /\bauto ?(fill|complete)|pre ?fill|\bfill (in|out)\b|\bimport\b|save (you )?time|apply faster/;
  // The part of the page around an upload with no other control that shows. Another
  // upload counts also when it is hidden, unless `shared`.
  const counts = (one) => visible(one) || drawn.has(one);
  const spotOf = (el, from = el, shared = false) => {
    let box = from;
    while (box.parentElement && !box.parentElement.matches('form, body') && !controlsIn(box.parentElement).some((one) => one !== el && (one.type === 'file' ? !shared : counts(one)))) box = box.parentElement;
    return box;
  };
  // An upload named only by its button has its name above: a title, or else the words
  // right before it.
  const uploadLabel = (el, parts) => {
    // What is pressed within a label is no part of the name.
    const inLabel = el.labels?.[0]?.querySelector('a, button, [role="button"]') ? textsIn(el.labels[0]).filter((node) => !node.parentElement.closest('a, button, [role="button"]')).map(({ data }) => data.trim()).join(' ') : '';
    const own = says(inLabel) ? inLabel : labelsOf(el) || given(el) || hostLabel(el.getRootNode().host);
    if (says(own) && !/^\W*(attach|upload|choose|browse|select|add|drag|drop)\b/i.test(own)) return { said: own, nodes: [] };
    const spot = spotOf(el, el, spotOf(el) === el);
    const group = groupsOf(el)[0];
    if (!says(own) && group && spot.contains(group) && says(nameOf(group))) return { said: nameOf(group), nodes: [] };
    const at = parts.findIndex(({ node }) => node === el);
    const before = [];
    for (let i = at - 1; i >= 0 && (!parts[i].control || parts[i].node.matches('button')); i -= 1) if (!parts[i].control && spot.contains(parts[i].node)) before.unshift(parts[i]);
    const words = before.filter(({ node, said }) => says(said) && !node.parentElement.closest('a, [role="button"]'));
    // A label that says how to give it may have the plain name over it, with its mark.
    if (says(own)) {
      const name = words.find(({ said }) => plain(own).endsWith(plain(unmarked(said))));
      return name ? sayAll(before.filter(({ node }) => blockOf(name.node).contains(node))) : { said: own, nodes: [] };
    }
    const title = words.findLast(({ node }) => node.parentElement.closest(`${HEADING}, label, legend, [class*="label" i], [class*="title" i]`) || Number(getComputedStyle(node.parentElement).fontWeight) >= 600) ?? words.at(-1);
    if (title) { const block = blockOf(title.node); return sayAll(before.filter(({ node }) => block.contains(node))); }
    const headed = [...spot.querySelectorAll(HEADING)].find((one) => visible(one) && says(text(one)));
    const button = headed ?? buttonFor(el);
    if (button && says(text(button))) return { said: text(button), nodes: textsIn(button) };
    const got = foundLabel(el, parts);
    if (says(got.said)) return got;
    const around = [...spot.querySelectorAll('button, a, [role="button"], p, span, div')].filter(visible).map(text).find((said) => said.length <= 120 && says(said));
    return around ? { said: around, nodes: [] } : { said: own || el.name || '', nodes: [], unlabelled: true };
  };
  // Whether anything in the own part of an upload, or right before it, has a star. What says
  // what a star means has none, and neither has "*.pdf".
  const EXPLAINS = /\b(fields?|questions?|items?|marked|asterisk|indicates?|denotes?|means|felder|champs|campos|velden)\b/i;
  // One such as "* Required" says so too, unless it stands beside or under the name of this
  // upload, in its own part.
  const LEGEND = new RegExp(`^\\W*[${STARS}]\\W*(is |are )?${NEEDED}\\W*$`, 'i');
  const starred = (el, parts, nodes) => {
    const spot = spotOf(el, el, spotOf(el) === el);
    const at = parts.findIndex(({ node }) => node === el);
    const over = parts.slice(0, at).findLastIndex((one) => one.control && !one.node.matches('button'));
    const behind = over >= 0 && markAfter(parts[over].node, parts);
    const named = [...nodes, ...[...el.labels ?? []].flatMap(textsIn)];
    const legend = ({ node, said }) => LEGEND.test(said) && !(spot.contains(node) && (!named.length || named.some((one) => near(node, one) || one.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)));
    const words = parts.filter(({ node, control }, i) => !control && (spot.contains(node) || (i > over && i < at && node !== behind))).filter((part) => !EXPLAINS.test(part.said) && !legend(part));
    return words.some(({ node, said }) => new RegExp(`[${STARS}](?!\\.\\w)`).test(said) || drawnMark(node.parentElement)) || [spot, ...spot.querySelectorAll('*')].some((one) => !one.childElementCount && visible(one) && !one.matches('select, option, textarea') && drawnMark(one));
  };
  // The button that opens a hidden upload with nothing to press in its own part: the only
  // one for it in the form, or as many as there are such uploads, in the same order.
  const GIVES = /\b(attach|upload|browse|choose|select|add|drop)\b.*\b(files?|resume|cv|curriculum|letter|documents?)\b/;
  const buttonFor = (el) => {
    const area = formOf(el) ?? el.getRootNode();
    return remember('uploadButtons', area, () => {
      const [files, others] = [[], []];
      for (const one of area.querySelectorAll('input[type="file"]')) (atHand(one) ? others : files).push(one);
      const buttons = [...area.querySelectorAll('a, button, [role="button"]')].filter((one) => visible(one) && !leads(one) && GIVES.test(plain(text(one) || given(one))) && !purpose(one).other && !/\b(auto ?fill|with|import)\b/.test(plain(text(one)))
        && !others.some((other) => spotOf(other, other, true).contains(one)));
      return new Map(files.length === buttons.length ? files.map((one, i) => [one, buttons[i]]) : []);
    }).get(el);
  };
  // Whether a person can reach an upload: by itself, or by the button, label or area
  // for it when the control itself is hidden.
  const reachable = (el) => atHand(el) || Boolean(buttonFor(el));
  const atHand = (el) => inSight(el) || [...el.labels ?? []].some((one) => visible(one) && text(one))
    || [...spotOf(el, el, true).querySelectorAll('button, a, [role="button"], [tabindex], [class*="drop" i], [class*="upload" i]')].some((one) => visible(one) && /attach|upload|browse|choose|select|drag|drop|resume|\bcv\b|file/.test(plain(text(one) || given(one))));
  // The part around an upload, also once the page took the control away.
  const besideFile = (el, shared) => {
    const left = el.isConnected ? el : uploadsRead.get(el)?.path.find((one) => one !== el && one.isConnected);
    return left && (left.matches('form, body') ? left : spotOf(el, left, shared));
  };
  // What stands between this upload and the next control, where a form has no parts.
  const partsBeside = (el) => {
    const own = besideFile(el, true);
    const all = own ? [own] : [];
    for (let at = own?.nextElementSibling; at && !own.matches('form, body') && !at.matches(`${CONTROLS}, label, ${HEADING}`) && !controlsIn(at).some((one) => one.type === 'file' || counts(one)); at = at.nextElementSibling) all.push(at);
    return all;
  };
  const splitLines = (said) => said.split('\n').map((one) => one.replace(/\s+/g, ' ').trim()).filter(Boolean);
  // Each piece of text on its own, also in a part that does not show now.
  const piecesOf = (box) => {
    const [walk, all] = [document.createTreeWalker(box, NodeFilter.SHOW_TEXT), []];
    while (walk.nextNode()) if (!walk.currentNode.parentElement?.closest('script, style, noscript, option')) all.push(...splitLines(walk.currentNode.data));
    return all;
  };
  // The names the browser shows in an upload.
  const filesShown = (el) => (el.isConnected && inSight(el) ? [...el.files].map((one) => one.name) : []);
  // What the page says beside an upload, in its own part.
  const linesBeside = (el, uploads) => {
    // A part that has taken in that of another upload is shared.
    const own = uploads.some((one) => one !== el && besideFile(one) && besideFile(el)?.contains(besideFile(one))) ? null : besideFile(el);
    const all = own && partsBeside(el)[0] === own ? partsBeside(el) : [own];
    return [...all.flatMap((one) => (!one?.isConnected ? [] : one.getClientRects().length ? splitLines(one.innerText ?? '') : piecesOf(one))), ...filesShown(el), ...[...nameBoxes].filter(([, file]) => file === el).map(([box]) => box.value).filter(Boolean)].slice(0, 60);
  };
  // The lines of the page, but for long ones, choices and what frames every page.
  const linesShown = (scopes) => {
    const lines = [];
    for (const scope of scopes) {
      const walk = document.createTreeWalker(scope.body ?? scope, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      let [line, block] = ['', null];
      const end = () => { if (line) lines.push(line); line = ''; block = null; };
      while (walk.nextNode()) {
        const node = walk.currentNode;
        if (node.nodeType === Node.ELEMENT_NODE) {
          if (node.localName === 'br' || !/^(inline|contents|none)/.test(getComputedStyle(node).display)) end();
          if ((nameBoxes.has(node) || (node.readOnly && /[^\s.]\.(pdf|docx?|rtf|txt|odt|pages)$/i.test(node.value))) && node.value && visible(node)) { end(); lines.push(node.value); }
          if (node.type === 'file' && node.files?.length) { end(); lines.push(...filesShown(node)); }
        } else if (node.data.trim() && node.parentElement && !node.parentElement.closest('script, style, noscript, select, textarea, datalist, [role="listbox"], nav, footer') && visible(node.parentElement)) {
          if (block !== blockOf(node)) end();
          line = `${line} ${node.data}`.replace(/\s+/g, ' ').trim();
          block = blockOf(node);
        }
      }
      end();
    }
    return lines.filter((one) => one.length <= 200).slice(0, 1500);
  };
  // What shows that a file is still on its way: a bar below its end, a part that says it
  // is busy, or something that really moves. What a class is called says nothing.
  const WORKING = 'progress, [role="progressbar"], [aria-busy="true"]';
  const moving = (box) => [...box.getAnimations({ subtree: true }).filter((one) => one.playState === 'running' && one.effect?.getComputedTiming().activeDuration > 0).map((one) => one.effect.target), ...[...box.querySelectorAll('animate, animateTransform')].map((one) => one.closest('svg'))].filter(Boolean);
  const full = (one) => Number(one.getAttribute('aria-valuenow') ?? one.getAttribute('value') ?? NaN) >= Number(one.getAttribute('aria-valuemax') ?? (one.localName === 'progress' ? one.max : 100));
  const turning = (el) => new Map(partsBeside(el).flatMap((box) => [...(box.matches(WORKING) ? [box] : []), ...box.querySelectorAll(WORKING), ...moving(box)]).filter((one) => inSight(one) && !(one.matches('progress, [role="progressbar"]') && full(one))).map((one) => [one, one.cloneNode().outerHTML]));
  // Not so what turned there already before the file.
  const working = (el, uploads = []) => [...turning(el)].some(([one, looks]) => chosenFiles.get(el)?.was.get(one) !== looks && !uploads.some((other) => other !== el && besideFile(other)?.contains(one)));
  // What the page marks as wrong with an upload.
  const refuses = (el, uploads) => {
    const own = el.isConnected ? complaint([el]) : '';
    if (own) return own;
    const wrong = (one) => one.matches('[role="alert"], [aria-invalid="true"]') || [...one.classList].some((name) => /error|invalid/i.test(name) && !name.includes(':'));
    const said = [besideFile(el), ...partsBeside(el)].filter((box) => box && !box.matches('form, body')).flatMap((box) => [box, ...box.querySelectorAll('*')])
      .find((one) => wrong(one) && visible(one) && text(one) && !one.matches(`${CONTROLS}, label`) && !controlsIn(one).length && !uploads.some((other) => other !== el && besideFile(other)?.contains(one)));
    return said ? text(said).slice(0, 300) : '';
  };
  // Gives the page a moment with a file that was just chosen.
  const settled = async () => {
    const last = Math.max(0, ...[...chosenFiles.values()].map(({ at }) => at));
    for (const end = last + 5000; Date.now() < end && (Date.now() - last < 300 || [...chosenFiles.keys()].some((el) => working(el)));) await pause(100);
  };
  const digests = new WeakMap(); // a file → its digest, worked out before the page is read
  const filesIn = (el) => (el.isConnected ? [...el.files] : []);
  const fateOf = (el, uploads) => {
    const files = filesIn(el).map((one) => ({ name: one.name, digest: digests.get(one) }));
    const wrong = refuses(el, uploads);
    const passed = [...chosenFiles.get(el)?.passed ?? []];
    return {
      files, beside: linesBeside(el, uploads), ...(passed.length && { passed }), ...(working(el, uploads) && { working: true }),
      ...(wrong && { [chosenFiles.has(el) || files.length ? 'invalid' : 'complaint']: wrong }),
    };
  };
  // What a field is called, less its mark, and the texts that was found in.
  // `unlabelled` when the page shows no words for it.
  const titled = (el, all, parts) => {
    const by = el.name ?? '';
    if (el.type === 'file') return uploadLabel(el, parts);
    if (typeOf(el) === 'radio') {
      const got = setLabel(all, parts);
      return got.said ? got : { said: by || el.id, nodes: [], unlabelled: true };
    }
    const own = labelOf(el);
    const hint = el.getAttribute('placeholder');
    const byHint = Boolean(hint) && own === hint && !labelsOf(el) && !given(el);
    if (typeOf(el) === 'checkbox' || (own && own !== by && !byHint)) return { said: own, nodes: [], unlabelled: own === by };
    const got = foundLabel(el, parts, byHint && !PROMPT.test(hint));
    return got.said ? got : { said: own, nodes: [], unlabelled: own === by || PROMPT.test(own) };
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
  // A title over an "Add" button with no field yet ends with that button, or with the
  // part that holds both.
  const fieldless = (one) => remember('fieldless', one, () => {
    if (!TOPIC.test(plain(text(one)))) return null;
    const after = [...one.getRootNode().querySelectorAll(`${CONTROLS}, button, [role="button"], ${HEADING}`)].filter((other) => other !== one && other.type !== 'hidden' && !one.contains(other) && visible(other)
      && one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING)[0];
    if (!after?.matches('button, [role="button"], input[type="button"]') || !addsRow(after)) return null;
    let both = one;
    while (!both.contains(after)) both = both.parentElement;
    return { button: after, part: both.matches('form, body') ? null : both };
  });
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
      && !(until && until.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
      && !(fieldless(one) && el !== fieldless(one).button && !fieldless(one).part?.contains(el)))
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
    const choice = (one) => Boolean(one) && (typeOf(one) === 'select' || isTick(one));
    return choice(before.filter((one) => !button(one)).at(-1)) || (said && before.some(choice)) ? 'answer' : '';
  };
  const untouched = (el) => (el.localName === 'select' ? [...el.options].every((o, i, all) => o.selected === (all.some((one) => one.defaultSelected) ? o.defaultSelected : i === 0))
    : isTick(el) ? el.checked === el.defaultChecked : el.value === el.defaultValue);
  // The pattern of a date that a text box shows inside.
  const DATES = /\b(mm|dd|yyyy)[/.\- ]+(mm|dd|yyyy|yy)\b/i;
  // A round or square mark that is drawn instead of the control has a label that shows.
  const shows = (el) => visible(el) || (isTick(el) && [...el.labels ?? []].some((one) => one.control === el && visible(one) && text(one)));
  // Marks that stand for all fields: stars that mean "optional", a line that says that
  // all are needed, and a form that marks only what may be left out.
  const settleMarks = (fields, marks, scopes) => {
    const said = scopes.map((scope) => (scope.body ?? scope.host)?.innerText ?? '').join('\n');
    if (new RegExp(`[${STARS}]\\W{0,3}(=|(indicates?|denotes?|means?|marks?|signif(?:y|ies))\\b)\\s*(that )?(an? |the )?(field |question |it )?(is |are )?${SPARED}`, 'i').test(said)) {
      for (const f of fields) if (marks.get(f).mark === 'must' && !marks.get(f).byCode) [f.required, marks.get(f).mark] = [false, 'may'];
    }
    const asked = fields.filter((f) => f.visible && !['file', 'checkbox'].includes(f.type));
    const may = asked.filter((f) => marks.get(f).mark === 'may');
    const rest = !fields.some((f) => marks.get(f).mark === 'must' || marks.get(f).byCode) && may.length >= 2 && may.length * 3 >= asked.length;
    if (!rest && !/(?<!\bnot )\ball (of )?(the |these )?(fields|questions|items)( below| here| on this (page|form))? (are|is) (required|mandatory)/i.test(said)) return;
    for (const f of fields) if (f.visible && !['checkbox', 'file'].includes(f.type) && marks.get(f).mark !== 'may' && !/\b(optional|voluntar(y|ily))\b/i.test(f.section ?? '')) f.required = true;
  };
  const submits = (el) => ['onchange', 'oninput', 'onblur'].some((name) => /submit/i.test(el.getAttribute(name) ?? '')
    || /submit/i.test(el.form?.getAttribute(name) ?? ''));
  const digest = async (file) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');

  // A field that only robots would fill: it says so, or nobody can see it although the
  // page hides that.
  const NOT_FOR_PEOPLE = /\b(leave|keep) (this|the) (field |box |input )?(blank|empty)\b(?! (if|unless|when))|\bif you( ar|')?r?e? (a )?(human|not a (ro)?bot)\b|\b(do not|don't) (fill|complete|enter|write)\b.{0,30}\b(human|robots?|bots?|spam|this field)\b|honey ?pot/i;
  const forRobots = (el, said, unlabelled) => {
    // Where a challenge puts its answer.
    if (/^(g-recaptcha|h-captcha|cf-turnstile)-response/.test(el.name || el.id)) return true;
    if (NOT_FOR_PEOPLE.test(said) || /honey-?_?pot/i.test(`${el.name} ${el.id} ${el.getAttribute('class') ?? ''}`)) return true;
    return unlabelled === true && /(^|[_-])hp([_-]|$)/i.test(`${el.name} ${el.id}`.trim());
  };
  // A control that nobody can see still counts when it stands behind something a person
  // presses for it: its label, what is drawn for it, or a part of its own.
  const stands = (el) => drawn.has(el) || [...el.labels ?? []].some((one) => inSight(one) && text(one))
    || ((isTick(el) || el.localName === 'select') && [el.parentElement, el.parentElement?.parentElement].some((one) => one && !one.matches('form, body') && inSight(one) && one.clientHeight >= 8 && controlsIn(one).every((other) => other === el)));
  const outOfSight = (el, unlabelled) => (visible(el) ? !inSight(el) && !stands(el) : unlabelled === true && !isTick(el) && el.localName !== 'select');
  // A résumé button whose control only exists once it is pressed, which is for the
  // person, and the sections whose rows an "Add" button makes.
  const uploadButtons = (seen, fields) => {
    if (fields.some((f) => f.type === 'file' && !f.autofill && RESUME.test(plain(f.label, f.key)))) return [];
    return seen.buttons.filter(({ el, shown }) => shown && visible(el) && formAround(el) && !purpose(el).other && !/\b(submit|with|autofill)\b/.test(plain(text(el))))
      .filter(({ el }) => { const said = plain(text(el) || given(el)); return RESUME.test(said) && /attach|upload|browse|choose|select|add/.test(said); }).slice(0, 1);
  };
  const CALENDAR = /\b(date ?(time ?)?picker|calendar|flatpickr|pikaday)\b/;
  // A calendar that is open: days in a grid, up to what is only its own.
  const monthsSeen = new Map(); // a key → { value, lines }: the words on its calendar for that value
  // Its buttons are its own, however many it has.
  const wordy = (one) => textsIn(one).filter((node) => !node.parentElement.closest('button, a, [role="button"], select')).reduce((n, { data }) => n + data.trim().length, 0);
  const calendarsIn = (scopes) => {
    const grids = scopes.flatMap((scope) => [...scope.querySelectorAll('table, [role="grid"], [class*="calendar" i], [class*="picker" i], [class*="days" i]')])
      .filter((one) => visible(one) && !one.querySelector('input:not([type="number"]), textarea') && new Set([...one.querySelectorAll('*')].filter((cell) => !cell.childElementCount && /^\s*\d{1,2}\s*$/.test(cell.textContent)).map((cell) => Number(cell.textContent))).size >= 28);
    return grids.filter((one) => !grids.some((other) => other !== one && other.contains(one))).map((one) => {
      let box = one;
      for (let at = box.parentElement; at && !at.matches('form, body') && !at.querySelector('input:not([type="number"]), textarea, [role="combobox"], label') && !(wordy(at) > wordy(one) + 60); at = at.parentElement) box = at;
      return box;
    });
  };
  const wordsOn = (box) => [...[...box.querySelectorAll('select')].map((one) => one.selectedOptions[0]?.label ?? ''), ...[...box.querySelectorAll('input[type="number"]')].map((one) => one.value), ...piecesOf(box).filter((one) => !/^\d{1,2}$/.test(one))].filter(Boolean).slice(0, 40);
  const TOPIC = /experience|employment|work history|education|school|degree|certificat|licen[cs]e|qualification|language|reference|skill|project|position|\bjobs?\b/;
  const ADDS = /^(add|new)\b/;
  const addsRow = (el) => {
    const said = text(el) || el.value || given(el);
    return (ADDS.test(plain(said).replace(/^[^\p{L}]+/u, '')) || said.trim() === '+') && !/file|attach|document|resume|\bcv\b|letter|upload/.test(plain(said));
  };
  // Also a link that leads nowhere.
  const addsHere = (seen) => [...seen.buttons, ...[...seen.shown].flatMap((scope) => [...scope.querySelectorAll('a[href]')]).filter((el) => /^(#|javascript:|$)/i.test(el.getAttribute('href')) && !el.matches('[role="button"]')).map((el) => ({ el, shown: true }))];
  const sectionsToAdd = (seen, fields) => addsHere(seen).filter(({ el, shown }) => shown && visible(el) && formAround(el) && addsRow(el)).flatMap(({ el }) => {
    const said = text(el) || el.value || given(el);
    const path = pathOf(el);
    const about = (one) => one && TOPIC.test(plain(text(one)));
    // The heading it stands under, and the words beside it.
    const heading = headingsOf(el).filter(({ box }) => !box || path.includes(box)).at(-1)?.one;
    const block = blockOf(el.firstChild ?? el);
    const beside = [...block.querySelectorAll('*')].find((one) => !one.contains(el) && !el.contains(one) && visible(one) && about(one) && text(one).length <= 120 && !holdsControl(one));
    const words = said.replace(/^\W*(add|new)\b\s*(an?|another|new|more)?\s*/i, '');
    const parts = [beside, about(heading) && heading].filter(Boolean);
    const title = parts.length ? text(parts[0]) : TOPIC.test(plain(words)) ? words : '';
    if (!title) return [];
    // Not once a row is there. The next title of its level ends the part.
    const under = (one) => {
      const [at, over] = [pathOf(one), headingsOf(one)];
      const i = over.findIndex(({ one: other, box }) => other === heading && (!box || at.includes(box)));
      return i >= 0 && !over.slice(i + 1).some(({ level }) => level <= over[i].level);
    };
    if (heading && fields.some((f) => f.visible && f.type !== 'file' && under(found.get(f.key)[0]))) return [];
    return [{ label: unmarked(title).slice(0, 120), required: parts.some((one) => markOfLabel(one) === 'must') || markIn(words) === 'must' }];
  }).filter((one, i, all) => all.findIndex((other) => other.label === one.label) === i);

  // The page may draw itself anew whenever something is waited for. So all that takes time
  // comes first, and then the page is looked at and judged in one piece (readAll).
  const inspect = async () => {
    await pressesDone();
    await settled();
    const glance = () => {
      const seen = look();
      if (guarding) seen.scopes.forEach(cover);
      once = new Map();
      draw(seen);
      return seen;
    };
    glance();
    await lookAgain();
    for (let i = 0; i < 5; i += 1) {
      const seen = glance();
      const uploads = [...new Set([...seen.controls.map(({ el }) => el).filter((el) => el.type === 'file'), ...chosenFiles.keys()])];
      const files = uploads.flatMap(filesIn).filter((one) => !digests.has(one));
      if (!files.length) return readAll(seen, uploads);
      await Promise.all(files.map(async (one) => digests.set(one, await digest(one))));
    }
    throw new Error('The page keeps changing the files it holds while they are read. Wait a moment and run tapjobForm.inspect() again. If it goes on, report allSectionsChecked: false.');
  };
  // Nothing in here waits.
  const readAll = (seen, uploads) => {
    for (const key of touched) tries.set(key, (tries.get(key) ?? 0) + 1);
    touched.clear();
    const { scopes, controls } = seen;
    const calendars = calendarsIn(scopes);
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
    // Boxes of one run have one `group`.
    const around = new Map(scopes.map((scope) => [scope, partsOf(scope)]));
    const runs = [];
    let index = 0;
    // What must be answered, is empty, and cannot be: the page switched it off.
    const away = new Set();
    const switchedOff = (el, scope, parts) => {
      const all = el.type === 'radio' && el.name ? controls.filter((c) => c.scope === scope && c.el.type === 'radio' && c.el.name === el.name).map((c) => c.el) : [el];
      // A list the page draws hides its box then, and shows beside it what is chosen.
      const list = el.localName === 'input' && el.matches(LIST);
      const held = isTick(el) ? all.some((one) => one.checked) : el.value !== '' || (list && shownIn(el, { root: rootOf(el, controls.map((one) => one.el)) }) !== '');
      const names = [...el.labels ?? [], ...(el.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => el.getRootNode().getElementById?.(id))];
      if (held || !all.every((one) => one.disabled) || !(all.some(shows) || (list && names.some((one) => one && visible(one))))) return;
      const { said, nodes, unlabelled } = titled(el, all, parts);
      if (!unlabelled && said && (all.some(required) || demand(all, parts, nodes) === 'must')) away.add(unmarked(said) || said);
    };
    // How the page marks each: `must`, `may` or not at all, and what the code says.
    const marks = new Map();
    for (const { el, scope, shown } of controls) {
      const named = groups.get(scope);
      index += 1;
      // An upload that is switched off is still there: report it as out of reach.
      const info = drawn.get(el);
      const off = el.disabled && !info?.barred;
      if (skip.includes(typeOf(el)) || calendars.some((one) => one.contains(el))) continue;
      if (off && el.type !== 'file') {
        if (shown) switchedOff(el, scope, around.get(scope));
        continue;
      }
      const [parts, type] = [around.get(scope), typeOf(el)];
      if (type === 'radio' && !info && named.has(el.name || el)) continue;
      const all = type === 'radio' && el.name && !info ? controls.filter((c) => c.scope === scope && c.el.type === 'radio' && c.el.name === el.name && !drawn.has(c.el)).map((c) => c.el) : [el];
      const { said, nodes, unlabelled } = titled(el, all, parts);
      const name = type === 'radio' && !info ? el.name : el.id || el.name || info?.spares.map((one) => one.name || one.id).find(Boolean);
      const field = {
        key: unique(name, index), label: unlabelled ? said : unmarked(said) || said, type,
        required: false, visible: shown && (el.type === 'file' ? reachable(el) : all.some(shows)) && !off, submitsForm: all.some(submits),
      };
      // Nobody is asked to look at what only the page or a robot fills in.
      const forText = !info && !['radio', 'checkbox', 'file'].includes(type);
      if (forText && forRobots(el, `${field.label} ${text([...el.labels ?? []][0])}`, unlabelled)) Object.assign(field, { visible: false, waits: 'trap' });
      else if (!info && type !== 'file' && all.every((one) => outOfSight(one, unlabelled))) Object.assign(field, { visible: false, look: true });
      if (unlabelled) field.unlabelled = true;
      if (info) field.drawn = info.kind;
      if (info && unsure(el, info)) field.unsure = vague.get(el) ?? true;
      // Every heading any of them stands under.
      const places = all.map(placeOf);
      const section = [...new Set(places.map((one) => one.section).filter(Boolean))].join(' · ');
      const before = textBefore(el, parts);
      if (before && before !== said) field.before = before;
      if (section) field.section = section;
      if (places[0].pageTitle.length) field.pageTitle = places[0].pageTitle;
      let whole = all;
      if (isTick(el)) {
        const { first, question, run } = questionOf(el, parts);
        if (question) field.question = unmarked(question);
        if (type === 'checkbox') {
          if (!runs.includes(first)) runs.push(first);
          field.group = runs.indexOf(first);
          whole = run;
        }
      }
      const byCode = all.some(required) || [...nameBoxes].some(([box, file]) => file === el && required(box));
      const mark = off ? '' : demand(all, parts, nodes) || (type === 'checkbox' && demand(whole, parts, setLabel(whole, parts).nodes));
      marks.set(field, { mark, byCode });
      field.required = !off && (byCode || mark === 'must' || info?.barred === 'must' || (el.type === 'file' && mark !== 'may' && starred(el, parts, nodes)));
      // A box that itself must be ticked, whatever the others under its question are.
      if (type === 'checkbox' && field.required && (whole.length < 2 || [...el.labels ?? []].some((one) => markOfLabel(one) === 'must') || (required(el) && !whole.every(required)))) field.itself = true;
      // One that must be answered is no trap until somebody looked whether it can be opened.
      if (field.look && !(unlabelled ? byCode && !el.value : field.required)) { delete field.look; field.waits = 'trap'; }
      if (field.look && !visible(el)) delete field.look;
      if (field.waits === 'trap') field.required = false;
      else if (!field.visible && !field.look && !off && el.type !== 'file' && !(shown && visible(el))) {
        field.waits = waits(el, seen);
        if (!field.waits) delete field.waits;
        // A follow-up keeps what stands in a list. Its other defaults may matter.
        else if ((field.waits === 'row' || el.localName === 'select') && untouched(el)) field.untouched = true;
      }
      if (DATES.test(el.getAttribute('placeholder') ?? '')) field.format = el.getAttribute('placeholder');
      // A box with a calendar takes a day and no words.
      if (!info && el.localName === 'input' && type === 'text' && [el, el.parentElement].some((one) => one && one.localName !== 'form' && CALENDAR.test(plain(one.className, one === el ? [...el.attributes].filter(({ name }) => /^data-|role/.test(name)).map(({ name, value }) => `${name} ${value}`).join(' ') : '')))) {
        field.calendar = true;
        if (tried.has(field.key)) field.tried = [...tried.get(field.key)];
        const [open] = calendars;
        if (open && calendars.length === 1 && el.value) monthsSeen.set(field.key, { value: el.value, lines: wordsOn(open) });
        const seenThere = monthsSeen.get(field.key);
        if (seenThere?.value === el.value) field.opened = seenThere.lines;
      }
      const secret = info?.kind !== 'list' && all.some((one) => secretField(one, field.label));
      if (info?.kind === 'list') {
        const { options, search, offers } = known.get(el) ?? {};
        const native = info.twin && !info.flat && [...info.twin.options].filter((o) => o.value !== '' && !PROMPT.test(o.label)).map((o) => o.label);
        const open = optionsOf(el).map(optionName);
        if (open.length && !options && !search) note(el, { options: open });
        if (severalIn(el, info)) Object.assign(field, { several: true, values: allChosen(el, info) });
        // Some leave out of the list what is chosen already.
        const held = field.several ? chipsIn(info).map(chipName).filter((one) => options && !options.includes(one)) : [];
        const list = info.flat ? (open.length && !info.barred ? open : undefined) : native?.length ? native : options ? [...held, ...options] : search ? undefined : open.length ? open : undefined;
        if (secretField(el, field.label)) Object.assign(field, { secret: true, value: '', hasValue: chosenIn(el) !== '' });
        else {
          Object.assign(field, list ? { options: list } : search ? { search: true, ...(offers && { offers }), ...(typeof ours.get(field.key) === 'string' && { ours: ours.get(field.key) }) } : { closed: true, ...(info.barred && { barred: true }) });
          // Chosen from, and still empty to a script: what is new around it, for whoever looks.
          if (codeOnly(el, info) && mute.has(el)) {
            Object.assign(field, { near: [shownIn(el, info)], chose: mute.get(el).times, rows: true });
          } else if (chosenIn(el) !== '') mute.delete(el);
          else if (mute.has(el)) {
            const { was, times } = mute.get(el);
            const near = linesShown([ownPart(el, info)]).filter((one) => !was.includes(one));
            if (near.length) Object.assign(field, { near: near.slice(0, 12), chose: times });
          }
          Object.assign(field, { value: field.rows ? '' : chosenIn(el), canClear: chosenIn(el) === '' || (info.flat && field.several === true) || info.root.querySelector('[aria-label*="clear" i], [class*="clear-indicator" i], [class*="clearIndicator" i]') !== null });
        }
      } else if (type === 'radio') {
        named.add(el.name || el);
        const names = (info?.all.filter((one) => !one.disabled) ?? all).map(info ? optionName : labelOf);
        if (info?.barred) Object.assign(field, { closed: true, barred: true });
        Object.assign(field, { options: names, value: info ? chosenIn(el) : all.filter((r) => r.checked).map(labelOf)[0] ?? '', canClear: false });
        if (!info) mixed(field, all.map((r) => [labelOf(r), r.value]));
        if (secret) Object.assign(field, { secret: true, value: '', hasValue: field.value !== '' });
      } else if (type === 'checkbox') Object.assign(field, { checked: info ? isOn(el) : el.checked }, secret && { secret: true });
      else if (el.type !== 'file' && secret) {
        const empty = el.tagName === 'SELECT' ? [...el.selectedOptions].every((o) => o.value === '') : el.value === '';
        Object.assign(field, { secret: true, value: '', hasValue: !empty });
        if (el.tagName === 'SELECT') Object.assign(field, { options: [], canClear: [...el.options].some((o) => o.value === '') });
      } else if (el.type === 'file') {
        field.accept = el.accept;
        // Words the page adds once it has the file are not its name, and one it switched off
        // or hid because it has the file is no obstacle.
        if (chosenFiles.has(el) && uploadsRead.has(el)) field.label = uploadsRead.get(el).field.label;
        Object.assign(field, fateOf(el, uploads), chosenFiles.has(el) && shown && { visible: true });
        const about = plain(text(spotOf(el)).slice(0, 400));
        if (AUTOFILL.test(about)) field.autofill = true;
        uploadsRead.set(el, { field: { ...field }, path: pathOf(el) });
      } else if (el.tagName === 'SELECT' && el.multiple) {
        field.several = true;
        field.canClear = true;
        field.options = [...el.options].filter((o) => o.value !== '' || !PROMPT.test(o.label)).map((o) => o.label);
        field.values = allChosen(el);
        field.value = field.values.join(', ');
      } else if (el.tagName === 'SELECT') {
        Object.assign(field, {
          options: [...el.options].filter((o) => o.value !== '').map((o) => o.label),
          value: el.value === '' ? '' : el.selectedOptions[0]?.label ?? '',
          canClear: [...el.options].some((o) => o.value === ''),
        });
        mixed(field, [...el.options].filter((o) => o.value !== '').map((o) => [o.label, o.value]));
      } else {
        field.value = el.value;
        // Not when the page put back what it had before.
        heldBefore(el);
        if (el.value && inWords(el) && typing.get(el) !== el.value && !earlier.get(el)?.has(el.value)) field.typed = typing.get(el);
        if (el.maxLength > 0) field.maxLength = el.maxLength;
      }
      if (field.visible && !field.secret && !field.invalid) {
        const wrong = complaint(whole);
        // What was chosen in a drawn one may not be read, and is wrong all the same.
        if (wrong && el.type !== 'file' && (field.value || field.near || field.unsure || mute.has(el) || (type === 'checkbox' && whole.some((one) => (drawn.has(one) ? isOn(one) : one.checked))))) field.invalid = wrong;
        else if (wrong && /marked as wrong|required|must|missing|please|select|choose|enter|provide|blank|empty/i.test(wrong)) field.required = true;
      }
      if (el.type !== 'file') field.tries = tries.get(field.key) ?? 0;
      if (dials.has(el)) { const dial = dials.get(el); Object.assign(field, { code: dialShown(dial), dial: true }); }
      reading.set(field.key, all);
      fields.push(field);
    }
    settleMarks(fields, marks, scopes);
    // An upload the page took away with its file stays the field it was.
    for (const el of [...chosenFiles.keys()].reverse()) {
      if (controls.some((one) => one.el === el) || !uploadsRead.has(el)) continue;
      const { field } = uploadsRead.get(el);
      const fate = fateOf(el, uploads);
      const next = fields.find((f) => f.type === 'file' && !f.files.length && !chosenFiles.has(reading.get(f.key)[0]) && (f.key === field.key || f.label === field.label));
      if (next) Object.assign(next, { visible: true }, fate);
      else if (!fields.some((f) => f.key === field.key)) {
        fields.push({ ...field, visible: true, ...fate });
        reading.set(field.key, [el]);
      }
    }
    // One that only fills in the form is no upload of the résumé beside a real one.
    const forResume = (f) => f.type === 'file' && !f.autofill && RESUME.test(plain(f.label, f.key));
    if (!fields.some(forResume)) for (const f of fields) delete f.autofill;
    for (const { el, at } of uploadButtons(seen, fields)) {
      const [parts, spot] = [around.get(el.getRootNode()) ?? [], spotOf(el)];
      const title = parts.filter(({ node, control }) => !control && spot.contains(node) && says(node.data)).map(({ said }) => said).join(' ');
      fields.push({ key: `upload#${at}`, label: unmarked(title || text(el)).slice(0, 300), type: 'file', required: markIn(title) === 'must', visible: false, submitsForm: false, accept: '', files: [] });
      reading.set(`upload#${at}`, [el]);
    }
    const captcha = scopes.some((scope) => [...scope.querySelectorAll(CAPTCHA)].some((el) => !unattended(el)));
    found = reading;
    const open = stuck() ? fields.find((f) => reading.get(f.key)[0] === leftOpen)?.label || 'a list' : '';
    const now = linesShown(scopes.filter((scope) => seen.shown.has(scope)));
    for (const f of fields) if (f.passed && !(f.passed = f.passed.filter((one) => !now.includes(one))).length) delete f.passed;
    return { url: location.href, fields, captcha, guardTripped: tripped, ...judge(seen), ...(open && { leftOpen: open }), mentionsResume: mentions(seen), shows: now, toAdd: sectionsToAdd(seen, fields), switchedOff: [...away] };
  };

  // Null when the control has gone since that reading: read the form again.
  const element = (key, option) => {
    if (guarding) look().scopes.forEach(cover);
    const all = found.get(key) ?? [];
    const { kind, root, all: buttons } = drawn.get(all[0]) ?? {};
    const el = option === undefined ? (kind === 'buttons' ? root : all[0])
      : kind ? (buttons ?? optionsOf(all[0])).find((one) => optionName(one) === option) : all.find((one) => labelOf(one) === option);
    return el?.isConnected && el.ownerDocument.defaultView ? el : null;
  };

  // The page may already use the name; it must not stand in for this script,
  // and cannot replace it afterwards.
  const api = Object.freeze({ guard, lists, inspect, choose, element, release });
  try {
    Object.defineProperty(window, 'tapjobForm', { value: api, writable: false, configurable: false });
  } catch {
    throw new Error('tapjobForm is already taken on this page. Reload it, or treat the form as unchecked.');
  }
})();
