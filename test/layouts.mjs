// Made-up application forms in the layouts that real ones have, each with what
// must happen to its fields. forms.test.mjs reads all of them in a browser and
// prepares them, so a change is judged against every layout at once.
//
// The id of a field, or the name of its radio buttons, says what is expected:
//   o…      about somebody else, or not clearly the applicant's: never filled
//   x…      nothing saved for it: left alone, or asked when the form insists
//   others  the applicant's: filled
// `asks` are the questions the person gets, in order. An ordinary form has none.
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
  'in Spanish': form('<h2>Datos personales</h2>', text('name', 'Nombre completo'), text('email', 'Correo electrónico'), upload, '<h2>Firma</h2>', text('name3', 'Nombre completo')),
};

const AWKWARD = (asks, ...parts) => ({ asks, markup: form(...parts) });
const contact = 'Emergency contact';
export const OTHERS = {
  // Boxes that hold a heading and a hint, but no field.
  'a section that ends before its fields': AWKWARD([/^Emergency contact: Full name$/, /^Emergency contact: Gender$/], person, upload, `<section><h2>${contact}</h2><p>Optional.</p></section><div>${other(theirGender)}</div>`),
  'the same before the applicant': AWKWARD([/^References: Full name$/], `<section><h2>References</h2><p>We call them last.</p></section><div>${other()}</div><section><h2>Your details</h2><p>As on your ID.</p></section><div>${person}</div>`, upload),
  'a fieldset that ends before its fields': AWKWARD([/Full name$/, /Gender$/], person, upload, `<fieldset><h3>${contact}</h3><p>Optional.</p></fieldset><div>${other(theirGender)}</div>`),
  'a legend that ends before its fields': AWKWARD([/Full name$/, /Gender$/], person, upload, `<fieldset><legend>${contact}</legend><p>Optional.</p></fieldset><div>${other(theirGender)}</div>`),
  'an article in an article': AWKWARD([/Full name$/], person, upload, `<article><article><h3>Reference 1</h3><p>A former colleague.</p></article><div>${other()}</div></article>`),
  // Titles that are only styled as one.
  'a bold title': AWKWARD([/^Emergency contact: Full name$/, /Gender$/], bold('Your details'), person, upload, bold(contact), other(theirGender)),
  'a bold title in a paragraph': AWKWARD([/Full name$/], person, upload, `<p><strong>References</strong></p>${other()}`),
  'a bold title before a line break': AWKWARD([/Full name$/], person, upload, `<div><b>Next of kin</b><br>${other()}</div>`),
  'a bold title with a hint beside it': AWKWARD([/Full name$/], person, upload, `<p><b>${contact}</b> (optional)</p>${other()}`),
  'a bold title by a class': AWKWARD([/Full name$/, /Gender$/], '<style>.t { font: 700 18px sans-serif; } .l { font-weight: 600; }</style>', person, upload, `<div class="t">Spouse</div><div class="l">Please complete</div>${other(theirGender)}`),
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
  'an employee who referred them': AWKWARD([], person, upload, text('oemployee', 'Employee name (if referred)'), gender),
  'their name': AWKWARD([/their name$/], person, upload, `<p>Do you know anybody here?</p>${radios('xknow', YES_NO)}`, text('oname', 'If so, please provide their name', 'required'), eeo),
  'his or her email': AWKWARD([], person, upload, text('oname', 'Name of the person who told you about us'), text('oemail', 'His or her email'), eeo),
  'a phone right after their name': AWKWARD([], person, upload, text('oname', 'Emergency contact name'), text('orel', 'Relationship'), text('ophone', 'Phone'), eeo),
  'a referral with the applicant’s résumé': AWKWARD([/^Refer a friend: Full name$/], '<h2>Refer a friend</h2>', other(), text('orel', 'Relationship to you')),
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
  // The words of the question alone do not say what is asked.
  'one of the boxes, about something else': AWKWARD([/one of the boxes/], person, upload, `<p>Please check one of the boxes below:</p>${radios('odisability', ['I have a disability', 'I do not have a disability'])}`),
};
