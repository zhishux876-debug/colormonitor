/**
 * 予約の本体。仮予約 → メールのリンクで承認 → 確定。
 *
 * 施主の設計（2026-08-29・原文）:
 *   「予約した段階でシステムからめーるを飛ばす。メールを送った時点で仮予約、
 *     そのリンクから承認を押したら予約枠が閉まる。ユーザーは公式LINEにメッセージが送られるだけ。
 *     管理者はLINEへの返信と、メールを確認して承認を押す」
 *
 * ---
 * 設計の要点（`BOOKING_SPEC.md` §0.8）
 *
 * 1. **承認は GET では成立させない。**
 *    メールのリンクを踏むと出るのは「内容を見せるだけの確認ページ」で、
 *    そこのボタンを押して初めて POST が飛ぶ。
 *    Gmail・Outlook・セキュリティスキャナがリンクを先読みすることがあるため、
 *    GET で状態を変えると**施主が押していないのに承認が成立し得る。**
 *
 * 2. **保持期限は「施主が承認を返すまでの時間」。**
 *    利用者がLINEを送る時間ではないので、12〜24時間が妥当な長さになる。
 *    放棄された仮予約に対して施主は**何もしなくてよい**（無視すれば期限切れで戻る）。
 *
 * 3. **状態を変える処理はすべて同じ ScriptLock の中で行う。**
 *    read / check / write を分けると、間に別のリクエストが入る。
 *
 * 4. **トークンで状態を変えられるのは1回だけ。**
 *    承認後もトークンは行に残す（消すと、再読込のときに「無効なリンク」と出てしまう）。
 *    状態が「確定」なので二度目の承認は通らず、再読込では「確定済みです」と出る。
 *    却下・期限切れのときは行ごと空きに戻すので、トークンも消える。
 *
 * ---
 * シートの列（1行 = 1枠）。**列は番号ではなくヘッダー名で引く。**
 *
 *   枠ID | 日付 | 時刻 | 状態 | 公開 | 予約ID | 表示番号 | 保持期限 | 予約者名 | 承認トークン | version | 更新日時
 *
 *   状態: 空き / 仮予約 / 確定 / 受付なし / 無効
 *   公開: 自動（決まった日時に自動で出る） / 即時（すぐ出す） / なし（出さない）
 *
 * スクリプトプロパティ:
 *   REMIND_EMAIL   … 施主のメール（承認メールの宛先も兼ねる）
 *   WEBAPP_URL     … このウェブアプリの /exec URL（メール本文のリンクに使う）
 *   HOLD_HOURS     … 保持期限。既定 24
 *   PUBLISH_DAY    … 翌月分を公開する日。既定 28
 *   PUBLISH_HOUR   … 公開する時刻。既定 9
 *   LINE_URL       … 公式LINEのURL（利用者向け画面の案内に使う）
 */

const SLOT_HEADERS = ['枠ID', '日付', '時刻', '状態', '公開', '予約ID', '表示番号',
                      '保持期限', '予約者名', '承認トークン', 'version', '更新日時'];
const ST = { open: '空き', hold: '仮予約', booked: '確定', closed: '受付なし', void: '無効' };
const PUB = { auto: '自動', now: '即時', never: 'なし' };
const B_TZ = 'Asia/Tokyo';

function prop_(key, fallback) {
  const v = PropertiesService.getScriptProperties().getProperty(key);
  return v === null || v === '' ? fallback : v;
}

/**
 * このウェブアプリ自身の URL。**承認リンクの土台。**
 *
 * `WEBAPP_URL` が入っていればそれを使い、無ければ自分で調べる。
 * 手で貼る手間と、貼り間違い・古いURLを貼ったままにする事故を減らすため。
 *
 * **ただしプロパティを優先する。** エディタから実行したときの
 * `getUrl()` は `/dev`（本人しか開けないURL）を返すことがあり、
 * それがメールに載ると施主以外は開けない。確実にしたいならプロパティを入れる。
 */
function webappUrl_() {
  const set = prop_('WEBAPP_URL', '');
  if (set) return set;
  try {
    const url = ScriptApp.getService().getUrl();
    return url || '';
  } catch (e) {
    return '';
  }
}

/* ------------------------------------------------------------------ *
 * ルーティング。Code.gs の doGet / doPost からここへ渡す
 * ------------------------------------------------------------------ */

function handleBookingGet_(e) {
  const action = String((e && e.parameter && e.parameter.action) || '');
  if (action === 'availability') return jsonOut_({ ok: true, slots: publicSlots_() });
  if (action === 'review') return reviewPage_(String(e.parameter.token || ''));
  return null;   // 自分の担当外。Code.gs 側で処理する
}

function handleBookingPost_(e) {
  const p = (e && e.parameter) || {};
  const action = String(p.action || '');
  if (action === 'hold') return jsonOut_(createHold_(p));
  if (action === 'decide') return decidePage_(String(p.token || ''), String(p.decision || ''));
  return null;
}

/* ------------------------------------------------------------------ *
 * 公開する枠（匿名で読める。個人情報は返さない）
 * ------------------------------------------------------------------ */

/**
 * LPに出す枠。**日付・時刻・枠IDだけ**を返す。
 * 名前も表示番号も予約IDも返さない。
 */
function publicSlots_() {
  const now = new Date();
  return readSlots_B().filter(s => {
    // **期限切れの仮予約は「空き」として見せる**（lazy expiry）。
    // シートの書き戻しを待つと、掃除トリガーが止まっているあいだ
    // 実際は空いている枠がLPから消えたままになる（テストで検出）。
    const free = s['状態'] === ST.open || (s['状態'] === ST.hold && expired_(s));
    if (!free) return false;
    if (startOf_(s) <= now) return false;                 // 過ぎた枠は出さない
    const pub = String(s['公開'] || PUB.auto);
    if (pub === PUB.never) return false;
    if (pub === PUB.now) return true;
    return now >= publishAtFor_(s['日付']);               // 自動: 公開日時を過ぎたら出す
  }).map(s => ({
    slotId: s['枠ID'],
    date: fmtDate_(s['日付']),
    time: timeOf_(s)
  })).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}

/**
 * その日付の枠が「いつ公開されるか」。
 *
 * **前月の PUBLISH_DAY の PUBLISH_HOUR。** 例: 10月分は 9/28 9:00 に出る。
 * トリガーで公開フラグを立てるのではなく**計算で決める**ので、
 * トリガーが止まっても公開はずれない（冪等）。
 */
function publishAtFor_(dateValue) {
  const d = new Date(dateValue);
  const day = Number(prop_('PUBLISH_DAY', 28));
  const hour = Number(prop_('PUBLISH_HOUR', 9));
  const prev = new Date(d.getFullYear(), d.getMonth() - 1, 1);
  const lastOfPrev = new Date(prev.getFullYear(), prev.getMonth() + 1, 0).getDate();
  return new Date(prev.getFullYear(), prev.getMonth(), Math.min(day, lastOfPrev), hour, 0, 0);
}

/** LPに出す「次の公開日時」。案内文に使う。 */
function nextPublishNotice_() {
  const now = new Date();
  const day = Number(prop_('PUBLISH_DAY', 28));
  const hour = Number(prop_('PUBLISH_HOUR', 9));
  let at = new Date(now.getFullYear(), now.getMonth(), day, hour, 0, 0);
  if (at <= now) at = new Date(now.getFullYear(), now.getMonth() + 1, day, hour, 0, 0);
  return {
    publishAt: Utilities.formatDate(at, B_TZ, 'yyyy-MM-dd HH:mm'),
    forMonth: Utilities.formatDate(new Date(at.getFullYear(), at.getMonth() + 1, 1), B_TZ, 'yyyy-MM')
  };
}

/* ------------------------------------------------------------------ *
 * 仮予約を作る（匿名。LPから呼ばれる）
 * ------------------------------------------------------------------ */

function createHold_(p) {
  const slotId = String(p.slotId || '');
  const name = String(p.name || '').trim();
  const idem = String(p.idempotencyKey || '');
  const note = String(p.note || '').slice(0, 200);
  if (!slotId || !name) return { ok: false, error: 'missing_fields' };
  if (name.length > 40) return { ok: false, error: 'name_too_long' };

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (err) {
    return { ok: false, error: 'busy' };
  }

  try {
    // 同じ冪等キーで既に作ってあれば、同じ結果を返す（再送・戻る・2タブ対策）
    const prior = findByIdempotency_(idem);
    if (prior) {
      return { ok: true, code: prior['表示番号'], date: fmtDate_(prior['日付']),
               time: timeOf_(prior), reused: true };
    }

    const found = findSlot_(slotId);
    if (!found) return { ok: false, error: 'slot_not_found' };
    const slot = found.slot;

    // 期限切れの仮予約は、この場で空き扱いにする（読み取り任せにしない）
    if (slot['状態'] === ST.hold && expired_(slot)) releaseRow_(found, '期限切れ');

    if (slot['状態'] !== ST.open) return { ok: false, error: 'slot_taken' };
    if (startOf_(slot) <= new Date()) return { ok: false, error: 'slot_past' };
    if (!isPublished_(slot)) return { ok: false, error: 'slot_not_published' };

    const hours = Number(prop_('HOLD_HOURS', 24));
    const bookingId = 'bk_' + randomHex_(16);
    const token = randomHex_(24);
    const code = displayCode_();
    const until = new Date(Date.now() + hours * 3600 * 1000);

    writeRow_(found, {
      '状態': ST.hold,
      '予約ID': bookingId,
      '表示番号': code,
      '保持期限': until,
      '予約者名': name,
      '承認トークン': token
    }, idem);

    // **枠はもう確保済み。** ここでメールが失敗しても、利用者には成功を返す。
    // 失敗を理由にエラーを返すと、枠は埋まったのに「失敗した」と伝えることになる（Codex 指摘）。
    let mailed = true;
    try {
      notifyOwner_(slot, code, name, until, token, note);
    } catch (mailErr) {
      mailed = false;
      logBooking_(Object.assign({}, slot, { '予約ID': bookingId, '表示番号': code, '予約者名': name }),
                  ST.open, ST.hold, '通知メールの送信に失敗: ' + String(mailErr.message || mailErr));
    }
    return { ok: true, code: code, date: fmtDate_(slot['日付']), time: timeOf_(slot),
             holdUntil: Utilities.formatDate(until, B_TZ, 'yyyy-MM-dd HH:mm'),
             ownerNotified: mailed };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 施主へ承認メールを送る。
 *
 * **本文にLINEと突き合わせるのに必要なものを全部入れる。**
 * 表示番号・名前・日時。管理画面を開かずに照合できるようにするのが目的。
 */
function notifyOwner_(slot, code, name, until, token, note) {
  const to = [prop_('REMIND_EMAIL', ''), prop_('REMIND_EMAIL_2', '')].filter(Boolean).join(',');
  if (!to) throw new Error('REMIND_EMAIL がスクリプトプロパティに無い');
  const base = webappUrl_();
  const link = base ? base + '?action=review&token=' + encodeURIComponent(token) : '(WEBAPP_URL 未設定)';
  const when = fmtHuman_(slot);

  MailApp.sendEmail({
    to: to,
    subject: `【仮予約 ${code}】${when}　${name} 様`,
    body: [
      'サイトから仮予約が入りました。**まだ枠は閉まっていません。**',
      '',
      `　受付番号：${code}`,
      `　お名前　：${name} 様`,
      `　日時　　：${when}`,
      note ? `　ご要望　：${note}` : '',
      `　保持期限：${Utilities.formatDate(until, B_TZ, 'M月d日 HH:mm')} まで`,
      '',
      '───────────────',
      '公式LINEに、同じ受付番号のメッセージが届いているか確かめてください。',
      '届いていたら、下のリンクから承認してください。枠が閉まります。',
      '',
      link,
      '',
      '───────────────',
      'LINEにメッセージが来ていない場合は、**何もしなくて構いません。**',
      '保持期限を過ぎると、枠は自動的に空きへ戻ります。',
      '',
      'リンクを開いても、その場では確定しません。',
      '内容を確認する画面が出るので、そこで「承認する」を押してください。'
    ].filter(Boolean).join('\n')
  });
}

/* ------------------------------------------------------------------ *
 * 承認・却下（メールのリンク → 確認ページ → POST）
 * ------------------------------------------------------------------ */

/**
 * メールのリンクを踏むと出る画面。**読むだけ。ここでは何も変えない。**
 *
 * Gmail・Outlook・セキュリティスキャナがリンクを先読みすることがあるため、
 * GET で確定させると**施主が押していないのに承認が成立する。**
 */
function reviewPage_(token) {
  const found = token ? findByToken_(token) : null;
  if (!found) return page_('リンクが無効です',
    '<p>このリンクは使えません。管理画面で状態を確かめてください。</p>', '');

  const state = classify_(found.slot);
  if (state.kind !== 'ready') return page_(state.title, state.body, '');

  const slot = found.slot;
  const url = webappUrl_();
  const form =
    '<form method="post" action="' + esc_(url) + '">' +
    '<input type="hidden" name="action" value="decide">' +
    '<input type="hidden" name="token" value="' + esc_(token) + '">' +
    '<button type="submit" name="decision" value="approve" class="ok">この予約を確定する</button>' +
    '<button type="submit" name="decision" value="decline" class="no">却下する（枠を空きに戻す）</button>' +
    '</form>';

  return page_('仮予約の確認',
    `<dl><dt>受付番号</dt><dd><b>${esc_(slot['表示番号'])}</b></dd>` +
    `<dt>お名前</dt><dd>${esc_(slot['予約者名'])} 様</dd>` +
    `<dt>日時</dt><dd>${esc_(fmtHuman_(slot))}</dd>` +
    `<dt>保持期限</dt><dd>${esc_(Utilities.formatDate(new Date(slot['保持期限']), B_TZ, 'M月d日 HH:mm'))} まで</dd></dl>` +
    '<p>公式LINEに<b>同じ受付番号</b>のメッセージが届いているか確かめてから押してください。' +
    '届いていなければ、<b>何もしなくて構いません。</b>期限を過ぎれば自動で空きに戻ります。</p>',
    form);
}

/**
 * その行がいま何なのかを区別する。
 *
 * **「承認できません」の一言で済ませない**（Codex 指摘）。
 * 施主が次に何をすればよいかは、状態ごとに違う。
 */
function classify_(slot) {
  const state = String(slot['状態']);
  if (state === ST.booked) {
    return { kind: 'booked', title: 'この予約は確定済みです',
      body: `<dl><dt>受付番号</dt><dd>${esc_(slot['表示番号'])}</dd>` +
            `<dt>日時</dt><dd>${esc_(fmtHuman_(slot))}</dd></dl>` +
            '<p>すでに承認されています。重ねて操作する必要はありません。</p>' };
  }
  if (state === ST.open) {
    return { kind: 'gone', title: 'この申込はもうありません',
      body: '<p>却下されたか、保持期限を過ぎて空きに戻っています。' +
            '同じ方をお通しするなら、もう一度申し込んでいただくか、管理画面から枠を確保してください。</p>' };
  }
  if (state === ST.closed || state === ST.void) {
    return { kind: 'closed', title: 'この枠は受付を止めています',
      body: `<p>現在の状態: ${esc_(state)}</p>` };
  }
  if (state !== ST.hold) {
    return { kind: 'other', title: 'この仮予約はもうありません',
      body: `<p>現在の状態: ${esc_(state)}</p>` };
  }
  if (expired_(slot)) {
    return { kind: 'expired', title: '保持期限を過ぎています',
      body: '<p>この枠は空きへ戻ります。<b>期限切れの申込を後から確定させることはしません。</b>' +
            '同じ方をお通しするなら、もう一度申し込んでいただいてください。</p>' };
  }
  return { kind: 'ready', title: '', body: '' };
}

/** 実際に状態を変えるのはここだけ。POST でしか来ない。 */
function decidePage_(token, decision) {
  if (decision !== 'approve' && decision !== 'decline') {
    return page_('操作が不明です', '', '');
  }
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (err) {
    return page_('混み合っています', '<p>しばらく置いてから、もう一度リンクを開いてください。</p>', '');
  }

  try {
    const found = token ? findByToken_(token) : null;
    if (!found) return page_('リンクが無効です',
      '<p>このリンクは使えません。管理画面で状態を確かめてください。</p>', '');

    // **ロックの中で状態をもう一度見る。** 確認ページを開いてから押すまでの間に変わり得る
    const state = classify_(found.slot);
    if (state.kind === 'expired') {
      releaseRow_(found, '保持期限切れ');
      return page_(state.title, state.body, '');
    }
    // 承認後に再読込されると同じ POST がもう一度飛ぶ。**「無効」ではなく「確定済み」と出す**
    if (state.kind !== 'ready') return page_(state.title, state.body, '');

    const slot = found.slot;
    if (decision === 'approve') {
      // **トークンは消さずに残す。** 状態が「確定」なので再実行はできないが、
      // 再読込したときに「確定済みです」と正しく出せる（消すと「無効なリンク」になる）
      writeRow_(found, { '状態': ST.booked, '保持期限': '' }, '');
      logBooking_(slot, ST.hold, ST.booked, 'メールのリンクから承認');
      return page_('確定しました',
        `<dl><dt>受付番号</dt><dd><b>${esc_(slot['表示番号'])}</b></dd>` +
        `<dt>お名前</dt><dd>${esc_(slot['予約者名'])} 様</dd>` +
        `<dt>日時</dt><dd>${esc_(fmtHuman_(slot))}</dd></dl>` +
        '<p>枠を閉めました。LINEでのご返信をお願いします。</p>', '');
    }

    releaseRow_(found, 'メールのリンクから却下');
    return page_('却下しました',
      '<p>この枠は空きへ戻しました。お断りの連絡はLINEからお願いします。</p>', '');
  } finally {
    lock.releaseLock();
  }
}

/* ------------------------------------------------------------------ *
 * シート操作。**列はヘッダー名で引く**
 * ------------------------------------------------------------------ */

function bookingSheet_() {
  const book = book_();
  let sheet = book.getSheetByName(SHEET_NAME);
  if (!sheet) sheet = book.insertSheet(SHEET_NAME);
  const head = sheet.getRange(1, 1, 1, SLOT_HEADERS.length).getValues()[0].map(v => String(v).trim());
  if (head.join('|') !== SLOT_HEADERS.join('|')) {
    sheet.getRange(1, 1, 1, SLOT_HEADERS.length).setValues([SLOT_HEADERS]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function headerIndex_(sheet) {
  const head = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(v => String(v).trim());
  const idx = {};
  head.forEach((h, i) => { if (h) idx[h] = i; });
  return idx;
}

function readSlots_B() {
  const sheet = bookingSheet_();
  if (sheet.getLastRow() < 2) return [];
  const idx = headerIndex_(sheet);
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues();
  return rows.map(r => {
    const o = {};
    Object.keys(idx).forEach(h => { o[h] = r[idx[h]]; });
    return o;
  }).filter(o => o['日付'] && o['時刻']);
}

/**
 * 枠シートを**1回の読み取りで丸ごと**持ち帰る。
 *
 * これまでは1つの操作のあいだに `readSlots_B` / `findSlot_` / `headerIndex_` が
 * それぞれ別々にシートを読んでいた。管理画面の「取消」は**シートを4回読んでいた。**
 * スプレッドシートへの往復は1回ごとに体感できる長さがあるので、
 * 読むのは操作の入口で1回だけにして、あとはこの表を回す。
 *
 * **溜め込まない。** 返すのはその場のスナップショットで、次の操作では読み直す。
 * グローバルに持つと、テストのように同じ文脈で何度も呼ぶ場面や、
 * シートを直接触る処理と食い違う。**引数で渡す。**
 *
 * 書き込み（`writeRow_`）は持ち帰った行をその場で書き戻すので、
 * **同じ操作の中なら読み直さなくても最新になる。**
 */
function slotTable_() {
  const sheet = bookingSheet_();
  const lastRow = sheet.getLastRow();
  const width = Math.max(sheet.getLastColumn(), SLOT_HEADERS.length);
  const all = lastRow < 1 ? [] : sheet.getRange(1, 1, lastRow, width).getValues();
  const idx = {};
  (all[0] || []).forEach((h, i) => { const name = String(h).trim(); if (name) idx[name] = i; });
  return { sheet: sheet, idx: idx, width: width, rows: all.slice(1) };
}

/** 表の1行を、ヘッダー名で引ける形にする。 */
function rowObject_(t, raw) {
  const o = {};
  Object.keys(t.idx).forEach(h => { o[h] = raw[t.idx[h]]; });
  return o;
}

/**
 * 表から枠を探す。**`findSlot_` と同じ形を返す**ので `writeRow_` にそのまま渡せる。
 * `slot` は呼ぶたびに行から作り直すので、書き込んだ直後に呼べば新しい version が入る。
 */
function findInTable_(t, slotId) {
  const col = t.idx['枠ID'];
  if (col === undefined) return null;
  for (let i = 0; i < t.rows.length; i++) {
    if (String(t.rows[i][col]) === String(slotId)) {
      return { sheet: t.sheet, idx: t.idx, row: i + 2,
               slot: rowObject_(t, t.rows[i]), raw: t.rows[i] };
    }
  }
  return null;
}

/** 表の中身を枠の一覧にする。**`readSlots_B()` と同じ形。** */
function tableSlots_(t) {
  return t.rows.map(r => rowObject_(t, r)).filter(o => o['日付'] && o['時刻']);
}

function findSlot_(slotId) { return findBy_(o => String(o['枠ID']) === slotId); }
function findByToken_(token) { return findBy_(o => o['承認トークン'] && String(o['承認トークン']) === token); }
function findByIdempotency_(key) {
  if (!key) return null;
  const cached = PropertiesService.getScriptProperties().getProperty('idem_' + key);
  if (!cached) return null;
  const found = findSlot_(cached);
  return found ? found.slot : null;
}

function findBy_(pred) {
  const sheet = bookingSheet_();
  if (sheet.getLastRow() < 2) return null;
  const idx = headerIndex_(sheet);
  const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues();
  for (let i = 0; i < rows.length; i++) {
    const o = {};
    Object.keys(idx).forEach(h => { o[h] = rows[i][idx[h]]; });
    // raw も返す。**writeRow_ が行を読み直さずに1回の書き込みで済ませるため**
    if (pred(o)) return { sheet: sheet, idx: idx, row: i + 2, slot: o, raw: rows[i] };
  }
  return null;
}

/**
 * 1行を部分更新する。version を +1 し、更新日時を打つ。
 *
 * **セルごとに setValue を呼ばない。** 以前は項目の数だけ（最大8回）
 * スプレッドシートへ往復しており、それが管理画面の重さの主因だった。
 * 行まるごとを1回の setValues で書く。
 */
function writeRow_(found, patch, idemKey) {
  const { sheet, idx, row, slot } = found;
  const width = Object.keys(idx).length;
  // findBy_ が持ち帰った行を使う。無ければ（呼び出し元が用意しなければ）読む
  const values = (found.raw ? found.raw.slice(0, width)
                            : sheet.getRange(row, 1, 1, width).getValues()[0]);
  while (values.length < width) values.push('');
  Object.keys(patch).forEach(h => { if (idx[h] !== undefined) values[idx[h]] = patch[h]; });
  if (idx['version'] !== undefined) values[idx['version']] = Number(slot['version'] || 0) + 1;
  if (idx['更新日時'] !== undefined) values[idx['更新日時']] = new Date();
  sheet.getRange(row, 1, 1, width).setValues([values]);
  // **持ち帰った行をその場で最新にする。** 呼び出し元が同じ操作の中で
  // もう一度この枠を見るとき（取消 → 受付なし、変更 → 一覧の返却）に読み直さずに済む
  if (found.raw) for (let i = 0; i < width; i++) found.raw[i] = values[i];
  if (idemKey) {
    // 冪等キー → 枠ID。TTL より長く残す（掃除は sweepIdempotency_）
    PropertiesService.getScriptProperties().setProperty('idem_' + idemKey, String(slot['枠ID']));
  }
}

/** 仮予約を空きへ戻す。**履歴は消さずに残す。** */
function releaseRow_(found, reason) {
  const slot = found.slot;
  if (slot['予約ID']) logBooking_(slot, slot['状態'], ST.open, reason);
  writeRow_(found, {
    '状態': ST.open, '予約ID': '', '表示番号': '', '保持期限': '', '予約者名': '', '承認トークン': ''
  }, '');
}

const BOOKING_LOG = '予約履歴';

function logBooking_(slot, from, to, reason) {
  const book = book_();
  let sheet = book.getSheetByName(BOOKING_LOG);
  if (!sheet) {
    sheet = book.insertSheet(BOOKING_LOG);
    sheet.getRange(1, 1, 1, 8).setValues([['日時', '予約ID', '枠ID', '表示番号', '予約者名', '元の日時', '遷移', '理由']]);
    sheet.setFrozenRows(1);
  }
  sheet.appendRow([new Date(), slot['予約ID'] || '', slot['枠ID'] || '', slot['表示番号'] || '',
                   slot['予約者名'] || '', fmtHuman_(slot), from + ' → ' + to, reason || '']);
}

/* ------------------------------------------------------------------ *
 * 期限切れの掃除（時間トリガー。**正しさはこれに頼らない**）
 * ------------------------------------------------------------------ */

/**
 * 期限が近い未処理の仮予約を、1件につき1回だけ念押しする。
 *
 * **メールが迷惑メールへ入って気づかない**ケースの保険（Codex 指摘）。
 * `sweepExpiredHolds` から呼ばれる。
 */
function nudgeExpiringHolds_() {
  const to = [prop_('REMIND_EMAIL', ''), prop_('REMIND_EMAIL_2', '')].filter(Boolean).join(',');
  if (!to) return;
  const props = PropertiesService.getScriptProperties();
  const soon = new Date(Date.now() + 2 * 3600 * 1000);
  const base = webappUrl_();
  readSlots_B().forEach(s => {
    if (s['状態'] !== ST.hold || !s['保持期限']) return;
    const until = new Date(s['保持期限']);
    if (isNaN(until.getTime()) || until > soon || until <= new Date()) return;
    const key = 'nudged_' + String(s['予約ID']);
    if (props.getProperty(key)) return;
    props.setProperty(key, '1');
    try {
      MailApp.sendEmail(to, `【まもなく期限切れ ${s['表示番号']}】${fmtHuman_(s)}`,
        [`受付番号 ${s['表示番号']}（${s['予約者名']} 様・${fmtHuman_(s)}）の仮予約が、`,
         `${Utilities.formatDate(until, B_TZ, 'M月d日 HH:mm')} に期限切れになります。`,
         '',
         'LINEにメッセージが届いているなら、下のリンクから確定してください。',
         '届いていなければ、このまま放置して構いません。',
         '',
         base ? base + '?action=review&token=' + encodeURIComponent(String(s['承認トークン'])) : ''
        ].filter(Boolean).join(String.fromCharCode(10)));
    } catch (e) { /* 送れなくても掃除は続ける */ }
  });
}

function installBookingTriggers() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'sweepExpiredHolds')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('sweepExpiredHolds').timeBased().everyMinutes(30).create();
  return 'ok';
}

/**
 * 期限切れの仮予約を空きへ戻す。
 *
 * **これは掃除であって、正しさの保証ではない。**
 * `createHold_` も `decidePage_` も、自分でロックの中で期限を見ている。
 * トリガーが止まっても予約は壊れない。
 */
function sweepExpiredHolds() {
  const lock = LockService.getScriptLock();
  try { lock.waitLock(15000); } catch (e) { return; }
  try {
    const sheet = bookingSheet_();
    if (sheet.getLastRow() < 2) return;
    const idx = headerIndex_(sheet);
    const rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).getValues();
    for (let i = 0; i < rows.length; i++) {
      const o = {};
      Object.keys(idx).forEach(h => { o[h] = rows[i][idx[h]]; });
      // ロックの中で読み直しているので、掃除中に確定された行を空きへ戻すことはない
      if (o['状態'] === ST.hold && expired_(o)) {
        releaseRow_({ sheet: sheet, idx: idx, row: i + 2, slot: o }, '保持期限切れ（自動）');
      }
    }
  } finally {
    lock.releaseLock();
  }
  nudgeExpiringHolds_();   // ロックの外。メール送信で掃除を止めない
}

/* ------------------------------------------------------------------ *
 * 小道具
 * ------------------------------------------------------------------ */

/**
 * 「時刻」列を必ず `HH:mm` の文字列にする。
 *
 * **スプレッドシートに `10:00` と打つと、Google は時刻値（Date）に変換する。**
 * そのまま `String()` すると `Sat Dec 30 1899 10:00:00 GMT+0900` になり、
 * 表示も `split(':')` も JSON も壊れる。**セルの書式に依存しないよう、ここで吸収する。**
 * （`instanceof Date` は実行環境をまたぐと当てにならないので、メソッドの有無で見る）
 */
function timeOf_(slot) {
  const v = slot['時刻'];
  if (v && typeof v.getHours === 'function') return Utilities.formatDate(v, B_TZ, 'HH:mm');
  const s = String(v === null || v === undefined ? '' : v).trim();
  const m = s.match(/(\d{1,2}):(\d{2})/);
  if (m) return ('0' + m[1]).slice(-2) + ':' + m[2];
  const num = Number(s);                       // 0.4166… のようなシリアル値
  if (s !== '' && !isNaN(num) && num >= 0 && num < 1) {
    const mins = Math.round(num * 24 * 60);
    return ('0' + Math.floor(mins / 60)).slice(-2) + ':' + ('0' + (mins % 60)).slice(-2);
  }
  return s;
}

function startOf_(slot) {
  const d = new Date(slot['日付']);
  const t = timeOf_(slot).split(':').map(Number);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), t[0] || 0, t[1] || 0, 0);
}

function expired_(slot) {
  const until = slot['保持期限'];
  if (!until) return true;
  const d = new Date(until);
  return isNaN(d.getTime()) ? true : d <= new Date();
}

function isPublished_(slot) {
  const pub = String(slot['公開'] || PUB.auto);
  if (pub === PUB.never) return false;
  if (pub === PUB.now) return true;
  return new Date() >= publishAtFor_(slot['日付']);
}

function fmtDate_(v) { return Utilities.formatDate(new Date(v), B_TZ, 'yyyy-MM-dd'); }

function fmtHuman_(slot) {
  const d = new Date(slot['日付']);
  const w = '日月火水木金土'[d.getDay()];
  return Utilities.formatDate(d, B_TZ, 'M月d日') + `(${w}) ` + timeOf_(slot);
}

function randomHex_(bytes) {
  let s = '';
  for (let i = 0; i < bytes; i++) s += ('0' + Math.floor(Math.random() * 256).toString(16)).slice(-2);
  return s;
}

/** 人が読む短い番号。**認証には使わない。** 衝突したら採り直す。 */
function displayCode_() {
  const alphabet = 'ACDEFGHJKLMNPQRTUVWXY3479';   // 紛らわしい字を外す
  const used = {};
  readSlots_B().forEach(s => { if (s['表示番号']) used[String(s['表示番号'])] = true; });
  for (let attempt = 0; attempt < 50; attempt++) {
    let c = '';
    for (let i = 0; i < 5; i++) c += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
    if (!used[c]) return c;
  }
  throw new Error('display_code_collision');
}

function jsonOut_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function esc_(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** 施主がスマホで見る画面。素朴でよいが、押し間違えない大きさにする。 */
function page_(title, body, form) {
  const css = 'body{margin:0;padding:28px 20px;font-family:-apple-system,BlinkMacSystemFont,' +
    '"Hiragino Sans","Yu Gothic",sans-serif;line-height:1.8;color:#34302e;background:#fbf8f4}' +
    'main{max-width:520px;margin:auto}h1{font-size:1.4rem;margin:0 0 18px}' +
    'dl{margin:0 0 18px;padding:16px;background:#fff;border-radius:14px;border:1px solid #e6ded7}' +
    'dt{font-size:.8rem;color:#706965;margin-top:10px}dt:first-child{margin-top:0}' +
    'dd{margin:2px 0 0;font-size:1.05rem}' +
    'button{display:block;width:100%;min-height:56px;margin:12px 0;border:0;border-radius:999px;' +
    'font:inherit;font-size:1.05rem;cursor:pointer}' +
    'button.ok{background:#34302e;color:#fff}button.no{background:#fff;color:#34302e;border:1px solid #cfc5bd}';
  // **外部の画像・フォント・解析タグを置かない**（Codex 指摘）。
  // トークン付きURLが Referer で外へ漏れるのを防ぐため no-referrer。
  return HtmlService.createHtmlOutput(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">` +
    `<title>${esc_(title)}</title><style>${css}</style>` +
    `<main><h1>${esc_(title)}</h1>${body}${form}</main>`
  ).addMetaTag('viewport', 'width=device-width, initial-scale=1')
   .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);   // DENY は存在しない値
}
