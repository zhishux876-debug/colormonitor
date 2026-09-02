/**
 * 管理画面。**Apps Script 自身が返す。**
 *
 *   <WEBAPP_URL>?action=admin
 *
 * 静的HTMLで別に置かない理由:
 *  - 置き場所（GitHub Pages）に管理画面を公開したくない
 *  - URL と管理キーを毎回入力させたくない（URL はこの画面自身が知っている）
 *  - スマホから開けること。施主は PC を開かない日がある
 *
 * 守り:
 *  - 画面を出すだけなら誰でも開けるが、**中身は管理キーを入れるまで何も返さない。**
 *  - 状態を変える操作はすべて POST。GET では何も変わらない
 *  - すべての更新は ScriptLock の中で、version を照合してから行う
 *    （画面を開いたまま放置して、その間に予約が入った場合に上書きしないため）
 */

/* ------------------------------------------------------------------ *
 * ルーティング（Code.gs から呼ばれる）
 * ------------------------------------------------------------------ */

function handleAdminGet_(e) {
  const action = String((e && e.parameter && e.parameter.action) || '');
  if (action === 'admin') return adminPage_();
  return null;
}

function handleAdminPost_(e) {
  const p = (e && e.parameter) || {};
  const action = String(p.action || '');
  if (action.indexOf('admin') !== 0 || action === 'admin') return null;
  if (!verifyKey_(p.key)) return jsonOut_({ ok: false, error: 'unauthorized' });

  // メールを送るだけ。シートを変えないのでロックは要らない
  if (action === 'adminTestMail') {
    try { return jsonOut_(adminTestMail_()); }
    catch (err) { return jsonOut_({ ok: false, error: String(err.message || err) }); }
  }

  // **読むだけの adminList はロックを取らない。**
  // ロックの取得はそれ自体が待ちを生む。画面を開くたびに待たされていた
  if (action === 'adminList') {
    try { return jsonOut_(adminList_(String(p.month || ''))); }
    catch (err) { return jsonOut_({ ok: false, error: String(err.message || err) }); }
  }

  const lock = LockService.getScriptLock();
  try { lock.waitLock(15000); } catch (err) { return jsonOut_({ ok: false, error: 'busy' }); }
  try {
    // **シートを読むのはここ1回だけ。** 以前は 探す → 書く → 一覧を作る で
    // 操作ごとに3〜4回読んでおり、それが管理画面の待ち時間の主因だった
    const t = slotTable_();
    let out;
    if (action === 'adminAdd') out = adminAdd_(p, t);
    else if (action === 'adminSet') out = adminSet_(p, t);
    else if (action === 'adminCancel') out = adminCancel_(p, t);
    else if (action === 'adminDelete') out = adminDelete_(p, t);
    else return jsonOut_({ ok: false, error: 'unsupported_action' });

    // **変更したら、その場で最新の一覧も返す。**
    // 画面が「変更 → 読み直し」で2往復していたのを1往復にする。
    // 表は書き込みで最新になっているので、ここで読み直さない
    if (out.ok) out.list = adminList_(String(p.month || ''), t);
    return jsonOut_(out);
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ *
 * 操作
 * ------------------------------------------------------------------ */

/**
 * その月の枠を全部返す。**管理画面なので予約者名も返す。**
 *
 * `t` を渡せばシートを読まない（変更操作のあと、同じ読み取りを使い回すため）。
 */
function adminList_(month, t) {
  const table = t || slotTable_();
  const rows = tableSlots_(table).filter(s => !month || fmtDate_(s['日付']).slice(0, 7) === month);
  const now = new Date();
  return {
    ok: true,
    month: month,
    // **画面が「いつ時点の一覧か」を出せるようにする。**
    // 開いたまま放置された画面が、古い空き状況を最新の顔で見せないため
    readAt: Utilities.formatDate(now, B_TZ, 'HH:mm:ss'),
    publishAt: month ? Utilities.formatDate(publishAtFor_(month + '-01'), B_TZ, 'yyyy-MM-dd HH:mm') : '',
    slots: rows.map(s => ({
      slotId: s['枠ID'],
      date: fmtDate_(s['日付']),
      time: timeOf_(s),
      state: String(s['状態'] || ST.open),
      publish: String(s['公開'] || PUB.auto),
      code: String(s['表示番号'] || ''),
      name: String(s['予約者名'] || ''),
      holdUntil: s['保持期限'] ? Utilities.formatDate(new Date(s['保持期限']), B_TZ, 'M/d HH:mm') : '',
      expired: String(s['状態']) === ST.hold && expired_(s),
      shown: isPublished_(s) && String(s['状態'] || ST.open) === ST.open && startOf_(s) > now,
      version: Number(s['version'] || 0)
    })).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))
  };
}

/**
 * 枠を足す。**同じ日時が既にあれば飛ばす（冪等）。**
 * 同じ月を2回作っても重複しないし、既にある予約を壊さない。
 */
function adminAdd_(p, t) {
  let want;
  try { want = JSON.parse(p.slots || '[]'); } catch (e) { return { ok: false, error: 'invalid_json' }; }
  if (!Array.isArray(want) || !want.length) return { ok: false, error: 'no_slots' };
  if (want.length > 200) return { ok: false, error: 'too_many' };

  const table = t || slotTable_();
  const sheet = table.sheet;
  const existing = {};
  tableSlots_(table).forEach(s => { existing[fmtDate_(s['日付']) + ' ' + timeOf_(s)] = true; });

  const publish = [PUB.auto, PUB.now, PUB.never].indexOf(String(p.publish)) === -1
    ? PUB.auto : String(p.publish);
  const idx = table.idx;
  const added = [];
  const skipped = [];
  const fresh = [];

  want.forEach(w => {
    const date = String(w.date || '').trim();
    const time = String(w.time || '').trim();
    if (!isDate_(date) || !isTime_(time)) { skipped.push(date + ' ' + time + '（書式）'); return; }
    if (existing[date + ' ' + time]) { skipped.push(date + ' ' + time + '（既にある）'); return; }
    existing[date + ' ' + time] = true;

    const row = new Array(Object.keys(idx).length).fill('');
    row[idx['枠ID']] = 's' + date.replace(/-/g, '').slice(2) + '-' + time.replace(':', '') + '-' + randomHex_(2);
    row[idx['日付']] = new Date(date + 'T00:00:00+09:00');
    row[idx['時刻']] = time;               // 文字列のまま入れる（時刻値へ変換させない）
    row[idx['状態']] = ST.open;
    row[idx['公開']] = publish;
    row[idx['version']] = 0;
    row[idx['更新日時']] = new Date();
    fresh.push(row);
    added.push(date + ' ' + time);
  });

  // **1件ずつ appendRow しない。** 12件足すと12回往復していた。まとめて1回で書く
  if (fresh.length) {
    // 行数は持ち帰った表から数える（`getLastRow()` をもう一度呼ばない）。
    // 表の1行目はヘッダーなので、次に書く行は rows.length + 2
    const start = table.rows.length + 2;
    sheet.getRange(start, 1, fresh.length, Object.keys(idx).length).setValues(fresh);
    // 「時刻」列を文字列書式にしておく（あとから手で打っても時刻値に化けないように）
    try { sheet.getRange(start, idx['時刻'] + 1, fresh.length, 1).setNumberFormat('@'); } catch (e) {}
    // **表にも足す。** このあと同じ読み取りで一覧を返すので、足した枠がすぐ映る
    fresh.forEach(r => table.rows.push(r));
  }
  return { ok: true, added: added, skipped: skipped };
}

/** 状態か公開を変える。**予約の入っている枠は状態を触らせない。** */
function adminSet_(p, t) {
  const table = t || slotTable_();
  const found = findInTable_(table, String(p.slotId || ''));
  if (!found) return { ok: false, error: 'slot_not_found' };
  const slot = found.slot;
  if (Number(p.version) !== Number(slot['version'] || 0)) {
    return { ok: false, error: 'stale', current: Number(slot['version'] || 0) };
  }

  const patch = {};
  if (p.state) {
    const state = String(p.state);
    if ([ST.open, ST.closed].indexOf(state) === -1) return { ok: false, error: 'bad_state' };
    // 仮予約・確定は「取消」を通す。ここでは変えさせない
    if ([ST.hold, ST.booked].indexOf(String(slot['状態'])) !== -1) {
      return { ok: false, error: 'has_booking' };
    }
    patch['状態'] = state;
  }
  if (p.publish) {
    const publish = String(p.publish);
    if ([PUB.auto, PUB.now, PUB.never].indexOf(publish) === -1) return { ok: false, error: 'bad_publish' };
    patch['公開'] = publish;
  }
  if (!Object.keys(patch).length) return { ok: false, error: 'nothing_to_do' };

  writeRow_(found, patch, '');
  return { ok: true };
}

/** 予約を取り消して枠を空きへ戻す。**履歴には残す。** */
function adminCancel_(p, t) {
  const table = t || slotTable_();
  const found = findInTable_(table, String(p.slotId || ''));
  if (!found) return { ok: false, error: 'slot_not_found' };
  const slot = found.slot;
  if (Number(p.version) !== Number(slot['version'] || 0)) {
    return { ok: false, error: 'stale', current: Number(slot['version'] || 0) };
  }
  if ([ST.hold, ST.booked].indexOf(String(slot['状態'])) === -1) {
    return { ok: false, error: 'no_booking' };
  }
  // **過ぎた枠は空きに戻さない。** 戻すと過去の日付が受付可能に見える
  const reason = '管理画面から取消' + (p.reason ? '：' + String(p.reason).slice(0, 100) : '');
  releaseRow_(found, reason);
  if (startOf_(slot) <= new Date()) {
    // 表は書き戻し済みなので、ここで探し直してもシートは読まない
    writeRow_(findInTable_(table, String(p.slotId)), { '状態': ST.closed }, '');
  }
  return { ok: true };
}

/** 枠そのものを消す。**予約が付いていたものは消さない**（履歴との対応が切れる）。 */
function adminDelete_(p, t) {
  const table = t || slotTable_();
  const found = findInTable_(table, String(p.slotId || ''));
  if (!found) return { ok: false, error: 'slot_not_found' };
  const slot = found.slot;
  if (Number(p.version) !== Number(slot['version'] || 0)) {
    return { ok: false, error: 'stale', current: Number(slot['version'] || 0) };
  }
  if ([ST.hold, ST.booked].indexOf(String(slot['状態'])) !== -1) return { ok: false, error: 'has_booking' };
  // **枠行の「予約ID」を見るだけでは足りない。** 取消のときに消しているので、
  // 一度予約が入って取り消された枠が、そのまま消せてしまう（テストで検出）。
  // 履歴に残っている枠を消すと、予約履歴からの参照が切れる
  if (slot['予約ID'] || hasHistory_(String(slot['枠ID']))) return { ok: false, error: 'has_history' };
  found.sheet.deleteRow(found.row);
  // **表からも抜く。** 抜かないと、このあと返す一覧に消したはずの枠が残り、
  // それより下の行の行番号もずれる
  table.rows.splice(found.row - 2, 1);
  return { ok: true };
}

/** その枠IDが予約履歴に出てくるか。 */
function hasHistory_(slotId) {
  if (!slotId) return false;
  const sheet = book_().getSheetByName(BOOKING_LOG);
  if (!sheet || sheet.getLastRow() < 2) return false;
  const head = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(v => String(v).trim());
  const col = head.indexOf('枠ID');
  if (col === -1) return false;
  return sheet.getRange(2, col + 1, sheet.getLastRow() - 1, 1).getValues()
    .some(r => String(r[0]) === slotId);
}

/**
 * 月末リマインドを、いますぐ1通送って確かめる。
 *
 * **本番の `remindMonthlySlots` は25日と28日にしか動かない。**
 * しかも「翌月の枠が空のときだけ」送るので、正しく設定できていても
 * 何も起きないのが正常。それだと届くかどうか永久に分からないので、
 * ここから手で1通出せるようにする。
 *
 * 判定結果（翌月に何件あるか／本番なら送るか）も一緒に返す。
 */
function adminTestMail_() {
  if (typeof countBookableSlots_ !== 'function') {
    return { ok: false, error: 'reminder_not_installed' };
  }
  const to = [prop_('REMIND_EMAIL', ''), prop_('REMIND_EMAIL_2', '')].filter(Boolean).join(',');
  if (!to) return { ok: false, error: 'no_email' };
  if (MailApp.getRemainingDailyQuota() < 1) return { ok: false, error: 'mail_quota_exhausted' };

  const monthKey = nextMonthKey_(new Date());
  const n = countBookableSlots_(monthKey);
  const label = monthKey.replace('-', '年') + '月';

  MailApp.sendEmail({
    to: to,
    subject: '【テスト】hikari hitoiro 月末リマインド',
    body: [
      'これは管理画面から送ったテストです。**本番のお知らせではありません。**',
      '',
      `${label}に、予約できる枠は現在 ${n} 件あります。`,
      n > 0
        ? '→ 枠が入っているので、本番のリマインドは送られません（これが正常です）。'
        : '→ 枠が0件なので、25日と28日に本番のリマインドが届きます。',
      '',
      'このメールが届いたということは、宛先の設定は正しくできています。',
      '',
      '---',
      '本番のお知らせは、翌月の枠が1件も無いときだけ、25日と28日の朝に届きます。',
      'トリガーが止まると何も届かなくなるので、月末には管理画面を一度開いて確かめてください。'
    ].join(String.fromCharCode(10))
  });

  // **宛先をそのまま返さない。** 管理キーで守られてはいるが、必要のない情報は出さない
  return { ok: true, to: to.replace(/^(.)[^@]*(@.*)$/, '$1***$2'),
           month: monthKey, bookable: n, wouldSend: n === 0 };
}

function isDate_(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s); }
function isTime_(s) { return /^\d{2}:\d{2}$/.test(s); }

/* ------------------------------------------------------------------ *
 * 画面
 * ------------------------------------------------------------------ */

function adminPage_() {
  const url = webappUrl_();
  const html =
'<!doctype html><meta charset="utf-8">' +
'<meta name="viewport" content="width=device-width,initial-scale=1">' +
'<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">' +
'<title>予約枠の管理｜hikari hitoiro</title>' +
'<style>' + adminCss_() + '</style>' +
'<main>' +
'<h1>予約枠の管理</h1>' +

'<section id="gate"><p>管理キーを入れてください。</p>' +
'<input id="key" type="password" autocomplete="current-password" placeholder="管理キー">' +
'<button id="enter" class="primary">開く</button>' +
'<p class="msg" id="gateMsg"></p></section>' +

'<section id="app" hidden>' +
'<div class="bar"><button id="prevM" class="ghost" aria-label="前の月">←</button>' +
'<strong id="label"></strong>' +
'<button id="nextM" class="ghost" aria-label="次の月">→</button></div>' +
'<p class="note" id="publishNote"></p>' +

// **いつ時点の表示かを必ず出す。** 覚えた月をすぐ出す代わりに、
// それが「いま」なのか「さっき」なのかを黙らない
'<div class="freshbar"><p class="fresh" id="fresh" aria-live="polite"></p>' +
'<button id="reload" class="ghost" type="button">最新にする</button></div>' +

'<div class="cal">' +
'<div class="week"><span>日</span><span>月</span><span>火</span><span>水</span>' +
'<span>木</span><span>金</span><span>土</span></div>' +
'<div class="days" id="days" role="grid" aria-label="日付を選ぶ"></div>' +
'<p class="legend"><span class="sw sw-has"></span>枠あり　' +
'<span class="sw sw-bk"></span>予約あり　<span class="sw sw-sel"></span>選択中</p>' +
'</div>' +

'<div class="picked" id="picked"></div>' +

'<div class="adder">' +
'<p class="lbl">時間帯（複数えらべます）</p>' +
'<div class="chips" id="chips"></div>' +
'<div class="row2"><input id="customTime" type="time" step="900" aria-label="その他の時間">' +
'<button id="addChip" class="ghost">この時間を足す</button></div>' +
'<p class="lbl">公開</p>' +
'<select id="pub">' +
'<option value="自動">自動（公開日が来たら出す）</option>' +
'<option value="即時">即時（すぐ出す）</option>' +
'<option value="なし">なし（サイトに出さない）</option>' +
'</select>' +
'<button id="add" class="primary" disabled>日付と時間を選んでください</button>' +
'<p class="note">同じ日時が既にあれば飛ばします。<strong>何度押しても重複しません。</strong></p>' +
'</div>' +

'<p class="msg" id="msg"></p>' +
'<p class="note"><button id="testMail" class="ghost">リマインドのテストメールを送る</button></p>' +
'<h2 class="sub">この月の枠</h2>' +
'<div id="list"></div>' +
'</section></main>' +
'<script>' + adminJs_(url) + '</script>';

  return HtmlService.createHtmlOutput(html)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setTitle('予約枠の管理')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);   // DENY は存在しない値
}

function adminCss_() {
  return 'body{margin:0;padding:20px 16px 60px;background:#fbf8f4;color:#34302e;line-height:1.7;' +
    'font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Yu Gothic",sans-serif}' +
    'main{max-width:680px;margin:auto}h1{font-size:1.35rem;margin:0 0 18px}' +
    'h2.sub{font-size:1rem;margin:26px 0 10px;padding-top:18px;border-top:1px solid #e6ded7}' +
    'input,select,button{font:inherit}' +
    'input,select{width:100%;min-height:48px;padding:10px 12px;border:1px solid #ded5ce;' +
    'border-radius:10px;background:#fff;color:#34302e;box-sizing:border-box}' +
    'button{min-height:48px;padding:10px 18px;border:0;border-radius:999px;cursor:pointer}' +
    'button.primary{background:#34302e;color:#fff;width:100%;margin-top:18px}' +
    'button.ghost{background:#fff;border:1px solid #ded5ce;color:#34302e}' +
    'button:disabled{opacity:.4;cursor:not-allowed}' +
    '.bar{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:18px 0 6px}' +
    '.bar button{min-width:56px}.bar strong{font-size:1.15rem}' +
    '.note{font-size:.82rem;color:#706965;margin:6px 0 0}' +
    '.freshbar{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:8px 0 0}' +
    '.fresh{font-size:.78rem;color:#706965;margin:0;min-height:1.4em}' +
    '.fresh.chk{color:#8a7f78}.fresh.err{color:#a8323f;font-weight:700}' +
    '.freshbar button{flex:0 0 auto;min-height:40px;padding:6px 14px;font-size:.8rem}' +
    '.lbl{font-size:.85rem;color:#706965;margin:18px 0 6px;font-weight:700}' +
    '.msg{min-height:1.6em;font-size:.9rem;margin:14px 0 0}' +
    '.msg.err{color:#a8323f}.msg.ok{color:#2f6b46}' +
    /* カレンダー */
    '.cal{background:#fff;border:1px solid #ded5ce;border-radius:16px;padding:14px 12px;margin:12px 0}' +
    '.week,.days{display:grid;grid-template-columns:repeat(7,1fr);gap:4px}' +
    '.week span{text-align:center;font-size:.72rem;color:#706965;padding-bottom:4px}' +
    '.days button{min-height:52px;padding:2px;border:1px solid transparent;border-radius:10px;' +
    'background:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px}' +
    '.days button:disabled{cursor:not-allowed}' +
    '.days .past .n{opacity:.28}' +
    '.days .past .dot{opacity:.5}' +
    '.days button .n{font-size:.95rem;line-height:1}' +
    '.days button .dot{width:6px;height:6px;border-radius:50%;background:transparent}' +
    '.days .has .dot{background:#a9b6a0}.days .bk .dot{background:#c67b83}' +
    '.days button[aria-pressed="true"]{background:#34302e;color:#fff;border-color:#34302e}' +
    '.days button[aria-pressed="true"] .dot{background:#fff}' +
    '.legend{font-size:.74rem;color:#706965;margin:10px 0 0;text-align:center}' +
    '.sw{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:4px;vertical-align:middle}' +
    '.sw-has{background:#a9b6a0}.sw-bk{background:#c67b83}.sw-sel{background:#34302e}' +
    /* 選択中 */
    '.picked{min-height:1.6em;font-size:.88rem;display:flex;flex-wrap:wrap;gap:6px;align-items:center}' +
    '.picked .tagd{background:#efe8e1;border-radius:999px;padding:3px 12px;font-size:.82rem}' +
    '.picked button{min-height:36px;padding:4px 14px;font-size:.8rem;background:#fff;' +
    'border:1px solid #ded5ce}' +
    /* 追加フォーム */
    '.adder{background:#fff;border:1px solid #ded5ce;border-radius:16px;padding:14px 16px;margin:14px 0 0}' +
    '.chips{display:flex;flex-wrap:wrap;gap:6px}' +
    '.chips button{min-height:44px;padding:8px 16px;border:1px solid #ded5ce;background:#fff}' +
    '.chips button[aria-pressed="true"]{background:#34302e;color:#fff;border-color:#34302e}' +
    '.row2{display:flex;gap:8px;margin-top:10px;align-items:center}' +
    '.row2 input{flex:1 1 auto}.row2 button{flex:0 0 auto}' +
    /* 一覧 */
    '.daygroup{margin-bottom:14px}' +
    '.daygroup .dh{font-weight:700;font-size:.92rem;margin-bottom:6px}' +
    '.slot{background:#fff;border:1px solid #ded5ce;border-radius:14px;padding:10px 14px;margin-bottom:8px}' +
    '.slot .head{display:flex;justify-content:space-between;gap:10px;align-items:baseline}' +
    '.slot .when{font-size:1.02rem;font-weight:700}' +
    '.tag{font-size:.75rem;padding:2px 10px;border-radius:999px;border:1px solid #ded5ce}' +
    '.t-open{background:#eef5ef;border-color:#bcd8c4}.t-hold{background:#fdf3e3;border-color:#e6cf9e}' +
    '.t-booked{background:#34302e;color:#fff;border-color:#34302e}.t-closed{background:#f1ecea;color:#706965}' +
    '.who{font-size:.85rem;color:#706965;margin-top:4px}' +
    '.acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}' +
    '.acts button{min-height:44px;font-size:.82rem;padding:6px 14px}' +
    '.hidden-note{font-size:.78rem;color:#a08c7d;margin-top:4px}';
}

/**
 * 画面のふるまい。**待たせないことと、古いものを最新の顔で見せないことの両立。**
 *
 * 1. 月を覚える（`cache`）。←→ を押した瞬間は覚えた分を出し、**必ず裏で取り直す。**
 *    以前は押すたびに往復が終わるまで真っ白で待たされていた。
 * 2. 覚えた分を出しているあいだも、**いつ時点の表示かを画面に出す**（`#fresh`）。
 *    黙って古い空き状況を見せると、埋まった枠を空きだと思って操作する。
 * 3. **戻ってきたら必ず取り直す**（タブ復帰・フォーカス・60秒ごと）。
 *    予約は施主が見ていないあいだに入る。開きっぱなしの画面が一番危ない。
 * 4. 変更したら、返ってきた一覧で覚え直し、**それ以外の月は捨てる。**
 *    月をまたいで枠を足したとき、返ってこなかった月が古いまま残る。
 *
 * 覚えた分に対して操作しても壊れない。更新は version を照合するので、
 * ずれていればサーバが `stale` を返す（そこで読み直す）。
 */
function adminJs_(url) {
  return "(()=>{const API=" + JSON.stringify(url) + ";" + [
    "const $=i=>document.getElementById(i);let KEY='',view=new Date(),slots=[],busy=false;",
    "const wd=['日','月','火','水','木','金','土'];",
    "const days=new Set();const times=new Set(['10:00','13:00']);",
    "const PRESET=['09:00','10:00','11:00','13:00','14:00','15:00','16:00'];",
    "const cache={},inflight={};let checking=0,lastCheck=0,drawn='',mutating=0;",
    "function ym(d){return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')}",
    "function iso(d){return ym(d)+'-'+String(d.getDate()).padStart(2,'0')}",
    "function say(el,t,cls){el.textContent=t;el.className=(el.id==='fresh'?'fresh':'msg')+(cls?' '+cls:'')}",
    "async function call(action,extra){",
    "  const body=new URLSearchParams(Object.assign({action:action,key:KEY},extra||{}));",
    "  const r=await fetch(API,{method:'POST',body:body});const d=await r.json();",
    "  if(!d.ok)throw new Error(d.error||'unknown');return d}",
    /* --- いつ時点の表示か --- */
    "function stamp(){const el=$('fresh'),c=cache[ym(view)];",
    "  if(checking>0){say(el,'空き状況を確認しています…','chk');return}",
    "  if(!c){say(el,'');return}",
    "  if(c.error){say(el,c.readAt+' 時点の表示です。最新か確認できていません','err');return}",
    "  say(el,c.readAt+' 時点')}",
    /* --- 取得。同じ月への往復は1本にまとめる --- */
    "function fetchMonth(m){",
    "  if(inflight[m])return inflight[m];",
    "  checking++;stamp();",
    "  const done=()=>{delete inflight[m];checking--;stamp()};",
    "  inflight[m]=call('adminList',{month:m}).then(d=>{",
    "      cache[m]={month:m,slots:d.slots,publishAt:d.publishAt,readAt:d.readAt,error:false};",
    "      done();return cache[m]},",
    "    e=>{if(cache[m])cache[m].error=true;done();throw e});",
    "  return inflight[m]}",
    /* --- 描き替え。中身が同じなら触らない（押そうとしたボタンが動かないように） --- */
    "function apply(c){slots=c.slots||[];",
    "  const sig=c.month+'|'+c.publishAt+'|'+JSON.stringify(slots);",
    "  if(sig===drawn){stamp();return}",
    "  drawn=sig;",
    "  $('publishNote').textContent=c.publishAt?('「自動」の枠は '+c.publishAt+' にサイトへ出ます。'):'';",
    "  drawCal();drawPicked();render();refreshAdd();stamp()}",
    /* --- 月を出す。覚えていれば即座に出し、裏で必ず取り直す --- */
    "async function show(quiet){",
    "  const m=ym(view);",
    "  if(cache[m])apply(cache[m]);",
    "  else{slots=[];drawn='';$('label').textContent=view.getFullYear()+'年 '+(view.getMonth()+1)+'月';",
    "       $('days').replaceChildren();$('list').replaceChildren();drawPicked();refreshAdd()}",
    "  stamp();",
    "  try{const c=await fetchMonth(m);if(ym(view)===m)apply(c)}",
    "  catch(e){if(!quiet)say($('msg'),'読み込めません：'+e.message,'err');stamp()}",
    "  finally{lastCheck=Date.now();prefetch()}}",
    // **先読みは「次の月」だけ。** この画面の仕事はほとんど翌月分の入力で、
    // 前の月へ戻るのは稀。両隣を取ると、開くだけで往復が3回になる
    "function prefetch(){const d=new Date(view.getFullYear(),view.getMonth()+1,1),m=ym(d);",
    "  if(!cache[m]&&!inflight[m])fetchMonth(m).catch(()=>{})}",
    /* --- 変更のあとの覚え直し --- */
    "function absorb(list){const m=list.month||ym(view);",
    "  cache[m]={month:m,slots:list.slots,publishAt:list.publishAt,readAt:list.readAt,error:false};",
    "  Object.keys(cache).forEach(k=>{if(k!==m)delete cache[k]});lastCheck=Date.now();",
    "  if(ym(view)===m)apply(cache[m]);else show(true)}",
    /* --- 目を離した隙に入った予約を必ず拾う --- */
    "function revalidate(force){",
    "  if(!KEY||document.hidden||mutating)return;",
    "  if(!force&&Date.now()-lastCheck<20000)return;",
    "  lastCheck=Date.now();const m=ym(view);",
    "  fetchMonth(m).then(c=>{if(ym(view)===m)apply(c)}).catch(()=>{})}",
    "document.addEventListener('visibilitychange',()=>{if(!document.hidden)revalidate(true)});",
    "window.addEventListener('focus',()=>revalidate(false));",
    "setInterval(()=>revalidate(false),60000);",
    "$('reload').addEventListener('click',()=>revalidate(true));",
    /* --- 入口 --- */
    "$('enter').addEventListener('click',async()=>{",
    "  KEY=$('key').value.trim();if(!KEY)return;say($('gateMsg'),'確認中…');",
    "  try{const c=await fetchMonth(ym(view));",
    "    $('gate').hidden=true;$('app').hidden=false;drawChips();",
    "    apply(c);refreshAdd();lastCheck=Date.now();prefetch()}",
    "  catch(e){KEY='';say($('gateMsg'),e.message==='unauthorized'?'管理キーが違います':('つながりません：'+e.message),'err')}});",
    "$('key').addEventListener('keydown',e=>{if(e.key==='Enter')$('enter').click()});",
    /* --- 時間帯のチップ --- */
    "function drawChips(){",
    "  const box=$('chips');box.replaceChildren();",
    "  const all=PRESET.slice();times.forEach(t=>{if(all.indexOf(t)===-1)all.push(t)});",
    "  all.sort().forEach(t=>{const b=document.createElement('button');b.type='button';b.textContent=t;",
    "    b.setAttribute('aria-pressed',times.has(t)?'true':'false');",
    "    b.addEventListener('click',()=>{times.has(t)?times.delete(t):times.add(t);drawChips();refreshAdd()});",
    "    box.append(b)})}",
    "$('addChip').addEventListener('click',()=>{",
    "  const v=$('customTime').value;if(!v)return;times.add(v.slice(0,5));drawChips();refreshAdd()});",
    /* --- カレンダー --- */
    "function byDate(){const m={};slots.forEach(s=>{(m[s.date]=m[s.date]||[]).push(s)});return m}",
    "function drawCal(){",
    "  $('label').textContent=view.getFullYear()+'年 '+(view.getMonth()+1)+'月';",
    "  const map=byDate(),box=$('days');box.replaceChildren();",
    "  const y=view.getFullYear(),m=view.getMonth();",
    "  const n0=new Date(),today=new Date(n0.getFullYear(),n0.getMonth(),n0.getDate());",
    "  for(let i=0;i<new Date(y,m,1).getDay();i++)box.append(document.createElement('span'));",
    "  const last=new Date(y,m+1,0).getDate();",
    "  for(let n=1;n<=last;n++){",
    "    const d=new Date(y,m,n),key=iso(d),here=map[key]||[];",
    "    const b=document.createElement('button');b.type='button';",
    "    const booked=here.some(s=>s.state==='仮予約'||s.state==='確定');",
    "    const past=d<today;",
    "    b.className=(here.length?'has ':'')+(booked?'bk ':'')+(past?'past':'');",
    "    b.disabled=past;",
    "    b.setAttribute('aria-pressed',days.has(key)?'true':'false');",
    "    b.setAttribute('aria-label',(m+1)+'月'+n+'日('+wd[d.getDay()]+')'+",
    "      (here.length?'　枠'+here.length+'件':'　枠なし')+(booked?'　予約あり':''));",
    "    const num=document.createElement('span');num.className='n';num.textContent=n;",
    "    const dot=document.createElement('span');dot.className='dot';",
    "    b.append(num,dot);",
    "    b.addEventListener('click',()=>{days.has(key)?days.delete(key):days.add(key);",
    "      drawCal();drawPicked();refreshAdd()});",
    "    box.append(b)}}",
    "function drawPicked(){",
    "  const box=$('picked');box.replaceChildren();",
    "  if(!days.size){const s=document.createElement('span');s.className='note';",
    "    s.textContent='カレンダーで日付を選んでください（複数えらべます）。';box.append(s);return}",
    "  const sorted=[...days].sort();",
    "  sorted.forEach(k=>{const t=document.createElement('span');t.className='tagd';",
    "    const d=new Date(k+'T00:00:00');t.textContent=(d.getMonth()+1)+'/'+d.getDate()+'('+wd[d.getDay()]+')';",
    "    box.append(t)});",
    "  const c=document.createElement('button');c.type='button';c.textContent='選択をやめる';",
    "  c.addEventListener('click',()=>{days.clear();drawCal();drawPicked();refreshAdd()});box.append(c)}",
    "function refreshAdd(){",
    "  const n=days.size*times.size,b=$('add');b.disabled=!n||busy;",
    "  b.textContent=n?('選んだ'+days.size+'日に'+times.size+'つの時間帯を追加（計'+n+'件）')",
    "                 :'日付と時間を選んでください'}",
    /* **月移動は待たせない。** 覚えた分をすぐ出して、裏で取り直す */
    "$('prevM').addEventListener('click',()=>{view=new Date(view.getFullYear(),view.getMonth()-1,1);show()});",
    "$('nextM').addEventListener('click',()=>{view=new Date(view.getFullYear(),view.getMonth()+1,1);show()});",
    /* --- まとめて追加 --- */
    "$('add').addEventListener('click',async()=>{",
    "  if(!days.size||!times.size||busy)return;",
    "  const want=[];[...days].sort().forEach(d=>[...times].sort().forEach(t=>want.push({date:d,time:t})));",
    "  busy=true;mutating++;refreshAdd();say($('msg'),'追加しています…');",
    "  try{const d=await call('adminAdd',{slots:JSON.stringify(want),publish:$('pub').value,month:ym(view)});",
    "    say($('msg'),d.added.length+'件を追加しました'+",
    "      (d.skipped.length?'（'+d.skipped.length+'件は既にあるので飛ばしました）':''),'ok');",
    "    days.clear();busy=false;mutating--;drawn='';",
    "    if(d.list)absorb(d.list);else{Object.keys(cache).forEach(k=>delete cache[k]);await show()}",
    "    refreshAdd()}",
    "  catch(e){busy=false;mutating--;refreshAdd();say($('msg'),'追加できませんでした：'+e.message,'err')}});",
    /* --- 一覧 --- */
    "function render(){",
    "  const box=$('list');box.replaceChildren();",
    "  if(!slots.length){const p=document.createElement('p');p.className='note';",
    "    p.textContent='この月にはまだ枠がありません。';box.append(p);return}",
    "  const map=byDate();",
    "  Object.keys(map).sort().forEach(date=>{",
    "    const g=document.createElement('div');g.className='daygroup';",
    "    const h=document.createElement('div');h.className='dh';",
    "    const d=new Date(date+'T00:00:00');",
    "    h.textContent=(d.getMonth()+1)+'月'+d.getDate()+'日('+wd[d.getDay()]+')';g.append(h);",
    "    map[date].forEach(s=>g.append(slotCard(s)));box.append(g)})}",
    "function slotCard(s){",
    "  const el=document.createElement('div');el.className='slot';",
    "  const head=document.createElement('div');head.className='head';",
    "  const when=document.createElement('span');when.className='when';when.textContent=s.time;",
    "  const tag=document.createElement('span');",
    "  const cls={'空き':'t-open','仮予約':'t-hold','確定':'t-booked','受付なし':'t-closed','無効':'t-closed'};",
    "  tag.className='tag '+(cls[s.state]||'');tag.textContent=s.expired?'仮予約（期限切れ）':s.state;",
    "  head.append(when,tag);el.append(head);",
    "  if(s.name||s.code){const w=document.createElement('div');w.className='who';",
    "    w.textContent=[s.code?'受付番号 '+s.code:'',s.name?s.name+' 様':'',s.holdUntil?'期限 '+s.holdUntil:''].filter(Boolean).join('　');",
    "    el.append(w)}",
    "  if(s.state==='空き'&&!s.shown){const n=document.createElement('div');n.className='hidden-note';",
    "    n.textContent='公開：'+s.publish+'（いまサイトには出ていません）';el.append(n)}",
    "  const acts=document.createElement('div');acts.className='acts';",
    "  const act=(text,fn)=>{const b=document.createElement('button');b.type='button';b.className='ghost';",
    "    b.textContent=text;b.addEventListener('click',()=>fn(b));acts.append(b)};",
    "  if(s.state==='空き'){",
    "    act('受付を止める',b=>run(b,'adminSet',{slotId:s.slotId,version:s.version,state:'受付なし'}));",
    "    if(s.publish!=='即時')act('すぐ公開',b=>run(b,'adminSet',{slotId:s.slotId,version:s.version,publish:'即時'}));",
    "    if(s.publish!=='なし')act('出さない',b=>run(b,'adminSet',{slotId:s.slotId,version:s.version,publish:'なし'}));",
    "    act('消す',b=>{if(confirm('この枠を消しますか？'))run(b,'adminDelete',{slotId:s.slotId,version:s.version})});",
    "  }else if(s.state==='受付なし'){",
    "    act('受付を再開',b=>run(b,'adminSet',{slotId:s.slotId,version:s.version,state:'空き'}));",
    "    act('消す',b=>{if(confirm('この枠を消しますか？'))run(b,'adminDelete',{slotId:s.slotId,version:s.version})});",
    "  }else{",
    "    act('予約を取り消す',b=>{if(confirm((s.name||'この予約')+' を取り消して、枠を空きに戻しますか？'))",
    "      run(b,'adminCancel',{slotId:s.slotId,version:s.version})});}",
    "  el.append(acts);return el}",
    "$('testMail').addEventListener('click',async b=>{",
    "  const btn=$('testMail');btn.disabled=true;say($('msg'),'送信しています…');",
    "  try{const d=await call('adminTestMail',{});",
    "    say($('msg'),d.to+' に送りました。'+d.month.replace('-','年')+'月の枠は'+d.bookable+'件（'+",
    "      (d.wouldSend?'0件なので本番のお知らせが届きます':'入っているので本番は送られません')+'）','ok')}",
    "  catch(e){const m={no_email:'送り先（REMIND_EMAIL）が設定されていません',",
    "    reminder_not_installed:'Reminder.gs が入っていません',",
    "    mail_quota_exhausted:'今日の送信上限に達しています'};",
    "    say($('msg'),m[e.message]||('送れませんでした：'+e.message),'err')}",
    "  finally{btn.disabled=false}});",
    "async function run(btn,action,extra){",
    "  btn.disabled=true;mutating++;say($('msg'),'処理中…');",
    "  try{const d=await call(action,Object.assign({month:ym(view)},extra));",
    "    say($('msg'),'変更しました','ok');mutating--;drawn='';",
    "    if(d.list)absorb(d.list);else{Object.keys(cache).forEach(k=>delete cache[k]);await show()}}",
    "  catch(e){btn.disabled=false;mutating--;",
    "    const m={stale:'ほかで変更されています。読み直します',",
    "      has_booking:'予約が入っているので変えられません（先に取り消してください）',",
    "      has_history:'予約の履歴があるので消せません。「受付を止める」を使ってください',",
    "      no_booking:'この枠に予約はありません',busy:'混み合っています。少し待ってください'};",
    "    say($('msg'),m[e.message]||('できませんでした：'+e.message),'err');",
    "    if(e.message==='stale'){delete cache[ym(view)];drawn='';show(true)}}}",
    "})();"
  ].join("");
}
