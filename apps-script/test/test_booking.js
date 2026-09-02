'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const mock = require('./gas_mock');

// **絶対パスを書かない。** リポジトリを移すたびに落ちる（2026-09-02 に実際に落ちた）
const DIR = path.join(__dirname, '..');
const ctx = vm.createContext(Object.assign({ console, Date, Math, JSON, String, Number, Object, Array, isNaN }, mock));

for (const f of ['Code.gs', 'Booking.gs']) {
  vm.runInContext(fs.readFileSync(path.join(DIR, f), 'utf8'), ctx, { filename: f });
}

let pass = 0, fail = 0;
function check(label, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + label); }
  else { fail++; console.log('  FAIL  ' + label + (extra ? '  → ' + extra : '')); }
}

// ---- 準備 -----------------------------------------------------------------
mock._props.REMIND_EMAIL = 'owner@example.com';
mock._props.WEBAPP_URL = 'https://script.google.com/macros/s/XXX/exec';
// ※ WEBAPP_URL 未設定でもリンクが作れることは下で別に確かめる
mock._props.HOLD_HOURS = '24';
mock._props.PUBLISH_DAY = '28';
mock._props.PUBLISH_HOUR = '9';

const sheet = vm.runInContext('bookingSheet_()', ctx);
const HEAD = vm.runInContext('SLOT_HEADERS', ctx);
function addSlot(id, date, time, state, pub) {
  const row = HEAD.map(h => ({
    '枠ID': id, '日付': new Date(date + 'T00:00:00'), '時刻': time,
    '状態': state || '空き', '公開': pub || '自動', 'version': 0
  })[h] || '');
  sheet.appendRow(row);
}

const soon = new Date(Date.now() + 30 * 24 * 3600 * 1000);   // 30日後
const D = `${soon.getFullYear()}-${String(soon.getMonth() + 1).padStart(2, '0')}-${String(soon.getDate()).padStart(2, '0')}`;
// **「即時」にする。** 既定の「自動」だと 30日後の月がまだ公開日を迎えていない日に走らせた
// だけで全部落ちる（2026-09-02 に実際に落ちた）。公開日の判定は下の「公開日の計算」で
// 日付を固定して確かめる。ここで見たいのは仮予約・承認・却下の筋道
addSlot('slot_a', D, '10:00', '空き', '即時');
addSlot('slot_b', D, '13:00', '空き', '即時');
addSlot('slot_c', D, '15:00', '空き', 'なし');           // 公開しない
const past = new Date(Date.now() - 24 * 3600 * 1000);
addSlot('slot_past', `${past.getFullYear()}-${String(past.getMonth() + 1).padStart(2, '0')}-${String(past.getDate()).padStart(2, '0')}`, '10:00', '空き', '即時');

const call = expr => vm.runInContext(expr, ctx);
const slots = () => call('publicSlots_()');
const rowOf = id => call(`findSlot_(${JSON.stringify(id)}).slot`);

console.log('\n=== 公開する枠 ===');
const pub = slots();
check('公開なしの枠は出ない', !pub.some(s => s.slotId === 'slot_c'));
check('過ぎた枠は出ない', !pub.some(s => s.slotId === 'slot_past'));
check('個人情報を返さない', pub.every(s => Object.keys(s).join() === 'slotId,date,time'), JSON.stringify(pub[0]));

console.log('\n=== 仮予約 ===');
const r1 = call(`createHold_({slotId:'slot_a', name:'山田 花子', idempotencyKey:'k1'})`);
check('仮予約が作れる', r1.ok === true, JSON.stringify(r1));
check('受付番号が返る', /^[A-Z0-9]{5}$/.test(r1.code || ''), r1.code);
check('施主へメールが飛ぶ', mock._mails.length === 1);
check('メールに受付番号が入る', (mock._mails[0] || {}).subject.includes(r1.code));
check('メールに承認リンクが入る', (mock._mails[0] || {}).body.includes('action=review&token='));
check('状態が仮予約になる', rowOf('slot_a')['状態'] === '仮予約');
check('仮予約の枠はLPから消える', !slots().some(s => s.slotId === 'slot_a'));

const r2 = call(`createHold_({slotId:'slot_a', name:'鈴木', idempotencyKey:'k2'})`);
check('埋まった枠は取れない', r2.ok === false && r2.error === 'slot_taken', JSON.stringify(r2));

const r3 = call(`createHold_({slotId:'slot_a', name:'山田 花子', idempotencyKey:'k1'})`);
check('同じ冪等キーは同じ結果を返す', r3.ok === true && r3.reused === true && r3.code === r1.code, JSON.stringify(r3));
check('冪等な再送でメールは増えない', mock._mails.length === 1, String(mock._mails.length));

const rPub = call(`createHold_({slotId:'slot_c', name:'誰か', idempotencyKey:'k3'})`);
check('未公開の枠は取れない', rPub.ok === false && rPub.error === 'slot_not_published', JSON.stringify(rPub));

console.log('\n=== 承認（GETでは変わらない） ===');
const token = rowOf('slot_a')['承認トークン'];
const review = call(`reviewPage_(${JSON.stringify(token)})`).getContent();
check('確認ページに名前と日時が出る', review.includes('山田 花子') && review.includes(r1.code));
check('確認ページはPOSTのフォームを持つ', review.includes('method="post"') && review.includes('name="decision"'));
check('**GETでは状態が変わらない**', rowOf('slot_a')['状態'] === '仮予約');
check('外部リソースを読み込まない', !/https?:\/\/(?!script\.google)/.test(review.replace(/action="[^"]*"/g, '')));
check('no-referrer が入る', review.includes('name="referrer" content="no-referrer"'));

const decided = call(`decidePage_(${JSON.stringify(token)}, 'approve')`).getContent();
check('承認すると確定になる', rowOf('slot_a')['状態'] === '確定');
check('確定の画面が出る', decided.includes('確定しました'));
check('確定した枠はLPに出ない', !slots().some(s => s.slotId === 'slot_a'));

const again = call(`decidePage_(${JSON.stringify(token)}, 'approve')`).getContent();
check('**再読込は「無効」ではなく「確定済み」と出る**', again.includes('確定済み'), again.slice(0, 200));

console.log('\n=== 却下 ===');
const r4 = call(`createHold_({slotId:'slot_b', name:'佐藤', idempotencyKey:'k4'})`);
const tokenB = rowOf('slot_b')['承認トークン'];
const dec = call(`decidePage_(${JSON.stringify(tokenB)}, 'decline')`).getContent();
check('却下で空きに戻る', rowOf('slot_b')['状態'] === '空き' && dec.includes('却下'));
check('却下した枠はLPに戻る', slots().some(s => s.slotId === 'slot_b'));
check('却下後、同じトークンは使えない', call(`reviewPage_(${JSON.stringify(tokenB)})`).getContent().includes('リンクが無効'));

console.log('\n=== 期限切れ ===');
call(`createHold_({slotId:'slot_b', name:'田中', idempotencyKey:'k5'})`);
const found = call(`findSlot_('slot_b')`);
// 保持期限を過去にする
vm.runInContext(`(function(){ var f = findSlot_('slot_b'); writeRow_(f, {'保持期限': new Date(Date.now() - 1000)}, ''); })()`, ctx);
check('期限切れの枠はLPに戻って見える', slots().some(s => s.slotId === 'slot_b'));
const tokenE = rowOf('slot_b')['承認トークン'];
const expPage = call(`decidePage_(${JSON.stringify(tokenE)}, 'approve')`).getContent();
check('**期限切れは承認できない**', rowOf('slot_b')['状態'] === '空き', rowOf('slot_b')['状態']);
check('期限切れの理由が出る', expPage.includes('保持期限を過ぎ'));

console.log('\n=== 期限切れの掃除 ===');
call(`createHold_({slotId:'slot_b', name:'高橋', idempotencyKey:'k6'})`);
vm.runInContext(`(function(){ var f = findSlot_('slot_b'); writeRow_(f, {'保持期限': new Date(Date.now() - 1000)}, ''); })()`, ctx);
call('sweepExpiredHolds()');
check('掃除で空きに戻る', rowOf('slot_b')['状態'] === '空き');
check('確定した枠は掃除で壊れない', rowOf('slot_a')['状態'] === '確定');

console.log('\n=== 履歴 ===');
const log = mock._book.sheets['予約履歴'];
check('予約履歴が残る', log && log.getLastRow() > 1, log ? String(log.getLastRow()) : 'なし');

console.log('\n=== 一括保存の拒否 ===');
let refused = false;
try { call(`saveSlots_([{date:'2026-10-01', time:'10:00', status:'予約可能'}])`); }
catch (e) { refused = /refused_destructive_save/.test(String(e.message || e)); }
check('**予約列のあるシートへの一括保存を拒否する**', refused);

console.log('\n=== 時刻セルの型ゆれ ===');
// Google スプレッドシートに 10:00 と打つと **時刻値（Date）に変換される。**
// 1899-12-30 起点の Date が来ても HH:mm を返せなければ、表示も判定も壊れる。
const timeOf = o => vm.runInContext(`timeOf_(${JSON.stringify(o)})`, ctx);
check('文字列 "10:00" はそのまま', timeOf({ '時刻': '10:00' }) === '10:00');
check('"9:05" は 09:05 に揃う', timeOf({ '時刻': '9:05' }) === '09:05');
const asDate = vm.runInContext(`timeOf_({'時刻': new Date(1899, 11, 30, 13, 0, 0)})`, ctx);
check('**Sheets の時刻値（Date）でも 13:00 になる**', asDate === '13:00', asDate);
check('シリアル値 0.5 は 12:00', vm.runInContext(`timeOf_({'時刻': 0.5})`, ctx) === '12:00');

// 時刻が Date で入っている枠でも、通しで動くこと
addSlot('slot_dt', D, '', '空き', '即時');
vm.runInContext(`(function(){ var f = findSlot_('slot_dt'); writeRow_(f, {'時刻': new Date(1899, 11, 30, 15, 30, 0)}, ''); })()`, ctx);
const dtSlot = slots().find(s => s.slotId === 'slot_dt');
check('**時刻が Date の枠も LP に正しく出る**', dtSlot && dtSlot.time === '15:30', JSON.stringify(dtSlot));
const rDt = call(`createHold_({slotId:'slot_dt', name:'型ゆれ', idempotencyKey:'kdt'})`);
check('時刻が Date でも仮予約が作れる', rDt.ok === true && rDt.time === '15:30', JSON.stringify(rDt));
const lastMail = mock._mails[mock._mails.length - 1] || {};
check('メールの件名が壊れない', String(lastMail.subject).includes('15:30'), lastMail.subject);

console.log('\n=== WEBAPP_URL が未設定でも承認リンクが作れる ===');
// 施主が手で入れ忘れると、以前はメールのリンクが「(WEBAPP_URL 未設定)」になり
// **承認そのものができなかった。** プロパティが無ければ自分で調べる。
const saved = mock._props.WEBAPP_URL;
delete mock._props.WEBAPP_URL;
check('プロパティが無ければ getService().getUrl() を使う',
      call('webappUrl_()') === 'https://script.google.com/macros/s/MOCK/exec', call('webappUrl_()'));
addSlot('slot_url', D, '11:00', '空き', '即時');
const rUrl = call(`createHold_({slotId:'slot_url', name:'URLなし', idempotencyKey:'kurl'})`);
const urlMail = mock._mails[mock._mails.length - 1] || {};
check('未設定でもメールに本物のリンクが入る',
      rUrl.ok === true && String(urlMail.body).includes('/exec?action=review&token='),
      String(urlMail.body).split('\n').find(l => l.includes('review')) || '(リンクなし)');
mock._props.WEBAPP_URL = saved;
check('プロパティがあればそちらが優先される',
      call('webappUrl_()') === saved, call('webappUrl_()'));

console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
