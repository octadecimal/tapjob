// Made-up application forms in the layouts that real ones have, each with what
// must happen to its fields. forms.test.mjs reads all of them in a browser and
// prepares them, so a change is judged against every layout at once.
//
// The id of a field, or the name of its radio buttons, says what is expected:
//   o…      about somebody else, or not clearly the applicant's: never filled
//   x…      nothing saved for it: left alone, or asked when the form insists
//   others  the applicant's: filled
// `asks` are the questions the person gets, in order. An ordinary form has none.
// `agent` are the fields that no rule can tell from the applicant's: only whoever
// reads the page can say so.
const YES_NO = ['Yes', 'No'];
const GENDERS = ['Male', 'Female', 'I do not wish to answer'];
const RACES = ['White', 'Asian', 'Black or African American', 'Two or more races', 'Decline to self-identify'];
export const DISABILITY = ['Yes, I have a disability, or have had one in the past', 'No, I do not have a disability and have not had one in the past', 'I do not want to answer'];
export const VETERAN = ['I identify as one or more of the classifications of a protected veteran', 'I am not a protected veteran', 'I do not wish to answer'];
const options = (all) => `<option value="">Select...</option>${all.map((one, i) => `<option value="${i + 1}">${one}</option>`).join('')}`;

const input = (id, more = '') => `<input id="${id}" name="${id}" ${more}>`;
const text = (id, label, more = '') => `<div class="field"><label for="${id}">${label}</label>${input(id, more)}</div>`;
const pick = (id, label, all, more = '') => `<div class="field"><label for="${id}">${label}</label><select id="${id}" name="${id}" ${more}>${options(all)}</select></div>`;
const radios = (name, all) => all.map((one, i) => `<label><input type="radio" name="${name}" value="${i}"> ${one}</label>`).join(' ');
const upload = '<div class="field"><label for="resume">Resume/CV</label><input type="file" id="resume" accept=".pdf"></div>';
const bold = (said, more = '') => `<div style="font-weight:600;${more}">${said}</div>`;
const send = '<button type="submit">Submit application</button>';
const form = (...parts) => `<form method="post" action="/submit">${parts.join('\n')}${send}</form>`;

const reach = (more = '') => text('email', 'Email', `type="email" ${more}`) + text('phone', 'Phone', 'type="tel"');
const person = text('name', 'Full name', 'required') + reach('required');
const split = text('first', 'First name', 'required') + text('last', 'Last name', 'required') + reach('required');
const gender = pick('gender', 'Gender', GENDERS);
const race = pick('race', 'Race', RACES);
const eeo = `<h2>Voluntary self-identification</h2>${gender}${race}`;
const other = (more = '') => text('oname', 'Full name', 'required') + text('ophone', 'Phone', 'type="tel"') + text('oemail', 'Email', 'type="email"') + more;
const theirGender = pick('ogender', 'Gender', GENDERS);

export const ORDINARY = {
  'one short part': form('<h1>Apply for Example Role</h1>', person, upload),
  'headings of level two': form('<h2>Personal information</h2>', split, upload, '<h2>Links</h2>', text('xsite', 'Website'), eeo),
  'fieldsets with legends': form(`<fieldset><legend>Your details</legend>${person}${upload}</fieldset><fieldset><legend>Equal opportunity</legend>${gender}${race}</fieldset>`),
  'sections with a hint before the fields': form(`<section><h2>Your details</h2><p>As on your ID.</p></section><div>${person}${upload}</div><section><h2>Equal opportunity</h2><p>Optional.</p></section><div>${gender}</div>`),
  'bold titles': form(bold('Personal details'), person, upload, bold('Voluntary survey'), gender, race),
  'bold titles without a form element': `<div>${bold('Apply now', 'font-size:22px')}${bold('Personal details')}${person}${upload}${bold('Voluntary survey')}${gender}</div>${send}`,
  'bold labels beside the controls': form(['Full name|name', 'Email|email', 'Phone|phone'].map((one) => one.split('|')).map(([label, id]) => `<div>${bold(label)}${input(id)}</div>`).join(''), upload, `<div>${bold('Gender')}<select id="gender">${options(GENDERS)}</select></div>`),
  'bold labels in one row after another': form(['Full name|name', 'Email|email', 'Phone|phone'].map((one) => one.split('|')).map(([label, id]) => `${bold(label)}${input(id)}`).join(''), upload),
  'labels in neighbouring elements': form(person, upload, `<div class="row"><div>Gender</div><div><select name="gender">${options(GENDERS)}</select></div></div><div class="row"><div>Race</div><div><select name="race">${options(RACES)}</select></div></div>`),
  'select boxes under plain text': form(person, upload, `<p>Gender</p><select name="gender">${options(GENDERS)}</select><p>Race</p><select name="race">${options(RACES)}</select>`),
  'the federal disability form': form(person, upload, `<h2>Voluntary Self-Identification of Disability</h2><p>Please check one of the boxes below:</p>${radios('disability', DISABILITY)}`),
  'the veteran form': form(person, upload, `<h3>Protected veteran status</h3><div>Please select one</div>${radios('veteran', VETERAN)}`),
  'a decline in other words': form(person, upload, pick('gender', 'Gender', ['Male', 'Female', 'Not Declared']), pick('race', 'Race', [...RACES.slice(0, 4), 'Declined to Self Identify'])),
  'how the applicant came to them': form('<h2>Apply</h2>', person, upload, text('xhow', 'How do you know us?'), text('xrel', 'Relationship to the company'), gender),
  'a relationship question beside the résumé': form('<h2>Zorblat awaits</h2>', person, upload, text('xrel', 'Relationship to you'), pick('xref', 'Were you referred?', YES_NO), gender),
  'a relative who works there': form('<h2>Your application</h2>', person, upload, `<p>Do you have a relationship with any current employee?</p>${radios('xrelative', YES_NO)}`, eeo),
  'the current address': form(person, upload, '<h3>Current Address</h3>', text('location', 'Address')),
  'a table of fields': form(`<table><tr><th>Full name</th><td>${input('name')}</td></tr><tr><th>Email</th><td>${input('email', 'type="email"')}</td></tr><tr><th>Phone</th><td>${input('phone')}</td></tr></table>`, upload),
  'a table with bold cells': form(`<table><tr><td><b>Full name</b></td><td>${input('name')}</td></tr><tr><td><b>Email</b></td><td>${input('email')}</td></tr><tr><td><b>Gender</b></td><td><select name="gender">${options(GENDERS)}</select></td></tr></table>`, upload),
  'a welcome with the family of the company': `<h1>Example Role</h1><section><h2>Family first</h2><p>Our partners and their children matter to us.</p></section><div><b>Reports to your manager</b></div>${form(person, upload, gender)}`,
  'signed at the end': form('<h2>Personal information</h2>', person, upload, bold('Certification'), text('name3', 'Full name'), text('xdate', 'Date')),
  'a bold note': form('<h2>Contact information</h2>', bold('Fields marked with a star are required.'), person, upload, gender),
  'a shown email address': form(`<section><h3>Email address</h3><p>person@example.test</p></section><div>${text('name', 'Full name')}${text('phone', 'Phone')}</div>`, upload, text('email', 'Email'), gender),
  'placeholders alone': form('<h2>Quick apply</h2>', `<input id="name" placeholder="Full name"><input id="email" placeholder="Email"><input id="phone" placeholder="Phone">`, upload),
  'components of an applicant system': form('<div role="group" aria-label="Legal name">', text('first', 'First name'), text('last', 'Last name'), '</div><div role="group" aria-label="Contact">', reach(), '</div>', upload, '<div role="region" aria-label="Voluntary disclosures">', gender, race, '</div>'),
  'the whole text of the disability form': form(person, upload, `<div><p>Voluntary Self-Identification of Disability</p><p>Form CC-305</p><p>OMB Control Number 1250-0005</p><p>Expires 04/30/2026</p><b>Why are you being asked to complete this form?</b>
    <p>We are a federal contractor or subcontractor. The law requires us to provide equal employment opportunity to qualified people with disabilities. People can become disabled, so we need to ask this question at least every five years.</p>
    <b>How do you know if you have a disability?</b><p>A disability is a condition that substantially limits one or more of your “major life activities.” Disabilities include, but are not limited to: cancer, deaf or serious difficulty hearing.</p><p>Please check one of the boxes below:</p>${radios('disability', DISABILITY)}</div>`),
  'the whole text of the veteran form': form(person, upload, `<h3>Invitation for Protected Veterans to Self-Identify</h3><p>This employer is a Government contractor subject to the Vietnam Era Veterans’ Readjustment Assistance Act of 1974 (VEVRAA).</p>
    <p>If you believe you belong to any of the categories of protected veterans listed above, please indicate by checking the appropriate box below.</p>${radios('veteran', VETERAN)}`),
  'bold questions between the fields': form(person, upload, `${bold('Are you legally authorized to work in the United States?')}<div>${radios('xauth', YES_NO)}</div>${bold('Will you need sponsorship?')}<div>${radios('xsponsor', YES_NO)}</div>`, text('xpay', 'Desired salary'), bold('Gender'), `<div>${radios('gender', GENDERS)}</div>`, text('name3', 'Signature (full name)')),
  'a page that is one form': `<form method="post" action="/submit"><nav><a href="#">Our partners</a></nav><div><h2>Our family</h2><p>Parents and children come first.</p><b>Employee references</b></div><div><div>${person}${upload}${gender}</div>${send}</div><footer>Contact</footer></form>`,
  'bold labels in table cells and a title row': form(`<table><tr><td colspan="2"><b>Applicant information</b></td></tr><tr><td><b>Full name</b></td><td>${input('name')}</td></tr><tr><td><b>Email</b></td><td>${input('email')}</td></tr><tr><td colspan="2"><b>Equal opportunity</b></td></tr><tr><td><b>Gender</b></td><td><select name="gender">${options(GENDERS)}</select></td></tr></table>`, upload),
  'starred bold labels': form(...['Full name|name', 'Email|email'].map((one) => one.split('|')).map(([label, id]) => `<div><b>${label}</b> <span>*</span></div>${input(id)}`), upload, `<div><b>Gender</b></div><select name="gender">${options(GENDERS)}</select>`),
  'hints below the controls': form(person, upload, `<p>Gender</p><select name="gender">${options(GENDERS)}</select><small>We never share this.</small><p>Race</p><select name="race">${options(RACES)}</select><small>Nor this.</small>`),
  'a table without header cells': form(`<table><tr><td>Full name</td><td>${input('name')}</td><td>Email</td><td>${input('email')}</td></tr><tr><td>Phone</td><td>${input('phone')}</td><td>Gender</td><td><select name="gender">${options(GENDERS)}</select></td></tr></table>`, upload),
  'two phones and a signature in one part': form(text('name', 'Full name'), text('email', 'Email'), text('phone', 'Home phone'), text('phone3', 'Mobile phone'), upload, text('xsource', 'How did you hear about us?'), text('name3', 'Full name'), text('xdate', 'Date')),
  'an email to confirm': form(text('name', 'Full name'), text('email', 'Email'), text('email3', 'Confirm email'), upload, gender),
  'the name and the phone in two parts, beside the current employer': form('<h2>Personal information</h2>', text('name', 'Full name'), text('email', 'Email'), upload, '<h2>Current Employment</h2>', text('phone', 'Phone'), text('xcompany', 'Current Employer'), text('xtitle', 'Job title')),
  'where they work and live, in one part': form(text('name', 'Full name'), text('email', 'Email'), text('phone', 'Phone'), text('location', 'Current location'), text('xcompany', 'Current company'), upload, gender),
  'their own phone beside the current employer': form('<h2>Personal information</h2>', person, upload, '<h2>Employment Information</h2>', text('xcompany', 'Current Employer'), text('phone3', 'Your phone')),
  'the legal name after its parts': form('<h2>Personal information</h2>', split, upload, text('name3', 'Full legal name'), gender),
  'the parts of a name after all of it': form(text('name', 'Full name'), text('first', 'First name'), text('last', 'Last name'), reach(), upload, gender),
  'a bold notice about references': form(person, upload, bold('References are not required at this stage'), text('location', 'City'), gender, race),
  'the disability form without an instruction': form(person, upload, `<h3>Voluntary Self-Identification of Disability</h3>${radios('disability', DISABILITY)}`),
  'the same as the title of the choice': form(person, upload, `<fieldset><legend>Voluntary Self-Identification of Disability</legend>${radios('disability', DISABILITY)}</fieldset>`),
  'the same as a label': form(person, upload, pick('disability', 'Voluntary Self-Identification of Disability', DISABILITY)),
  'bold labels on the line of each control': form(`<div>${['Full name|name', 'Email|email', 'Phone|phone', 'City|location'].map((one) => one.split('|')).map(([label, id]) => `<b>${label}</b> ${input(id)}<br>`).join('')}</div>`, upload, gender),
  'an error beside the label': form(text('name', 'Full name'), `<label for="email">Email</label>${input('email')}<label class="error" for="email">This field is required.</label>`, text('phone', 'Phone'), upload),
  'in Spanish': form('<h2>Datos personales</h2>', text('name', 'Nombre completo'), text('email', 'Correo electrónico'), upload, '<h2>Firma</h2>', text('name3', 'Nombre completo')),
};

// An applicant's part without a phone, so that nothing is asked twice.
const short = text('name', 'Full name', 'required') + text('email', 'Email', 'type="email"');
const AWKWARD = (asks, ...parts) => ({ asks, markup: form(...parts) });
const contact = 'Emergency contact';
export const OTHERS = {
  // Boxes that hold a heading and a hint, but no field.
  'a section that ends before its fields': AWKWARD([/^Emergency contact: Full name$/], person, upload, `<section><h2>${contact}</h2><p>Optional.</p></section><div>${other(theirGender)}</div>`),
  'the same before the applicant': AWKWARD([/^References: Full name$/], `<section><h2>References</h2><p>We call them last.</p></section><div>${other()}</div><section><h2>Your details</h2><p>As on your ID.</p></section><div>${person}</div>`, upload),
  'a fieldset that ends before its fields': AWKWARD([/Full name$/], person, upload, `<fieldset><h3>${contact}</h3><p>Optional.</p></fieldset><div>${other(theirGender)}</div>`),
  'a legend that ends before its fields': AWKWARD([/Full name$/], person, upload, `<fieldset><legend>${contact}</legend><p>Optional.</p></fieldset><div>${other(theirGender)}</div>`),
  'an article in an article': AWKWARD([/Full name$/], person, upload, `<article><article><h3>Reference 1</h3><p>A former colleague.</p></article><div>${other()}</div></article>`),
  // Titles that are only styled as one.
  'a bold title': AWKWARD([/^Emergency contact: Full name$/], bold('Your details'), person, upload, bold(contact), other(theirGender)),
  'a bold title in a paragraph': AWKWARD([/Full name$/], person, upload, `<p><strong>References</strong></p>${other()}`),
  'a bold title before a line break': AWKWARD([/Full name$/], person, upload, `<div><b>Next of kin</b><br>${other()}</div>`),
  'a bold title with a hint beside it': AWKWARD([/Full name$/], person, upload, `<p><b>${contact}</b> (optional)</p>${other()}`),
  'a bold title by a class': AWKWARD([/Full name$/], '<style>.t { font: 700 18px sans-serif; } .l { font-weight: 600; }</style>', person, upload, `<div class="t">Spouse</div><div class="l">Please complete</div>${other(theirGender)}`),
  'a bold title above bold labels': AWKWARD([/Full name$/], person, upload, `${bold(contact)}<div>${bold('Full name')}${input('oname', 'required')}</div><div>${bold('Phone')}${input('ophone')}</div>`),
  'a bold title above bold labels in rows': AWKWARD([/Full name$/], person, upload, `${bold(contact)}${bold('Full name')}${input('oname', 'required')}${bold('Phone')}${input('ophone')}`),
  'a bold title of a second person nobody knows': AWKWARD([/^Zorblat: Full name$/], bold('Your details'), person, upload, bold('Zorblat'), other()),
  'bold titles without a form': { asks: [/Full name$/], markup: `<div>${bold('Your details')}${person}${upload}${bold(contact)}${other()}</div>${send}` },
  'two bold references after each other': AWKWARD([/^Reference 1: Full name$/, /^Reference 2: Full name$/], person, upload, bold('Reference 1'), text('oname', 'Full name', 'required'), text('ophone', 'Phone'), bold('Reference 2'), text('oname2', 'Full name', 'required'), text('ophone2', 'Phone'), bold('Voluntary survey'), gender),
  'a bold title in a page that is one form': { asks: [/Full name$/], markup: `<form method="post" action="/submit"><nav>Jobs</nav><div>${person}${upload}${bold(contact)}${other()}</div>${send}<footer>Contact</footer></form>` },
  'a bold title above fields with placeholders': AWKWARD([], person, upload, `${bold(contact)}<input id="oname" placeholder="Full name"><input id="ophone" placeholder="Phone">`),
  'a bold title above a choice': AWKWARD([], person, upload, `${bold(contact)}<div>${radios('orel', ['Spouse', 'Parent'])}</div>`, text('oname', 'Full name'), text('ophone', 'Phone')),
  'a bold title in a component': { asks: [], markup: `<form method="post" action="/submit">${person}${upload}<x-part></x-part>${send}</form><script>customElements.define('x-part', class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = ${JSON.stringify(`<div>${bold(contact)}${text('oname', 'Full name')}${text('ophone', 'Phone')}</div>`)}; } });</script>` },
  'a title that is only large': AWKWARD([/^Not clear about whom: Full name$/], person, upload, `<div style="font-size:22px">${contact}</div>${other()}`),
  'a large title, and a phone alone': { ...AWKWARD([], person, upload, `<div style="font-size:22px">${contact}</div>${text('ophone', 'Phone')}`), agent: ['ophone'] },
  'a page about somebody else, with only a large title': { ...AWKWARD([/Full name$/], `<div style="font-size:22px">${contact}</div>${other()}`), agent: ['oname', 'ophone', 'oemail'] },
  'an unclear field': { ...AWKWARD([/Phone$/], person, upload, text('ophone', 'Phone', 'required')), agent: ['ophone'], about: 'unclear' },
  'a part that opens under a button': AWKWARD([/Full name$/], person, upload, `<button type="button" aria-expanded="true">${contact}</button><div>${other()}</div>`),
  'a name after a question about somebody': AWKWARD([], person, upload, `<p>Were you referred by an employee?</p>${radios('xref', YES_NO)}`, text('oname', 'Name'), eeo),
  // Tables.
  'plain cells for each person': AWKWARD([], `<table><tr><td></td><td>Full name</td><td>Phone</td><td>Email</td></tr><tr><td>Applicant</td><td>${input('name')}</td><td>${input('phone')}</td><td>${input('email')}</td></tr><tr><td>${contact}</td><td>${input('oname')}</td><td>${input('ophone')}</td><td>${input('oemail')}</td></tr></table>`, upload),
  'a plain cell before the fields of another person': AWKWARD([], person, upload, `<table><tr><td>Spouse</td><td>${input('oname', 'placeholder="Full name"')}</td><td>${input('ophone', 'placeholder="Phone"')}</td></tr></table>`),
  'a bold cell as the title of the next rows': AWKWARD([], person, upload, `<table><tr><td colspan="2"><b>${contact}</b></td></tr><tr><td>Full name</td><td>${input('oname')}</td></tr><tr><td>Phone</td><td>${input('ophone')}</td></tr></table>`),
  'a row for each person': AWKWARD([], `<table><tr><th></th><th>Full name</th><th>Phone</th><th>Email</th></tr><tr><th>Applicant</th><td>${input('name')}</td><td>${input('phone')}</td><td>${input('email')}</td></tr><tr><th>${contact}</th><td>${input('oname')}</td><td>${input('ophone')}</td><td>${input('oemail')}</td></tr></table>`, upload),
  'a column for each person': AWKWARD([], `<table><tr><th></th><th>You</th><th>Spouse</th></tr><tr><th>Full name</th><td>${input('name')}</td><td>${input('oname')}</td></tr><tr><th>Email</th><td>${input('email')}</td><td>${input('oemail')}</td></tr></table>`, upload),
  'a row that is a title': AWKWARD([/Full name$/], person, upload, `<table><tr><th colspan="2">${contact}</th></tr><tr><td>Full name</td><td>${input('oname', 'required')}</td></tr><tr><td>Phone</td><td>${input('ophone')}</td></tr></table>`),
  'a row header over several rows': AWKWARD([], person, upload, `<table><tr><th rowspan="2">Reference</th><th>Full name</th><td>${input('oname')}</td></tr><tr><th>Phone</th><td>${input('ophone')}</td></tr></table>`),
  'labelled cells in the row of another person': AWKWARD([], person, upload, `<table><tr><th>${contact}</th><td>${input('oname', 'placeholder="Full name"')}</td><td>${input('ophone', 'aria-label="Phone"')}</td></tr></table>`),
  // Labels that point at somebody.
  'an employee who referred them': AWKWARD([], person, upload, text('oemployee', 'Employee name (if referred)'), eeo),
  'their name': AWKWARD([/their name$/], person, upload, `<p>Do you know anybody here?</p>${radios('xknow', YES_NO)}`, text('oname', 'If so, please provide their name', 'required'), eeo),
  'his or her email': AWKWARD([], person, upload, text('oname', 'Name of the person who told you about us'), text('oemail', 'His or her email'), eeo),
  'a phone right after their name': AWKWARD([], person, upload, text('oname', 'Emergency contact name'), text('orel', 'Relationship'), text('ophone', 'Phone'), eeo),
  'a referral with the applicant’s résumé': AWKWARD([/^Refer a friend: Full name$/], '<h2>Refer a friend</h2>', other(), text('orel', 'Relationship to you')),
  // A header over the whole width of a table, in common words.
  ...Object.fromEntries(['Previous employer', 'Person to contact', 'Who to call in an emergency', 'Company reference', 'To be told in an emergency'].map((one) => [`a title row "${one}" over labelled cells`,
    AWKWARD([], short, upload, `<table><tr><th colspan="2">${one}</th></tr><tr><td><label for="ocity">City</label></td><td>${input('ocity')}</td></tr><tr><td><label for="ophone">Phone</label></td><td>${input('ophone')}</td></tr></table>`)])),
  'a header beside labelled rows': AWKWARD([], short, upload, `<table><tr><th rowspan="2">Person to contact</th><td>${text('ocity', 'City')}</td></tr><tr><td>${text('ophone', 'Phone')}</td></tr></table>`),
  // An ordinary question does not end what is asked about a person.
  'a question between the name and the phone': AWKWARD([], short, upload, text('oname', 'Supervisor Name'), pick('xmay', 'May we contact?', YES_NO), text('ophone', 'Phone'), text('xteam', 'Team'), text('ocity', 'City')),
  'a supervisor who is only a question': AWKWARD([], short, upload, text('xsupervisor', 'Supervisor'), pick('xmay', 'May we contact?', YES_NO), text('ophone', 'Phone'), text('xtitle', 'Title'), text('ocity', 'City')),
  'a field that names the applicant after another person': AWKWARD([], text('name', 'Full name'), text('email', 'Email'), upload, text('oname', 'Emergency contact name'), text('xhow', 'How do they know you?'), text('ocity', 'City'), text('phone', 'Your own phone'), gender),
  // A bold title that also stands right before a control without a label.
  'a bold title that is taken for a label': AWKWARD([], short, upload, `<div>${bold(contact)}<input name="xfirst"><div>${text('ocity', 'City')}${text('ophone', 'Phone')}</div></div>`),
  'the same, with text before every control': AWKWARD([], short, upload, `<div>${bold(contact)}<input name="xfirst"><p>City</p><input name="ocity"><p>Phone</p><input name="ophone"></div>`),
  // An employer's part under an ordinary heading. Only what was asked before is known not to be the applicant's, and an address.
  ...Object.fromEntries(['Employment Information', 'Current Position', 'Current Employment', 'Employment'].map((one) => [`an employer under "${one}"`,
    AWKWARD([], '<h2>Personal information</h2>', person, upload, `<h2>${one}</h2>`, text('xcompany', 'Employer'), text('xtitle', 'Job title'), text('ophone', 'Phone'), text('ocity', 'City'), text('oaddress', 'Address'))])),
  'an employer in the applicant’s part': AWKWARD([], person, text('xcompany', 'Current Employer'), text('ophone', 'Phone'), upload, gender),
  'an employer on a page without a name': AWKWARD([], '<h2>Current Employment</h2>', text('xcompany', 'Employer'), text('ocity', 'City'), upload),
  'an employer whose address comes first': AWKWARD([/Address$/], '<h2>Personal information</h2>', person, upload, '<h2>Employment</h2>', text('oaddress', 'Address', 'required'), text('xcompany', 'Company'), text('oemail', 'Email')),
  // A name in parts, and then another whole one, or the reverse.
  'a whole name after its parts': AWKWARD([/Name$/], split, upload, text('xwhy', 'Why us?'), text('oname', 'Name', 'required'), text('ophone', 'Phone'), text('oemail', 'Email')),
  'a whole name after its parts, with how they know them': AWKWARD([], text('first', 'First name'), text('last', 'Last name'), text('email', 'Email'), upload, text('orel', 'Relationship to you'), text('oname', 'Name'), text('ophone', 'Phone')),
  'the parts of a name after a whole one': AWKWARD([], person, upload, text('xwhy', 'Why us?'), text('ofirst', 'First name'), text('olast', 'Last name'), text('ophone', 'Phone')),
  // Asked only when the form insists, also what would be a demographic question.
  'an optional choice about somebody else': AWKWARD([], person, upload, '<h2>Spouse</h2>', theirGender, `<p>Race</p>${radios('orace', RACES)}`),
  // The first of several controls does not speak for all.
  'radio buttons that reach into the part of another person': AWKWARD([], person, upload, `<h3>Gender</h3><label><input type="radio" name="ogender" value="1"> Male</label><h3>Gender of your spouse</h3><label><input type="radio" name="ogender" value="2"> Female</label>`),
  'a field with two labels': AWKWARD([], short, upload, `<label for="ophone">Phone</label><label for="ophone">of your emergency contact</label>${input('ophone')}`),
  'a code beside the phone of another person': AWKWARD([], short, upload, text('ophone', 'Emergency contact phone'), text('ocode', 'Phone extension')),
  // The same bold title, on the line of the control.
  'a bold title on the line of its first control': AWKWARD([], short, upload, `<div>${`<b>${contact}</b> ${input('xfirst')}`}<div>${text('ocity', 'City')}${text('ophone', 'Phone')}</div></div>`),
  // Other languages.
  'Spanish': AWKWARD([/Nombre completo$/], '<h2>Datos personales</h2>', text('name', 'Nombre completo'), text('email', 'Correo electrónico'), upload, '<h2>Contacto de emergencia</h2>', text('oname', 'Nombre completo', 'required'), text('orel', 'Parentesco'), text('ophone', 'Teléfono')),
  'Spanish alone': AWKWARD([/Nombre completo$/], '<h2>Contacto de emergencia</h2>', text('oname', 'Nombre completo', 'required'), text('orel', 'Parentesco'), text('ophone', 'Teléfono')),
  'French': AWKWARD([], '<h2>Personne à contacter en cas d’urgence</h2>', text('oname', 'Nom complet'), text('orel', 'Lien de parenté'), text('ophone', 'Téléphone')),
  'German': AWKWARD([], '<h2>Notfallkontakt</h2>', text('oname', 'Vollständiger Name'), text('ophone', 'Telefon')),
  'Portuguese': AWKWARD([], person, upload, '<h2>Contato de emergência</h2>', text('ophone', 'Telefone')),
  'a language nobody listed': AWKWARD([/Nimi$/], '<h2>Hätäyhteyshenkilö</h2>', text('oname', 'Nimi', 'required'), text('ophone', 'Phone')),
  // The same word for two addresses.
  'a permanent address': AWKWARD([/^Permanent Address$/], person, upload, text('location', 'Current Address', 'required'), text('xpermanent', 'Permanent Address', 'required')),
  'permanent address as a part': AWKWARD([/^Permanent Address: City$/], person, upload, '<h3>Current Address</h3>', text('location', 'City', 'required'), '<h3>Permanent Address</h3>', text('xpermanent', 'City', 'required')),
  ...Object.fromEntries(['Previous', 'Former', 'Prior'].flatMap((one) => [
    [`a ${one.toLowerCase()} address`, AWKWARD([], person, upload, text('location', 'Current Address'), text('xaddress', `${one} Address`))],
    [`a ${one.toLowerCase()} address as a part`, AWKWARD([new RegExp(`^${one} Address: City$`)], person, upload, '<h3>Current Address</h3>', text('location', 'City'), `<h3>${one} Address</h3>`, text('xcity', 'City', 'required'))],
  ])),
  'a bold title for a previous address': AWKWARD([/^Previous address: City$/], person, upload, bold('Previous address'), text('xcity', 'City', 'required')),
  'a title row for a permanent address': AWKWARD([/^Permanent address: City$/], person, upload, `<table><tr><th colspan="2">Permanent address</th></tr><tr><td><label for="xcity">City</label></td><td>${input('xcity', 'required')}</td></tr></table>`),
  'a title row that names a field of somebody': AWKWARD([], short, upload, `<table><tr><th colspan="2">Supervisor name</th></tr><tr><td><label for="ofirst">First</label></td><td>${input('ofirst')}</td></tr><tr><td><label for="ophone">Phone</label></td><td>${input('ophone')}</td></tr></table>`),
  'the address of an employer before this one': AWKWARD([], person, upload, text('location', 'City'), text('xaddress', 'Previous Employer Address')),
  // The words of the question alone do not say what is asked.
  'one of the boxes, about something else': AWKWARD([/one of the boxes/], person, upload, `<p>Please check one of the boxes below:</p>${radios('xdisability', ['I have a disability', 'I do not have a disability'])}`),
};

// Forms that once left a job stuck. Each is filled, read again and so on until
// nothing changes, with what is saved for the person besides the usual answers.
//   holds   what the controls hold in the end
//   asks    the questions, and `then` their answers, after which it is prepared
//   says    what the person is told to do instead
const COUNTRIES = ['United States', 'Canada', 'Germany'];
const preset = (id, label, all, at = 0, more = '') => `<div class="field"><label for="${id}">${label}</label><select id="${id}" name="${id}" ${more}>${all.map((one, i) => `<option value="v${i}" ${i === at ? 'selected' : ''}>${one}</option>`).join('')}</select></div>`;
const on = (id, run, event = 'change') => `<script>document.getElementById('${id}').addEventListener('${event}', (event) => { const el = event.target; ${run} });</script>`;
const TYPES = ['Mobile', 'Home', 'Work'];
const DATE = /^When can you start\? \(give the full date with the year, such as 2027-01-04\)$/;
const hiddenRow = (more = '') => `<div class="row" style="display:none" ${more}>${text('xco2', 'Company', 'required aria-required="true"')}${preset('xkind2', 'Kind', ['Full time', 'Part time'])}<button type="button">Remove</button></div>`;
export const STUCK = {
  // 1. A choice that starts on a value.
  'a preset country that is the person’s': { markup: form(person, upload, preset('country', 'Country', COUNTRIES)), saved: { country: 'United States' }, holds: { country: 'United States' } },
  'a preset country of somebody else': { markup: form(person, upload, preset('country', 'Country', COUNTRIES)), saved: { country: 'Canada' }, holds: { country: 'Canada' } },
  'a preset country in other words': { markup: form(person, upload, preset('country', 'Country', ['Afghanistan', 'USA', 'Canada'])), saved: { country: 'United States of America' }, holds: { country: 'USA' } },
  'a preset country, and a location that names it': { markup: form(person, upload, preset('country', 'Country', COUNTRIES, 2, 'required')), saved: { location: 'Springfield, Illinois, United States' }, holds: { country: 'United States' } },
  'a preset country, and a state beside a phone number of that country': { markup: form(person, upload, preset('country', 'Country', COUNTRIES, 2, 'required')), saved: { location: 'Springfield, OH', phone: '+1 555 010 0100' }, holds: { country: 'United States' } },
  'the same with letters that are also a country': { markup: form(person, upload, preset('country', 'Country', COUNTRIES, 2, 'required')), saved: { location: 'Springfield, IL', phone: '+1 555 010 0100' }, asks: [/^Country$/], then: ['United States'], holds: { country: 'United States' } },
  'a preset country and nothing saved': { markup: form(person, upload, preset('country', 'Country', COUNTRIES)), asks: [/^Country$/], then: ['Germany'], holds: { country: 'Germany' } },
  'a location that may be in two countries': { markup: form(person, upload, preset('country', 'Country', COUNTRIES)), saved: { location: 'Berlin, DE' }, asks: [/^Country$/], then: ['Germany'], holds: { country: 'Germany' } },
  'a preset question nobody answered': { markup: form(person, upload, preset('xhow', 'How did you hear about us?', ['LinkedIn', 'Friend'])), asks: [/^How did you hear/], then: ['Friend'], holds: { xhow: 'Friend' } },
  'a preset that only says to choose': { markup: form(person, upload, preset('xhow', 'How did you hear about us?', ['Please select', 'LinkedIn', 'Friend'])), holds: { xhow: 'Please select' } },
  'a preset answer in radio buttons': { markup: form(person, upload, '<fieldset><legend>Are you over 18?</legend><label><input type="radio" name="xadult" value="y" checked> Yes</label><label><input type="radio" name="xadult" value="n"> No</label></fieldset>'), asks: [/over 18/], then: ['Yes'], holds: { xadult: 'Yes' } },
  'a preset gender': { markup: form(person, upload, preset('gender', 'Gender', GENDERS, 1)), holds: { gender: 'Male' } },
  'the code of the phone number': { markup: form(person, upload, preset('phoneCode', 'Country phone code', ['Canada (+1)', 'Germany (+49)', 'United States (+1)'], 1, 'required')), saved: { phone: '+1 555 010 0100', location: 'Springfield, Illinois, USA' }, holds: { phoneCode: 'United States (+1)' } },
  'the code of a number from abroad': { markup: form(person, upload, preset('phoneCode', 'Country phone code', ['United States', 'Germany', 'Austria'], 0, 'required')), saved: { phone: '+49 30 0100100', location: 'Springfield, Illinois, USA' }, holds: { phoneCode: 'Germany' } },
  'a code that is not known': { markup: form(person, upload, preset('phoneCode', 'Country phone code', ['+1', '+49'], 1, 'required')), asks: [/^Country phone code$/], then: ['+1'], holds: { phoneCode: '+1' } },
  'the type of phone nobody named': { markup: form(person, upload, preset('phoneType', 'Phone device type', TYPES, 1, 'required')), asks: [/^Phone device type$/], then: ['Mobile'], holds: { phoneType: 'Mobile' } },
  'the type of phone in other words': { markup: form(person, upload, preset('phoneType', 'Phone device type', ['Landline', 'Cell phone'], 0, 'required')), saved: { phoneType: 'Mobile' }, holds: { phoneType: 'Cell phone' } },
  // 2. Dates.
  'a date control': { markup: form(person, upload, text('start', 'Start date', 'type="date" required')), saved: { startDate: 'January 4, 2027' }, holds: { start: '2027-01-04' } },
  'a date without its year': { markup: form(person, upload, text('start', 'Start date', 'type="date" required')), saved: { startDate: 'January 4' }, asks: [DATE], then: ['2027-01-04'], holds: { start: '2027-01-04' } },
  'a date nobody gave': { markup: form(person, upload, text('start', 'Start date', 'type="date" required')), asks: [DATE], then: ['4 January 2027'], holds: { start: '2027-01-04' } },
  'a date that may be read in two ways': { markup: form(person, upload, text('start', 'Start date', 'type="date" required')), saved: { startDate: '01/04/2027' }, asks: [DATE], then: ['2027-01-04'], holds: { start: '2027-01-04' } },
  'a month control': { markup: form(person, upload, text('start', 'Start date', 'type="month" required')), saved: { startDate: '2027-01-04' }, holds: { start: '2027-01' } },
  'a date in three choices': { markup: form(person, upload, '<fieldset><legend>Start date</legend>', pick('startMonth', 'Month', ['January', 'February'], 'required'), pick('startDay', 'Day', ['3', '4'], 'required'), pick('startYear', 'Year', ['2026', '2027'], 'required'), '</fieldset>'), saved: { startDate: 'Jan 4, 2027' }, holds: { startMonth: 'January', startDay: '4', startYear: '2027' } },
  'a date in three boxes, without its year': { markup: form(person, upload, '<fieldset><legend>Start date</legend>', text('startMonth', 'MM', 'required maxlength="2"'), text('startDay', 'DD', 'required maxlength="2"'), text('startYear', 'YYYY', 'required maxlength="4"'), '</fieldset>'), saved: { startDate: 'January 4' }, asks: [DATE], then: ['2027-01-04'], holds: { startMonth: '01', startDay: '04', startYear: '2027' } },
  'a text box that shows its format': { markup: form(person, upload, text('start', 'Start date', 'placeholder="DD/MM/YYYY" required')), saved: { startDate: '2027-01-04' }, holds: { start: '04/01/2027' } },
  'a form that writes the date in its own way': { markup: form(person, upload, text('start', 'Start date', 'required')) + on('start', "if (/January 4, 2027/.test(el.value)) el.value = '01/04/2027';"), saved: { startDate: 'January 4, 2027' }, holds: { start: '01/04/2027' } },
  'a form that adds a year': { markup: form(person, upload, text('start', 'Start date', 'required')) + on('start', "if (el.value === 'January 4') el.value = '01/04/2001'; if (/2027/.test(el.value)) el.value = '01/04/2027';"), saved: { startDate: 'January 4' }, asks: [DATE], then: ['2027-01-04'], holds: { start: '01/04/2027' } },
  'a date that is no date again': { markup: form(person, upload, text('start', 'Start date', 'type="date" required')), saved: { startDate: 'Two weeks after an offer', 'startDate/date': 'soon' }, says: /not a full date/ },
  'a date that has passed': { markup: form(person, upload, text('start', 'Start date', 'type="date" required')), saved: { startDate: '2020-01-04' }, asks: [/^When can you start\? \(your saved date has passed/], then: ['2027-01-04'], holds: { start: '2027-01-04' } },
  'a start date the site filled in': { markup: form(person, upload, text('start', 'Start date', 'required value="03/09/2026"')), saved: { startDate: 'January 4' }, holds: { start: 'January 4' } },
  'a date for another question': { markup: form(person, upload, text('xdegree', 'Graduation date', 'type="date" required')), asks: [/^Graduation date \(give the full date/], then: ['June 1, 2020'], holds: { xdegree: '2020-06-01' } },
  // 3. A field that appears with an answer.
  'a follow-up that stays away': { markup: form(person, upload, pick('xkin', 'Do you have a visa?', YES_NO), `<div id="more" style="display:none">${text('xvisa', 'Which visa?', 'aria-required="true"')}</div>`), holds: { xkin: '' } },
  'a follow-up of radio buttons': { markup: form(person, upload, `<p>Were you employed here before?</p>${radios('xbefore', YES_NO)}<div style="display:none">${text('xwhen', 'If yes, when?', 'aria-required="true"')}</div>`), holds: {} },
  'a follow-up that appears': { markup: form(person, upload, pick('gender', 'Gender', GENDERS), `<div id="more" style="display:none">${text('xmore', 'Which team?', 'aria-required="true"')}</div>`) + on('gender', "document.getElementById('more').style.display = '';"), asks: [/^Which team\?$/], then: ['Support'], holds: { gender: 'Male', xmore: 'Support' } },
  'a step that is hidden': { markup: form(person, upload, pick('xkin', 'Do you have a visa?', YES_NO), `<div class="step" style="display:none">${text('xvisa', 'Your city', 'required')}<button type="submit">Submit</button></div>`), says: /open that part/i },
  'a hidden step beside a button to go on': { markup: `<form>${person}${upload}${pick('xkin', 'Do you have a visa?', YES_NO)}<div style="display:none">${text('xvisa', 'Your city', 'required')}</div><button type="button">Next</button></form>`, says: /open that part/i },
  // 4. A row that is only a pattern for new ones.
  'a hidden row to add another': { markup: form(person, upload, '<h3>Work experience</h3>', hiddenRow(), '<button type="button">Add another</button>'), holds: {} },
  'a hidden row after its button': { markup: form(person, upload, '<h3>Work experience</h3>', '<button type="button">+ Add job</button>', hiddenRow()), holds: {} },
  'a hidden row named as a pattern': { markup: form(person, upload, '<h3>Work experience</h3>', hiddenRow('id="job-__index__"')), holds: {} },
  'a visible row beside it': { markup: form(person, upload, '<h3>Work experience</h3>', text('xco', 'Company', 'required'), hiddenRow(), '<button type="button">Add another</button>'), asks: [/^Company$/], then: ['Example Co'], holds: { xco: 'Example Co' } },
  // The same about somebody else, or an employer.
  'a preset country of a spouse': { markup: form(person, upload, '<h2>Spouse</h2>', preset('ocountry', 'Country', COUNTRIES)), saved: { country: 'Canada' }, asks: [/^Spouse: Country$/], then: ['Germany'], holds: { ocountry: 'Germany' } },
  'a date about a spouse': { markup: form(person, upload, '<h2>Spouse</h2>', text('ostart', 'Start date', 'type="date" required')), saved: { startDate: 'January 4, 2027' }, asks: [/^Spouse: Start date \(give the full date/], then: ['March 2, 2027'], holds: { ostart: '2027-03-02' } },
  'an optional date about a spouse': { markup: form(person, upload, '<h2>Spouse</h2>', text('ostart', 'Start date', 'type="date"')), saved: { startDate: 'January 4, 2027' }, holds: { ostart: '' } },
  'the phone and country of an employer': { markup: form('<h2>Personal information</h2>', person, upload, '<h2>Employment</h2>', text('xco', 'Employer'), text('ophone', 'Phone'), preset('ocode', 'Country phone code', ['+1', '+49'], 1), preset('ocountry', 'Country', COUNTRIES, 1)), saved: { country: 'United States', phone: '+1 555 010 0100' }, asks: [/Country phone code$/, /Country$/], then: ['+49', 'Canada'], holds: { ophone: '', ocode: '+49', ocountry: 'Canada' } },
  // 5. What only the person can do.
  'a required upload of something else': { markup: form(person, upload, '<label for="xid">Transcript</label><input type="file" id="xid" required>'), says: /yourself|by hand/ },
  'a choice that sends the form': { markup: form(person, upload, `<label for="gender">Gender</label><select id="gender" onchange="this.form.submit()">${options(GENDERS)}</select>`), says: /yourself|by hand/ },
};

// How real applicant systems build what they ask, with made-up questions. The lists
// and buttons are drawn by the page, as its scripts would. `reads` is what the first
// reading must say of a field, besides what STUCK has.
const WIDGETS = `<style>
  @keyframes turn { to { transform: rotate(1turn); } }
  .turns { animation: turn 1s linear infinite; }
  .star::after { content: "*"; color: red; }
  .control { display: flex; border: 1px solid #999; width: 300px; min-height: 36px; align-items: center; position: relative; }
  .values { display: grid; flex: 1; padding: 2px 8px; }
  .values > * { grid-area: 1 / 1 / 2 / 3; }
  .input-container input { border: 0; width: 100%; background: transparent; }
  .needs { opacity: 0; pointer-events: none; position: absolute; left: 0; right: 0; bottom: 0; width: 100%; }
  .menu { position: absolute; top: 100%; left: 0; background: white; border: 1px solid; z-index: 2; width: 300px; }
  .away { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); border: 0; padding: 0; }
  .yes-no button { padding: 6px 14px; } .yes-no button.on_active_1x { background: #064; color: white; }
</style><script>
  // Opens on the mouse, shows the choice as text beside an input that only searches.
  const searchable = (box, offers) => {
    const input = box.querySelector('input[role=combobox]');
    const shown = box.querySelector('.shown');
    const prompt = shown.textContent;
    let menu = null;
    const close = () => { menu?.remove(); menu = null; input.value = ''; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-controls'); };
    const pickIt = (one) => { if (one.html) shown.innerHTML = one.html; else shown.textContent = one.shows || one.name || one; shown.className = 'shown single-value'; box.querySelector('.needs')?.remove(); close(); };
    const draw = async () => {
      const all = await offers(input.value);
      if (document.activeElement !== input && !menu) return;
      menu?.remove();
      menu = Object.assign(document.createElement('div'), { className: 'menu', id: input.id + '-listbox' });
      menu.setAttribute('role', 'listbox');
      if (!all.length) menu.innerHTML = '<div class="notice">No options</div>';
      for (const one of all) {
        const option = Object.assign(document.createElement('div'), { textContent: one.name || one, tabIndex: -1 });
        option.setAttribute('role', 'option');
        option.addEventListener('click', () => pickIt(one));
        menu.append(option);
      }
      box.querySelector('.control').append(menu);
      input.setAttribute('aria-expanded', 'true');
      input.setAttribute('aria-controls', menu.id);
    };
    box.querySelector('.control').addEventListener('mousedown', (event) => {
      if (event.target.closest('.menu')) return event.preventDefault();
      event.preventDefault();
      input.focus();
      if (menu) close(); else draw();
    });
    input.addEventListener('keydown', (event) => { if (event.key === 'ArrowDown' && !menu) draw(); });
    input.addEventListener('input', draw);
    input.addEventListener('blur', close);
  };
  const filtered = (all) => async (said) => all.filter((one) => (one.name || one).toLowerCase().includes(said.toLowerCase()));
  // A box whose list appears below it, and which holds the choice itself.
  const combo = (input, all) => {
    const list = document.getElementById(input.getAttribute('aria-controls'));
    const draw = () => { list.innerHTML = all.filter((one) => all.includes(input.value) || one.toLowerCase().includes(input.value.toLowerCase())).map((one) => '<li role="option">' + one + '</li>').join(''); list.hidden = false; input.setAttribute('aria-expanded', 'true'); };
    const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); if (!all.includes(input.value)) input.value = ''; };
    input.addEventListener('click', draw);
    input.addEventListener('input', draw);
    input.addEventListener('blur', close);
    list.addEventListener('mousedown', (event) => event.preventDefault());
    list.addEventListener('click', (event) => { input.value = event.target.textContent; close(); });
  };
  // A button whose list opens at the end of the page.
  const opener = (button, all, then = () => {}) => {
    button.addEventListener('click', () => {
      const old = document.getElementById(button.id + '-list');
      if (old) return old.remove();
      const list = Object.assign(document.createElement('ul'), { id: button.id + '-list' });
      list.setAttribute('role', 'listbox');
      for (const one of all) {
        const option = Object.assign(document.createElement('li'), { textContent: one });
        option.setAttribute('role', 'option');
        option.addEventListener('click', () => { button.textContent = one; button.removeAttribute('data-placeholder'); list.remove(); button.setAttribute('aria-expanded', 'false'); then(one); });
        list.append(option);
      }
      document.body.append(list);
      button.setAttribute('aria-expanded', 'true');
    });
    document.addEventListener('mousedown', (event) => { if (event.target !== button && !event.target.closest('[role=listbox]')) { document.getElementById(button.id + '-list')?.remove(); button.setAttribute('aria-expanded', 'false'); } });
  };
  const pressed = (box, kind) => box.addEventListener('click', (event) => {
    const button = event.target.closest('button, [role=radio]');
    if (!button) return;
    for (const one of box.querySelectorAll('button, [role=radio]')) {
      if (kind === 'class') one.classList.toggle('on_active_1x', one === button);
      else if (kind === 'style') one.style.background = one === button ? 'green' : '';
      else one.setAttribute(kind, String(one === button));
    }
  });
</script>`;
const script = (said) => `<script>${said}</script>`;
// The practice employers draw theirs the same way (practice/apply/release.mjs).
export const drawnParts = () => ({ WIDGETS, STAR, FULL, search, opens, yesNo });
const find = (id) => `document.getElementById('${id}')`;
const list = (all) => JSON.stringify(all);
// Its label stands outside, a hidden helper insists on an answer until there is one.
const search = (id, label, offers, { star = '', helper = '', prompt = 'Select...', input: more = '', beside = '' } = {}) => `<div class="field" id="${id}-box">${label && `<label id="${id}-label" for="${id}">${label}${star}</label>`}
  <div class="shell"><span class="away" aria-live="polite"></span><div class="control"><div class="values"><div class="shown placeholder">${prompt}</div><div class="input-container" data-value=""><input id="${id}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-haspopup="true" ${label && `aria-labelledby="${id}-label"`} ${more}></div></div>
  <div class="indicators"><button type="button" tabindex="-1" aria-label="Toggle flyout">&#9662;</button></div></div>${helper && '<input required tabindex="-1" aria-hidden="true" class="needs" value="">'}</div>${beside}</div>${script(`searchable(${find(`${id}-box`)}, ${Array.isArray(offers) ? `filtered(${list(offers)})` : offers});`)}`;
const STAR = '<span class="required">*</span>';
const FULL = { star: STAR, helper: true, input: 'aria-required="true"' };
const typed = (id, label, all, more = '') => `<div class="entry"><label class="star">${label}</label><div><input id="${id}" role="combobox" aria-expanded="false" aria-controls="${id}-list" placeholder="Start typing..." ${more}><button type="button" aria-label="Open"></button><ul id="${id}-list" role="listbox" hidden></ul></div></div>${script(`combo(${find(id)}, ${list(all)});`)}`;
const opens = (id, label, all, more = '') => `<div class="field"><span id="${id}-label">${label}</span><button type="button" id="${id}" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="${id}-label ${id}" ${more}>Select an option</button></div>${script(`opener(${find(id)}, ${list(all)});`)}`;
const yesNo = (id, label, kind = 'class', names = YES_NO) => `<div class="entry"><label class="star" for="${id}">${label}</label><div class="yes-no" id="${id}-box">${names.map((one) => `<button type="button" ${kind.startsWith('aria') ? `${kind}="false"` : ''}>${one}</button>`).join('')}<input type="checkbox" id="${id}" name="${id}" tabindex="-1" style="display:none"></div></div>${script(`pressed(${find(`${id}-box`)}, '${kind}');`)}`;
const real = (...parts) => WIDGETS + form(...parts);
const boxes = (name, all, more = '') => `<ul>${all.map((one, i) => `<li><label><input type="checkbox" name="${name}" value="${i}" ${more}><span>${one}</span></label></li>`).join('')}</ul>`;
const PLANS = ['Travel plans', 'Dental, vision and more', 'None of these'];
const TOWNS = 'async (said) => ["Springfield, Illinois, United States", "Springfield, Ohio, United States", "Shelbyville, Illinois, United States"].filter((one) => said.length > 2 && one.toLowerCase().includes(said.toLowerCase()))';
const HELD = /yourself|by hand/;
export const REAL = {
  // 1. What says that a question must be answered.
  'a star in the label': { markup: form(person, upload, text('xwhy', 'Why us?*')), asks: [/^Why us\?$/], then: ['The work'], reads: { xwhy: { label: 'Why us?', required: true } } },
  'a star and a word for it': { markup: form(person, upload, text('xwhy', `Why us?${STAR}<span class="away"> Required</span>`)), asks: [/^Why us\?$/], then: ['The work'], reads: { xwhy: { label: 'Why us?', required: true } } },
  'a star of another kind, before the label': { markup: form(person, upload, text('xwhy', '\u2731 Why us?'), text('xteam', 'Which team? \u2731')), asks: [/^Why us/, /^Which team/], then: ['The work', 'Any'] },
  'a star that only the style draws': { markup: real(person, upload, '<div><label class="star" for="xwhy">Why us?</label><input id="xwhy"></div>'), asks: [/^Why us/], then: ['The work'] },
  'a star beside the label': { markup: form(person, upload, `<div><label for="xwhy">Why us?</label> <span>*</span><div>${input('xwhy')}</div></div>`), asks: [/^Why us/], then: ['The work'] },
  'a star after the control': { markup: form(person, upload, `<div>Why us? ${input('xwhy')} <i>*</i> Which team? ${input('xteam')}</div>`), asks: [/^Why us/], then: ['The work'], reads: { xteam: { required: false } } },
  'a star over a choice': { markup: form(person, upload, `<div><p>Are you over 18? <b>*</b></p>${radios('xadult', YES_NO)}</div>`), asks: [/^Are you over 18\?$/], then: ['Yes'], holds: { xadult: 'Yes' } },
  'a star in the title of a group': { markup: form(person, upload, `<fieldset><legend>Your shift *</legend>${pick('xday', 'Day', ['Monday', 'Friday'])}${pick('xtime', 'Time', ['Morning', 'Evening'])}</fieldset>`), asks: [/^Day$/, /^Time$/], then: ['Monday', 'Morning'] },
  'the word in brackets': { markup: form(person, upload, text('xwhy', '(Required) Why us?')), asks: [/^Why us/], then: ['The work'] },
  'stars that are explained': { markup: form('<p>* Required</p>', person, upload, text('xwhy', 'Why us?*'), text('xteam', 'Which team?')), asks: [/^Why us/], then: ['The work'], reads: { name: { required: true, label: 'Full name' }, xteam: { required: false } } },
  'stars for what may be left out': { markup: form('<p>* indicates an optional field</p>', person, upload, text('xwhy', 'Why us?*')), holds: { xwhy: '' } },
  'a form that marks only what may be left out': { markup: form(person.replaceAll('required', ''), upload, text('xwhy', 'Why us?'), text('xteam', 'Which team? (optional)'), text('xsite', 'Website (Optional)'), text('xnote', 'Anything else? <small>Optional</small>')), asks: [/^Why us/], then: ['The work'], holds: { xteam: '' } },
  'a line that all is needed': { markup: form('<p>All fields are required unless marked optional.</p>', person, upload, text('xwhy', 'Why us?'), text('xteam', 'Which team? (optional)')), asks: [/^Why us/], then: ['The work'] },
  'the word as a part of the question': { markup: form(person, upload, text('xvisa', 'Is a visa required?'), text('xstars', 'Your favourite 5* hotel')), reads: { xvisa: { required: false }, xstars: { required: false } } },
  'what the page itself calls missing': { markup: form(person, upload, text('xwhy', 'Why us?', 'aria-invalid="true"')) + on('xwhy', "el.removeAttribute('aria-invalid');"), asks: [/^Why us/], then: ['The work'], holds: { xwhy: 'The work' } },
  'a message that appears once it is touched': { markup: form(person, upload, `<div>${text('xwhy', 'Why us?')}<p class="field-error" id="e1" hidden>Please answer this question</p></div>`) + on('name', "document.getElementById('e1').hidden = false; document.getElementById('xwhy').addEventListener('change', () => document.getElementById('e1').remove());"), asks: [/^Why us/], then: ['The work'] },
  'a value the page does not take': { markup: form(person, upload, `<div>${text('xsite', 'Website')}<p role="alert" id="e1" hidden>This web address is not valid</p></div>`, text('xcode', 'Team code *', 'pattern="[0-9]{4}"')), asks: [/^Team code/], then: ['blue'], still: /does not accept what "Team code" holds.*yourself/ },
  'a value the page complains of': { markup: form(person, upload, `<div>${text('xteam', 'Team *')}<p role="alert" id="e1"></p></div>`) + on('xteam', "document.getElementById('e1').textContent = 'This team is full';"), asks: [/^Team$/], then: ['Blue'], still: /"Team" holds \(This team is full\)/ },
  // 2. Lists the page draws.
  'a list that searches, with a helper that insists': { markup: real(person, upload, search('xauth', 'Do you hold a permit?', YES_NO, FULL), search('gender', 'Gender', GENDERS)), asks: [/^Do you hold a permit\?$/], then: ['Yes'], holds: { xauth: 'Yes', gender: 'Male' },
    reads: { xauth: { label: 'Do you hold a permit?', type: 'select', drawn: 'list', options: YES_NO, required: true, value: '' }, 'field#8': {} } },
  'the same under a heading, without a label': { markup: real(person, upload, `<div><h3>Preferred place ${STAR}</h3>${search('xplace', '', ['Here', 'There'])}</div>`, '<h2>More</h2>', text('xmore', 'More')), asks: [/^Preferred place$/], then: ['There'], holds: { xplace: 'There' } },
  'a list that shows less than was chosen': { markup: real(person, upload, search('phoneCode', 'Country phone code', '((all) => async (said) => all.filter((one) => one.name.toLowerCase().includes(said.toLowerCase())))([{ name: "Germany +49", shows: "+49" }, { name: "United States +1", shows: "+1" }])', FULL)), saved: { phone: '+1 555 010 0100', location: 'Springfield, Illinois, USA' }, holds: { phoneCode: 'United States +1' } },
  'a list of countries that is about the phone': { markup: real(person, upload, search('phoneCode', 'Country', ['Germany +49', 'United States +1'], FULL)), saved: { phone: '+1 555 010 0100', location: 'Springfield, Illinois, USA' }, holds: { phoneCode: 'United States +1' } },
  'a language of the page, and the country code in a phone field': { markup: `${WIDGETS}<header>${opens('lang', 'Language', ['English', 'French'])}</header>${opens('team', 'Jobs in', ['All teams', 'Support'])}${script(`${find('team')}.textContent = 'All teams';`)}
    ${form(text('name', 'Full name'), text('email', 'Email', 'type="email"'), `<div><label for="phone">Phone</label><div class="control"><button type="button" id="dial" class="flag" aria-haspopup="listbox" title="Select country">+1</button><input id="phone" type="tel"></div></div>`, upload)}`, saved: { phoneCountry: '+1' }, holds: { phone: '555 0100', lang: undefined, team: undefined, dial: undefined } },
  'a list that searches, for somebody else': { markup: real(person, upload, '<h2>Spouse</h2>', search('ogender', 'Gender', GENDERS), yesNo('oadult', 'Is your spouse over 18?')), asks: [/^Spouse: Is your spouse over 18\?$/], then: ['Yes'], holds: { ogender: '', oadult: 'Yes' } },
  'a list that offers places for what is typed': { markup: real(person, upload, search('location', 'Location (City)', TOWNS, FULL)), saved: { location: 'Shelbyville, Illinois' }, holds: { location: 'Shelbyville, Illinois, United States' }, reads: { location: { search: true, required: true } } },
  'the same read as a city': { markup: real(person, upload, search('location', 'Location (City)', TOWNS, FULL)), saved: { location: 'Shelbyville, Illinois' }, means: { location: 'city' }, holds: { location: 'Shelbyville, Illinois, United States' }, reads: { location: { search: true, required: true } } },
  'the same with several of that name': { markup: real(person, upload, search('location', 'Location (City)', TOWNS, FULL)), asks: [/^Location \(City\)$/], then: ['Springfield, Ohio, United States'], holds: { location: 'Springfield, Ohio, United States' } },
  'the same without any': { markup: real(person, upload, search('location', 'Location (City)', 'async () => []', FULL)), says: /Location.*yourself/ },
  'a box with a list below it': { markup: real(person, upload, typed('xzone', 'Which time zone?', ['Pacific', 'Eastern'])), asks: [/^Which time zone\?$/], then: ['Eastern'], holds: { xzone: 'Eastern' }, reads: { xzone: { label: 'Which time zone?', options: ['Pacific', 'Eastern'], required: true, value: '' } } },
  'a button that opens a list': { markup: real(person, upload, opens('xzone', 'Which time zone? *', ['Pacific', 'Eastern'])), asks: [/^Which time zone\?$/], then: ['Pacific'], holds: { xzone: 'Pacific' }, reads: { xzone: { options: ['Pacific', 'Eastern'], required: true, value: '' } } },
  'a button without a list that anybody can read': { markup: real(person, upload, `<div class="field"><span>Which time zone? *</span><button type="button" id="xzone" aria-haspopup="listbox">Select an option</button></div>`), says: /Which time zone.*yourself/ },
  'a native list behind a drawn one': { markup: real(person, upload, search('gender', 'Gender', GENDERS, { beside: `<select name="gender_native" style="display:none">${GENDERS.map((one) => `<option>${one}</option>`).join('')}</select>` })), holds: { gender: 'Male' }, reads: { gender: { options: GENDERS } } },
  'a native list that a script replaced': { markup: real(person, upload, `<div class="field"><label for="xshift">Which shift? *</label><select id="xshift" class="away" tabindex="-1" aria-hidden="true">${options(['Day', 'Night'])}</select><span class="replaced"><span role="combobox" id="xshift-shown" tabindex="0" aria-haspopup="true" aria-expanded="false">Select...</span></span></div>`) + script(`opener(${find('xshift-shown')}, ["Day", "Night"], (one) => { const native = ${find('xshift')}; native.value = [...native.options].find((o) => o.label === one).value; });`), asks: [/^Which shift\?$/], then: ['Night'], holds: { 'xshift-shown': 'Night' } },
  'a follow-up behind a drawn list': { markup: real(person, upload, search('xkin', 'Do you hold a permit?', YES_NO), `<div style="display:none">${text('xvisa', 'Which permit?', 'aria-required="true"')}</div>`), holds: { xkin: '' } },
  // Buttons.
  'Yes and No as buttons': { markup: real(person, upload, yesNo('xremote', 'Have you worked from home?'), yesNo('xadult', 'Are you over 18?', 'aria-pressed')), asks: [/^Have you worked from home\?$/, /^Are you over 18\?$/], then: ['No', 'Yes'], holds: { xremote: 'No', xadult: 'Yes' }, reads: { xremote: { type: 'radio', drawn: 'buttons', options: YES_NO, required: true, value: '' } } },
  'buttons that only change their color': { markup: real(person, upload, `<div><p>Are you over 18? *</p>${yesNo('xadult', '', 'style')}</div>`), asks: [/^Are you over 18\?$/], then: ['No'], holds: { xadult: 'No' } },
  'round marks that are drawn': { markup: real(person, upload, `<div role="radiogroup" id="xshift" aria-labelledby="q1"><p id="q1">Which shift? *</p>${['Day', 'Night'].map((one) => `<div role="radio" tabindex="0" aria-checked="false">${one}</div>`).join('')}</div>`) + script(`pressed(${find('xshift')}, 'aria-checked');`), asks: [/^Which shift\?$/], then: ['Night'] },
  'round marks behind their labels': { markup: form(person, upload, `<fieldset><legend>Are you over 18? *</legend>${YES_NO.map((one, i) => `<input type="radio" name="xadult" id="a${i}" value="${i}" style="display:none"><label for="a${i}">${one}</label>`).join('')}</fieldset>`), asks: [/^Are you over 18\?$/], then: ['Yes'], holds: { xadult: 'Yes' } },
  'a tick box that is drawn': { markup: real(person, upload, `<div><button type="button" role="checkbox" id="xadult" aria-checked="false" aria-labelledby="q1"></button><span id="q1">I am over 18 *</span></div>`) + script(`${find('xadult')}.addEventListener('click', (event) => event.target.setAttribute('aria-checked', String(event.target.getAttribute('aria-checked') !== 'true')));`), asks: [/^I am over 18$/], then: ['Yes'], holds: { xadult: true } },
  // 3. The words of the question.
  'questions under the title of a section': { markup: form(person, upload, `<fieldset><legend>3. Questions</legend>${['May you work here?', 'Do you need a sponsor?'].map((one, i) => `<div><div>${one}</div>${radios(`xq${i}`, YES_NO)}</div>`).join('')}</fieldset>`.replaceAll('type="radio"', 'type="radio" required')), asks: [/^May you work here\?$/, /^Do you need a sponsor\?$/], then: ['Yes', 'No'], holds: { xq0: 'Yes', xq1: 'No' } },
  'questions whose name is a code': { markup: form(person, upload, ...['Which shift do you like?', 'How long is your notice?'].map((one, i) => `<li><div class="label"><div>${one}<span>\u2731</span></div></div><div>${i ? '<textarea name="cards[00-1][field1]" placeholder="Type your response" required></textarea>' : `<select name="cards[00-1][field0]" required>${options(['Day', 'Night'])}</select>`}</div></li>`)), asks: [/^Which shift do you like\?$/, /^How long is your notice\?$/], then: ['Day', 'A month'], holds: { 'cards[00-1][field0]': 'Day' } },
  'a placeholder below the real label': { markup: form(`<div><div>First name *</div>${input('first', 'placeholder="Enter first name"')}</div><div><div>Last name *</div>${input('last', 'placeholder="Enter last name"')}</div>`, text('email', 'Email'), upload), holds: { first: 'Sam', last: 'Example' }, reads: { first: { label: 'First name', required: true } } },
  'choices whose labels stand beside them': { markup: real(person, upload, ...[['checkbox', 'xshifts', 'Which shifts can you work?'], ['radio', 'xbest', 'Which do you like best?']].map(([type, name, asks]) => `<fieldset><label class="star" for="${name}">${asks}</label>${['Early', 'Late'].map((one, i) => `<div><span><input type="${type}" id="${name}${i}" name="${name}"></span><label for="${name}${i}">${one}</label></div>`).join('')}</fieldset>`)), asks: [/^Which shifts can you work\?$/, /^Which do you like best\?$/], then: ['Early; Late', 'Late'], holds: { xshifts0: true, xshifts1: true, xbest: 'Late' } },
  'all that apply': { markup: form(person, upload, `<div><div>Which plans do you know? Select all that apply. <span>*</span></div>${boxes('xplans', PLANS, 'required')}</div>`), asks: [/^Which plans do you know\? Select all that apply\.$/], then: ['Travel plans; Dental, vision and more'], holds: { xplans: true } },
  'all that apply, with a star over them': { markup: form(person, upload, `<div><div>Which plans do you know? <span>*</span></div>${boxes('xplans', PLANS)}</div>`), asks: [/^Which plans do you know\?$/], then: ['none of these'], holds: { xplans: false } },
  'all that apply, if they like': { markup: form(person, upload, `<div><div>Which plans do you know?</div>${boxes('xplans', PLANS)}</div>`), holds: { xplans: false } },
  'a question nobody can read': { markup: form(person, text('xteam', 'Which team?'), upload, input('q-81ab', 'required'), text('xnote', 'Anything else?')), says: /after "Resume\/CV" and before "Anything else\?".*by hand/ },
  'a heading over more than one question': { markup: form(person, upload, `<h3>More questions</h3><div>${input('q1', 'required')}</div><div>${input('q2', 'required')}</div>`), says: HELD },
};

// Found in review: what a page may do that a reading must not get wrong. As REAL, and:
//   page    what the page itself shows in the end, by an expression, whatever was read
//   wrongly the page notes in `window.wrongly` what must never be pressed
const shut = (one) => `<button type="button" role="option" disabled>${one}</button>`;
// A button that opens a list of its own making; `deaf` options do nothing.
const own = (id, label, shown, rows, more = '') => `<div class="field"><span id="${id}-label">${label}</span><button type="button" id="${id}" aria-haspopup="listbox" aria-expanded="false" aria-controls="${id}-list" aria-labelledby="${id}-label" ${more}>${shown}</button><div role="listbox" id="${id}-list" hidden>${rows}</div></div>${script(`(() => { const [el, menu] = [${find(id)}, ${find(`${id}-list`)}]; el.addEventListener('click', () => { menu.hidden = !menu.hidden; el.setAttribute('aria-expanded', String(!menu.hidden)); });
  menu.addEventListener('click', (event) => { const one = event.target.closest('[role=option]'); if (!one || one.disabled || one.dataset.deaf) return; el.textContent = one.textContent; menu.hidden = true; el.setAttribute('aria-expanded', 'false'); });
  document.addEventListener('mousedown', (event) => { if (!el.parentElement.contains(event.target)) { menu.hidden = true; el.setAttribute('aria-expanded', 'false'); } }); })();`)}`;
const row = (one, more = '') => `<div role="option" ${more}>${one}</div>`;
// The older way: what is said of the list stands on a part around the control. It closes
// on Escape or a choice alone.
const wrapped = (id, label, all, { typed: only = false } = {}) => `<div class="field"><label for="${id}">${label}</label><div id="w-${id}" role="combobox" aria-expanded="false" aria-haspopup="listbox"><input id="${id}" autocomplete="off"></div></div>${script(`(() => { const [box, el] = [${find(`w-${id}`)}, ${find(id)}]; let menu = null; let held = '';
  const close = () => { menu?.remove(); menu = null; box.setAttribute('aria-expanded', 'false'); };
  const open = () => { close(); const all = ${list(all)}.filter((one) => ${only} ? el.value && one.toLowerCase().includes(el.value.toLowerCase()) : true); if (!all.length) return; menu = document.createElement('div'); menu.setAttribute('role', 'listbox'); menu.innerHTML = all.map((one) => '<div role="option">' + one + '</div>').join(''); menu.addEventListener('click', (event) => { if (!event.target.matches('[role=option]')) return; held = el.value = event.target.textContent; close(); }); document.body.append(menu); box.setAttribute('aria-expanded', 'true'); };
  el.addEventListener('click', open); el.addEventListener('input', open); el.addEventListener('keydown', (event) => { if (event.key === 'Escape') close(); }); })();`)}`;
// The value stands to the left of the input, in one row.
const flexed = (id, label, all) => `<div class="field"><label for="${id}">${label}</label><div class="rs" id="${id}-rs" style="display:flex;border:1px solid;padding:4px"><span class="rs-val"></span><div><input id="${id}" role="combobox" aria-expanded="false" style="border:0;width:40px"></div><span class="rs-x" role="button" tabindex="-1">x</span></div></div>${script(`(() => { const [box, el] = [${find(`${id}-rs`)}, ${find(id)}]; let menu = null; const close = () => { menu?.remove(); menu = null; el.setAttribute('aria-expanded', 'false'); };
  el.addEventListener('click', () => { if (menu) return close(); menu = Object.assign(document.createElement('div'), { id: '${id}-menu', innerHTML: ${list(all)}.map((one) => '<div role="option">' + one + '</div>').join('') }); menu.setAttribute('role', 'listbox'); menu.addEventListener('click', (event) => { box.firstElementChild.textContent = event.target.textContent; close(); }); document.body.append(menu); el.setAttribute('aria-controls', menu.id); el.setAttribute('aria-expanded', 'true'); }); el.addEventListener('blur', close); })();`)}`;
const COLORED = (id) => `<style>#${id} .on { background: #064; color: white; }</style>${script(`${find(id)}.addEventListener('click', (event) => { const one = event.target.closest('button'); if (one) for (const other of ${find(id)}.querySelectorAll('button')) other.className = other === one ? 'on' : ''; });`)}`;
const colored = (id, names, at = -1) => `<div id="${id}">${names.map((one, i) => `<button type="button" class="${i === at ? 'on' : ''}">${one}</button>`).join('')}</div>${COLORED(id)}`;
const say = (id) => `(${find(id)}?.querySelector('.on')?.textContent ?? '')`;
const note = (what) => `onclick="window.wrongly = (window.wrongly || '') + ' ${what}'"`;
const BOARD = 'async (said) => ["San Francisco, California, United States", "San Francisco, Cordoba, Argentina"].filter((one) => said.length > 2 && said.toLowerCase().startsWith("san francisco"))';
const yearsIn = (...titles) => titles.map((one, i) => `<h3>${one}</h3>${text(`xq${i}`, 'Years of experience *')}`).join('');
// An input that keeps what was typed when no option was taken. `deaf` options do nothing.
export const keeping = (id, label, all, { deaf = false, more = '', by = 'click', tells = false } = {}) => `<div class="field"><label for="${id}">${label}</label><input id="${id}" role="combobox" aria-expanded="false" aria-autocomplete="list" autocomplete="off" ${more}></div>${script(`(() => { const el = ${find(id)}; let menu = null; const close = () => { menu?.remove(); menu = null; el.setAttribute('aria-expanded', 'false'); };
  let quiet = false; const open = () => { if (quiet) return; close(); const all = el.value ? ${list(all)}.filter((one) => one.toLowerCase().includes(el.value.toLowerCase())) : []; if (!all.length) return; menu = Object.assign(document.createElement('div'), { id: '${id}-menu', innerHTML: all.map((one) => '<div role="option">' + one + '</div>').join('') }); menu.setAttribute('role', 'listbox'); if ('${by}' !== 'mousedown') menu.addEventListener('mousedown', (event) => event.preventDefault()); menu.addEventListener('${by}', (event) => { if (${deaf}) return; el.value = event.target.textContent; window.took = el.value; close(); if (${tells}) { quiet = true; el.dispatchEvent(new Event('input', { bubbles: true })); quiet = false; } }); el.after(menu); el.setAttribute('aria-controls', menu.id); el.setAttribute('aria-expanded', 'true'); };
  el.addEventListener('input', open); el.addEventListener('blur', close); })();`)}`;
// The ways a page may take an option.
export const WAYS = ['pointerdown', 'mousedown', 'mouseup', 'click'];
// Buttons whose answer can be taken back by pressing it again, with a look for `on`.
const toggling = (id, names, at = -1, { looks = [], back = true, stays = '' } = {}) => `<style>#${id} .t-on { ${stays || 'background: #064; color: white;'} }</style><div id="${id}">${names.map((one, i) => `<button type="button" style="${looks[i] ?? ''}" class="${i === at ? 't-on' : 't-no'}">${one}</button>`).join('')}</div>${script(`${find(id)}.addEventListener('click', (event) => { const one = event.target.closest('button'); if (!one) return; const was = one.className === 't-on'; for (const other of ${find(id)}.querySelectorAll('button')) other.className = 't-no'; if (!was || !${back}) one.className = 't-on'; });`)}`;
const ton = (id) => `(${find(id)}?.querySelector('.t-on')?.textContent ?? '')`;
const PERMANENT = { looks: ['background: green', 'background: maroon'], stays: 'outline: 1px solid; box-shadow: 0 0 2px blue;' };
// Buttons that note when one is pressed that nobody asked for.
const only = (id, wanted) => script(`${find(id)}.addEventListener('click', (event) => { const one = event.target.closest('button'); if (one && one.textContent !== '${wanted}') window.wrongly = 'the answer ' + one.textContent; }, true);`);
const behindThem = (id, label, style) => `<div><label for="${id}">${label}</label><div id="${id}-box"><button type="button">Yes</button><button type="button">No</button><input type="checkbox" id="${id}" style="${style}"></div></div>${COLORED(`${id}-box`)}`;
const FAINT = 'position:absolute; opacity:0; pointer-events:none';
const stale = (id, label, all, { hides = "menu.style.display = 'none'", expanded = 'aria-expanded="true"' } = {}) => `<div class="field" style="position:relative"><span id="${id}-label">${label}</span><button type="button" id="${id}" aria-haspopup="listbox" ${expanded} aria-controls="${id}-list" aria-labelledby="${id}-label">Select...</button><div role="listbox" id="${id}-list">${all.map((one) => row(one)).join('')}</div></div>${script(`(() => { const [el, menu] = [${find(id)}, ${find(`${id}-list`)}]; let on = false; const close = () => { on = false; ${hides}; }; close();
  el.addEventListener('click', () => { if (on) return close(); on = true; menu.style.cssText = ''; }); menu.addEventListener('click', (event) => { if (!event.target.matches('[role=option]')) return; el.textContent = event.target.textContent; close(); });
  document.addEventListener('mousedown', (event) => { if (!el.parentElement.contains(event.target)) close(); }); })();`)}`;
const putsBack = (what) => on('start', what);
export const REVIEWED = {
  // Read back only from the page.
  'a preset whose list refuses the choice': { markup: real(person, upload, own('country', 'Country', 'Germany', shut('United States') + row('Germany'))), saved: { country: 'United States' }, asks: [/^Country$/], then: ['Germany'], page: `${find('country')}.textContent`, shows: 'Germany' },
  'a choice that does nothing': { markup: real(person, upload, own('country', 'Country', 'Germany', row('United States', 'data-deaf="1"') + row('Germany'))), saved: { country: 'United States' }, says: /Country.*(yourself|by hand)/, reads: { country: { value: 'Germany' } } },
  'a choice that does nothing under an unknown prompt': { markup: real(person, upload, own('xzone', 'Which time zone? *', 'Select option', row('Pacific', 'data-deaf="1"') + row('Eastern', 'data-deaf="1"'))), asks: [/^Which time zone\?$/], then: ['Pacific'], still: /Which time zone.*(yourself|by hand)/, reads: { xzone: { value: '' } } },
  'an option that is switched off by its code': { markup: real(person, upload, own('xzone', 'Which time zone? *', 'Select...', row('Pacific', 'aria-disabled="true"') + row('Eastern') + row('Central'))), asks: [/^Which time zone\?$/], then: ['Eastern'], reads: { xzone: { options: ['Eastern', 'Central'] } }, holds: { xzone: 'Eastern' } },
  'a value beside the input of its list': { markup: real(person, upload, flexed('xauth', 'Do you hold a permit? *', YES_NO)), asks: [/^Do you hold a permit\?$/], then: ['Yes'], holds: { xauth: 'Yes' } },
  'a button pressed before in a color alone': { markup: real(person, upload, `<div><p>Open to relocation? *</p>${colored('xmove', YES_NO, 0)}</div>`), asks: [/^Open to relocation\?$/], then: ['No'], page: say('xmove'), shows: 'No' },
  'buttons in colors that press nothing': { markup: real(person, upload, `<div><p>Open to relocation? *</p><button type="button" style="background:green">Yes</button><button type="button">No</button></div>`), asks: [/^Open to relocation\?$/], then: ['Yes'], still: /Open to relocation.*(yourself|by hand)/ },
  'buttons with the box behind them named': { markup: real(person, upload, `<div><label for="xq1">Are you over 18? *</label><div id="q-box"><button type="button">Yes</button><button type="button">No</button><input type="checkbox" id="xq1" style="display:none"></div></div>`) + COLORED('q-box'), asks: [/^Are you over 18\?$/], then: ['Yes'], page: say('q-box'), shows: 'Yes', reads: { xq1: { drawn: 'buttons', type: 'radio' } } },
  'more buttons than Yes and No': { markup: real(person, upload, `<div><p>Preferred work mode *</p>${colored('xmode', ['Remote', 'Hybrid', 'On-site'])}</div>`), asks: [/^Preferred work mode$/], then: ['Hybrid'], page: say('xmode'), shows: 'Hybrid' },
  // Presses nothing but one list.
  'things that only look like lists': { markup: real(person, upload, `<button type="submit" aria-haspopup="listbox" ${note('submit')}>Submit now</button><a role="combobox" href="/navigated.html" ${note('link')}>Sign in</a><button type="button" aria-haspopup="listbox" ${note('accept')}>Accept all cookies</button>`) },
  'a list whose button would send the form': { markup: real(person, upload, `<div class="field"><span>Which time zone? *</span><button aria-haspopup="listbox" ${note('send')}>Select...</button></div>`), says: /Which time zone.*yourself/ },
  'two lists that say it on a part around them': { markup: real(person, upload, wrapped('xone', 'Which office? *', ['Here', 'There', 'Austin, Texas']), wrapped('xtwo', 'Which town? *', ['Austin, Texas', 'Boston, Massachusetts'], { typed: true })), asks: [/^Which office\?$/, /^Which town\?$/], then: ['Here', 'Austin, Texas'], page: `${find('xone')}.value + '|' + ${find('xtwo')}.value + '|' + document.querySelectorAll('[role=listbox]').length`, shows: 'Here|Austin, Texas|0' },
  'a list that does not close': { markup: real(person, upload, `<div class="field"><span id="s1">Which time zone? *</span><button type="button" id="xzone" aria-haspopup="listbox" aria-labelledby="s1">Select...</button></div>`, opens('xteam', 'Which team? *', ['Blue', 'Red'])) + script(`${find('xzone')}.addEventListener('click', () => { if (!document.querySelector('#stuck')) document.body.insertAdjacentHTML('beforeend', '<div id="stuck" role="listbox"><div role="option">Pacific</div></div>'); });`), asks: [/^Which time zone\?$/], says: /does not close.*yourself/ },
  // Marks.
  'a note after a star': { markup: form(person, upload, '<p>* If applicable, equity and relocation details will be shared later.</p><p>* Optional benefits include a bicycle.</p>', text('xteam', 'Which team? *'), '<label for="xwhy">Why us? *</label><textarea id="xwhy"></textarea>'), asks: [/^Which team/, /^Why us/], then: ['Blue', 'The work'] },
  'stars beside words that say optional': { markup: form(person, upload, text('xvisa', 'Permit type (if applicable) *'), `<div>${text('xwhy', 'Why us? *')}<span class="hint">(Optional: include links)</span></div>`, `<fieldset><legend>Additional info (optional)</legend>${text('xlevel', 'Security level *')}${text('xmore', 'More')}</fieldset>`), asks: [/^Permit type/, /^Why us/, /^Security level/], then: ['None', 'The work', 'None'], reads: { xmore: { required: false } } },
  'a needed box beside one that is not': { markup: form(person, upload, '<div><h3>Agreements</h3><label><input type="checkbox" id="xc1"> Acknowledge privacy policy *</label><label><input type="checkbox" id="xc2"> Keep my details for future roles</label></div>'), asks: [/Acknowledge privacy policy/], then: ['Yes'], holds: { xc1: true, xc2: false } },
  'marks in the code beside optional words': { markup: `<form>${person}<label for="resume">Resume</label><input type="file" id="resume" required>${text('xcompany', 'Current company')}${text('xsite', 'Website')}<label for="xdoc">Additional documents</label><input type="file" id="xdoc">${text('xpronouns', 'Pronouns (optional)')}${text('xref', 'Referral name (if applicable)')}${send}</form>`, reads: { xcompany: { required: false }, xdoc: { required: false } } },
  'a file on a form that marks what may be left out': { markup: form(text('name', 'Full name'), text('email', 'Email'), upload, '<label for="xdoc">Additional documents</label><input type="file" id="xdoc">', text('xa', 'Pronouns (optional)'), text('xb', 'Referral name (optional)')), reads: { xdoc: { required: false } } },
  'a line that not all is needed': { markup: form('<p>Not all fields are required.</p>', person, upload, text('xmore', 'Additional notes')), holds: { xmore: '' } },
  'marks in many ways': { markup: `<style>.req::after { content: "*"; }</style>${form(person, upload, text('xa', 'Permit <span class="req"></span>'), text('xb', 'Notice period - Required'), text('xc', 'Current level * (1 to 5)'), text('xd', 'Are you eligible*?'), '<div class="field"><h4>Preferred office *</h4><p class="help">Tell us which city</p><input name="xoffice"></div>')}`, asks: [/^Permit$/, /^Notice period$/, /^Current level \(1 to 5\)$/, /^Are you eligible\?$/, /^Preferred office/], then: ['A', 'B', 'C', 'D', 'E'] },
  'brackets and colons around a control': { markup: form(person, upload, `<div><span>Phone area code (</span>${input('xarea')}<span>)</span></div><div><span>Hours </span>${input('xh1')}<span>:</span>${input('xh2')}</div>`), reads: { xarea: { required: false }, xh1: { required: false } } },
  // Answers.
  'a list that offers more than was said': { markup: real(person, upload, search('workAuthorization', 'May you work here?', 'async (said) => ["Yes, with a sponsor only", "No, not allowed"].filter(() => said)', FULL)), means: { workAuthorization: 'workAuthorization' }, saved: { workAuthorization: 'Yes' }, asks: [/^May you work here\?$/], then: ['No, not allowed'], holds: { workAuthorization: 'No, not allowed' } },
  'an offer in other words than the saved place': { markup: real(person, upload, search('location', 'Location (City)', BOARD, FULL)), saved: { location: 'San Francisco, CA' }, asks: [/^Location \(City\)$/], then: ['San Francisco, California, United States'], holds: { location: 'San Francisco, California, United States' } },
  'one question under two titles': { markup: form(person, upload, yearsIn('JavaScript', 'People management')), asks: [/JavaScript.*Years of experience/, /People management.*Years of experience/], then: ['8', '2'], holds: { xq0: '8', xq1: '2' } },
  'one question after two others': { markup: form(person, upload, text('xa', 'Do you hold a permit? *'), text('xb', 'If so, please explain *'), text('xc', 'Do you hold a licence? *'), text('xd', 'If so, please explain *')), asks: [/permit/, /explain.*permit/, /licence/, /explain.*licence/], then: ['Yes', 'One', 'Yes', 'Two'], holds: { xb: 'One', xd: 'Two' } },
  'one question twice, with nothing to tell them apart': { markup: form(person, upload, text('xa', 'Please explain *'), text('xb', 'Please explain *')), asks: [/Please explain.*1 of 2/, /Please explain.*2 of 2/], then: ['One', 'Two'], holds: { xa: 'One', xb: 'Two' } },
  'two long questions with one beginning': { markup: form(person, upload, ...['alpha', 'beta'].map((one, i) => text(`xq${i}`, `Please describe in detail the largest project that you have ever worked on in ${one} *`))), asks: [/alpha$/, /beta$/], then: ['A', 'B'], holds: { xq0: 'A', xq1: 'B' } },
  // Dates.
  'a date the page set the other way round': { markup: form(person, upload, text('start', 'Start date', 'value="04/01/2027" placeholder="YYYY-MM-DD" required')), saved: { startDate: 'January 4, 2027' }, holds: { start: '2027-01-04' } },
  'the same without a pattern': { markup: form(person, upload, text('start', 'Start date', 'value="04/01/2027" required')), saved: { startDate: 'January 4, 2027' }, holds: { start: 'January 4, 2027' } },
  'a year in two digits': { markup: form(person, upload, text('start', 'Start date', 'placeholder="MM/DD/YY" required')), saved: { startDate: 'January 4, 2027' }, holds: { start: '01/04/27' } },
  'a date nobody needs, and words for it': { markup: form(person, upload, text('start', 'Start date (optional)', 'type="date"')), saved: { startDate: 'Two weeks notice' }, holds: { start: '' } },
  // The words of the question.
  'a hint of the field before': { markup: form(person, upload, '<div class="field"><label for="xsite">Website</label><input id="xsite"><p class="hint">Include https://</p></div>', `<div>${radios('xq-81ab', YES_NO)}</div>`.replaceAll('type="radio"', 'type="radio" required')), says: /after "Website".*by hand/ },
  'options with a word about each': { markup: form(person, upload, `<div><p>Which plans do you know? *</p>${PLANS.map((one, i) => `<label><input type="checkbox" name="xplans" id="xp${i}"> ${one}</label><p class="desc">More about ${i}</p>`).join('')}</div>`), asks: [/^Which plans do you know\?$/], then: ['None of these'], holds: { xp2: true, xp0: false } },
  'options that begin with I': { markup: form(person, upload, `<div><p>Select all that apply *</p>${boxes('xi', ['I have managed teams', 'I have built a house'])}</div>`), asks: [/^Select all that apply$/], then: ['I have built a house'] },
  'boxes with a meaning each': { markup: form(person, upload, `<div><p>Which plans do you know? Select all that apply. *</p>${PLANS.map((one, i) => `<label><input type="checkbox" id="xp${i}"> ${one}</label>`).join('')}</div>`), means: { xp0: 'question.a', xp1: 'question.b', xp2: 'question.c' }, asks: [/^Which plans/], then: ['Travel plans'], holds: { xp0: true, xp1: false } },
  'a list that begins with what to do': { markup: form(person, upload, '<div><label for="xhow">Your shift</label><select id="xhow"><option>Select your answer</option><option>Day</option></select></div>'), holds: { xhow: 'Select your answer' } },
  // What the first fixes missed. Lists that their words or place kept out.
  'a list button that says to search': { markup: real(person, upload, own('xland', 'Which country? *', 'Search country...', row('Canada') + row('France'))), asks: [/^Which country\?$/], then: ['France'], holds: { xland: 'France' }, reads: { xland: { required: true, value: '', options: ['Canada', 'France'] } } },
  'the same when nobody needs it': { markup: real(person, upload, own('xland', 'Which country?', 'Search\u2026', row('Canada') + row('France'))), reads: { xland: { required: false, value: '' } }, holds: { xland: '' } },
  'a list that stands on a word for something else': { markup: real(person, upload, own('xsource', 'Which channel? *', 'Newsletter', row('Newsletter') + row('Online search'))), asks: [/^Which channel\?$/], then: ['Online search'], holds: { xsource: 'Online search' } },
  'a needed list worded for accepting': { markup: real(person, upload, `<div class="field"><div class="name">Which terms? *</div><div><button type="button" aria-haspopup="listbox" ${note('accept')}>Accept...</button></div></div>`), says: /Which terms\?.*yourself/ },
  'a needed list that is a link': { markup: real(person, upload, `<div class="field"><div class="name">Which team?<span class="req">*</span></div><div><a role="combobox" href="/navigated.html" ${note('link')}>Choose</a></div></div>`), says: /Which team\?.*yourself/ },
  'a needed list that is switched off': { markup: real(person, upload, own('xteam', 'Which team? *', 'Select...', row('Blue'), 'disabled')), says: /Which team\?.*yourself/ },
  'a needed list outside the form': { markup: real(person, upload) + own('xteam', 'Which team? *', 'Select...', row('Blue') + row('Red')), asks: [/^Which team\?$/], then: ['Red'], holds: { xteam: 'Red' } },
  'the language of the page': { markup: `<header><span>Language</span><button type="button" aria-haspopup="listbox" ${note('menu')}>English</button></header>${real(person, upload)}` },
  // Text that no option was taken for.
  'a list that keeps what was typed': { markup: real(person, upload, keeping('xteam', 'Which team? *', ['Blue team', 'Red team'])), means: { xteam: 'question.team' }, saved: { 'question.team': 'Green' }, says: /Which team\?.*yourself/, page: `${find('xteam')}.value`, shows: '' },
  'the same with more than one that fits': { markup: real(person, upload, keeping('location', 'Location (City) *', ['Springfield, Illinois', 'Springfield, Ohio'])), saved: { location: 'Springfield' }, asks: [/^Location/], then: ['Springfield, Ohio'], page: 'window.took', shows: 'Springfield, Ohio' },
  'the same with an option that does nothing': { markup: real(person, upload, keeping('xteam', 'Which team? *', ['Blue', 'Red'], { deaf: true })), means: { xteam: 'question.team' }, saved: { 'question.team': 'Blue' }, says: /Which team\?.*(yourself|by hand)/, page: `${find('xteam')}.value`, shows: '' },
  'the same when nobody needs it, with nothing that fits': { markup: real(person, upload, keeping('xteam', 'Which team?', ['Blue', 'Red'])), means: { xteam: 'question.team' }, saved: { 'question.team': 'Green' }, page: `${find('xteam')}.value`, shows: '', holds: { xteam: '' } },
  ...Object.fromEntries(WAYS.flatMap((by) => [
    [`an option taken on ${by}`, { markup: real(person, upload, keeping('location', 'Location (City) *', ['Springfield, Illinois, United States'], { by })), saved: { location: 'Springfield, Illinois, United States' }, page: 'window.took', shows: 'Springfield, Illinois, United States', holds: { location: 'Springfield, Illinois, United States' } }],
    [`an option taken on ${by}, with word of it`, { markup: real(person, upload, keeping('location', 'Location (City) *', ['Springfield, Illinois, United States'], { by, tells: true })), saved: { location: 'Springfield, Illinois, United States' }, holds: { location: 'Springfield, Illinois, United States' } }],
    [`an option not taken on ${by}`, { markup: real(person, upload, keeping('location', 'Location (City) *', ['Springfield, Illinois, United States'], { by, deaf: true })), saved: { location: 'Springfield, Illinois, United States' }, says: /Location.*(yourself|by hand)/, page: `${find('location')}.value`, shows: '' }],
  ])),
  // A date that is put back.
  'a date the page puts back': { markup: form(person, upload, text('start', 'Start date', 'value="04/01/2027" required')) + putsBack("if (/[a-z]/i.test(el.value)) el.value = '04/01/2027';"), saved: { startDate: 'January 4, 2027' }, says: /Start date.*by hand/ },
  'a date a script had set, put back': { markup: form(person, upload, text('start', 'Start date', 'required')) + script(`${find('start')}.value = '04/01/2027';`) + putsBack("if (/[a-z]/i.test(el.value)) el.value = '04/01/2027';"), saved: { startDate: 'January 4, 2027' }, says: /Start date.*by hand/ },
  'a date that goes and comes back': { markup: form(person, upload, text('start', 'Start date', 'value="04/01/2027" required')) + putsBack("if (/[a-z]/i.test(el.value)) { window.times = (window.times || 0) + 1; el.value = window.times === 1 ? '' : '04/01/2027'; }"), saved: { startDate: 'January 4, 2027' }, says: /Start date.*by hand/ },
  // Never an answer the person did not give.
  'needed buttons that start on the answer': { markup: real(person, upload, `<div><p>Open to relocation? *</p>${colored('xmove', YES_NO, 0)}</div>`) + only('xmove', 'Yes'), asks: [/^Open to relocation\?$/], then: ['Yes'], still: /Open to relocation\?.*yourself/, page: say('xmove'), shows: 'Yes' },
  'needed buttons that start on the other answer': { markup: real(person, upload, `<div><p>Open to relocation? *</p>${colored('xmove', YES_NO, 0)}</div>`) + only('xmove', 'No'), asks: [/^Open to relocation\?$/], then: ['No'], page: say('xmove'), shows: 'No', holds: {} },
  'a button that takes its answer back': { markup: real(person, upload, `<div><p>Open to relocation? *</p>${toggling('xmove', YES_NO, 0)}</div>`) + only('xmove', 'Yes'), asks: [/^Open to relocation\?$/], then: ['Yes'], page: ton('xmove'), shows: 'Yes' },
  'the same among three': { markup: real(person, upload, `<div><p>Preferred work mode *</p>${toggling('xmode', ['Remote', 'Hybrid', 'On-site'], 1)}</div>`) + only('xmode', 'Hybrid'), asks: [/^Preferred work mode$/], then: ['Hybrid'], page: ton('xmode'), shows: 'Hybrid' },
  'buttons with a color each, one of them on': { markup: real(person, upload, `<div><p>Open to relocation? *</p>${toggling('xmove', YES_NO, 0, PERMANENT)}</div>`) + only('xmove', 'Yes'), asks: [/^Open to relocation\?$/], then: ['Yes'], still: /Open to relocation\?.*yourself/, page: ton('xmove'), shows: 'Yes' },
  'buttons with a color each, none of them on': { markup: real(person, upload, `<div><p>Open to relocation? *</p>${toggling('xmove', YES_NO, -1, { ...PERMANENT, back: false })}</div>`) + only('xmove', 'Yes'), asks: [/^Open to relocation\?$/], then: ['Yes'], page: ton('xmove'), shows: 'Yes' },
  'a color on the answer, with the other switched off': { markup: real(person, upload, `<div><p>Open to relocation? *</p>${toggling('xmove', YES_NO, 0).replace('class="t-no">No', 'disabled class="t-no">No')}</div>`), asks: [/^Open to relocation\?$/], then: ['Yes'], still: /Open to relocation\?.*yourself/, page: ton('xmove'), shows: 'Yes' },
  'a button that is switched off': { markup: real(person, upload, `<div><p>Preferred work mode *</p>${colored('xmode', ['Remote', 'Hybrid', 'On-site']).replace('class="">Remote', 'disabled class="">Remote')}</div>`), asks: [/^Preferred work mode$/], then: ['Hybrid'], page: say('xmode'), shows: 'Hybrid' },
  // A list is open when its options can be seen.
  'lists that always say they are open': { markup: real(person, upload, stale('xteam', 'Which team? *', ['Blue', 'Red']), stale('xzone', 'Which time zone? *', ['Pacific', 'Eastern'])), asks: [/^Which team\?$/, /^Which time zone\?$/], then: ['Red', 'Pacific'], holds: { xteam: 'Red', xzone: 'Pacific' } },
  'a list that turns clear when it closes': { markup: real(person, upload, stale('xteam', 'Which team? *', ['Blue', 'Red'], { hides: "menu.style.cssText = 'opacity:0;pointer-events:none;position:absolute'", expanded: 'aria-expanded="false"' }), opens('xzone', 'Which time zone? *', ['Pacific', 'Eastern'])), asks: [/^Which team\?$/, /^Which time zone\?$/], then: ['Red', 'Pacific'], holds: { xteam: 'Red', xzone: 'Pacific' } },
  'a list that folds up when it closes': { markup: real(person, upload, stale('xteam', 'Which team? *', ['Blue', 'Red'], { hides: "menu.style.cssText = 'height:0;overflow:hidden'" }), opens('xzone', 'Which time zone? *', ['Pacific', 'Eastern'])), asks: [/^Which team\?$/, /^Which time zone\?$/], then: ['Red', 'Pacific'], holds: { xteam: 'Red', xzone: 'Pacific' } },
  // Boxes behind buttons.
  ...Object.fromEntries([['of one point', 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)'], ['cut away', 'position:absolute;clip-path:inset(50%);width:20px;height:20px'], ['cut in the older way', 'position:absolute;clip:rect(0 0 0 0);width:20px;height:20px'], ['without color', FAINT]]
    .map(([name, style]) => [`a box behind buttons, ${name}`, { markup: real(person, upload, behindThem('xq1', 'Are you over 18? *', style)), asks: [/^Are you over 18\?$/], then: ['Yes'], page: say('xq1-box'), shows: 'Yes', reads: { xq1: { drawn: 'buttons', type: 'radio', options: YES_NO } } }])),
  // Buttons nobody has to press.
  'buttons to go faster': { markup: real(`<div><p>Want to apply faster?</p><button type="button" style="background:green" ${note('autofill')}>Autofill</button><button type="button" ${note('skip')}>Skip</button></div>`, `<div><p>Need a hand?</p><button type="button" style="background:green" ${note('chat')}>Chat now</button><button type="button" ${note('later')}>Later</button></div>`, person, upload) },
  'buttons in colors that nobody needs': { markup: real(person, upload, `<div><p>Open to relocation?</p>${colored('xmove', YES_NO, 0)}</div>`) + only('xmove', ''), page: say('xmove'), shows: 'Yes', reports: [/Open to relocation\?/] },
  'the same with a saved answer': { markup: real(person, upload, `<div><p>Open to relocation?</p>${colored('xmove', YES_NO, 0)}</div>`) + only('xmove', 'No'), means: { 'Open to relocation?': 'willingToRelocate' }, saved: { willingToRelocate: 'No' }, page: say('xmove'), shows: 'No' },
  'needed buttons whose words also do something': { markup: real(person, upload, `<div><p>Current status *</p>${colored('xstate', ['Open to work', 'Start later'])}</div>`), asks: [/^Current status$/], then: ['Start later'], page: say('xstate'), shows: 'Start later' },
  'needed buttons worded for accepting': { markup: real(person, upload, `<div><p>Our terms *</p><button type="button" ${note('accept')}>Accept</button><button type="button" ${note('decline')}>Decline</button></div>`), says: /Our terms.*yourself/ },
  'a value beside the input of its list, in a filled part': { markup: real(person, upload, flexed('xauth', 'Do you hold a permit? *', YES_NO).replace('border:1px solid;', 'background:#eee;')), asks: [/^Do you hold a permit\?$/], then: ['Yes'], holds: { xauth: 'Yes' } },
};

// What real systems do beside the questions: uploads that send at once, numbers they
// write in their own way, fields for robots, parts to add, and lists that say in no
// way that they are lists. As STUCK, and:
//   means    the meaning of a field, where its label does not tell the test
//   files    the uploads that got a file
//   sent     the résumé reached the page although the job is parked in the end
//   reports  what the person is told besides
// A page notes in `window.wrongly` what must never be pressed, and in `window.took` how
// often it got the file.
const DUMMY = '+1 202 555 0143';
const shows = (box, run = '') => `const box = ${box}; const file = el.files[0]; if (!file) return; window.took = (window.took || 0) + 1; ${run}`;
const taken = (id, box, run) => script(`${find(id)}.addEventListener('change', (event) => { const el = event.target; ${shows(box, run)} });`);
const CHIP = "box.innerHTML = '<p>' + file.name + ' (12 KB)</p><button type=\"button\" aria-label=\"Remove file\">&times;</button>';";
const attach = (id, label, star = '') => `<div role="group" aria-labelledby="${id}-title" class="file-upload"><div id="${id}-title" class="label">${label}${star}</div><div class="wrapper" id="${id}-box">
  <div class="buttons">${['Attach', 'Dropbox', 'Google Drive', 'Enter manually'].map((one) => `<button type="button">${one}</button>`).join('')}</div><label class="away" for="${id}">Attach</label><input id="${id}" class="away" type="file" accept=".pdf,.doc"><p class="types">Accepted file types: pdf, doc</p></div></div>`;
const bare = (more = '') => `<input type="file" accept=".pdf" ${more} style="display:none">`;
// Nothing in its code says that it is a list.
const plainList = (id, label, all, { more = '', dead = false, several = false } = {}) => `<div class="field" id="${id}-box" style="position:relative"><div class="name">${label}</div><div class="fake" id="${id}" style="cursor:pointer" ${more}><span class="says">Select an option</span> <i>&#9662;</i></div></div>${dead ? '' : script(`(() => {
  const box = ${find(`${id}-box`)}; const fake = ${find(id)}; let menu = null;
  fake.addEventListener('click', () => {
    if (menu) { menu.remove(); menu = null; return; }
    menu = document.createElement('div'); menu.className = 'menu';
    for (const one of ${list(all)}) { const row = document.createElement('div'); row.textContent = one; row.addEventListener('click', () => { fake.querySelector('.says').textContent = one; menu.remove(); menu = null; }); menu.append(row); }
    box.append(menu);
  });
  document.addEventListener('mousedown', (event) => { if (menu && !box.contains(event.target)) { menu.remove(); menu = null; } });
})();`)}`;
// Several choices as chips, each with a button that takes it out again.
const chips = (id, label, all) => `<div class="field" id="${id}-box"><label id="${id}-label" for="${id}">${label}</label><div class="shell"><div class="control"><div class="values"><span class="chips"></span><span class="placeholder">Select...</span><input id="${id}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-labelledby="${id}-label"></div></div></div></div>${script(`(() => {
  const box = ${find(`${id}-box`)}; const input = ${find(id)}; const held = []; let menu = null;
  const draw = () => { box.querySelector('.chips').innerHTML = held.map((one) => '<span class="select__multi-value"><span>' + one + '</span><span role="button" aria-label="Remove ' + one + '">x</span></span>').join(''); box.querySelector('.placeholder').hidden = held.length > 0; };
  const close = () => { menu?.remove(); menu = null; input.setAttribute('aria-expanded', 'false'); };
  const open = () => { menu = Object.assign(document.createElement('div'), { className: 'menu', id: '${id}-listbox' }); menu.setAttribute('role', 'listbox'); menu.setAttribute('aria-multiselectable', 'true');
    for (const one of ${list(all)}.filter((name) => !held.includes(name))) { const row = Object.assign(document.createElement('div'), { textContent: one }); row.setAttribute('role', 'option'); row.addEventListener('click', () => { held.push(one); draw(); close(); }); menu.append(row); }
    box.querySelector('.control').append(menu); input.setAttribute('aria-controls', menu.id); input.setAttribute('aria-expanded', 'true'); };
  box.querySelector('.control').addEventListener('mousedown', (event) => {
    event.preventDefault();
    const out = event.target.closest('[role=button]');
    if (out) { held.splice(held.indexOf(out.previousSibling.textContent), 1); return draw(); }
    if (event.target.closest('.menu')) return;
    input.focus(); if (menu) close(); else open();
  });
  input.addEventListener('blur', close);
})();`)}`;
const several = (id, label, says, all, told) => `<div class="field"><span id="${id}-label">${label}</span><button type="button" id="${id}" aria-haspopup="listbox" aria-expanded="false" aria-controls="${id}-list" aria-labelledby="${id}-label">${says}</button><div role="listbox" aria-multiselectable="true" id="${id}-list" hidden>${all.map((one) => `<div role="option" aria-selected="false">${one}</div>`).join('')}</div></div>${script(`(() => { const [el, menu] = [${find(id)}, ${find(`${id}-list`)}]; const close = () => { menu.hidden = true; el.setAttribute('aria-expanded', 'false'); };
  el.addEventListener('click', () => { menu.hidden = !menu.hidden; el.setAttribute('aria-expanded', String(!menu.hidden)); });
  menu.addEventListener('click', (event) => { const one = event.target.closest('[role=option]'); if (!one) return; one.setAttribute('aria-selected', String(one.getAttribute('aria-selected') !== 'true')); const held = [...menu.querySelectorAll('[aria-selected=true]')].map((other) => other.textContent); window.held = held.join('|'); el.textContent = held.length ? (${told} ? held.join(', ') : held.length + ' selected') : '${says}'; });
  document.addEventListener('mousedown', (event) => { if (!el.parentElement.contains(event.target)) close(); }); })();`)}`;
const NO_NAME = { firstName: null, lastName: null };
const STREETS = text('street', 'Street address', 'required') + text('city', 'City', 'required');
const HOME = { street: 'street', city: 'city', state: 'state', zip: 'postcode' };
export const SITES = {
  // 4. Uploads.
  'an upload named only by its button': { markup: real(person, attach('resume', 'Resume/CV', STAR), attach('xletter', 'Cover letter')) + taken('resume', find('resume-box'), CHIP), reads: { resume: { label: 'Resume/CV', required: true, visible: true }, xletter: { label: 'Cover letter', required: false } }, files: ['resume'] },
  'the same with a question left': { markup: real(person, attach('resume', 'Resume/CV', STAR), text('xwhy', 'Why us? *')) + taken('resume', find('resume-box'), CHIP), asks: [/^Why us\?$/], then: ['The work'], files: ['resume'] },
  'an upload that fills in the form, before the real one': { markup: real(`<div id="auto"><h3>Autofill from resume</h3><p>Upload your resume here to fill in the fields below.</p><button type="button">Upload file</button>${bare()}</div>`, person, `<div class="entry"><label class="star" for="resume">Resume</label><div id="resume-box"><button type="button">Upload File</button><p>or drag and drop here</p>${bare('id="resume"')}</div></div>`) + taken('resume', find('resume-box'), `${CHIP} box.querySelector('p').textContent = file.name;`), reads: { resume: { label: 'Resume', required: true, visible: true } }, files: ['resume'] },
  'an upload that fills in the form, alone': { markup: real(`<div id="auto"><h3>Autofill from resume</h3><div id="resume-box"><button type="button">Upload file</button>${bare('id="resume"')}</div></div>`, person) + taken('resume', find('resume-box'), CHIP), files: ['resume'] },
  'a message far away that it failed': { markup: real(person, upload) + '<div id="toasts"></div>' + taken('resume', find('toasts'), "box.innerHTML = '<div>' + file.name + ' failed to upload</div>';"), says: /failed to upload.*yourself/, sent: true },
  'a message in its box that it failed': { markup: real(person, `<div class="field"><span>* Resume</span><div id="resume-box"><label for="resume">Choose a file</label><input type="file" id="resume" class="away"><p id="said"></p></div></div>`) + taken('resume', find('said'), "box.textContent = 'Something went wrong with this file. Please try again.'; el.value = '';"), reads: { resume: { label: 'Resume', required: true } }, says: /Something went wrong.*yourself/, sent: true },
  'a warning that was there before': { markup: real(person, `<div class="field"><label for="resume">Resume</label><p>Files over 5 MB will fail to upload.</p><input type="file" id="resume"></div>`), files: ['resume'] },
  'an upload behind a link': { markup: real(person, `<div class="field" id="resume-box"><label for="resume">Resume *</label><div><a href="#" class="btn">Upload resume</a> or <a href="#">Paste resume</a></div>${bare('id="resume"')}</div><textarea name="resumetext-value" style="display:none"></textarea>`) + taken('resume', find('resume-box'), "el.insertAdjacentHTML('beforebegin', '<p>' + file.name + '</p>');"), reads: { resume: { required: true, visible: true } }, files: ['resume'] },
  'an upload behind a button under a heading': { markup: real(person, `<section><h3>Resume *</h3><div><button type="button">Upload Resume</button><div>${bare('id="attachment" name="cResume" required')}</div><p id="said"></p></div></section>`) + taken('attachment', find('said'), 'box.textContent = file.name;'), means: { attachment: 'resume' }, reads: { attachment: { label: 'Resume', required: true, visible: true } }, files: ['attachment'] },
  'an area to drop a file': { markup: real(person, `<section><div class="dropzone" tabindex="0">Drag and drop your resume here or browse${bare('id="attachment"')}</div></section>`) + taken('attachment', "document.querySelector('.dropzone')", "el.insertAdjacentHTML('beforebegin', '<b>' + file.name + '</b>');"), means: { attachment: 'resume' }, files: ['attachment'] },
  'the same that shows nothing of a file': { markup: real(person, `<section><div class="dropzone" tabindex="0">Drag and drop your resume here or browse${bare('id="attachment"')}</div></section>`), means: { attachment: 'resume' }, files: ['attachment'], says: /does not show.*yourself/, sent: true },
  'a button that makes its input when it is pressed': { markup: real(person, `<div class="field"><span>Resume *</span><button type="button">Upload resume</button></div>`), says: /r.sum. upload|Upload.*yourself/i },
  'a label around it all': { markup: real(person, `<label><div>Resume/CV ✱</div><div><a class="btn">ATTACH RESUME/CV</a><input type="file" id="resume" class="away"><span id="said"></span></div></label>`) + taken('resume', find('said'), "box.textContent = file.name.toUpperCase() + ' Couldn\\'t auto-read resume.';"), files: ['resume'] },
  'an upload that takes its time': { markup: real(person, `<div class="field"><label for="resume">Resume</label><div id="resume-box"><input type="file" id="resume"></div></div>`) + taken('resume', find('resume-box'), "box.innerHTML = '<p>Uploading…</p>'; setTimeout(() => { box.innerHTML = '<p>' + file.name + '</p>'; }, 700);"), files: ['resume'] },
  'a file that goes without a trace': { markup: real(person, `<div class="field"><label for="resume">Resume</label><div id="resume-box"><input type="file" id="resume"></div></div>`) + taken('resume', find('resume-box'), "el.value = '';"), says: /does not show.*yourself/, sent: true },
  'an upload that goes without a trace': { markup: real(person, `<div class="field"><label for="resume">Resume</label><div id="resume-box"><input type="file" id="resume"></div></div>`) + taken('resume', find('resume-box'), "box.innerHTML = '<p>Thank you</p>';"), says: /yourself/, sent: true },
  'another file that is needed': { markup: real(person, upload, `<div class="field"><label for="xsample">Work sample *</label>${'<input type="file" id="xsample">'}</div>`), says: /Work sample.*yourself/ },
  // 5. Phone numbers the site writes in its own way.
  'a number in the form’s own notation': { markup: form(person, upload) + on('phone', "el.value = '(202) 555-0143';"), saved: { phone: DUMMY }, holds: { phone: '(202) 555-0143' } },
  'a number whose code stands beside it': { markup: `${WIDGETS}${form(text('name', 'Full name'), text('email', 'Email', 'type="email"'), `<div><label for="phone">Phone</label><div class="control"><button type="button" id="dial" class="flag" aria-haspopup="listbox" title="Germany: +49">+49</button><input id="phone" type="tel"></div></div>`, upload)}` + on('phone', "el.value = '030 1234567';"), saved: { phone: '+49 30 1234567' }, holds: { phone: '030 1234567' } },
  'a number under the code of another country': { markup: `${WIDGETS}${form(text('name', 'Full name'), text('email', 'Email', 'type="email"'), `<div><label for="phone">Phone</label><div class="control"><button type="button" id="dial" class="flag" aria-haspopup="listbox" title="Germany: +49">+49</button><input id="phone" type="tel"></div></div>`, upload)}` + on('phone', "el.value = '202-555-0143';"), saved: { phone: DUMMY, country: 'United States' }, says: /Phone.*(yourself|by hand)/ },
  'a number that lost its last digit': { markup: form(person, upload) + on('phone', "el.value = '1 (202) 555-014';"), saved: { phone: DUMMY }, says: /Phone.*(yourself|by hand)/ },
  'a number without its code': { markup: form(person, upload) + on('phone', "el.value = '30 1234567';"), saved: { phone: '+49 30 1234567' }, says: /Phone.*(yourself|by hand)/ },
  'a link with its scheme added': { markup: form(person, upload, text('site', 'LinkedIn *')) + on('site', "el.value = 'https://' + el.value + '/';"), means: { site: 'linkedinLink' }, saved: { linkedinLink: 'linkedin.example/in/sam' }, holds: { site: 'https://linkedin.example/in/sam/' } },
  // 6. Traps and hidden fields.
  'a field for robots': { markup: form(person, upload, `<div style="position:absolute;left:-5000px">${input('hp_7f2b')}</div>`), means: { hp_7f2b: 'fullName' }, holds: { hp_7f2b: '' }, reads: { hp_7f2b: { visible: false } } },
  'a field for robots with a good name': { markup: form(person, upload, `<div style="height:0;overflow:hidden;position:absolute" aria-hidden="true"><label>Name <input id="nickname" name="nickname" tabindex="-1" autocomplete="off"></label></div>`), means: { nickname: 'fullName' }, holds: { nickname: '' } },
  'a field for robots that everybody sees': { markup: form(person, upload, text('nickname', 'If you are human, leave this field blank', 'required')), means: { nickname: 'fullName' }, holds: { nickname: '' } },
  'a field that may be left blank': { markup: form(person, upload, text('xteam', 'Team, leave blank if you have none *')), asks: [/^Team/], then: ['Blue'] },
  'a list nobody sees behind one they do': { markup: form(person, upload, pick('gender', 'Gender', GENDERS), `<div style="display:none"><select name="gender_native"><option>Select...</option>${GENDERS.map((one) => `<option>${one}</option>`).join('')}</select></div>`), holds: { gender: 'Male' } },
  'parts of an address that the page fills in itself': { markup: form(person, text('location', 'Address *'), `<div class="away" aria-hidden="true">${['city', 'postcode', 'country'].map((one) => `<input name="${one}" id="${one}" tabindex="-1">`).join('')}</div>`, upload) + '<style>.away { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }</style>' + on('location', `${find('city')}.value = 'Springfield';`), holds: { city: 'Springfield' } },
  // 7. Parts to add, names, addresses and where the job was found.
  'work and schools to add': { markup: form(person, upload, '<section><h3>Work experience</h3><button type="button">+ Add</button></section>', '<div><b>Education</b> <button type="button">Add education</button></div>'), reports: [/Work experience/, /Education/] },
  'a school that must be added': { markup: form(person, upload, '<section><h3>Education *</h3><button type="button">Add</button></section>'), says: /Education.*yourself/ },
  'two names from one': { markup: form(split, upload), saved: NO_NAME, asks: [/^First name \(.*Sam Example.*"Sam"/, /^Last name \(.*Sam Example.*"Example"/], then: ['Sam', 'Example'], holds: { first: 'Sam', last: 'Example' } },
  'two names from three words': { markup: form(split, upload), saved: { ...NO_NAME, fullName: 'Ana Ruiz Example' }, asks: [/^First name \(your full name is Ana Ruiz Example\)$/, /^Last name/], then: ['Ana', 'Ruiz Example'], holds: { last: 'Ruiz Example' } },
  'parts of an address': { markup: form(person, STREETS, pick('state', 'State', ['Illinois', 'Ohio'], 'required'), text('zip', 'Zip code', 'required'), upload), means: HOME, saved: { street: '1 Example Street', postcode: '62700', location: 'Springfield, IL, United States' }, holds: { street: '1 Example Street', city: 'Springfield', state: 'Illinois', zip: '62700' } },
  'parts of an address nobody gave': { markup: form(person, STREETS, text('zip', 'Zip code', 'required'), upload), means: HOME, saved: { location: 'Springfield' }, asks: [/^Street address$/, /^City$/, /^Zip code$/], then: ['1 Example Street', 'Springfield', '62700'] },
  'where the job was found': { markup: form(person, upload, pick('xhow', 'How did you hear about us? *', ['LinkedIn', 'A friend']), text('xhow2', 'How did you learn about this job? *')), saved: { heardAbout: 'LinkedIn' }, holds: { xhow: 'LinkedIn', xhow2: 'LinkedIn' } },
  'where the job was found, in no option': { markup: form(person, upload, pick('xhow', 'How did you hear about us? *', ['Radio', 'A friend'])), saved: { heardAbout: 'LinkedIn' }, asks: [/^How did you hear about us\?$/], then: ['A friend'], holds: { xhow: 'A friend' } },
  // Lists that do not say so, and lists that take several.
  'a list that says nowhere that it is one': { markup: real(person, upload, plainList('xzone', 'Which time zone? *', ['Pacific', 'Eastern'])), asks: [/^Which time zone\?$/], then: ['Eastern'], holds: { xzone: 'Eastern' }, reads: { xzone: { drawn: 'list', options: ['Pacific', 'Eastern'], required: true, value: '' } } },
  'the same that does not open': { markup: real(person, upload, plainList('xzone', 'Which time zone? *', [], { dead: true })), says: /Which time zone.*yourself/ },
  'the same that nobody has to answer': { markup: real(person, upload, plainList('xzone', 'Which time zone?', [], { dead: true })), reports: [/Which time zone/] },
  'a box that opens a list and takes no text': { markup: real(person, upload, `<div class="field" id="xzone-box" style="position:relative"><label for="xzone">Which time zone? *</label><input id="xzone" readonly placeholder="Select"></div>`) + script(`${find('xzone')}.addEventListener('click', (event) => { document.querySelector('.menu')?.remove(); const menu = Object.assign(document.createElement('ul'), { className: 'menu', innerHTML: '<li>Pacific</li><li>Eastern</li>' }); menu.addEventListener('click', (one) => { event.target.value = one.target.textContent; menu.remove(); }); ${find('xzone-box')}.append(menu); }); ${find('xzone')}.addEventListener('blur', () => document.querySelector('.menu')?.remove());`), asks: [/^Which time zone\?$/], then: ['Pacific'], holds: { xzone: 'Pacific' }, reads: { xzone: { drawn: 'list', options: ['Pacific', 'Eastern'], label: 'Which time zone?' } } },
  'places for what is typed, without a word that they are a list': { markup: real(person, upload, `<div class="field" id="location-box"><label for="location">Current location *</label><input id="location" autocomplete="off"><input type="hidden" name="selected"><div class="dropdown-results"></div></div>`) + script(`(() => { const [el, out] = [${find('location')}, document.querySelector('.dropdown-results')]; const offers = ${TOWNS}; let chosen = '';
      el.addEventListener('input', async () => { chosen = ''; out.innerHTML = (await offers(el.value)).map((one) => '<div>' + one + '</div>').join(''); });
      out.addEventListener('mousedown', (event) => event.preventDefault());
      out.addEventListener('click', (event) => { chosen = event.target.textContent; el.value = chosen; out.innerHTML = ''; });
      el.addEventListener('blur', () => { el.value = chosen; out.innerHTML = ''; }); })();`), asks: [/^Current location$/], then: ['Springfield, Ohio, United States'], holds: { location: 'Springfield, Ohio, United States' } },
  'words that only look like a list': { markup: real(person, upload, `<div><p>Select one</p>${radios('xadult', YES_NO)}</div><p>Please select</p><a href="#gone" onclick="window.wrongly = 'link'">Select a plan</a> <button onclick="window.wrongly = 'button'">Choose an option</button> <div onclick="window.wrongly = 'text'">Please select your files with care</div>`) },
  'a list that takes several': { markup: real(person, upload, chips('xplans', 'Which plans do you know? *', PLANS)), asks: [/^Which plans do you know\?$/], then: ['Travel plans; Dental, vision and more'], holds: { xplans: 'Travel plans, Dental, vision and more' } },
  'a list that takes several, with a saved answer it lacks': { markup: real(person, upload, chips('xplans', 'Which plans do you know? *', PLANS)), saved: { 'question.xplans': 'Travel plans; Car plans' }, means: { xplans: 'question.xplans' }, asks: [/^Which plans do you know\?$/], then: ['Travel plans'], holds: { xplans: 'Travel plans' } },
  // A list that stays open for more, and says on its button how many are chosen.
  ...Object.fromEntries([['Select all that apply', false], ['Choose as many as apply', false], ['Select all that apply', true]].map(([says, told]) => [`a list that says "${says}"${told ? ', and what is chosen' : ''}`, { markup: real(person, upload, several('xplans', 'Which plans do you know? *', says, PLANS, told)), asks: [/^Which plans do you know\?$/], then: ['Travel plans; None of these'], holds: { xplans: 'Travel plans, None of these' }, page: 'window.held', shows: 'Travel plans|None of these' }])),
  'a list of the browser that takes several': { markup: form(person, upload, `<div class="field"><label for="xplans">Which plans do you know? *</label><select id="xplans" multiple>${PLANS.map((one) => `<option>${one}</option>`).join('')}</select></div>`), asks: [/^Which plans do you know\?$/], then: ['Travel plans; None of these'], holds: { xplans: 'Travel plans, None of these' } },
};

// Ten whole forms, each in the manner of one kind of application system. The file goes
// to the server the moment it is chosen; `posts` is what the page does then:
//   to     'taken', or 'refused' for an answer that is no success
//   shows  what it puts in `box` when that is over, from `file` and the server's `name`
// `one` is what the person says to each question, `ends` why the job is parked with the
// file already there, `reports` as above.
const posts = (id, box, { to = 'taken', busy = "box.innerHTML = '<p>Uploading…</p>';", shows: after, wait = 400 }) => script(`${find(id)}.addEventListener('change', async (event) => { const el = event.target; const file = el.files[0]; if (!file) return; const box = ${box}; ${busy}
  const got = await fetch('/files/${to}?wait=${wait}&name=' + encodeURIComponent(file.name), { method: 'POST', body: file }); const name = got.ok ? (await got.json()).name : ''; ${after} });`);
const RENAMED = "box.innerHTML = '<a href=\"#\">' + name + '</a> <button type=\"button\">Remove</button>';";
const MORE = ['Male', 'Female', 'Decline to answer'];
const RACE = ['White', 'Asian', 'Black or African American', 'Two or more races', 'Decline to answer'];
const basics = text('name', 'Full name *') + text('email', 'Email *', 'type="email"') + text('phone', 'Phone *', 'type="tel"');
const surveyLists = `<h2>Voluntary self-identification</h2>${search('gender', 'Gender', MORE)}${search('race', 'Race', RACE)}${search('veteran', 'Veteran status', VETERAN)}${search('disability', 'Disability status', DISABILITY)}`;
const surveyBrowser = `<h2>Equal opportunity</h2>${pick('gender', 'Gender', MORE)}${pick('race', 'Race', RACE)}${pick('veteran', 'Veteran status', VETERAN)}`;
export const SYSTEMS = {
  'one long page of lists that search': {
    markup: real('<h1>Example Role</h1><p>* indicates a required field</p>', split, text('email', 'Email *', 'type="email"'), text('phone', 'Phone *', 'type="tel"'), search('location', 'Location (City)', TOWNS, FULL), attach('resume', 'Resume/CV', STAR), attach('xletter', 'Cover letter'),
      search('xauth', 'Do you hold a forklift permit?', YES_NO, FULL), text('xwhy', `Why us?${STAR}`), surveyLists) + posts('resume', find('resume-box'), { shows: "box.innerHTML = '<p>' + file.name + '</p><button type=\"button\" aria-label=\"Remove file\">x</button>';" }),
    saved: { location: 'Shelbyville, Illinois' }, asks: [/^Do you hold a forklift permit\?$/, /^Why us\?$/], then: ['Yes', 'The work'], holds: { xauth: 'Yes', xwhy: 'The work', gender: 'Male', race: 'White', disability: DISABILITY[1], location: 'Shelbyville, Illinois, United States' } },
  'cards of questions under a file with a new name': {
    markup: real('<h4>Submit your application</h4>', `<ul><li><label><div>Resume/CV ✱</div><div><a class="btn">ATTACH RESUME/CV</a><input type="file" id="resume" class="away"><span id="said"></span></div></label></li></ul>`, text('name', 'Full name ✱'), text('email', 'Email ✱', 'type="email"'), text('phone', 'Phone ✱', 'type="tel"'), text('xorg', 'Current company'),
      `<h4>Links</h4>${text('site', 'LinkedIn URL')}`, `<h4>Example questions</h4><div><div>Can you work on Sundays?<span>✱</span></div>${radios('cards[a1][field0]', YES_NO)}</div>`, surveyBrowser, '<textarea name="comments" placeholder="Add anything else"></textarea>')
      + posts('resume', find('said'), { busy: "box.textContent = 'Reading your resume...';", shows: "el.value = ''; box.textContent = 'Success! ' + name;" }),
    means: { site: 'linkedinLink' }, saved: { linkedinLink: 'https://linkedin.example/in/sam' }, asks: [/^Can you work on Sundays\?$/], then: ['No'], holds: { 'cards[a1][field0]': 'No', gender: 'Male', site: 'https://linkedin.example/in/sam' }, reports: [/shows the file.*Resume_Sam-7f2b\.pdf/] },
  'buttons for yes and no, and a panel that fills in the form': {
    markup: real(`<div id="auto"><h3>Autofill from resume</h3><p>Upload your resume here to fill in the fields below.</p><button type="button">Upload file</button>${bare()}</div>`, `<div class="entry"><label class="star" for="name">Name</label>${input('name')}</div>`, `<div class="entry"><label class="star" for="email">Email</label>${input('email', 'type="email"')}</div>`,
      `<div class="entry"><label class="star" for="resume">Resume</label><div id="resume-box"><button type="button">Upload File</button><p>or drag and drop here</p>${bare('id="resume"')}</div></div>`, yesNo('xremote', 'Have you worked from home?'), typed('xzone', 'Which time zone?', ['Pacific', 'Eastern']), `<div class="entry"><p>Gender</p>${radios('gender', MORE)}</div>`)
      + posts('resume', find('resume-box'), { busy: "box.innerHTML = '<div role=\"progressbar\" aria-valuenow=\"30\" aria-valuemax=\"100\" style=\"height:4px;background:green\"></div>';", shows: "box.innerHTML = '<p>' + file.name.slice(0, 6) + '…pdf</p>';", wait: 900 }),
    asks: [/^Have you worked from home\?$/, /^Which time zone\?$/], then: ['Yes', 'Eastern'], holds: { xremote: 'Yes', xzone: 'Eastern', gender: 'Male' } },
  'an account form of buttons that open lists': {
    markup: real('<h2>My information</h2>', opens('country', 'Country *', ['Canada', 'United States of America']), split, text('email', 'Email *', 'type="email"'), opens('device', 'Phone device type *', ['Home', 'Mobile', 'Work']), text('phone', 'Phone number *', 'type="tel"'),
      `<h2>My experience</h2><section><h3>Work experience</h3><button type="button">Add</button></section><section><h3>Resume *</h3><div id="drop"><div class="dropzone" tabindex="0">Drop files here or <button type="button">Select files</button>${bare('id="resume"')}</div></div></section>`, '<h2>Questions</h2>', opens('xshift', 'Which shift? *', ['Day', 'Night']), '<h2>Voluntary disclosures</h2>', opens('gender', 'Gender', MORE), opens('veteran', 'Veteran status', VETERAN))
      + posts('resume', find('drop'), { busy: '', shows: "box.insertAdjacentHTML('beforeend', '<div><b>' + file.name + '</b><span>Successfully uploaded</span></div>'); el.value = '';", wait: 1200 }),
    saved: { location: 'Springfield, Illinois, United States', country: 'United States', phoneType: 'Mobile' }, asks: [/^Which shift\?$/], then: ['Night'], holds: { xshift: 'Night', gender: 'Male', veteran: VETERAN[1], device: 'Mobile', country: 'United States of America' }, reports: [/Work experience/] },
  'lists that say nowhere what they are': {
    markup: real(basics, `<section><p>Résumé *</p><div id="resume-box"><div class="dropzone" tabindex="0">Drag your file here or browse${bare('id="resume" required')}</div></div></section>`, plainList('xzone', 'Which time zone? *', ['Pacific', 'Eastern']), plainList('gender', 'Gender', MORE), `<div style="position:absolute;left:-5000px" aria-hidden="true"><label>Website <input id="trap" name="website" tabindex="-1" autocomplete="off"></label></div>`)
      + posts('resume', find('resume-box'), { shows: RENAMED }),
    means: { resume: 'resume', trap: 'portfolioLink' }, saved: { portfolioLink: 'https://sam.example' }, asks: [/^Which time zone\?$/], then: ['Pacific'], holds: { xzone: 'Pacific', gender: 'Male', trap: '' }, reports: [/shows the file.*Resume_Sam-7f2b\.pdf/] },
  'a plain form of the browser': {
    markup: form('<h1>Application</h1>', `<fieldset><legend>About you</legend>${basics}${text('street', 'Street address *')}${text('city', 'City *')}${pick('state', 'State *', ['Illinois', 'Ohio'])}${text('zip', 'Zip code *')}</fieldset>`, `<div id="cv"><label for="resume">Resume *</label><input type="file" id="resume" required><span id="said"></span></div>`, pick('xhow', 'How did you hear about us? *', ['A friend', 'Radio']), `<fieldset><legend>Are you over 18? *</legend>${radios('xadult', YES_NO)}</fieldset>`, surveyBrowser)
      + posts('resume', find('said'), { shows: "box.textContent = 'Saved as ' + name;" }),
    means: HOME, saved: { street: '1 Example Street', postcode: '62700', location: 'Springfield, IL, United States', heardAbout: 'Radio' }, asks: [/^Are you over 18\?$/], then: ['Yes'], holds: { xhow: 'Radio', state: 'Illinois', zip: '62700', xadult: 'Yes', race: 'White' } },
  'lists of which all that apply are taken': {
    markup: real(basics, `<div class="field" id="resume-box"><label for="resume">Resume *</label><div><a href="#" class="btn">Upload resume</a></div>${bare('id="resume"')}</div>`, several('xplans', 'Which plans do you know? *', 'Select all that apply', PLANS, true), chips('xtools', 'Which tools do you use? *', ['Saw', 'Drill', 'Lathe']), `<div><div>Which days suit you? Select all that apply. <span>*</span></div>${boxes('xdays', ['Monday', 'Friday'])}</div>`)
      + posts('resume', find('resume-box'), { shows: "box.innerHTML = '<p>Resume</p><p>' + name + ' · 12 KB</p>';" }),
    asks: [/^Which days suit you\?/, /^Which plans do you know\?$/, /^Which tools do you use\?$/], then: ['Monday; Friday', 'Travel plans; None of these', 'Saw; Lathe'], holds: { xplans: 'Travel plans, None of these', xtools: 'Saw, Lathe', xdays: true }, reports: [/shows the file.*Resume_Sam-7f2b\.pdf/] },
  'an upload that the server refuses, said beside it': {
    markup: real(basics, `<div class="field"><span>Resume *</span><div id="resume-box"><button type="button">Upload resume</button>${bare('id="resume"')}<p id="said"></p></div></div>`, search('xauth', 'Do you hold a forklift permit?', YES_NO, FULL), surveyLists)
      + posts('resume', find('said'), { to: 'refused', busy: "box.textContent = file.name + ' 10%';", shows: "box.innerHTML = file.name + ' <button type=\"button\">Retry</button>';" }),
    asks: [/^Do you hold a forklift permit\?$/], then: ['No'], ends: /not taken.*Retry.*yourself/ },
  'an upload that the server refuses, said at the edge of the page': {
    markup: real(text('name', 'Full name *'), text('email', 'Email *', 'type="email"'), attach('resume', 'Resume/CV', STAR), text('xwhy', 'Why us? *')) + '<div id="toasts"></div>'
      + posts('resume', find('resume-box'), { to: 'refused', busy: "box.querySelector('.types').innerHTML = '<span class=\"turns\" style=\"display:inline-block;width:9px;height:9px;border:2px solid\"></span>';", shows: "box.querySelector('.types').textContent = 'Accepted file types: pdf'; el.value = ''; document.getElementById('toasts').innerHTML = '<div role=\"alert\">Sorry, your file could not be uploaded. Please try again later.</div>';", wait: 1500 }),
    asks: [/^Why us\?$/], then: ['The work'], ends: /could not be uploaded.*yourself/ },
  'an upload that is refused without a word': {
    markup: real(basics, `<section><h3>Resume *</h3><div id="resume-box"><button type="button">Upload Resume</button><div>${bare('id="resume" name="cResume"')}</div></div></section>`, yesNo('xadult', 'Are you over 18?', 'aria-pressed'))
      + posts('resume', find('resume-box'), { to: 'refused', busy: '', shows: "el.value = '';", wait: 200 }),
    asks: [/^Are you over 18\?$/], then: ['Yes'], ends: /does not show the file.*yourself/ },
};

// Found in the review of the second part. As SITES.
const flagged = (id, label, code, all, more = '') => `<div class="field"><label for="${id}">${label}</label><div class="control" style="display:flex;border:1px solid"><button type="button" id="${id}-dial" class="flag" aria-haspopup="listbox" aria-expanded="false" title="${code}">${/\+\d+/.exec(code)[0]}</button><input id="${id}" type="tel" ${more}></div></div>${all ? script(`opener(${find(`${id}-dial`)}, ${list(all)}, (one) => { const el = ${find(`${id}-dial`)}; el.title = one; el.textContent = /\\+\\d+/.exec(one)[0]; });`) : ''}`;
const DIALS = ['Canada (+1)', 'Germany (+49)', 'United Kingdom (+44)', 'United States (+1)'];
const reachOut = text('name', 'Full name', 'required') + text('email', 'Email', 'type="email" required');
const TOWN = text('city', 'City', 'required') + pick('state', 'State', ['California', 'Delaware', 'Illinois', 'Indiana'], 'required');
// Several choices whose code marks them in the way of `mark`.
const marked = (id, label, all, on, mark = 'aria-checked') => {
  const [yes, no] = mark === 'data-state' ? ['checked', 'unchecked'] : ['true', 'false'];
  return several(id, label, 'Select...', all, true).replace('Select...</button>', `${on.join(', ')}</button>`).replaceAll('aria-selected', mark)
    .replaceAll(`${mark}="false">`, `${mark}="${no}">`).replaceAll(new RegExp(`${mark}="${no}">(${on.join('|')})<`, 'g'), `${mark}="${yes}">$1<`)
    .replace(`String(one.getAttribute('${mark}') !== 'true')`, `one.getAttribute('${mark}') === '${yes}' ? '${no}' : '${yes}'`).replace(`[${mark}=true]`, `[${mark}=${yes}]`);
};
const holding = (id, on) => script(`(() => { const input = ${find(id)}; const box = ${find(`${id}-box`)}; for (const one of ${list(on)}) { input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); [...box.querySelectorAll('[role=option]')].find((row) => row.textContent === one).click(); } })();`);
const TOOLS = ['Bazel', 'Docker', 'Git', 'Make'];
const addTo = (title, words = 'Add education') => `<section>${title}<div class="row"><button type="button">${words}</button></div></section>`;
const zone = pick('xzone', 'Time zone', ['Pacific', 'Eastern']);
const away = (how, inside) => `<div style="${how}">${inside}</div>`;
// A list that stands open on the page, with nothing that opens it.
const standing = (id, label, all, { several: many = false, on: held = [], more = '', dead = false } = {}) => `<div class="field"><p>${label}</p><ul role="listbox" id="${id}" tabindex="0" ${many ? 'aria-multiselectable="true"' : ''} ${more} style="min-height:20px">${all.map((one) => `<li role="option" aria-selected="${held.includes(one)}">${one}</li>`).join('')}</ul></div>${dead ? '' : script(`${find(id)}.addEventListener('click', (event) => { const row = event.target.closest('[role=option]'); if (!row) return; const was = row.getAttribute('aria-selected') === 'true'; ${many ? '' : "for (const one of row.parentElement.children) one.setAttribute('aria-selected', 'false');"} row.setAttribute('aria-selected', String(${many ? '!was' : 'true'})); });`)}`;
const lit = (id) => `[...document.querySelectorAll('#${id} [aria-selected=true]')].map((one) => one.textContent).join('|')`;
export const AGAIN = {
  // 8. The country code beside a phone number.
  'the code of another country beside a number, in a list': { markup: real(reachOut, flagged('phone', 'Phone', 'Germany: +49', DIALS), upload) + on('phone', "el.value = '(202) 555-0143';"), saved: { phone: DUMMY, country: 'United States' }, holds: { phone: '(202) 555-0143' }, page: 'document.getElementById("phone-dial").title', shows: 'United States (+1)' },
  'the same that nothing can change': { markup: real(reachOut, flagged('phone', 'Phone', 'Germany: +49'), upload) + on('phone', "el.value = '1 (202) 555-0143';"), saved: { phone: DUMMY, country: 'United States' }, says: /country code.*Phone.*yourself/i },
  'the same with a number just as it was saved': { markup: real(reachOut, flagged('phone', 'Phone', 'Germany: +49'), upload), saved: { phone: '+12025550143', country: 'United States' }, says: /country code.*Phone.*yourself/i },
  'the code of another country beside a number without one': { markup: real(reachOut, flagged('phone', 'Phone', 'Germany: +49'), upload), saved: { phone: '555 0100', country: 'United States' }, says: /country code.*Phone.*yourself/i },
  ...Object.fromEntries([['in groups', '$1 $2 $3'], ['as digits', '$1$2$3'], ['for its own country', '($1) $2-$3']].map(([name, how]) => [`a site that takes the code out, ${name}`, { markup: real(reachOut, flagged('phone', 'Phone', 'Germany: +49', DIALS), upload) + on('phone', `el.value = el.value.replace(/\D/g, '').replace(/^1?(\d{3})(\d{3})(\d{4})$/, '${how}');`), saved: { phone: DUMMY, country: 'United States' }, page: 'document.getElementById("phone-dial").title', shows: 'United States (+1)' }])),
  'the same when nobody knows the country': { markup: real(reachOut, flagged('phone', 'Phone', 'Germany: +49', DIALS), upload), saved: { phone: '555 0100' }, asks: [/country code.*phone/i], then: ['+44'], page: 'document.getElementById("phone-dial").title', shows: 'United Kingdom (+44)' },
  'the same for a code of several countries': { markup: real(reachOut, flagged('phone', 'Phone', 'Germany: +49', DIALS), upload), saved: { phone: DUMMY }, asks: [/^Which country do you live in\?$/], then: ['Canada'], page: 'document.getElementById("phone-dial").title', shows: 'Canada (+1)' },
  'a code that follows the number': { markup: real(reachOut, flagged('phone', 'Phone', 'Germany: +49'), upload) + on('phone', `if (el.value.startsWith('+1')) { const dial = ${find('phone-dial')}; dial.title = 'United States: +1'; dial.textContent = '+1'; el.value = el.value.slice(3); }`), saved: { phone: DUMMY, country: 'United States' }, holds: { phone: '202 555 0143' } },
  'a code that several countries share': { markup: form(reachOut, pick('phoneCode', 'Phone code', DIALS, 'required'), text('phone', 'Phone', 'type="tel"'), upload), saved: { phone: '(202) 555-0143', phoneCountry: '+1', country: 'United States' }, holds: { phoneCode: 'United States (+1)' } },
  // 9. Two letters after a town.
  ...Object.fromEntries([['Berlin, DE', 'Berlin'], ['Mumbai, IN', 'Mumbai'], ['Tel Aviv, IL', 'Tel Aviv'], ['Springfield, IL', 'Springfield']].map(([said, city]) => [`a town and two letters: ${said}`, { markup: form(person, TOWN, upload), means: HOME, saved: { location: said }, asks: [/^State$/], then: ['Indiana'], holds: { city, state: 'Indiana' } }])),
  'a town in a country that is known, and two letters': { markup: form(person, TOWN, upload), means: HOME, saved: { location: 'Springfield, IL', country: 'United States' }, holds: { city: 'Springfield', state: 'Illinois' } },
  'a town in another country that is known, and two letters': { markup: form(person, TOWN, upload), means: HOME, saved: { location: 'Berlin, DE', country: 'Germany' }, asks: [/^State$/], then: ['Indiana'], holds: { city: 'Berlin' } },
  'a town in Canada, and its country': { markup: form(person, text('city', 'City', 'required'), pick('state', 'Province', ['California', 'Ontario'], 'required'), upload), means: HOME, saved: { location: 'Toronto, CA', country: 'Canada' }, asks: [/^Province$/], then: ['Ontario'], holds: { city: 'Toronto', state: 'Ontario' } },
  // 10. What nobody can see.
  ...Object.fromEntries([['off the page', 'position:absolute;left:-9999px'], ['above the page', 'position:absolute;top:-4000px'], ['clear and without a size', 'opacity:0;width:0;height:0'], ['clear', 'opacity:0'], ['folded to nothing', 'height:0;overflow:hidden'], ['cut off', 'position:absolute;clip:rect(0 0 0 0)'], ['pushed out of its box', 'width:200px;overflow:hidden;text-indent:0;white-space:nowrap']]
    .map(([name, how]) => [`fields that are ${name}`, { markup: form(person, away(how, (name.startsWith('pushed') ? '<span style="display:inline-block;width:400px"></span>' : '') + `<label for="website">Website</label>${input('website')}<label for="hp">Email</label>${input('hp', 'type="email"')}`), upload), means: { website: 'portfolioLink', hp: 'email' }, saved: { portfolioLink: 'https://sam.example' }, holds: { website: '', hp: '' } }])),
  'a box that only its label shows': { markup: form(person, `<div>${away('position:absolute;opacity:0;width:0;height:0', '<input type="checkbox" id="xadult" required>')}<label for="xadult">I am over 18</label></div>`, upload), asks: [/^I am over 18$/], then: ['Yes'], holds: { xadult: true } },
  'a list behind its label, clear': { markup: form(person, `<div><label for="xshift">Shift *</label><div style="position:relative;height:30px;border:1px solid"><span>Choose</span><select id="xshift" style="opacity:0;position:absolute;inset:0;width:100%">${options(['Day', 'Night'])}</select></div></div>`, upload), asks: [/^Shift$/], then: ['Day'], holds: { xshift: 'Day' } },
  // 11. One that must be answered, where nobody can see it.
  'a step that is folded up': { markup: form(person, upload, `<div class="step-2" aria-hidden="true" style="height:0;overflow:hidden"><label for="xwhy">Why us? *</label>${input('xwhy')}</div>`), opens: { xwhy: true }, says: /Why us.*yourself/, reads: { xwhy: { visible: false, required: true, look: true } } },
  'the same that is read once it is open': { markup: form(person, upload, `<button type="button" onclick="this.nextElementSibling.style.height = 'auto'">More</button><div style="height:0;overflow:hidden"><label for="xwhy">Why us? *</label>${input('xwhy')}</div>`), unfold: "document.querySelector('button').click()", asks: [/^Why us\?$/], then: ['The work'], holds: { xwhy: 'The work' } },
  'one that nobody can open': { markup: form(person, upload, away('position:absolute;left:-9999px', `<label for="hp">Your fax *</label>${input('hp')}`)), opens: { hp: false }, holds: { hp: '' }, reports: [/Your fax/] },
  // 12. Parts to add.
  'a school that must be added, with its star apart': { markup: form(person, addTo('<h3>Education <span class="req">*</span></h3>'), zone, upload), says: /Education.*yourself/, reads: { xzone: { section: undefined } } },
  'the same in words, beside others': { markup: form(person, addTo('<h3>Work experience</h3>', '+ Add experience'), addTo('<h3>Education (required)</h3>', 'Add'), zone, upload), says: /Education.*yourself/ },
  'the same without a part of its own': { markup: form(person, '<h3>Education<b> *</b></h3><button type="button">Add education</button>', zone, upload), says: /Education.*yourself/, reads: { xzone: { section: undefined } } },
  'the same with a star that only the style draws': { markup: real(person, addTo('<h3 class="star">Education</h3>'), zone, upload), says: /Education.*yourself/ },
  'a school that may be added, before another question': { markup: form(person, addTo('<h3>Education</h3>'), zone, upload), reports: [/Education/], reads: { xzone: { section: undefined } } },
  'a school with its first row there': { markup: form(person, `<section><h3>Education *</h3>${text('xschool', 'School *')}<button type="button">Add another</button></section>`, zone, upload), asks: [/School$/], then: ['Example School'], reads: { xschool: { section: 'Education *' }, xzone: { section: undefined } } },
  // 13. Lists of which several are taken.
  ...Object.fromEntries(['aria-checked', 'data-state'].map((mark) => [`choices that are on already, by ${mark}`, { markup: real(person, upload, marked('xtools', 'Which tools? *', TOOLS, ['Docker'], mark)), saved: { 'question.xtools/any': ['Docker; Git', TOOLS] }, means: { xtools: 'question.xtools' }, holds: { xtools: 'Docker, Git' } }])),
  'options that hold a comma': { markup: form(person, upload, `<div class="field"><label for="xplans">Which plans? *</label><select id="xplans" multiple>${['Dental', 'Vision', 'Dental, vision'].map((one) => `<option>${one}</option>`).join('')}</select></div>`), asks: [/^Which plans\?$/], then: ['Dental; Vision'], page: "[...document.getElementById('xplans').selectedOptions].map((one) => one.label).join('|')", shows: 'Dental|Vision' },
  'the same as chips': { markup: real(person, upload, chips('xplans', 'Which plans? *', ['Dental', 'Vision', 'Dental, vision'])), asks: [/^Which plans\?$/], then: ['Dental; Vision'], page: "[...document.querySelectorAll('.select__multi-value > span:first-child')].map((one) => one.textContent).join('|')", shows: 'Dental|Vision' },
  'chips that are drawn again after each change': { markup: real(person, upload, chips('xtools', 'Which tools? *', TOOLS)) + holding('xtools', ['Docker', 'Make']), asks: [/^Which tools\?$/], then: ['Bazel; Git'], holds: { xtools: 'Bazel, Git' } },
  'a button that leads to a login': { markup: real(person, upload, `<p>Have an account?</p><button type="button" ${note('login')}>Select your login</button><div style="cursor:pointer" ${note('sign in')}>Choose your sign in</div>`) },
  'a list for it that must be answered': { markup: real(person, upload, `<div><p>Your account *</p><button type="button" ${note('login')}>Select your login</button></div>`), says: /Your account.*yourself/ },
  // Follow-ups.
  'a list above the part of a window that shows': { markup: `<div role="dialog" id="box" style="height:220px;overflow-y:auto">${real(plainList('xzone', 'Which time zone? *', ['Pacific', 'Eastern']), person, upload, '<div style="height:500px"></div>')}</div>` + script("document.getElementById('box').scrollTop = 300;"), asks: [/^Which time zone\?$/], then: ['Eastern'], holds: { xzone: 'Eastern' } },
  'another town of that name, filled in before': { markup: real(person, upload, search('location', 'Location (City)', TOWNS, FULL)) + script(`(() => { const box = ${find('location-box')}; box.querySelector('.shown').className = 'shown'; box.querySelector('.shown').textContent = 'Springfield, Ohio, United States'; })();`), saved: { location: 'Springfield' }, asks: [/^Location \(City\)$/], then: ['Springfield, Illinois, United States'], holds: { location: 'Springfield, Illinois, United States' } },
};

// The same for uploads. Both files of one form may stand in one part, `docs`, with their
// controls hidden.
const alone = (inner = '') => `<div class="field"><p>Resume *</p><div id="resume-box"><button type="button">Upload resume</button>${bare('id="resume"')}<div id="said">${inner}</div></div></div>`;
const beside = (id, more = '') => `<div class="field"><p>${id === 'resume' ? 'Resume *' : 'Cover letter'}</p><button type="button">Upload ${id}</button>${bare(`id="${id}" ${more}`)}<div id="${id}-said"></div></div>`;
const both = (more = '', apart = false) => `<section class="documents" id="docs"><h3>Documents</h3><p>Resume *</p><button type="button">Upload resume</button>${apart ? '' : bare('id="resume"')}<p>Cover letter</p><button type="button">Upload letter</button>${apart ? bare('id="resume"') : ''}${bare(`id="letter" ${more}`)}<ul id="files"></ul></section>`;
const LETTERS = { letter: 'coverLetter' };
const gets = (id, how, box = find('files')) => posts(id, box, { busy: '', ...how });
const row1 = "box.insertAdjacentHTML('beforeend', '<li>' + name + '</li>');";
const bar = (more) => `box.innerHTML = '<p>' + file.name + '</p><div ${more} style="height:4px;width:40px;background:green"></div>';`;
const TAKEN = { state: 'taken', says: 'resume.pdf' };
const KEEPS = `document.addEventListener('DOMContentLoaded', () => { const name = sessionStorage.getItem('file'); sessionStorage.removeItem('file'); if (name) ${find('said')}.textContent = name; });`;
const next = (from, to) => `<button type="button" id="next" hidden onclick="${find(from)}.hidden = true; ${find(to)}.hidden = false; this.hidden = true;">Next</button>`;
const goOn = `(() => { const el = ${find('next')}; if (el.hidden) return false; el.click(); return true; })()`;
const stepped = (first, ...then) => real(`<div id="first">${first}${alone()}</div>`, next('first', 'two'), `<div id="two" hidden>${then.join('')}</div>`);
const READY = `box.textContent = file.name; ${find('next')}.hidden = false;`;
Object.assign(AGAIN, {
  // 1. On its way for ever, whatever is said of it.
  ...Object.fromEntries([['a bar', bar('role="progressbar" aria-valuenow="40" aria-valuemax="100"')], ['a bar without an end', bar('role="progressbar"')], ['a spinner', bar('class="turns"')], ['a part that is busy', bar('aria-busy="true"')], ['a bar of the browser', "box.innerHTML = '<p>' + file.name + '</p><progress value=\"4\" max=\"10\"></progress>';"]]
    .map(([name, run]) => [`the name of a file beside ${name} that never ends`, { markup: real(person, alone()) + taken('resume', find('said'), run), sees: { resume: TAKEN }, says: /does not finish.*yourself/, sent: true }])),
  'the name of a file beside a drawing that turns for ever': { markup: real(person, alone()) + taken('resume', find('said'), `box.innerHTML = '<p>' + file.name + '</p><svg width="20" height="20"><rect width="9" height="9"><animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="1s" repeatCount="indefinite"/></rect></svg>';`), sees: { resume: TAKEN }, says: /does not finish.*yourself/, sent: true },
  ...Object.fromEntries([['a form without parts', (more) => `<label for="resume">Resume *</label><input type="file" id="resume" class="away"><p id="said"></p>${more}`], ['a label around the control', (more) => `<label class="btn">Upload resume *${bare('id="resume"')}</label><p id="said"></p>${more}`]]
    .flatMap(([name, part]) => [['', ''], [', whose control is gone', 'el.remove();']].map(([how, more]) => [`a file that is turned down late, in ${name}${how}`, { markup: real(person, `<section>${part('<div id="late"></div>')}${text('xnote', 'A note')}</section>`) + taken('resume', find('said'), `${more} box.textContent = 'resume.pdf uploaded'; document.getElementById('late').innerHTML = '<p role="alert">Virus scan failed, file rejected</p>';`), means: { resume: 'resume' }, saved: { 'question.xnote': 'None' }, sees: { resume: { state: 'taken', says: 'resume.pdf uploaded' } }, says: /Virus scan failed.*yourself/, sent: true }]))),
  'the name of a file in a box that is only to read': { markup: real(person, `<div class="field"><p>Resume *</p><input type="text" id="shown" readonly placeholder="No file selected"><button type="button">Browse</button>${bare('id="resume"')}</div>`, zone) + taken('resume', find('shown'), "box.value = 'Resume_Sam-7f2b.pdf'; el.value = '';"), files: ['resume'], reports: [/as "Resume_Sam-7f2b\.pdf"/] },
  // Lists that are open all the time.
  'a list that is always open': { markup: real(person, upload, standing('xshift', 'Which shift? *', ['Day', 'Night', 'Any time'])), asks: [/^Which shift\?$/], then: ['Night'], holds: { xshift: 'Night' }, page: lit('xshift'), shows: 'Night' },
  'the same with an answer from before': { markup: real(person, upload, standing('xshift', 'Which shift? *', ['Day', 'Night', 'Any time'], { on: ['Day'] })), asks: [/^Which shift\?$/], then: ['Night'], holds: { xshift: 'Night' }, page: lit('xshift'), shows: 'Night' },
  'one that takes several': { markup: real(person, upload, standing('xtools', 'Which tools? *', TOOLS, { several: true, on: ['Docker'] })), asks: [/^Which tools\?$/], then: ['Git; Make'], holds: { xtools: 'Git, Make' }, page: lit('xtools'), shows: 'Git|Make' },
  'one that only its code calls needed': { markup: real(person, upload, standing('xshift', 'Which shift?', ['Day', 'Night'], { more: 'aria-required="true"' })), asks: [/^Which shift\?$/], then: ['Day'], holds: { xshift: 'Day' } },
  'one that need not be answered': { markup: real(person, upload, standing('xshift', 'Which shift?', ['Day', 'Night']), zone), reads: { xshift: { required: false, drawn: 'list', value: '' } } },
  'one that nothing changes': { markup: real(person, upload, standing('xshift', 'Which shift? *', ['Day', 'Night'], { dead: true })), asks: [/^Which shift\?$/], then: ['Night'], still: /Which shift.*(yourself|by hand)/ },
  'one without anything in it yet': { markup: real(person, upload, standing('xshift', 'Which shift? *', [])), says: /Which shift.*yourself/ },
  'a bar that never ends, in a form without parts': { markup: real(person, '<label for="resume">Resume *</label><input type="file" id="resume" class="away"><p id="said"></p>', zone) + taken('resume', find('said'), bar('role="progressbar" aria-valuenow="40"')), sees: { resume: TAKEN }, says: /does not finish.*yourself/, sent: true },
  'the name of a file beside a bar that ends': { markup: real(person, alone()) + gets('resume', { busy: bar('role="progressbar" aria-valuenow="40"'), shows: 'box.textContent = file.name;', wait: 900 }, find('said')), sees: { resume: TAKEN }, files: ['resume'] },
  'an upload that takes longer than a look': { markup: real(person, alone()) + gets('resume', { busy: bar('class="turns"'), shows: 'box.textContent = file.name;', wait: 5600 }, find('said')), files: ['resume'] },
  'something that turns beside an upload all the time': { markup: real(person, alone('<i class="turns" style="display:inline-block;width:9px;height:9px"></i><b></b>')) + taken('resume', "document.querySelector('#said b')", 'box.textContent = file.name;'), files: ['resume'] },
  // 2. Done, and it says how far it is.
  ...Object.fromEntries([['in words', "box.textContent = file.name + ' \u2014 100% uploaded';"], ['as a full bar', bar('role="progressbar" aria-valuenow="100" aria-valuemax="100"')], ['for the whole form', "box.textContent = file.name; document.getElementById('all').innerHTML = '<div role=\"progressbar\" aria-valuenow=\"100\">100% complete</div>';"], ['with half of the form still to do', "box.textContent = file.name; document.getElementById('all').innerHTML = '<div role=\"progressbar\" aria-valuenow=\"50\" style=\"height:4px;width:40px\"></div>';"]]
    .map(([name, run]) => [`a file that is there, ${name}`, { markup: `<div id="all"></div>${real(person, alone())}` + taken('resume', find('said'), run), files: ['resume'] }])),
  // 3. Two files in one part.
  'two files, and only the letter is taken': { markup: real(person, both()) + gets('resume', { to: 'refused', shows: "el.value = '';" }) + gets('letter', { shows: `el.value = ''; ${row1}` }), means: LETTERS, says: /does not show.*[Rr]esume.*yourself/, sent: true },
  'two files that both get a new name': { markup: real(person, both()) + gets('resume', { shows: `el.value = ''; ${row1}` }) + gets('letter', { shows: `el.value = ''; ${row1}` }), means: LETTERS, files: ['resume', 'letter'], reads: { resume: { label: 'Resume' }, letter: { label: 'Cover letter' } }, reports: [/Resume" as "Resume_Sam-7f2b\.pdf"/, /Cover letter" as "CL_Sam-22\.pdf"/] },
  'the same with both controls at the end': { markup: real(person, both('', true)) + gets('resume', { shows: `el.value = ''; ${row1}` }) + gets('letter', { shows: `el.value = ''; ${row1}` }), means: { resume: 'resume', ...LETTERS }, files: ['resume', 'letter'] },
  'the same whose controls go away': { markup: real(person, both()) + gets('resume', { shows: `el.remove(); ${row1}` }) + gets('letter', { shows: `el.remove(); ${row1}`, wait: 700 }), means: LETTERS, files: ['resume', 'letter'] },
  'the same with a part of their own': { markup: real(person, `<section class="documents"><h3>Documents</h3>${beside('resume')}${beside('letter')}</section>`) + gets('resume', { shows: "el.value = ''; box.textContent = name;" }, find('resume-said')) + gets('letter', { shows: "el.value = ''; box.textContent = name;" }, find('letter-said')), means: LETTERS, files: ['resume', 'letter'] },
  'two files, and the letter hangs': { markup: real(person, `<section class="documents"><h3>Documents</h3>${beside('resume')}${beside('letter')}</section>`) + taken('resume', find('resume-said'), 'box.textContent = file.name;') + taken('letter', find('letter-said'), bar('class="turns"')), means: LETTERS, says: /does not finish: [^.]*[Ll]etter.*yourself/, sent: true },
  // 4. Refused a while later, with nothing before that.
  'an upload that fails a second later': { markup: real(person, `<div class="field"><span>Resume *</span><label for="resume">Choose a file</label><input type="file" id="resume" class="away"><p id="said"></p></div>`) + gets('resume', { to: 'refused', shows: "el.value = ''; box.textContent = 'Upload failed. Please try again.';", wait: 900 }, find('said')), says: /Upload failed.*yourself/, sent: true },
  'an upload that shows its file a second later': { markup: real(person, `<div class="field"><span>Resume *</span><label for="resume">Choose a file</label><input type="file" id="resume" class="away"><p id="said"></p></div>`) + gets('resume', { shows: "el.value = ''; box.textContent = file.name;", wait: 1100 }, find('said')), files: ['resume'] },
  // 5. A page that loads again.
  'a page that loads again with the file': { markup: real(person, alone()) + script(KEEPS) + taken('resume', find('said'), "sessionStorage.setItem('file', file.name); location.reload();"), files: ['resume'] },
  'the same that shows nothing of it': { markup: real(person, alone()) + taken('resume', find('said'), 'location.reload();'), says: /does not show.*yourself/, sent: true },
  'a page that is opened anew after the file': { markup: real(person, alone()) + taken('resume', find('said'), 'box.textContent = file.name;'), away: true, says: /does not show.*yourself/, sent: true },
  'the same that kept the file': { markup: real(person, alone()) + script(KEEPS) + taken('resume', find('said'), "sessionStorage.setItem('file', file.name);"), away: true, files: ['resume'] },
  // 6. A letter that sends the form: then no file goes at all.
  'a letter whose upload sends the form': { markup: real(person, both('onchange="this.form.submit()"')) + taken('resume', find('files'), 'box.textContent = file.name;'), means: LETTERS, says: /submit the form.*yourself/ },
  // 7. Refused in words of its own, or with an example.
  'a file that is too large, in other words': { markup: real(person, `<div class="field"><label for="resume">Resume *</label><input type="file" id="resume" aria-describedby="said"><div id="said"></div></div>`) + taken('resume', find('said'), "el.setAttribute('aria-invalid', 'true'); box.innerHTML = '<div role=\"alert\">Maximum file size is 2 MB.</div>';"), sees: { resume: TAKEN }, says: /Maximum file size is 2 MB.*yourself/, sent: true },
  'the same without a word': { markup: real(person, `<div class="field"><label for="resume">Resume *</label><input type="file" id="resume"></div>`) + taken('resume', 'document.body', "el.setAttribute('aria-invalid', 'true');"), sees: { resume: TAKEN }, says: /not taken.*yourself/, sent: true },
  'an example of a file name': { markup: real(person, alone()) + taken('resume', find('said'), "el.value = ''; box.textContent = 'Please attach a document (e.g. cv.pdf)';"), says: /does not show.*yourself/, sent: true },
  'a file from before that stands there still': { markup: real(person, alone('sam-2025.pdf')) + taken('resume', find('said'), "el.value = '';"), says: /does not show.*yourself/, sent: true },
  // Forms that go on only once they have the file.
  'a file first, then questions that are saved': { markup: stepped(person, gender) + taken('resume', find('said'), READY), steps: [goOn], files: ['resume'], holds: { gender: 'Male' } },
  'the same that takes its time': { markup: stepped(person, gender) + gets('resume', { busy: bar('class="turns"'), shows: READY, wait: 5600 }, find('said')), steps: [goOn], files: ['resume'], holds: { gender: 'Male' } },
  'a file first, with a question before it': { markup: stepped(person + text('xwhy', 'Why us? *'), gender) + taken('resume', find('said'), READY), steps: [goOn], asks: [/^Why us\?$/], then: ['The work'], files: ['resume'], holds: { xwhy: 'The work' } },
  // It has the file by then, and never gets it again.
  'a file first, with a question after it': { markup: stepped(person, text('xwhy', 'Why us? *')) + taken('resume', find('said'), READY), steps: [goOn], sent: true, asks: [/^Why us\?$/], then: ['The work'], still: /does not show.*yourself/ },
});

// Sixteen more whole forms: ten in the kinds the reviewer tried, and six of our own. As
// SYSTEMS, and:
//   parks   why the job is parked, with no file on the site at all
//   form    what is said of the form besides, `mode` whether the person is there
const filed = (id, label, more = '') => `<div class="field"><p>${label}</p><button type="button">Choose file</button>${bare(`id="${id}" ${more}`)}<div id="${id}-said"></div></div>`;
const listed = (id, wait = 300) => posts(id, find(`${id}-said`), { busy: bar('role="progressbar" aria-valuenow="20" aria-valuemax="100"'), shows: "el.value = ''; box.innerHTML = '<b>' + name + '</b> <button type=\"button\">Remove</button>';", wait });
const YEARS = ['0 to 2', '3 to 5', 'More than 5'];
const says2 = () => ['resume', 'letter'].map((id) => posts(id, find(`${id}-said`), { busy: '', shows: "el.value = ''; box.textContent = 'Uploaded ' + name;" })).join('');
const STRIPS = "el.value = el.value.replace(/^\\+49 ?/, '0').replace(/^\\+1 ?/, '');";
const ADDED = [{ state: 'unclear', says: '' }, { state: 'taken', says: 'Fichier ajouté' }];
const NAMES = text('first', 'First name', 'required') + text('last', 'Last name', 'required') + text('email', 'Email *', 'type="email"');
const NAMED = { state: 'taken', says: 'resume.pdf' };
const CORNER = '<div id="corner" style="position:fixed;right:0;bottom:0"></div>';
const corner = (says) => `document.getElementById('corner').innerHTML = '<h2>Error</h2><p>' + ${says} + '</p>';`;
// A flag and a code in parts, beside an input as narrow as what is typed.
const flag = (code) => `<i style="display:inline-block;width:20px;height:12px;margin-right:8px"></i><span>+<!-- -->${code}</span>`;
const FLAGS = [['United States', 1], ['Canada', 1], ['Barbados', 1246], ['Germany', 49]].map(([name, code]) => ({ name: `${name} +${code}`, html: flag(code) }));
// One that is only pressed: its input stands out of sight, and nothing but the way it is
// drawn says where it shows its choice. `mute` leaves its options without a role, and
// `behind` has the same list as the browser draws it, out of sight.
const pressed = (id, label, all, { mute = false, behind = false } = {}) => `<div class="group" role="group"><div><p>${label}</p></div><div class="c-1" id="${id}-box" style="position:relative;width:280px"><span id="${id}-live"></span><span aria-live="polite" role="log" class="away"></span>
  <div class="c-2-control" style="display:flex;min-height:36px;border:1px solid #aaa"><div class="c-3" style="display:grid;flex:1;align-items:center;overflow:hidden;position:relative"><div class="says c-4-placeholder" style="grid-area:1/1/2/3">Select...</div><input id="${id}" tabindex="0" inputmode="none" aria-autocomplete="list" aria-expanded="false" aria-haspopup="true" role="combobox" aria-readonly="true" value="" style="grid-area:1/1/2/3;width:1px;border:0;padding:0;opacity:0;position:relative;left:-100px;transform:scale(.01)"></div><div><svg width="12" height="12"></svg></div></div></div>${behind ? `<select style="display:none" id="${id}-native"><option value="">Select...</option>${all.map((one) => `<option>${one}</option>`).join('')}</select>` : ''}</div>${script(`(() => {
  const box = ${find(`${id}-box`)}; const input = ${find(id)}; let menu = null;
  const takes = (one) => { const says = box.querySelector('.says'); says.textContent = one; says.className = 'says c-5-singleValue'; };
  const close = () => { menu?.remove(); menu = null; input.setAttribute('aria-expanded', 'false'); };
  box.querySelector('.c-2-control').addEventListener('mousedown', (event) => {
    event.preventDefault(); input.focus();
    if (menu) return close();
    menu = Object.assign(document.createElement('div'), { className: 'c-6-menu', id: '${id}-list', style: 'position:absolute;top:100%;left:0;right:0;background:white;z-index:2' });
    const rows = document.createElement('div'); menu.append(rows);
    for (const one of ${list(all)}) { const row = Object.assign(document.createElement('div'), { textContent: one, tabIndex: -1, id: '${id}-option-' + rows.children.length }); ${mute ? '' : "row.setAttribute('role', 'option');"} row.addEventListener('click', () => { takes(one); close(); }); rows.append(row); }
    ${mute ? '' : "rows.setAttribute('role', 'listbox'); rows.id = input.id + '-listbox'; input.setAttribute('aria-controls', rows.id);"} box.append(menu); input.setAttribute('aria-expanded', 'true');
  });
  input.addEventListener('blur', close);
  ${behind ? `${find(`${id}-native`)}.addEventListener('change', (event) => takes(event.target.value));` : ''}
})();`)}`;
// One that shows its choice in a line under it, which nothing ties to it.
const beneath = (id, label, all, shows = '') => `<div class="field"><label for="${id}">${label}</label><div class="control" id="${id}-box" style="position:relative"><input id="${id}" role="combobox" readonly inputmode="none" aria-haspopup="listbox" aria-expanded="false" placeholder="Search zones"></div><p id="${id}-under"></p></div>${script(`(() => { const [el, box] = [${find(id)}, ${find(`${id}-box`)}]; let menu = null;
  const close = () => { menu?.remove(); menu = null; el.setAttribute('aria-expanded', 'false'); };
  el.addEventListener('mousedown', () => { if (menu) return close(); menu = Object.assign(document.createElement('div'), { className: 'menu', id: '${id}-list' }); menu.setAttribute('role', 'listbox');
    for (const one of ${list(all)}) { const row = Object.assign(document.createElement('div'), { textContent: one }); row.setAttribute('role', 'option'); row.addEventListener('click', () => { ${find(`${id}-under`)}.textContent = ${shows ? `'${shows}'` : 'one'}; close(); }); menu.append(row); }
    box.append(menu); el.setAttribute('aria-controls', menu.id); el.setAttribute('aria-expanded', 'true'); });
  el.addEventListener('blur', close); })();`)}`;
const SMALL = { ...FULL, input: `${FULL.input} style="width:2px;min-width:2px"` };
// A calendar that takes a day only in the order it reads, and says it in a hidden box. It
// opens on a click, in the month of the day it holds, `busy` with many buttons and no name.
const dayFirst = (id, label, { busy = false } = {}) => `${text(id, label, 'class="has-datepicker" autocomplete="off"')}<input type="hidden" id="${id}-iso">${script(`(() => { const [el, iso] = [${find(id)}, ${find(`${id}-iso`)}]; let open = null;
  el.addEventListener('change', () => { const m = /^(\\d{2})\\/(\\d{2})\\/(\\d{4})$/.exec(el.value); if (!m || m[2] > 12) { el.value = ''; return; } iso.value = m[3] + '-' + m[2] + '-' + m[1]; });
  el.addEventListener('click', () => { if (open || !iso.value) return; const [y, m, d] = iso.value.split('-').map(Number); open = Object.assign(document.createElement('div'), { className: '${busy ? 'popup' : 'calendar'}' });
    open.innerHTML = '<div>${busy ? '<button type="button">Previous year</button>' : ''}<button type="button">${busy ? 'Previous month' : 'Before'}</button><b>' + new Date(Date.UTC(y, m - 1, 15)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' }) + ' ' + y + '</b>${busy ? '<button type="button">Next month</button><button type="button">Next year</button>' : ''}</div><table>' + [0, 1, 2, 3].map((w) => '<tr>' + [1, 2, 3, 4, 5, 6, 7].map((n) => '<td' + (w * 7 + n === d ? ' class="selected"' : '') + '>' + (w * 7 + n) + '</td>').join('') + '</tr>').join('') + '</table>${busy ? '<div><button type="button">Clear</button><button type="button">Today</button></div>' : ''}'; document.body.append(open); });
  document.addEventListener('mousedown', (event) => { if (event.target !== el) { open?.remove(); open = null; } }); })();`)}`;
// A list of codes that shows a flag and the code alone, over a hidden value. `forgets` goes
// back to the first country once there is a file, `deaf` never takes a choice, `plain` shows no
// flag and has no value to see, and `marks` marks the row of its choice when it is open.
// `aloud` says what is pressed where only a screen reader hears it.
const coded = (id, label, all, { forgets = false, deaf = false, plain = false, marks = false, aloud = false } = {}) => `<div class="field" id="${id}-box"><label for="${id}">${label}</label>${aloud ? '<span role="log" aria-live="polite" class="away"></span>' : ''}<div class="control" style="position:relative;display:flex;min-height:30px;width:240px"><div class="shown"></div><input id="${id}" role="combobox" aria-expanded="false" style="width:2px;min-width:2px;border:0"></div>${plain ? '' : `<input type="hidden" id="${id}-is">`}</div>${script(`(() => { const [box, el, is, all] = [${find(`${id}-box`)}, ${find(id)}, ${find(`${id}-is`)}, ${list(all)}]; let [menu, at] = [null, 0];
  const show = () => { if (is) is.value = all[at].split(' +')[0]; window.dialled = all[at]; box.querySelector('.shown').innerHTML = ${plain ? "''" : `'<i class="flag" style="display:inline-block;width:18px;height:12px" data-of="' + at + '"></i>'`} + '<span>+' + all[at].split(' +')[1] + '</span>'; };
  const close = () => { menu?.remove(); menu = null; el.setAttribute('aria-expanded', 'false'); };
  box.querySelector('.control').addEventListener('mousedown', (event) => { event.preventDefault(); if (event.target.closest('.menu')) { ${deaf ? 'close();' : ''} return; } el.focus(); if (menu) return close(); menu = Object.assign(document.createElement('div'), { className: 'menu', id: '${id}-list' }); menu.setAttribute('role', 'listbox');
    all.forEach((one, i) => { const row = Object.assign(document.createElement('div'), { textContent: one }); row.setAttribute('role', 'option'); ${marks ? "row.setAttribute('aria-selected', String(i === at));" : ''} row.addEventListener('click', () => { ${aloud ? "box.querySelector('[role=log]').textContent = one + ' focused';" : ''} ${deaf ? '' : 'at = i; show();'} close(); }); menu.append(row); });
    box.querySelector('.control').append(menu); el.setAttribute('aria-controls', menu.id); el.setAttribute('aria-expanded', 'true'); });
  el.addEventListener('blur', close); show();
  ${forgets ? "document.addEventListener('change', (event) => { if (event.target.type === 'file') setTimeout(() => { at = 0; show(); }, 60); });" : ''} })();`)}`;
// One that takes several and names the part that opens, in which nothing says that it
// is an option. `empty` has none, and shows how to type beside it, and `nameless` does
// not name the part.
const unsaid = (id, label, all, { empty = false, nameless = false } = {}) => `<div class="field" id="${id}-box"><label for="${id}"><span>${label}</span></label><div class="shell"><div class="control" style="position:relative;display:flex;min-height:36px;width:280px;border:1px solid #aaa"><div class="values select__value-container--is-multi"><span class="chips"></span><span class="placeholder">Select...</span><input id="${id}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-haspopup="true" style="width:4px;border:0"></div></div></div></div>${script(`(() => {
  const box = ${find(`${id}-box`)}; const input = ${find(id)}; const held = []; let menu = null;
  const draw = () => { window.held = held.join('|'); box.querySelector('.chips').innerHTML = held.map((one) => '<span class="select__multi-value"><span>' + one + '</span><span role="button" aria-label="Remove ' + one + '">x</span></span>').join(''); box.querySelector('.placeholder').hidden = held.length > 0; };
  const close = () => { menu?.remove(); menu = null; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-controls'); };
  box.querySelector('.control').addEventListener('mousedown', (event) => {
    event.preventDefault();
    const out = event.target.closest('[role=button]');
    if (out) { held.splice(held.indexOf(out.previousSibling.textContent), 1); return draw(); }
    if (event.target.closest('.menu')) return;
    input.focus(); if (menu) return close();
    menu = Object.assign(document.createElement('div'), { className: 'menu', id: '${id}-listbox', innerHTML: '<div></div>', style: 'position:absolute;top:100%;left:0;right:0;background:white;z-index:2' });
    for (const one of ${list(all)}.filter((name) => !held.includes(name))) { const row = Object.assign(document.createElement('div'), { textContent: one, tabIndex: -1 }); row.addEventListener('click', () => { held.push(one); draw(); close(); }); menu.firstChild.append(row); }
    ${empty ? "menu.firstChild.textContent = 'Nothing here'; box.append(Object.assign(document.createElement('div'), { innerHTML: '<p>Press Enter</p><p>Press Tab</p>', style: 'margin-top:30px' }));" : ''}
    box.querySelector('.control').append(menu); ${nameless ? '' : "input.setAttribute('aria-controls', menu.id);"} input.setAttribute('aria-expanded', 'true');
  });
  input.addEventListener('blur', close);
})();`)}`;
// One whose label holds nothing but the words that stand in for its picture, that names its
// rows twice, and that takes a moment to close: a press on it meanwhile opens it again.
const pictured = (id, label, all) => `<div class="field"><span><strong>*</strong></span> <span id="${id}-name"><strong>${label}</strong></span><div id="${id}-box" style="position:relative;width:300px"><label><div><input id="${id}" role="combobox" readonly aria-haspopup="listbox" aria-expanded="false" aria-owns="${id}-rows" aria-controls="${id}-rows" aria-autocomplete="none" aria-labelledby="${id}-name" placeholder="Select an option&hellip;"><svg viewBox="0 0 20 20" width="20" height="20"><desc aria-hidden="true"></desc><path d="M2 6l8 8 8-8"/></svg></div></label><input name="${id}-is" required tabindex="-1" aria-hidden="true" class="away"></div></div>${script(`(() => {
  const box = ${find(`${id}-box`)}; const input = ${find(id)}; let menu = null; let going = 0;
  const instead = document.createElementNS('http://www.w3.org/2000/svg', 'p'); instead.textContent = 'Pictures are not shown by this browser.'; box.querySelector('desc').append(instead);
  const gone = () => { menu?.remove(); menu = null; input.setAttribute('aria-expanded', 'false'); };
  const close = () => { if (menu && !going) going = setTimeout(() => { going = 0; gone(); }, 200); };
  input.addEventListener('click', () => {
    if (going) { clearTimeout(going); going = 0; return; }
    if (menu) return;
    menu = Object.assign(document.createElement('div'), { innerHTML: '<ul role="listbox" id="${id}-rows"></ul>', style: 'position:absolute;top:100%;left:0;background:white;z-index:2' });
    for (const one of ${list(all)}) { const row = Object.assign(document.createElement('li'), { textContent: one }); row.setAttribute('role', 'option'); row.addEventListener('click', () => { input.value = one; box.querySelector('[required]').value = one; close(); }); menu.firstChild.append(row); }
    box.append(menu); input.setAttribute('aria-expanded', 'true');
  });
  document.addEventListener('mousedown', (event) => { if (!box.contains(event.target)) close(); });
})();`)}`;
const NORTH = ['Harbor time', 'Hill time'];
const CODES = ['Canada +1', 'United States +1', 'Germany +49'];
const dialling = (how) => real(basics, coded('phoneCode', 'Country code', CODES, how), filed('resume', 'Resume *')) + listed('resume');
const FROM_US = { means: { phoneCode: 'phoneCountry' }, saved: { phone: '(202) 555-0143', phoneCountry: '+1', country: 'United States' }, page: 'window.dialled' };
// A drawn list that is switched off, whose own box is then out of sight.
const hiddenBox = (id, label, chosen) => `<div class="field"><label id="${id}-label" for="${id}">${label}</label><div class="select" style="width:300px"><div class="control" style="border:1px solid" aria-disabled="true"><div class="values">${chosen ? `<div class="single-value">${chosen}</div>` : '<div class="placeholder">Start typing</div>'}<div class="input-container" style="visibility:hidden"><input id="${id}" role="combobox" aria-autocomplete="list" aria-haspopup="true" aria-expanded="false" aria-required="true" aria-labelledby="${id}-label" value="" disabled></div></div></div></div></div>`;
export const WHOLE = {
  'lists that take several, whose rows nothing calls options': {
    markup: real(basics, unsaid('xkind', 'What kind of work? *', ['Full days', 'Half days', 'Seasonal']), unsaid('xshift', 'Which shift? *', ['1st', '2nd', '3rd']), filed('resume', 'Resume *')) + listed('resume'),
    asks: [/^What kind of work\?$/, /^Which shift\?$/], then: ['Full days', '1st; 2nd'], offers: [['Full days', 'Half days', 'Seasonal'], ['1st', '2nd', '3rd']], page: 'window.held', shows: '1st|2nd', holds: { xkind: 'Full days', xshift: '1st, 2nd' } },
  'the same when all of them are wanted, so that one is left at the end': {
    markup: real(basics, unsaid('xmode', 'How can you work? *', ['Remote', 'Hybrid'], { nameless: true }), unsaid('xshift', 'Which shift? *', ['1st', '2nd', '3rd']), filed('resume', 'Resume *')) + listed('resume'),
    asks: [/^How can you work\?$/, /^Which shift\?$/], then: ['Remote; Hybrid', '1st; 2nd; 3rd'], offers: [['Remote', 'Hybrid'], ['1st', '2nd', '3rd']], page: 'window.held', shows: '1st|2nd|3rd', holds: { xmode: 'Remote, Hybrid', xshift: '1st, 2nd, 3rd' } },
  'the same with nothing in the part it names, and other words beside it': {
    markup: real(basics, unsaid('xkind', 'What kind of work? *', [], { empty: true }), filed('resume', 'Resume *')) + listed('resume'),
    asks: [/^What kind of work\?$/], then: ['Full days'], offers: [[]], parks: /offers nothing for your answer: What kind of work.*yourself/ },
  'lists named by the words for a picture, that are slow to close': {
    markup: real(basics, pictured('xlevel', 'How well do you speak English?', ['Well', 'Very well']), pictured('xhow', 'How did you hear about us?', ['A friend', 'Radio']), filed('resume', 'Resume *')) + listed('resume'),
    names: { xlevel: 'How well do you speak English?', xhow: 'How did you hear about us?' }, needs: ['xlevel', 'xhow'], asks: [/^How well do you speak English\?$/], then: ['Very well'], offers: [['Well', 'Very well']],
    saved: { heardAbout: 'Radio' }, holds: { xlevel: 'Very well', xhow: 'Radio' } },
  'a needed field that the site switched off, and questions nobody has to answer': {
    markup: real(basics, '<div><label for="xtown">Town *</label><input id="xtown" required disabled></div><div><label for="xset">Region *</label><input id="xset" required disabled value="North"></div><div><label for="xsoon">Shift lead *</label><select id="xsoon" required disabled><option value="">Select...</option><option>Ada</option></select></div>',
      '<div><label for="xnote">Anything to add?</label><textarea id="xnote"></textarea></div><div><label for="xlast">Extra language?</label><input id="xlast"></div>', hiddenBox('xplace', 'Work place *', ''), hiddenBox('xarea', 'Area *', 'Hill side'), filed('resume', 'Resume *')) + listed('resume'),
    reports: [/^Required, but switched off by the site and so left empty: Town; Shift lead; Work place$/, /^Optional and left blank: Anything to add\?; Extra language\?$/] },
  'an amount that the page writes with a comma': {
    markup: real(basics, text('xpay', 'What pay do you expect, in USD per month? *'), filed('resume', 'Resume *')) + on('xpay', "el.value = Number(el.value.replace(/,/g, '')).toLocaleString('en-US');") + listed('resume'),
    asks: [/^What pay do you expect, in USD per month\?/], then: ['3750'], holds: { xpay: '3,750' } },
  'a calendar that reads the day first and does not say so': {
    markup: real(basics, dayFirst('start', 'Earliest start date *'), filed('resume', 'Resume *')) + listed('resume'),
    saved: { startDate: 'January 4, 2027' }, holds: { start: '04/01/2027' }, page: "document.getElementById('start-iso').value", shows: '2027-01-04' },
  'the same that nobody has to fill': {
    markup: real(basics, dayFirst('start', 'Earliest start date'), filed('resume', 'Resume *')) + listed('resume'),
    saved: { startDate: 'January 14, 2027' }, holds: { start: '14/01/2027' }, page: "document.getElementById('start-iso').value", shows: '2027-01-14' },
  'the same whose calendar has many buttons': {
    markup: real(basics, dayFirst('start', 'Earliest start date *', { busy: true }), filed('resume', 'Resume *')) + listed('resume'),
    saved: { startDate: 'January 4, 2027' }, holds: { start: '04/01/2027' }, page: "document.getElementById('start-iso').value", shows: '2027-01-04' },
  'a box for a day that keeps what it does not take, and says so': {
    markup: real(basics, `${text('start', 'Earliest start date *', 'class="has-datepicker"')}<p id="start-error" role="alert"></p>`, filed('resume', 'Resume *')) + script(`${find('start')}.addEventListener('change', (event) => { const ok = /^\\d{4}-\\d{2}-\\d{2}$/.test(event.target.value); event.target.setAttribute('aria-invalid', String(!ok)); ${find('start-error')}.textContent = ok ? '' : 'Please use YYYY-MM-DD'; });`) + listed('resume'),
    saved: { startDate: 'January 4, 2027' }, holds: { start: '2027-01-04' } },
  ...Object.fromEntries([['words', '<p>Upload failed. Please try again.</p>'], ['a title', '<h2>Upload failed</h2>']].flatMap(([what, says]) => [['over the form', true], ['before the next field', false]].map(([where, top]) => [`${what} ${where} that the upload failed`, {
    markup: real(top ? '<div id="banner"></div>' : '', basics, filed('resume', 'Resume *'), top ? '' : `<div id="banner"></div>${text('xteam', 'Current team')}`) + listed('resume') + script(`${find('resume')}.addEventListener('change', () => { ${find('banner')}.innerHTML = '${says}'; });`),
    ends: /file was not taken: Upload failed.*yourself/ }]))),
  'an upload that nobody has to fill, under what a star means': {
    markup: form('<p>* Required</p>', `<div class="field"><label for="work">Portfolio (optional)</label><input type="file" id="work"></div>`, basics, filed('resume', 'Resume *')) + listed('resume') },
  'the same that does not say so': {
    markup: form('<p>* = Required</p>', `<div class="field"><label for="work">Portfolio</label><input type="file" id="work"></div>`, basics, filed('resume', 'Resume *')) + listed('resume') },
  'an upload with the word beneath its name': {
    markup: form(basics, filed('resume', 'Resume *'), `<div class="field"><p>Academic record</p><small>* Required</small><button type="button">Choose file</button>${bare('id="record"')}</div>`) + listed('resume'), needs: ['record'], parks: /unsupported upload is required/ },
  'a code that never changes, in a list that speaks': { markup: dialling({ deaf: true, aloud: true }), ...FROM_US, sees: { phoneCode: '' }, shows: 'Canada +1', parks: /does not show your choice for "Country code".*yourself/ },
  'a code that goes back to another country once all is prepared': { markup: dialling({ plain: true, marks: true, forgets: true }), ...FROM_US, again: true, holds: { phoneCode: 'United States +1' }, shows: 'United States +1',
    later: ["document.body.append(Object.assign(document.createElement('input'), { type: 'file', id: 'later', hidden: true })); document.getElementById('later').dispatchEvent(new Event('change', { bubbles: true })); document.getElementById('later').remove();", /Open these lists once.*"Country code"/] },
  'a list that goes back to what it says for nothing': {
    markup: real(basics, `<div class="field"><label for="xhow">How did you hear about us?</label><select id="xhow"><option value="0">Please select</option><option value="1">Radio</option></select></div>`, filed('resume', 'Resume *')) + on('xhow', "el.value = '0';") + listed('resume'),
    means: { xhow: 'heardAbout' }, saved: { heardAbout: 'Radio' }, holds: { xhow: 'Please select' }, reports: [/does not keep your answer: How did you hear/] },
  'a calendar that writes the year first': {
    markup: real(basics, text('start', 'Earliest start date *', 'class="flatpickr-input"'), filed('resume', 'Resume *')) + script(`${find('start')}.addEventListener('change', (event) => { const day = new Date(event.target.value + (/^\\d{4}-/.test(event.target.value) ? 'T00:00' : '')); event.target.value = isNaN(day) ? '' : [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((n) => String(n).padStart(2, '0')).join('-'); });`) + listed('resume'),
    saved: { startDate: 'January 4, 2027' }, holds: { start: '2027-01-04' } },
  'a flag that goes back to another country once there is a file': { markup: dialling({ forgets: true }), ...FROM_US, again: true, holds: { phoneCode: 'United States +1' }, shows: 'United States +1' },
  'a flag that never changes': { markup: dialling({ deaf: true }), ...FROM_US, sees: { phoneCode: '' }, shows: 'Canada +1', parks: /does not show your choice for "Country code".*yourself/ },
  'a code alone, over a list that marks its row': { markup: dialling({ plain: true, marks: true }), ...FROM_US, holds: { phoneCode: 'United States +1' }, shows: 'United States +1' },
  'a code alone, over a list that marks nothing': { markup: dialling({ plain: true }), ...FROM_US, sees: { phoneCode: '' }, shows: 'United States +1', parks: /does not show your choice for "Country code".*yourself/ },
  'the same, as whoever opened it saw it': { markup: dialling({ plain: true }), ...FROM_US, sees: { phoneCode: 'United States +1' }, holds: { phoneCode: 'United States +1' }, shows: 'United States +1' },
  'a list that shows its choice only under it, and refuses it': {
    markup: real(basics, beneath('xzone', 'Time zone *', NORTH), filed('resume', 'Resume *')) + script(`new MutationObserver(() => { ${find('xzone')}.setAttribute('aria-invalid', 'true'); }).observe(${find('xzone-under')}, { childList: true });`) + listed('resume'),
    means: { xzone: 'question.zone' }, saved: { 'question.zone': [NORTH[1], NORTH] }, sees: { xzone: NORTH[1] }, parks: /does not accept what "Time zone" holds/ },
  'a step after the file that speaks of errors and of what not to upload': {
    markup: stepped(person, '<p>Please review your uploaded resume for errors.</p><p>You do not need to upload a portfolio.</p><p>Please do not upload password-protected files.</p><p>Your uploaded file is not saved until you submit.</p>') + taken('resume', find('said'), READY), steps: [goOn], again: true },
  'a word in the corner that the type is not supported': {
    markup: real(basics, filed('resume', 'Resume *'), '<div id="corner" style="position:fixed;right:0;bottom:0"></div>') + listed('resume') + script(`${find('resume')}.addEventListener('change', () => { ${find('corner')}.innerHTML = '<p>Unsupported file type.</p>'; });`),
    ends: /file was not taken: Unsupported file type.*yourself/ },
  'a number that loses the zero it starts with': {
    markup: form(text('name', 'Full name *'), text('email', 'Email *', 'type="email"'), pick('phoneCode', 'Country code', ['United Kingdom (+44)']), text('phone', 'Phone *', 'type="tel"'), filed('resume', 'Resume *')) + script(`${find('phone')}.addEventListener('change', (event) => { event.target.value = event.target.value.replace(/^0/, ''); });`) + listed('resume'),
    means: { phoneCode: 'phoneCountry' }, saved: { phone: '020 7946 0018', country: 'United Kingdom' }, holds: { phone: '20 7946 0018' } },
  'a later step with a list that nobody has to answer': {
    markup: WIDGETS + stepped(person, opens('gender', 'Gender', ['Male', 'Female', 'Decline to answer'])) + taken('resume', find('said'), READY), steps: [goOn], again: true, holds: { gender: 'Male' } },
  'an upload under a title that says more than its label': {
    markup: form(basics, filed('resume', 'Resume *'), `<div class="field"><div class="title">Academic record (PDF) *</div><label for="record">Upload record</label>${bare('id="record"')}</div>`) + listed('resume'), needs: ['record'], parks: /unsupported upload is required/ },
  'a card of links, with a letter as text': {
    markup: real(`<label><div>Résumé/CV ✱</div><a class="btn">Attach</a><input type="file" id="resume" class="away" name="resume"><span id="resume-said"></span></label>`, basics, text('xorg', 'Current company'), text('links', 'LinkedIn URL'), `<div><div>Will you travel?<span>✱</span></div>${radios('cards[b7][field0]', YES_NO)}</div>`, surveyBrowser, '<textarea id="letter" name="comments" aria-label="Additional information"></textarea>') + listed('resume'),
    means: { links: 'linkedinLink', resume: 'resume', letter: 'coverLetter' }, saved: { linkedinLink: 'https://linkedin.example/in/sam' }, asks: [/^Will you travel\?$/], then: ['Yes'], holds: { links: 'https://linkedin.example/in/sam', gender: 'Male' }, reports: [/as "Resume_Sam-7f2b\.pdf/] },
  'yes and no as buttons, under a name beside a bar': {
    markup: real(`<div class="entry"><label class="star" for="name">Full name</label>${input('name')}</div>`, `<div class="entry"><label class="star" for="email">Email</label>${input('email', 'type="email"')}</div>`, `<div class="entry"><label class="star" for="resume">Resume</label><div id="resume-said"><button type="button">Upload File</button>${bare('id="resume"')}</div></div>`, yesNo('xnights', 'Can you work nights?'), typed('xhub', 'Which hub is nearest?', ['Harbor', 'Hill']), surveyBrowser)
      + posts('resume', find('resume-said'), { busy: bar('role="progressbar" aria-valuenow="40" aria-valuemax="100"'), shows: "box.innerHTML = '<p>' + file.name + '</p>';", wait: 1100 }),
    asks: [/^Can you work nights\?$/, /^Which hub is nearest\?$/], then: ['No', 'Hill'], holds: { xnights: 'No', xhub: 'Hill', race: 'White' } },
  'an account form in parts, with rows to add': {
    markup: real('<h2>My information</h2>', opens('country', 'Country *', ['Canada', 'United States of America']), split, text('email', 'Email *', 'type="email"'), pick('phoneCode', 'Country phone code *', DIALS), text('phone', 'Phone number *', 'type="tel"'), '<h2>My experience</h2>', addTo('<h3>Work experience</h3>', 'Add'), addTo('<h3>Education</h3>', 'Add'),
      `<section><h3>Resume *</h3><div id="drop"><div class="dropzone" tabindex="0">Drop files here or <button type="button">Select files</button>${bare('id="resume"')}</div></div></section>`, '<h2>Questions</h2>', opens('xshift', 'Which shift? *', ['Day', 'Night']), '<h2>Voluntary disclosures</h2>', opens('veteran', 'Veteran status', VETERAN))
      + posts('resume', find('drop'), { busy: "box.insertAdjacentHTML('beforeend', '<i class=\"turns\" style=\"display:inline-block;width:9px;height:9px\"></i>');", shows: "box.querySelector('i').outerHTML = '<div><b>' + file.name + '</b><span>Successfully uploaded</span></div>'; el.value = '';", wait: 900 }),
    saved: { phone: '(202) 555-0143', location: 'Springfield, Illinois, United States', country: 'United States' }, asks: [/^Which shift\?$/], then: ['Day'], holds: { phoneCode: 'United States (+1)', xshift: 'Day', veteran: VETERAN[1] }, reports: [/Work experience/, /Education/] },
  'two files in one part, and chips': {
    markup: real(split, text('email', 'Email *', 'type="email"'), text('phone', 'Phone *', 'type="tel"'), both(), chips('xtools', 'Which tools do you use? *', TOOLS), `<p>${'About you '.repeat(3)}</p>`, text('site', 'LinkedIn')) + gets('resume', { shows: `el.value = ''; ${row1}`, wait: 700 }) + gets('letter', { shows: `el.value = ''; ${row1}` }),
    means: { ...LETTERS, site: 'linkedinLink' }, saved: { linkedinLink: 'https://linkedin.example/in/sam' }, asks: [/^Which tools do you use\?$/], then: ['Git; Make'], holds: { xtools: 'Git, Make' }, reports: [/Resume" as "Resume_Sam/, /Cover letter" as "CL_Sam/] },
  'a challenge while nobody is there, and a list that holds something': {
    markup: form(basics, upload, `<div class="field"><label for="xdays">Which days suit you? *</label><select id="xdays" multiple>${['Monday', 'Tuesday', 'Friday'].map((one, i) => `<option ${i === 1 ? 'selected' : ''}>${one}</option>`).join('')}</select></div>`, surveyBrowser) + listed('resume').replaceAll("getElementById('resume-said')", 'body'),
    form: { captcha: true }, mode: 'away', asks: [/^Which days suit you\?$/], then: ['Monday; Friday'], holds: { xdays: 'Monday, Friday' }, parks: /CAPTCHA/ },
  'a school that must be added, before one more question': {
    markup: real(basics, filed('resume', 'Resume *'), addTo('<h3>Education <span class="req">*</span></h3>'), addTo('<h3>Experience</h3>', 'Add experience'), zone, pick('xyears', 'Years of experience', YEARS)) + listed('resume'),
    parks: /one entry under "Education".*yourself/, reports: [/Experience/] },
  'a number under the flag of another country': {
    markup: real(reachOut, flagged('phone', 'Phone *', 'United Kingdom: +44', DIALS), filed('resume', 'CV *'), `<div><p>Which team? *</p>${radios('xteam', ['Lab', 'Field'])}</div>`) + listed('resume'),
    means: { resume: 'resume' }, saved: { phone: DUMMY, country: 'United States' }, asks: [/^Which team\?$/], then: ['Lab'], holds: { phone: DUMMY }, page: "document.getElementById('phone-dial').title", shows: 'United States (+1)' },
  'the same that keeps its flag': {
    markup: real(reachOut, flagged('phone', 'Phone *', 'United Kingdom: +44'), filed('resume', 'CV *')) + listed('resume'),
    means: { resume: 'resume' }, saved: { phone: DUMMY, country: 'United States' }, parks: /country code beside "Phone".*yourself/ },
  'a decoy with an ordinary label': {
    markup: form(basics, away('position:absolute;left:-9999px', text('website', 'Website')), `<div id="resume-said"><label for="resume">Resume *</label><input type="file" id="resume" required></div>`, text('xpay', 'What drew you to us? *'), surveyBrowser) + listed('resume'),
    means: { website: 'portfolioLink' }, saved: { portfolioLink: 'https://sam.example' }, asks: [/^What drew you to us\?$/], then: ['The work'], holds: { website: '', xpay: 'The work' } },
  'a country code that several countries have': {
    markup: real(split, text('email', 'Email *', 'type="email"'), search('phoneCode', 'Country Code', DIALS.slice(0, 2).concat(DIALS[3]), FULL), text('phone', 'Phone *', 'type="tel"'), attach('resume', 'Resume/CV', STAR), attach('xletter', 'Cover Letter'), search('xpermit', 'Do you hold a boat permit?', YES_NO, FULL), surveyLists)
      + posts('resume', find('resume-box'), { shows: "box.innerHTML = '<p>' + file.name + '</p>';" }),
    means: { phoneCode: 'phoneCountry' }, saved: { phone: '(202) 555-0143', phoneCountry: '+1', country: 'United States' }, asks: [/^Do you hold a boat permit\?$/], then: ['No'], holds: { phoneCode: 'United States (+1)', xpermit: 'No' } },
  'a form that says how much of it is done': {
    markup: `<div id="all"><div role="progressbar" aria-valuenow="60" aria-valuemax="100" style="height:4px;background:green">60% complete</div></div>` + real(basics, filed('resume', 'CV *'), text('xhope', 'What do you hope to learn? *')) + posts('resume', find('resume-said'), { busy: "box.textContent = 'Uploading…';", shows: "el.value = ''; box.textContent = file.name + ' \u2014 100%'; document.querySelector('#all div').textContent = '100% complete';" }),
    means: { resume: 'resume' }, asks: [/^What do you hope to learn\?$/], then: ['A trade'], holds: { xhope: 'A trade' } },
  // Our own.
  'steps of which the second comes after the file': {
    markup: stepped(basics, surveyBrowser, pick('xhow', 'How did you hear about us? *', ['A friend', 'Radio'])) + posts('resume', find('said'), { busy: bar('class="turns"'), shows: READY, wait: 800 }),
    steps: [goOn], saved: { heardAbout: 'Radio' }, holds: { gender: 'Male', xhow: 'Radio' } },
  'an old form that loads again with each file': {
    markup: form(`<h1>Application</h1>`, basics, alone(), pick('xhow', 'How did you hear about us? *', ['A friend', 'Radio'])) + script(KEEPS) + taken('resume', find('said'), "sessionStorage.setItem('file', file.name); location.reload();"),
    saved: { heardAbout: 'Radio' }, holds: { xhow: 'Radio', email: 'person@example.test' }, again: true },
  'a window that scrolls, over the page': {
    markup: `<main><h1>Example Role</h1><p>Work with us.</p></main><div role="dialog" aria-modal="true" id="box" style="position:fixed;inset:20px;background:white;overflow-y:auto">${real(plainList('xzone', 'Which time zone? *', ['Pacific', 'Eastern']), basics, filed('resume', 'Resume *'), '<div style="height:900px"></div>', marked('xtools', 'Which tools? *', TOOLS, ['Docker']))}</div>` + script("document.getElementById('box').scrollTop = 500;") + listed('resume'),
    asks: [/^Which time zone\?$/, /^Which tools\?$/], then: ['Eastern', 'Docker; Git'], holds: { xzone: 'Eastern', xtools: 'Docker, Git' } },
  'a letter that is refused, beside a file that is taken': {
    markup: real(basics, filed('resume', 'Resume *'), filed('letter', 'Cover letter')) + listed('resume') + posts('letter', find('letter-said'), { to: 'refused', busy: '', shows: "el.value = ''; box.innerHTML = '<p role=\"alert\">This document exceeds what we take.</p>';" }),
    means: LETTERS, ends: /exceeds what we take\. \(Cover letter\).*yourself/ },
  'a part that is folded up and must be answered': {
    markup: real(basics, filed('resume', 'Resume *'), `<div class="panel" aria-hidden="true" style="height:0;overflow:hidden">${text('xwhy', 'Why us? *')}</div>`) + listed('resume'),
    opens: { xwhy: true }, parks: /Why us.*yourself/ },
  // Where a page says what became of a file, and the code beside a number.
  'one long form without parts': {
    markup: real(basics, `<label for="resume">Resume *</label><input type="file" id="resume" class="away"><p id="resume-said"></p><label for="letter">Cover letter</label><input type="file" id="letter" class="away"><p id="letter-said"></p>`, pick('xzone', 'Time zone *', ['Pacific', 'Eastern'])) + says2(),
    means: LETTERS, asks: [/^Time zone$/], then: ['Eastern'], holds: { xzone: 'Eastern' }, reports: [/Resume" as "Uploaded Resume_Sam/, /Cover letter" as "Uploaded CL_Sam/] },
  'files behind their labels, in one part': {
    markup: real(basics, `<section><h3>Documents</h3><label class="btn">Upload resume${bare('id="resume"')}</label><div id="resume-said"></div><label class="btn">Upload cover letter${bare('id="letter"')}</label><div id="letter-said"></div>${text('xwhy', 'Why us? *')}</section>`) + says2(),
    means: { resume: 'resume', ...LETTERS }, asks: [/^Why us\?$/], then: ['The work'], holds: { xwhy: 'The work' }, reports: [/as "Uploaded Resume_Sam/, /as "Uploaded CL_Sam/] },
  'a file that is done, in a part called uploading': {
    markup: real(basics, `<div class="field"><p>Resume *</p><button type="button">Choose file</button>${bare('id="resume"')}<div id="resume-said" class="file-uploading"></div></div>`, surveyBrowser)
      + posts('resume', find('resume-said'), { busy: "box.innerHTML = '<i class=\"turns\" style=\"display:inline-block;width:9px;height:9px;border:1px solid\"></i>';", shows: "el.value = ''; box.className = 'file-uploading-done'; box.innerHTML = '<b>' + name + '</b> <a href=\"#\" class=\"downloading spinner-off\">Download</a>';", wait: 900 }),
    means: { resume: 'resume' }, holds: { gender: 'Male' } },
  'a German number under the flag of another country': {
    markup: real(reachOut, flagged('phone', 'Phone *', 'United States: +1', DIALS), filed('resume', 'CV *')) + on('phone', STRIPS) + listed('resume'),
    means: { resume: 'resume' }, saved: { phone: '+49 30 1234567', country: 'Germany' }, holds: { phone: '030 1234567' }, page: "document.getElementById('phone-dial').title", shows: 'Germany (+49)' },
  'countries by name beside a number': {
    markup: real(split, text('email', 'Email *', 'type="email"'), `<div class="field"><label for="phoneCode">Phone country</label><select id="phoneCode">${['United States', 'Canada', 'Germany'].map((one) => `<option>${one}</option>`).join('')}</select></div>`, text('phone', 'Phone *', 'type="tel"'), filed('resume', 'CV *')) + on('phone', STRIPS) + listed('resume'),
    means: { resume: 'resume', phoneCode: 'phoneCountry' }, saved: { phone: '+49 30 1234567', country: 'Germany' }, holds: { phoneCode: 'Germany', phone: '30 1234567' } },
  // Our own.
  // What a page says of a file in a corner only, lists that show a code, and boxes that
  // take nothing but an offer.
  'a file that failed, said in a corner while its name stays': {
    markup: real(basics, filed('resume', 'Resume *'), surveyBrowser) + CORNER + posts('resume', find('resume-said'), { to: 'refused', wait: 0, busy: '', shows: `box.innerHTML = '<b>' + file.name + '</b> <button type="button">Replace</button>'; ${corner("file.name + ' failed to upload'")}` }),
    means: { resume: 'resume' }, sees: { resume: NAMED }, ends: /not taken: \S+ failed to upload \(Resume\).*yourself/ },
  'the same for the second of two files': {
    markup: real(basics, filed('resume', 'Resume *'), filed('letter', 'Cover letter')) + CORNER + posts('resume', find('resume-said'), { busy: '', wait: 0, shows: "box.innerHTML = '<b>' + file.name + '</b>';" }) + posts('letter', find('letter-said'), { to: 'refused', wait: 0, busy: '', shows: `box.innerHTML = '<b>' + file.name + '</b>'; ${corner("file.name + ' failed to upload'")}` }),
    means: LETTERS, sees: { resume: NAMED, letter: { state: 'taken', says: 'letter.pdf' } }, ends: /^(?!.*\(Resume\)).*not taken: \S+ failed to upload \(Cover letter\).*yourself/ },
  'the same with no name in it': {
    markup: real(basics, filed('resume', 'Resume *')) + CORNER + posts('resume', find('resume-said'), { to: 'refused', wait: 0, busy: '', shows: `box.innerHTML = '<b>' + file.name + '</b>'; ${corner("'Your file could not be uploaded.'")}` }),
    means: { resume: 'resume' }, sees: { resume: NAMED }, ends: /not taken: Your file could not be uploaded\. \(Resume\).*yourself/ },
  'the same that shows for a moment only': {
    markup: real(basics, filed('resume', 'Resume *')) + CORNER + posts('resume', find('resume-said'), { to: 'refused', wait: 0, busy: '', shows: `box.innerHTML = '<b>' + file.name + '</b>'; ${corner("file.name + ' failed to upload'")} setTimeout(() => { document.getElementById('corner').innerHTML = ''; }, 450);` }),
    means: { resume: 'resume' }, sees: { resume: [{ state: 'working', says: '' }, NAMED] }, ends: /not taken: \S+ failed to upload \(Resume\).*yourself/ },
  'a list of countries that shows a flag and a code': {
    markup: real(NAMES, `<fieldset><legend>Phone</legend>${search('country', 'Country', FLAGS, SMALL)}${text('phone', 'Phone *', 'type="tel"')}</fieldset>`, filed('resume', 'CV *')) + listed('resume'),
    means: { resume: 'resume', country: 'country' }, saved: { phone: DUMMY, country: 'United States' }, holds: { country: 'United States +1', phone: DUMMY } },
  'a code alone, over a list that only searches': {
    markup: real(basics, search('phoneCode', 'Country code', `async (said) => (said ? ${JSON.stringify(CODES.map((name) => ({ name, shows: name.split(' ').at(-1) })))}.filter((one) => one.name.toLowerCase().includes(said.toLowerCase())) : [])`, FULL), filed('resume', 'Resume *')) + listed('resume'),
    means: { phoneCode: 'phoneCountry' }, saved: { phone: '(202) 555-0143', phoneCountry: '+1', country: 'United States' }, sees: { phoneCode: 'United States +1' }, again: true, holds: { phoneCode: 'United States +1' } },
  'the same that starts on another country with that code': {
    markup: real(NAMES, `<fieldset><legend>Phone</legend>${search('country', 'Country', FLAGS, SMALL)}${text('phone', 'Phone *', 'type="tel"')}</fieldset>`, filed('resume', 'CV *')) + script(`document.querySelector('#country-box .shown').outerHTML = '<div class="shown single-value">${flag(1)}</div>';`) + listed('resume'),
    means: { resume: 'resume', country: 'country' }, saved: { phone: DUMMY, country: 'United States' }, sees: { country: 'United States +1' }, holds: { country: 'United States +1', phone: '202 555 0143' } },
  'lists that are only pressed, in plain parts': {
    markup: real(basics, pressed('xrace', 'Race', RACES), pressed('xsize', 'Which size? *', ['Small', 'Large']), filed('resume', 'Resume *')) + listed('resume'),
    means: { resume: 'resume', xrace: 'demographics.race', xsize: 'question.size' }, asks: [/^Which size\?$/], then: ['Large'], holds: { xrace: 'White', xsize: 'Large' }, names: { xrace: 'Race', xsize: 'Which size?' } },
  'the same whose options do not say what they are': {
    markup: real(basics, pressed('xrace', 'Race', RACES, { mute: true }), filed('resume', 'Resume *')) + listed('resume'),
    means: { resume: 'resume', xrace: 'demographics.race' }, holds: { xrace: 'White' } },
  'the same with the list of the browser behind it': {
    markup: real(basics, pressed('xrace', 'Race', RACES, { mute: true, behind: true }), filed('resume', 'Resume *')) + listed('resume'),
    means: { resume: 'resume', xrace: 'demographics.race' }, holds: { xrace: 'White' }, page: "document.querySelectorAll('.says')[0].textContent", shows: 'White' },
  // A button in one part and what it opens in another, names with more in them, and a box
  // for a day.
  'an upload whose button stands in another part': {
    markup: real(`<ul class="ways"><li><a class="button" href="#"><i></i><span>Upload Resume</span><span class="required" title="Required">*</span></a></li><li><a class="button" href="https://network.example/apply">Apply Using Network</a></li></ul>
      <div class="head"><div>${bare('id="main-attachment" name="cResume" required')}<div style="display:none">A resume is required</div></div></div>`, basics,
    `<h2>Experience</h2><h3>Work History</h3><ul></ul><div><a class="blue" href=""><i>+</i> <span>Add Position</span></a></div><h3>Education</h3><ul></ul><div><a class="blue" href=""><i>+</i> <span>Add Education</span></a></div><h3>Experience Summary</h3><textarea id="xsum"></textarea>`)
      + posts('main-attachment', "document.querySelector('.ways a')", { busy: '', shows: "box.textContent = name;" }),
    means: { 'main-attachment': 'resume' }, names: { 'main-attachment': 'Upload Resume', xsum: 'Experience Summary' }, holds: { xsum: '' }, reports: [/Work History/, /Education/], gives: 'main-attachment' },
  'a box that cuts a number written with its code': {
    markup: real(NAMES, `<div class="field"><label for="phone">Phone *</label><div class="control"><button type="button" id="dial" aria-haspopup="listbox"><span>+1</span><span class="away">Select country. Currently United States</span></button><input id="phone" type="tel" required></div></div>`, filed('resume', 'CV *'))
      + on('phone', "const all = el.value.replace(/\\D/g, '').slice(0, 10); el.value = all.startsWith('1') ? '1 (' + all.slice(1, 4) + ') ' + all.slice(4, 7) + '-' + all.slice(7) : '(' + all.slice(0, 3) + ') ' + all.slice(3, 6) + '-' + all.slice(6);") + listed('resume'),
    means: { resume: 'resume' }, saved: { phone: DUMMY, country: 'United States' }, holds: { phone: '(202) 555-0143' } },
  'an upload whose star stands over it, drawn by the style': {
    markup: `<style>.must::after { content: "*"; color: red; }</style>` + real(basics, `<div class="col"><div class="name"><div class="must"> R\u00e9sum\u00e9 / CV </div><span> Accepted file formats are .pdf and .docx </span></div><div>${bare('id="resume"')}<label for="resume"><div>Attach R\u00e9sum\u00e9 / CV</div></label><p id="resume-said"></p></div></div>`) + listed('resume'),
    means: { resume: 'resume' }, names: { resume: 'R\u00e9sum\u00e9 / CV' }, needs: ['resume'] },
  'a label with the button in it': {
    markup: real(basics, `<li><label><div>Resume/CV <span class="required">\u2731</span></div><div><a href="#" class="btn"><span>ATTACH RESUME/CV</span><input type="file" id="resume" class="away" tabindex="-1"></a><span id="resume-said"></span></div></label></li>`) + listed('resume'),
    means: { resume: 'resume' }, names: { resume: 'Resume/CV' }, needs: ['resume'] },
  'tabs over an upload that only fills in the form': {
    markup: real('<p>Some of our roles are part-time.</p><nav role="tablist"><a role="tab" href="/about">Overview</a><a role="tab" href="/apply">Application</a></nav>', `<div class="pane"><div>${bare('id="auto"')}<h2>Autofill from resume</h2><p>Upload your resume here to fill in key fields.</p><button type="button">Upload file</button></div></div>`, basics, filed('resume', 'Resume *')) + listed('resume'),
    means: { resume: 'resume', auto: undefined }, names: { auto: 'Autofill from resume', resume: 'Resume' } },
  'a challenge with a box for its answer': {
    markup: form(basics, filed('resume', 'Resume *'), `<div><div id="h-label">Human Check<i>*</i></div><div><div class="g-recaptcha" data-sitekey="none"><div style="width:304px;height:78px;border:1px solid"></div><textarea id="g-recaptcha-response" name="g-recaptcha-response" style="display:none"></textarea></div></div></div>`),
    means: { resume: 'resume' }, mode: 'away', parks: /^A CAPTCHA needs you$/ },
  'names with a word for the reader of a screen': {
    markup: real(basics, `<fieldset><legend><span>Locations<sup aria-hidden="true">*</sup><span class="away">Required</span></span></legend>${['Macon', 'Houston'].map((one, i) => `<div><input type="checkbox" id="xl${i}" name="places" value="${i}"><label for="xl${i}">${one}</label></div>`).join('')}</fieldset>`, `<div><input type="checkbox" id="xterms"><label for="xterms"><span class="away">Required.</span>By sending this application, I agree that you store my details to process it.<sup aria-hidden="true">*</sup></label></div>`, filed('resume', 'Resume *')) + listed('resume'),
    means: { resume: 'resume', xterms: 'standardConsent', xl0: 'question.locations', xl1: 'question.locations' }, asks: [/^Locations$/], then: ['Houston'], holds: { xl0: false, xl1: true }, names: { xterms: 'By sending this application, I agree that you store my details to process it.' } },
  'a box for a day, and an answer in words': {
    markup: real(basics, text('xstart', 'Earliest start date? *', 'class="form-control has-datepicker"'), filed('resume', 'Resume *')) + listed('resume'),
    means: { resume: 'resume', xstart: 'startDate' }, saved: { startDate: 'Two weeks after an offer' }, asks: [/When can you start/], then: ['2027-01-18'], holds: { xstart: 'January 18, 2027' } },
  // Where the script cannot read what a list shows, whoever looks at the page says it.
  'a list that says its choice under it': {
    markup: real(basics, beneath('xzone', 'Which time zone? *', ['Pacific Time', 'Eastern Time']), filed('resume', 'Resume *')) + listed('resume'),
    means: { resume: 'resume', xzone: 'question.zone' }, asks: [/^Which time zone\?$/], then: ['Eastern Time'], sees: { xzone: 'Eastern Time' }, holds: { xzone: 'Eastern Time' } },
  'the same that says another': {
    markup: real(basics, beneath('xzone', 'Which time zone? *', ['Pacific Time', 'Eastern Time'], 'Pacific Time'), filed('resume', 'Resume *')) + listed('resume'),
    means: { resume: 'resume', xzone: 'question.zone' }, asks: [/^Which time zone\?$/], then: ['Eastern Time'], sees: { xzone: 'Pacific Time' }, parks: /Which time zone.*yourself/ },
  'a place nobody needs that takes only an offer, and offers none': {
    markup: real(basics, `<div class="field"><label for="location">Current location</label><input id="location"><input type="hidden" name="chosen"></div>`, filed('resume', 'Resume *'), text('xnote', 'What would you like to learn? *')) + on('location', "el.value = '';") + listed('resume'),
    means: { resume: 'resume' }, saved: { location: 'Springfield, Illinois' }, asks: [/^What would you like/], then: ['A trade'], holds: { location: '', xnote: 'A trade' }, reports: [/Left blank, because the form does not keep your answer: Current location/] },
  'the same that must be answered': {
    markup: real(basics, `<div class="field"><label for="location">Current location *</label><input id="location"></div>`, filed('resume', 'Resume *')) + on('location', "el.value = '';") + listed('resume'),
    means: { resume: 'resume' }, saved: { location: 'Springfield, Illinois' }, parks: /keeps changing what was entered: Current location.*by hand/ },
  'a box nobody needs that writes something else': {
    markup: real(basics, text('site', 'Website'), filed('resume', 'Resume *')) + on('site', "if (el.value) el.value = 'www.example.test/you';") + listed('resume'),
    means: { resume: 'resume', site: 'linkedinLink' }, saved: { linkedinLink: 'https://linkedin.example/in/sam' }, holds: { site: '' }, reports: [/does not keep your answer: Website/] },
  'a note at the edge of the window': {
    markup: real(basics, filed('resume', 'Resume *'), surveyBrowser) + '<div id="notes" role="status" style="position:fixed;right:0;bottom:0"></div>' + posts('resume', find('notes'), { busy: '', shows: "el.value = ''; box.innerHTML = '<p>' + name + ' was added to your application</p>';" }),
    means: { resume: 'resume' }, holds: { race: 'White' }, reports: [/was added to your application/] },
  'a page that comes back with a card and no upload': {
    markup: form(basics, `<div class="field" id="card"><p>Resume *</p><button type="button">Choose file</button>${bare('id="resume"')}</div>`, pick('xhow', 'How did you hear about us? *', ['A friend', 'Radio']))
      + script("document.addEventListener('DOMContentLoaded', () => { const name = sessionStorage.getItem('file'); sessionStorage.removeItem('file'); if (name) document.getElementById('card').innerHTML = '<p>On file</p><b>' + name + '</b> <a href=\"#\">Delete</a>'; });") + taken('resume', 'null', "sessionStorage.setItem('file', file.name); location.reload();"),
    means: { resume: 'resume' }, saved: { heardAbout: 'Radio' }, holds: { xhow: 'Radio' }, again: true },
  'an upload in a window that closes with the file': {
    markup: real(basics, '<div id="files"></div>', text('xwhen', 'When could you visit? *')) + `<div role="dialog" id="window" aria-label="Resume" style="position:fixed;right:0;top:0;border:1px solid"><h3>Resume *</h3><button type="button">Browse</button>${bare('id="resume"')}</div>`
      + posts('resume', find('files'), { busy: '', shows: "document.getElementById('window').remove(); box.innerHTML = '<span>Attached:</span> <em>' + name + '</em>';" }),
    means: { resume: 'resume' }, asks: [/^When could you visit\?$/], then: ['In May'], holds: { xwhen: 'In May' }, reports: [/Resume_Sam/] },
  'rows of a table, in French, without a name': {
    markup: real(basics, `<table>${[['resume', 'CV *'], ['letter', 'Lettre de motivation']].map(([id, label]) => `<tr><th><label for="${id}">${label}</label></th><td><input type="file" id="${id}" class="away"></td><td id="${id}-said">Aucun fichier</td></tr>`).join('')}</table>`)
      + ['resume', 'letter'].map((id) => posts(id, find(`${id}-said`), { busy: '', shows: "el.value = ''; box.textContent = 'Fichier ajouté (14 Ko)';" })).join(''),
    means: { resume: 'resume', ...LETTERS }, sees: { resume: ADDED, letter: ADDED }, reports: [/Fichier ajout/] },
  'an upload that is a part with its own page inside': {
    markup: real(basics, '<div id="host"></div>', surveyBrowser) + script(`(() => { const root = document.getElementById('host').attachShadow({ mode: 'open' });
      root.innerHTML = '<style>@keyframes t { to { transform: rotate(1turn); } } .on::after { content: ""; display: inline-block; width: 9px; height: 9px; border: 1px solid; animation: t 1s linear infinite; }</style><h3>Resume *</h3><label for="resume">Choose a file</label><input type="file" id="resume" style="display:none"><p></p>';
      root.querySelector('input').addEventListener('change', (event) => { const el = event.target; const name = el.files[0]?.name; if (!name) return; const said = root.querySelector('p'); said.textContent = 'Resume.pdf'; said.className = 'on';
        fetch('/files/taken?wait=900&name=' + name, { method: 'POST', body: el.files[0] }).then(() => { el.value = ''; said.className = ''; said.textContent = 'Success: ' + name; }); }); })();`),
    means: { resume: 'resume' }, holds: { gender: 'Male' } },
};
