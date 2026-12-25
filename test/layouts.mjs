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
