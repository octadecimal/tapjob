// Ten invented jobs for the rehearsal before a release, with forms in the style
// of common application systems. Every employer, name and value is made up. The
// lists and buttons are drawn like those in test/layouts.mjs.
//
// Beside what sites.mjs has:
//   values   what the employer has to receive, besides the name, email and résumé
//   stops    why a job that is never sent stopped: the blocker in the Sheet, if it
//            got that far, and `says`, the scripts' own names for that reason
//   needs    what the form insists on, and says so only after it was sent
//   blocks, closes   like that only once the person has said to apply
//   uploads  the file goes out as soon as it is chosen
//   late     its receipt comes only when the person asks for receipts
import { drawnParts } from '../../test/layouts.mjs';
import * as states from '../../skills/shared/lib/states.mjs';
import { PERSON, box, input } from './sites.mjs';

const { WIDGETS, STAR, FULL, search, opens, yesNo } = drawnParts();
const YES_NO = ['Yes', 'No'];
const GENDERS = ['Male', 'Female', 'I do not wish to answer'];
export const ZONES = ['Pacific', 'Mountain', 'Central', 'Eastern'];
export const ANSWERS = { phone: PERSON.phone, location: 'Springfield, Illinois', zones: ['Pacific', 'Mountain'] };

const TOWNS = 'async (said) => ["Springfield, Illinois, United States", "Springfield, Ohio, United States", "Shelbyville, Illinois, United States"].filter((one) => said.length > 2 && one.toLowerCase().includes(said.toLowerCase()))';
// How a job is parked whose posting has closed, how it then ends and why. Older
// skills have no word of their own for it. Newer ones put it on the job.
export const CLOSED = states.closedUnsent
  ? { park: 'closed', end: 'queued', stops: { verification: 'closed', says: ['Posting closed before applying'] } }
  : { park: 'capability', end: 'parked', stops: { blocker: 'capability', says: [states.BLOCKER_NAMES.capability] } };
// Labels that only show a star, with no `required` behind it.
const starred = (id, label, type = 'text', more = '') => input(id, `${label} ${STAR}`, type, more);
const contact = starred('name', 'Full name') + starred('email', 'Email', 'email');
const file = starred('resume', 'Résumé/CV', 'file', 'accept=".pdf"');
const certify = box('certify', `I certify that this application is accurate ${STAR}`);
const AUTHORIZED = 'Are you legally authorized to work in the United States?';
const SPONSOR = 'Will you now or in the future require sponsorship to work in the United States?';
const native = (id, label, all) => `<p><label for="${id}">${label} ${STAR}</label> <select id="${id}" name="${id}"><option value="">Select...</option>${all.map((one) => `<option>${one}</option>`).join('')}</select></p>`;

// What a drawn control shows goes in when the form is sent.
const SHOWN = {
  search: (id) => `document.querySelector('#${id}-box .shown.single-value')?.textContent ?? ''`,
  opens: (id) => `document.querySelector('#${id}').textContent.replace('Select an option', '')`,
  yesNo: (id) => `document.querySelector('#${id}-box .on_active_1x, #${id}-box [aria-pressed=true]')?.textContent ?? ''`,
};
// A real page would have these fields in its own state. It is no control here, so
// whoever reads the form sees only what is drawn.
const form = (drawn, ...parts) => ({ action, captcha, send }) => `${WIDGETS}<form method="post" enctype="multipart/form-data" action="${action}">
  <p>Fields marked with ${STAR} must be completed.</p>${parts.join('\n')}${captcha}${send}</form>
  <script>document.forms[0].addEventListener('formdata', (event) => {${Object.entries(drawn).map(([id, kind]) => ` event.formData.set('${id}', ${SHOWN[kind](id)});`).join('')} });</script>`;

// The chosen file is sent at once, and stays on the form by name.
const eager = (upload) => `<script>document.getElementById('resume').addEventListener('change', async (event) => {
  const [file] = event.target.files;
  if (!file) return;
  await fetch('${upload}', { method: 'POST', body: file });
  document.getElementById('uploaded').textContent = file.name + ' uploaded';
});</script><p id="uploaded"></p>`;

const JOBS = [
  { key: 'starred', employer: 'Juniper Sample Works', receipt: true, away: 'confirmed', end: 'confirmed', posts: 1,
    needs: ['name', 'email', 'resume', 'move', 'certify'], values: { move: 'No', certify: 'on' },
    form: form({}, contact, file, native('move', 'Are you willing to relocate?', YES_NO), certify) },
  { key: 'drawn', employer: 'Marlow Sample Labs', receipt: true, late: true, away: 'submitted', end: 'confirmed', posts: 1,
    needs: ['name', 'email', 'resume', 'auth', 'sponsor'], values: { auth: 'Yes', sponsor: 'No', gender: 'I do not wish to answer' },
    form: form({ auth: 'opens', sponsor: 'search', gender: 'search' }, contact, file, opens('auth', `${AUTHORIZED} ${STAR}`, YES_NO), search('sponsor', SPONSOR, YES_NO, FULL), '<h2>Voluntary self-identification</h2>', search('gender', 'Gender', GENDERS)) },
  { key: 'buttons', employer: 'Ottery Sample Foods', uploads: true, receipt: true, away: 'confirmed', end: 'confirmed', posts: 1,
    needs: ['name', 'email', 'resume', 'auth', 'sponsor'], values: { auth: 'Yes', sponsor: 'No' },
    form: (page) => form({ auth: 'yesNo', sponsor: 'yesNo' }, contact, file, yesNo('auth', AUTHORIZED), yesNo('sponsor', SPONSOR, 'aria-pressed'))(page) + eager(page.upload) },
  { key: 'located', employer: 'Pembroke Sample Rail', away: 'parked', end: 'submitted', posts: 1,
    needs: ['name', 'email', 'resume', 'location'], values: { location: `${ANSWERS.location}, United States` },
    form: form({ location: 'search' }, contact, file, search('location', 'Location (City)', TOWNS, FULL)) },
  { key: 'captcha', employer: 'Quill Sample Press', captcha: true, away: 'parked', end: 'submitted', posts: 1,
    needs: ['name', 'email', 'resume', 'phone', 'zones'], values: { phone: PERSON.phone, zones: ANSWERS.zones.join('; ') },
    form: form({}, contact, starred('phone', 'Phone', 'tel'), file, `<div><div>Which time zones can you work in? Select all that apply. ${STAR}</div><ul>${ZONES.map((one) => `<li><label><input type="checkbox" name="zones" value="${one}"><span>${one}</span></label></li>`).join('')}</ul></div>`) },
  { key: 'signIn', employer: 'Rowan Sample Health', signIn: true, receipt: true, away: 'parked', end: 'confirmed', posts: 1, fields: ['account'],
    needs: ['name', 'email', 'resume', 'phone', 'certify'], values: { phone: PERSON.phone, certify: 'on' },
    form: form({}, contact, starred('phone', 'Phone', 'tel'), file, certify) },
  { key: 'email', employer: 'Sable Sample Studio', email: 'hiring@mail.example.test', away: 'parked', end: 'parked', posts: 0,
    stops: { blocker: 'capability', says: [states.BLOCKER_NAMES.capability] } },
  { key: 'blocked', employer: 'Tarn Sample Energy', blocks: true, away: 'parked', end: 'parked', posts: 0,
    stops: { blocker: 'siteBlock', says: [states.BLOCKER_NAMES.siteBlock] } },
  { key: 'closing', employer: 'Umber Sample Bank', closes: true, away: CLOSED.end, end: CLOSED.end, posts: 0, stops: CLOSED.stops },
  // The person applied there last month, for another role.
  { key: 'applied', employer: 'Vesper Sample Motors', away: null, end: null, posts: 0,
    stops: { says: ['another role at this employer', 'you applied to it before'] } },
];
export const RELEASE = JOBS.map((job, i) => ({ site: job.key, fields: [], postingId: `REQ-${2000 + i}`, form: form({}, contact, file), ...job }));

// What the person sent off before any of this, and its receipt.
const EARLIER = { key: 'applied', role: 'Reporting Analyst', postingId: 'REQ-0900' };
export function earlier(now = Date.now()) {
  const at = new Date(now - 30 * 86400000);
  const { employer } = RELEASE.find((job) => job.key === EARLIER.key);
  return {
    ...EARLIER, employer, date: at.toISOString().slice(0, 10),
    mail: { from: 'noreply@127.0.0.1', subject: `Application received: ${EARLIER.role}`, text: `${employer} received your application for ${EARLIER.role}, posting ${EARLIER.postingId}.`, links: [], receivedAt: at.toISOString() },
  };
}
// The meaning of each field, for whoever reads a form here without judging it.
export const MEANT = { move: 'willingToRelocate', auth: 'workAuthorization', sponsor: 'sponsorshipRequired', gender: 'demographics.gender', location: 'location', zones: 'question.time-zones' };
