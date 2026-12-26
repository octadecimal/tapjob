import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addsYear, dateKind, readDate, showsDate, wholeDate, writeDate } from '../skills/tapjob-apply/prepare/dates.mjs';
import { codeOf, countryIn, countryOf, countryOption, dialOption, numberOf, onlyAdds, phoneTypeOption, sameAmount, samePhone, stateOption, townIn } from '../skills/tapjob-apply/prepare/places.mjs';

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
    ['Springfield, Illinois, United States', '', 'US'], ['Springfield, IL', '', ''], ['Springfield, IL', '+1 217 555 0100', ''], ['Springfield, OH', '+1 217 555 0100', 'US'], ['Springfield, IL 62701', '', 'US'], ['Springfield, Illinois', '', 'US'],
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

test('a phone number is the same in another notation, and never with a digit less', () => {
  const said = '+1 217 555 0100';
  for (const [shown, beside] of [['(217) 555-0100', '+1'], ['+12175550100'], ['1 217-555-0100'], ['217 555 0100', 'United States (+1)']]) assert.ok(samePhone(shown, said, beside), shown);
  for (const [shown, beside] of [['217 555 010', '+1'], ['217 555 0100', '+49'], ['30 0100100'], ['', '+1']]) assert.ok(!samePhone(shown, said, beside), shown);
  assert.ok(samePhone('030 0100100', '+49 30 0100100', 'Germany (+49)'));
  // The code beside it is that of another country, also when the digits are all there.
  for (const [shown, other, beside, own] of [['(202) 555-0143', '202-555-0143', 'Germany (+49)', '1'], ['+49 555 0100', '555 0100', 'Germany (+49)', ''], ['555 0100', '555 0100', 'Germany (+49)', ''], ['1 (202) 555-0143', '+1 202 555 0143', 'Germany: +49', '']]) assert.ok(!samePhone(shown, other, beside, own), shown);
  assert.ok(samePhone('(202) 555-0143', '202-555-0143', 'United States (+1)', '1'));
});

test('an amount is the same with its thousands set apart, and never another one', () => {
  for (const [shown, value] of [['3,750', '3750'], ['45 000', '45000'], ["1'250'000", '1250000'], ['1,250.50', '1250.50'], ['45000', '45,000'], ['1250.50', '1,250.50'], ['45 000', '45,000']]) assert.equal(sameAmount(shown, value), true, shown);
  for (const [shown, value] of [['3,75', '375'], ['3.750', '3750'], ['37,50', '3750'], ['3,700', '3750'], ['1,250 000', '1250000'], ['3,750', '3.750'], ['$3,750', '3750'], ['3,750', 'about 3750'], ['375', '3,75'], ['3750', '3.750'], ['3750', '3,700'], ['', '']]) assert.equal(sameAmount(shown, value), false, shown);
});

test('the parts of an address are used only when they are plain', () => {
  assert.deepEqual([townIn('Springfield, Illinois'), townIn('Springfield, IL, United States'), townIn('Berlin, Germany')], [{ city: 'Springfield', state: 'Illinois' }, { city: 'Springfield', state: 'IL' }, { city: 'Berlin', state: '' }]);
  for (const said of ['Springfield', '1 Main Street, Springfield, IL', '']) assert.deepEqual(townIn(said), { city: '', state: '' }, said);
  // Letters that are also a country are a state only in a country known to have it.
  for (const said of ['Berlin, DE', 'Mumbai, IN', 'Tel Aviv, IL', 'Toronto, CA', 'Amsterdam, NL', 'Springfield, IL']) assert.equal(townIn(said).state, '', said);
  assert.deepEqual([townIn('Springfield, IL', 'US').state, townIn('Berlin, DE', 'DE').state, townIn('Toronto, CA', 'CA').state, townIn('Toronto, ON', 'CA').state, townIn('Toronto, ON', 'US').state, townIn('Portland, OR').state], ['IL', '', '', 'ON', '', '']);
  assert.deepEqual([stateOption(['IL - Illinois', 'IN - Indiana'], 'Illinois'), stateOption(['Illinois', 'Indiana'], 'IL'), stateOption(['Ohio'], 'IL')], ['IL - Illinois', 'Illinois', undefined]);
});

test('a title gains or loses only a place or a level', () => {
  for (const [other, place] of [['Example Role - Germany'], ['Example Role, Springfield', 'Springfield, Illinois'], ['Example Role II - Remote (US)'], ['Example Role, Senior']]) assert.ok(onlyAdds('Example Role', other, place) && onlyAdds(other, 'Example Role', place), other);
  for (const other of ['Example Role', 'Example Roles', 'Example Role Manager', 'Example Role - Payments', 'Example Role, Springfield', 'Senior Example Role']) assert.ok(!onlyAdds('Example Role', other), other);
  assert.ok(!onlyAdds('Example Role II', 'Example Role III') && !onlyAdds('Example Role - Berlin', 'Example Role - Paris', 'Berlin'));
});
