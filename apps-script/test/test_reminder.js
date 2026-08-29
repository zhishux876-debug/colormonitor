'use strict';
/**
 * 月末リマインドを、日付を差し替えながら確かめる。
 *
 * **いちばん確かめたいのは「枠が入っていても25日には必ず送る」こと。**
 * 以前は「空のときだけ」送る作りで、正しく動いていても何も届かなかった。
 * それだとトリガーが止まっていても気づけない。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const mock = require('./gas_mock');

const DIR = path.join(__dirname, '..');
const RealDate = Date;
let NOW = new RealDate();

// Date を差し替えて「今日」を動かす
class FakeDate extends RealDate {
  constructor(...a) { super(...(a.length ? a : [NOW.getTime()])); }
  static now() { return NOW.getTime(); }
}

const ctx = vm.createContext(Object.assign(
  { console, Date: FakeDate, Math, JSON, String, Number, Object, Array, isNaN }, mock));
for (const f of ['Code.gs', 'Booking.gs', 'Admin.gs', 'Reminder.gs']) {
  vm.runInContext(fs.readFileSync(path.join(DIR, f), 'utf8'), ctx, { filename: f });
}

let pass = 0, fail = 0;
function check(label, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + label); }
  else { fail++; console.log('  FAIL  ' + label + (extra !== undefined ? '  -> ' + extra : '')); }
}
const call = e => vm.runInContext(e, ctx);

mock._props.REMIND_EMAIL = 'owner@example.com';
mock._props.PUBLISH_DAY = '28';
mock._props.PUBLISH_HOUR = '9';
const sheet = call('bookingSheet_()');
const HEAD = call('SLOT_HEADERS');

function setToday(y, m, d) {                    // m は 1 起点
  NOW = new RealDate(y, m - 1, d, 9, 30, 0);
}
function addSlot(dateStr, time) {
  sheet.appendRow(HEAD.map(h => ({
    '枠ID': 'x' + dateStr + time, '日付': new RealDate(dateStr + 'T00:00:00'),
    '時刻': time, '状態': '空き', '公開': '自動', 'version': 0
  })[h] || ''));
}
function run() { mock._mails.length = 0; call('remindMonthlySlots()'); return mock._mails; }
function clearLog() { delete mock._book.sheets['REMINDER_LOG']; }

console.log('\n=== 翌月が空のとき ===');
setToday(2026, 10, 25);
let mails = run();
check('25日に届く', mails.length === 1, mails.length);
check('件名が「まだ入っていません」', /まだ入っていません/.test(mails[0].subject), mails[0].subject);
check('28日にもう一度送ると書く', /28日にもう一度/.test(mails[0].body), mails[0].body.slice(0, 120));

clearLog();
setToday(2026, 10, 28);
mails = run();
check('28日にも届く（念押し）', mails.length === 1, mails.length);
check('念押しだと書く', /念押し/.test(mails[0].body));

console.log('\n=== 翌月に枠があるとき ===');
addSlot('2026-11-05', '10:00');
addSlot('2026-11-06', '10:00');
clearLog();
setToday(2026, 10, 25);
mails = run();
check('**枠があっても25日には必ず届く**', mails.length === 1, mails.length);
check('件数を件名に書く', /2件/.test(mails[0].subject), mails[0].subject);
check('何もしなくてよいと伝える', /何もしなくて大丈夫/.test(mails[0].body));
check('**届かない月は異常だと書いてある**', /届かない月があったら/.test(mails[0].body));

clearLog();
setToday(2026, 10, 28);
mails = run();
check('枠があれば28日は送らない（ただの催促なので）', mails.length === 0, mails.length);

console.log('\n=== 送る日以外 ===');
for (const d of [1, 24, 26, 27, 29, 30]) {
  clearLog();
  setToday(2026, 10, d);
  if (run().length !== 0) { fail++; console.log('  FAIL  ' + d + '日には送らない'); }
}
check('25日と28日以外は送らない', true);

console.log('\n=== 二重送信 ===');
clearLog();
setToday(2026, 10, 25);
run();
check('同じ日に2回走っても1通だけ', run().length === 0);

console.log('\n=== 記録 ===');
const log = mock._book.sheets['REMINDER_LOG'];
check('送信を記録する', log && log.getLastRow() > 1, log ? log.getLastRow() : 'なし');

console.log('\n=== 2月（28日が月末）===');
clearLog();
setToday(2027, 2, 25);
check('2月25日にも届く', run().length === 1);
clearLog();
setToday(2027, 2, 28);
check('2月28日も判定できる（3月は空なので届く）', run().length === 1);

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
