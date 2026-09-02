'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const mock = require('./gas_mock');

const DIR = path.join(__dirname, '..');
const ctx = vm.createContext(Object.assign(
  { console, Date, Math, JSON, String, Number, Object, Array, isNaN }, mock));

// Reminder.gs も読む。**adminTestMail は countBookableSlots_ に依存する**
for (const f of ['Code.gs', 'Booking.gs', 'Admin.gs', 'Reminder.gs']) {
  vm.runInContext(fs.readFileSync(path.join(DIR, f), 'utf8'), ctx, { filename: f });
}

let pass = 0, fail = 0;
function check(label, cond, extra) {
  if (cond) { pass++; console.log('  PASS  ' + label); }
  else { fail++; console.log('  FAIL  ' + label + (extra !== undefined ? '  -> ' + extra : '')); }
}
const call = expr => vm.runInContext(expr, ctx);
const post = (params) => JSON.parse(
  call(`handleAdminPost_({parameter:${JSON.stringify(params)}}).getContent()`));

mock._props.ADMIN_KEY = 'secret-key';
mock._props.PUBLISH_DAY = '28';
mock._props.PUBLISH_HOUR = '9';
mock._props.REMIND_EMAIL = 'owner@example.com';
call('bookingSheet_()');

// 来月を対象にする（過去にならないように）
const base = new Date(Date.now() + 40 * 24 * 3600 * 1000);
const MONTH = base.getFullYear() + '-' + String(base.getMonth() + 1).padStart(2, '0');
const D1 = MONTH + '-10', D2 = MONTH + '-11';

console.log('\n=== 認証 ===');
check('鍵なしは拒否', post({ action: 'adminList', month: MONTH }).error === 'unauthorized');
check('違う鍵は拒否', post({ action: 'adminList', key: 'wrong', month: MONTH }).error === 'unauthorized');
check('正しい鍵は通る', post({ action: 'adminList', key: 'secret-key', month: MONTH }).ok === true);
check('admin* 以外はここで扱わない',
      call(`handleAdminPost_({parameter:{action:'hold'}})`) === null);

const K = 'secret-key';
console.log('\n=== 枠の追加 ===');
let r = post({ action: 'adminAdd', key: K, publish: '自動',
               slots: JSON.stringify([{ date: D1, time: '10:00' }, { date: D1, time: '13:00' }]) });
check('2件追加できる', r.ok && r.added.length === 2, JSON.stringify(r));
r = post({ action: 'adminAdd', key: K, publish: '自動',
           slots: JSON.stringify([{ date: D1, time: '10:00' }, { date: D2, time: '10:00' }]) });
check('**同じ日時は飛ばす（何度押しても重複しない）**',
      r.ok && r.added.length === 1 && r.skipped.length === 1, JSON.stringify(r));
r = post({ action: 'adminAdd', key: K, slots: JSON.stringify([{ date: 'ダメ', time: '10:00' }]) });
check('書式が違うものは弾く', r.ok && r.added.length === 0 && r.skipped.length === 1, JSON.stringify(r));

let list = post({ action: 'adminList', key: K, month: MONTH });
check('一覧が3件', list.slots.length === 3, list.slots.length);
check('公開予定日時を返す', /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(list.publishAt), list.publishAt);
check('時刻が HH:mm で返る', list.slots.every(s => /^\d{2}:\d{2}$/.test(s.time)),
      JSON.stringify(list.slots.map(s => s.time)));

console.log('\n=== 状態と公開の変更 ===');
const a = list.slots[0];
r = post({ action: 'adminSet', key: K, slotId: a.slotId, version: a.version, state: '受付なし' });
check('受付を止められる', r.ok === true, JSON.stringify(r));
r = post({ action: 'adminSet', key: K, slotId: a.slotId, version: a.version, state: '空き' });
check('**古い version は弾く（stale）**', r.error === 'stale', JSON.stringify(r));
list = post({ action: 'adminList', key: K, month: MONTH });
const a2 = list.slots.find(s => s.slotId === a.slotId);
check('止めた枠はサイトに出ない', a2.state === '受付なし' && a2.shown === false, JSON.stringify(a2));
r = post({ action: 'adminSet', key: K, slotId: a2.slotId, version: a2.version, state: '空き' });
check('受付を再開できる', r.ok === true, JSON.stringify(r));
r = post({ action: 'adminSet', key: K, slotId: a2.slotId, version: a2.version + 1, publish: 'なし' });
check('公開を「なし」にできる', r.ok === true, JSON.stringify(r));
list = post({ action: 'adminList', key: K, month: MONTH });
check('「なし」の枠はサイトに出ない',
      list.slots.find(s => s.slotId === a.slotId).shown === false);
check('公開APIからも消える',
      !call('publicSlots_()').some(s => s.slotId === a.slotId));

console.log('\n=== 予約が入っている枠 ===');
const b = list.slots.find(s => s.slotId !== a.slotId);
post({ action: 'adminSet', key: K, slotId: b.slotId, version: b.version, publish: '即時' });
const hold = call(`createHold_({slotId:${JSON.stringify(b.slotId)}, name:'山田 花子', idempotencyKey:'ka'})`);
check('仮予約が作れる', hold.ok === true, JSON.stringify(hold));
list = post({ action: 'adminList', key: K, month: MONTH });
const b2 = list.slots.find(s => s.slotId === b.slotId);
check('**管理画面には予約者名と受付番号が出る**', b2.name === '山田 花子' && b2.code === hold.code,
      JSON.stringify(b2));
r = post({ action: 'adminSet', key: K, slotId: b2.slotId, version: b2.version, state: '受付なし' });
check('**予約が入っている枠は状態を変えさせない**', r.error === 'has_booking', JSON.stringify(r));
r = post({ action: 'adminDelete', key: K, slotId: b2.slotId, version: b2.version });
check('予約が入っている枠は消させない', r.error === 'has_booking', JSON.stringify(r));

r = post({ action: 'adminCancel', key: K, slotId: b2.slotId, version: b2.version });
check('予約を取り消せる', r.ok === true, JSON.stringify(r));
list = post({ action: 'adminList', key: K, month: MONTH });
const b3 = list.slots.find(s => s.slotId === b.slotId);
check('取り消すと空きに戻る', b3.state === '空き' && b3.name === '', JSON.stringify(b3));
check('取消が履歴に残る',
      (mock._book.sheets['予約履歴'] || { getLastRow: () => 0 }).getLastRow() > 1);
r = post({ action: 'adminCancel', key: K, slotId: b3.slotId, version: b3.version });
check('予約の無い枠は取り消せない', r.error === 'no_booking', JSON.stringify(r));

console.log('\n=== 枠を消す ===');
r = post({ action: 'adminDelete', key: K, slotId: b3.slotId, version: b3.version });
check('**予約履歴のある枠は消させない**', r.error === 'has_history', JSON.stringify(r));
const fresh = list.slots.find(s => s.slotId !== a.slotId && s.slotId !== b.slotId);
r = post({ action: 'adminDelete', key: K, slotId: fresh.slotId, version: fresh.version });
check('履歴の無い枠は消せる', r.ok === true, JSON.stringify(r));
list = post({ action: 'adminList', key: K, month: MONTH });
check('一覧から消える', !list.slots.some(s => s.slotId === fresh.slotId), list.slots.length);

console.log('\n=== リマインドのテスト送信 ===');
// **本番のリマインドは「翌月が空のときだけ」25日と28日にしか動かない。**
// 正しく設定できていても何も起きないのが正常なので、手で1通出せることを確かめる
mock._mails.length = 0;
r = post({ action: 'adminTestMail', key: K });
check('テストメールを送れる', r.ok === true && mock._mails.length === 1, JSON.stringify(r));
check('**宛先をそのまま返さない**', r.ok && /^o\*\*\*@/.test(String(r.to)), r.to);
check('翌月の件数と判定を返す',
      r.ok && typeof r.bookable === 'number' && typeof r.wouldSend === 'boolean', JSON.stringify(r));
check('テストだと本文に書く',
      String(mock._mails[0].body).indexOf('本番のお知らせではありません') !== -1,
      String(mock._mails[0].body).slice(0, 60));
check('鍵なしでは送れない', post({ action: 'adminTestMail' }).error === 'unauthorized');

console.log('\n=== シートへの往復（管理画面の重さそのもの） ===');
// 1操作あたり何回スプレッドシートを読むか。**回数がそのまま待ち時間になる。**
// 以前は 探す → 書く → 一覧を作る で3〜4回読んでいた。
// 上限を決めて縛らないと、あとから足した処理で静かに戻る
function reads(label, params, limit) {
  mock._resetStats();
  const out = post(params);
  check(label + '（' + mock._stats.reads + '回 ≦ ' + limit + '）',
        out.ok !== false && mock._stats.reads <= limit, JSON.stringify(out).slice(0, 90));
}
const live = post({ action: 'adminList', key: K, month: MONTH }).slots;
const target = live.find(s => s.state === '空き');
reads('一覧はシートを2回まで', { action: 'adminList', key: K, month: MONTH }, 2);
reads('変更はシートを2回まで',
      { action: 'adminSet', key: K, slotId: target.slotId, version: target.version, publish: '即時' }, 2);
reads('追加はシートを2回まで',
      { action: 'adminAdd', key: K, publish: '自動',
        slots: JSON.stringify([{ date: MONTH + '-27', time: '09:00' }]) }, 2);
const stamped = post({ action: 'adminList', key: K, month: MONTH });
check('**一覧はいつ時点かを名乗る**（開きっぱなしの画面が古い空きを最新の顔で見せないため）',
      /^\d{2}:\d{2}:\d{2}$/.test(stamped.readAt || ''), stamped.readAt);

console.log('\n=== 画面 ===');
const page = call('adminPage_().getContent()');
check('テスト送信のボタンがある', page.includes('id="testMail"'));
check('管理キーの入力欄がある', page.includes('id="key"'));
check('**鍵を入れる前は枠を1件も出さない**', !page.includes(a.slotId), 'slotId が漏れている');
check('noindex が付く', page.includes('noindex'));
check('外部リソースを読まない', !/<(script|link|img)[^>]+src=["']http|<link[^>]+href=["']http/.test(page));

// **JS が触る id は、必ず HTML 側にある。**
// 画面は Apps Script が文字列で組み立てるので、id を1つ書き忘れても
// ブラウザで開くまで誰も気づかない（$('fresh') が null で、その先が全部止まる）。
const ids = new Set();
let mm; const re = /\$\('([a-zA-Z0-9_-]+)'\)/g;
const js = call('adminJs_("https://example.test/exec")');
while ((mm = re.exec(js)) !== null) ids.add(mm[1]);
const missing = [...ids].filter(id => page.indexOf('id="' + id + '"') === -1);
check('**JS が触る id が HTML に全部ある**', missing.length === 0, missing.join(', '));
// 画面の JS は文字列を継ぎ足して作る。**構文が壊れても Apps Script は何も言わない**
let parsed = true;
try { new Function(js); } catch (e) { parsed = e.message; }
check('**組み立てた JS が構文として通る**', parsed === true, parsed);
check('いつ時点かを出す場所がある', page.includes('id="fresh"'));
check('手で最新にできる', page.includes('id="reload"'));


console.log(`\n${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
