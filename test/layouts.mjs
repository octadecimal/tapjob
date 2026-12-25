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
  'a preset country, and a state beside a phone number of that country': { markup: form(person, upload, preset('country', 'Country', COUNTRIES, 2, 'required')), saved: { location: 'Springfield, IL', phone: '+1 555 010 0100' }, holds: { country: 'United States' } },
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
    const pickIt = (one) => { shown.textContent = one.shows || one.name || one; shown.className = 'shown single-value'; box.querySelector('.needs')?.remove(); close(); };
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
    ${form(text('name', 'Full name'), text('email', 'Email', 'type="email"'), `<div><label for="phone">Phone</label><div class="control"><button type="button" id="dial" class="flag" aria-haspopup="listbox" title="Select country">+1</button><input id="phone" type="tel"></div></div>`, upload)}`, holds: { phone: '555 0100', lang: undefined, team: undefined, dial: undefined } },
  'a list that searches, for somebody else': { markup: real(person, upload, '<h2>Spouse</h2>', search('ogender', 'Gender', GENDERS), yesNo('oadult', 'Is your spouse over 18?')), asks: [/^Spouse: Is your spouse over 18\?$/], then: ['Yes'], holds: { ogender: '', oadult: 'Yes' } },
  'a list that offers places for what is typed': { markup: real(person, upload, search('location', 'Location (City)', TOWNS, FULL)), saved: { location: 'Shelbyville, Illinois' }, holds: { location: 'Shelbyville, Illinois, United States' }, reads: { location: { search: true, required: true } } },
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
