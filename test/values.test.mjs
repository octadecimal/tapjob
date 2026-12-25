import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addsYear, dateKind, readDate, showsDate, wholeDate, writeDate } from '../skills/tapjob-apply/prepare/dates.mjs';
import { codeOf, countryIn, countryOf, countryOption, dialOption, numberOf, phoneTypeOption } from '../skills/tapjob-apply/prepare/places.mjs';

test('a date is read only as it was said', () => {
  const day = { y: 2027, m: 1, d: 4 };
  for (const said of ['2027-01-04', '2027/1/4', 'January 4, 2027', 'Jan. 4th 2027', '4 January 2027', '4th of January 2027', '4-Jan-2027', 'Monday, January 4, 2027', 'from Jan 4, 2027', '04.01.2027', '2027-01-04T00:00:00Z']) assert.deepEqual(readDate(said), day, said);
  assert.deepEqual(readDate('January 4'), { m: 1, d: 4 });
  assert.deepEqual(readDate('January 2027'), { y: 2027, m: 1 });
  assert.deepEqual(readDate('01/2027'), { y: 2027, m: 1 });
  assert.deepEqual(readDate('01/04/2027'), { either: [{ y: 2027, m: 1, d: 4 }, { y: 2027, m: 4, d: 1 }] });
  assert.deepEqual([readDate('13/01/2027'), readDate('01/13/2027'), readDate('03/03/2027')], [{ y: 2027, m: 1, d: 13 }, { y: 2027, m: 1, d: 13 }, { y: 2027, m: 3, d: 3 }]);
  for (const said of ['', 'soon', 'Two weeks after an offer', 'February 30, 2027', '2027-13-01', '2027-02-29', '1/4/27', 'Ja 4, 2027', 'January 4 or 5, 2027', undefined]) assert.equal(readDate(said), null, String(said));
  assert.deepEqual([wholeDate(readDate('January 4')), wholeDate(readDate('January 2027')), wholeDate(readDate('January 2027'), 'month'), wholeDate(readDate('01/04/2027'))], [false, false, true, false]);
});

test('another way to write a date is the same date, and a year that was added is noticed', () => {
  for (const shown of ['2027-01-04', 'Jan 4, 2027', '04.01.2027']) assert.ok(showsDate(shown, 'January 4, 2027'), shown);
  // Numbers with two readings need the pattern of the control, or the words that were typed.
  for (const shown of ['01/04/2027', '04/01/2027']) {
    assert.ok(!showsDate(shown, 'January 4, 2027') && !showsDate(shown, 'January 4, 2027', { typed: shown }) && !showsDate(shown, 'January 4, 2027', { typed: 'April 1, 2027' }), shown);
    assert.ok(showsDate(shown, 'January 4, 2027', { typed: 'January 4, 2027' }), shown);
  }
  assert.deepEqual(['MM/DD/YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD'].map((pattern) => showsDate('01/04/2027', 'January 4, 2027', { pattern })), [true, false, false]);
  for (const shown of ['', '01/05/2027', '01/04/2026', 'January 4', 'soon']) assert.ok(!showsDate(shown, 'January 4, 2027'), shown);
  assert.ok(!showsDate('01/04/2027', 'January 4'));
  assert.ok(addsYear('01/04/2001', 'January 4') && addsYear('2027-01-04', '4 January'));
  for (const [shown, said] of [['January 4', 'January 4'], ['03/09/2026', 'January 4'], ['01/04/2027', 'January 4, 2027'], ['', 'January 4'], ['01/04/2027', 'soon'], ['01/04/2027', undefined]]) assert.ok(!addsYear(shown, said), `${shown} ${said}`);
});

test('a control gets a date in its own form', () => {
  const day = { y: 2027, m: 1, d: 4 };
  const write = (f, together) => { const how = dateKind(f, together); return how && writeDate(day, how, f); };
  const months = ['January', 'February'];
  assert.equal(write({ type: 'date' }), '2027-01-04');
  assert.equal(write({ type: 'month' }), '2027-01');
  assert.equal(write({ type: 'text', format: 'MM/DD/YYYY' }), '01/04/2027');
  assert.equal(write({ type: 'text', label: 'Start date (dd.mm.yyyy)' }), '04.01.2027');
  assert.equal(write({ type: 'text', format: 'MM/YYYY' }), '01/2027');
  assert.deepEqual(['MM/DD/YY', 'dd.mm.yy'].map((format) => write({ type: 'text', format })), ['01/04/27', '04.01.27']);
  assert.deepEqual(['Month', 'Day', 'Year'].map((label) => write({ type: 'text', label }, true)), ['01', '04', '2027']);
  assert.equal(write({ type: 'text', label: 'YYYY', maxLength: 2 }, true), '27');
  assert.equal(write({ type: 'select', label: 'Month', options: months }, true), 'January');
  assert.equal(write({ type: 'select', label: 'Month', options: ['01 - Jan', '02 - Feb'] }, true), '01 - Jan');
  assert.equal(write({ type: 'select', label: 'Day', options: ['3rd', '4th'] }, true), '4th');
  assert.equal(write({ type: 'select', label: 'Year', options: ['2025', '2026'] }, true), undefined);
  // Alone, a part is only known by its list.
  assert.equal(write({ type: 'select', label: 'Start month', options: months }), 'January');
  assert.equal(write({ type: 'text', label: 'Preferred first day' }), null);
  assert.equal(write({ type: 'select', label: 'Preferred first day', options: ['Monday', 'Tuesday'] }), null);
  for (const type of ['radio', 'checkbox', 'file']) assert.equal(dateKind({ type, label: 'Day' }, true), null);
});

test('a country is taken from an address only when it can be no other', () => {
  for (const [said, code] of [['United States', 'US'], ['the USA', 'US'], ['U.S.', 'US'], ['Côte d’Ivoire', 'CI'], ['Germany', 'DE'], ['Korea, Republic of', 'KR'], ['CA', ''], ['Springfield', ''], ['', '']]) assert.equal(countryOf(said), code, said);
  const cases = [
    ['Springfield, Illinois, United States', '', 'US'], ['Springfield, IL', '', ''], ['Springfield, IL', '+1 217 555 0100', 'US'], ['Springfield, IL 62701', '', 'US'], ['Springfield, Illinois', '', 'US'],
    ['Toronto, ON M5V 2T6', '', 'CA'], ['Toronto, ON', '+1 416 555 0100', 'CA'], ['Toronto, ON', '+1 217 555 0100', ''], ['Toronto, Ontario', '', 'CA'], ['Berlin, DE', '', ''], ['Berlin, DE', '+49 30 0100100', ''],
    ['Tbilisi, Georgia', '', ''], ['Atlanta, Georgia', '+1 404 555 0100', 'US'], ['London, UK', '', 'GB'], ['Springfield', '+1 217 555 0100', ''], ['San Francisco, CA', '', ''], ['', '+49 30 0100100', ''],
  ];
  for (const [place, phone, code] of cases) assert.equal(countryIn(place, phone), code, `${place} ${phone}`);
});

test('a dialling code and a type of phone fit one option or none', () => {
  assert.deepEqual([numberOf('+1 (217) 555-0100').dial, numberOf('0049 30 0100').dial, numberOf('+353 1 0100').dial, numberOf('217-555-0100').dial, numberOf('555 0100').dial, numberOf('030 0100100').dial], ['1', '49', '353', '1', '', '']);
  const all = ['Canada (+1)', 'Germany (+49)', 'United States (+1)'];
  assert.deepEqual([dialOption(all, '49'), dialOption(all, '1'), dialOption(all, '1', 'US'), dialOption(all, '1', 'JM'), dialOption(all, '')], ['Germany (+49)', undefined, 'United States (+1)', undefined, undefined]);
  assert.deepEqual([dialOption(['+1', '+49'], '1'), dialOption(['United States', 'Austria'], '43')], ['+1', 'Austria']);
  assert.deepEqual([codeOf('+49').dial, codeOf('Germany').dial, codeOf('Mobile').dial], ['49', '49', '']);
  assert.deepEqual([countryOption(['USA', 'Canada'], 'US'), countryOption(['US', 'CA'], 'US'), countryOption(['USA', 'United States'], 'US'), countryOption(['Canada'], 'US')], ['USA', 'US', undefined, undefined]);
  assert.deepEqual([phoneTypeOption(['Landline', 'Cell phone'], 'Mobile'), phoneTypeOption(['Mobile', 'Cell'], 'Mobile'), phoneTypeOption(['Home', 'Work'], 'Mobile'), phoneTypeOption(['Mobile'], 'whatever')], ['Cell phone', undefined, undefined, undefined]);
});
