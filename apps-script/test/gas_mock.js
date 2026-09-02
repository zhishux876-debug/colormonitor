// Apps Script の最小モック。Booking.gs / Code.gs を Node で動かして挙動を確かめる。
'use strict';

function pad(n, w) { return String(n).padStart(w || 2, '0'); }

// 書式の一覧表にすると、**新しい書式を使うたびにテストが落ちる**（本物は落ちない）。
// モック側の不足を製品の欠陥と取り違えるので、トークンを順に置く実装にする。
const TOKENS = [
  ['yyyy', d => String(d.getFullYear())],
  ['MM', d => pad(d.getMonth() + 1)],
  ['dd', d => pad(d.getDate())],
  ['HH', d => pad(d.getHours())],
  ['mm', d => pad(d.getMinutes())],
  ['ss', d => pad(d.getSeconds())],
  ['M', d => String(d.getMonth() + 1)],
  ['d', d => String(d.getDate())],
];

const Utilities = {
  formatDate(date, tz, fmt) {
    const d = new Date(date);
    let out = '', i = 0;
    outer: while (i < fmt.length) {
      for (const [token, fn] of TOKENS) {
        if (fmt.startsWith(token, i)) { out += fn(d); i += token.length; continue outer; }
      }
      out += fmt[i]; i++;
    }
    return out;
  }
};

// **シートへの往復を数える。** 管理画面の重さはここの回数がそのまま出るので、
// 「速くしました」を主張ではなくテストで縛れるようにする
const _stats = { reads: 0, writes: 0 };
function _resetStats() { _stats.reads = 0; _stats.writes = 0; }

class MockSheet {
  constructor(name) { this.name = name; this.cells = []; }
  _ensure(r, c) {
    while (this.cells.length < r) this.cells.push([]);
    for (const row of this.cells) while (row.length < c) row.push('');
  }
  getLastRow() {
    let last = 0;
    this.cells.forEach((row, i) => { if (row.some(v => v !== '' && v !== null && v !== undefined)) last = i + 1; });
    return last;
  }
  getLastColumn() { return this.cells.reduce((m, r) => Math.max(m, r.length), 0); }
  setFrozenRows() {}
  autoResizeColumns() {}
  appendRow(values) { this.cells.push(values.slice()); }
  deleteRow(r) { this.cells.splice(r - 1, 1); }
  getMaxRows() { return Math.max(this.cells.length, 1); }
  getRange(r, c, nr, nc) {
    nr = nr === undefined ? 1 : nr; nc = nc === undefined ? 1 : nc;
    this._ensure(r + nr - 1, c + nc - 1);
    const self = this;
    return {
      getValues() {
        _stats.reads++;
        const out = [];
        for (let i = 0; i < nr; i++) {
          const row = [];
          for (let j = 0; j < nc; j++) row.push(self.cells[r - 1 + i][c - 1 + j]);
          out.push(row);
        }
        return out;
      },
      setValues(vals) {
        _stats.writes++;
        for (let i = 0; i < vals.length; i++)
          for (let j = 0; j < vals[i].length; j++) self.cells[r - 1 + i][c - 1 + j] = vals[i][j];
        return this;
      },
      setValue(v) { self.cells[r - 1][c - 1] = v; return this; },
      clearContent() {
        for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) self.cells[r - 1 + i][c - 1 + j] = '';
        return this;
      },
      setNumberFormat() { return this; },
      setDataValidation() { return this; },
    };
  }
}

const _book = { sheets: {} };
function _mockBook() {
  return {
    getSheetByName: n => _book.sheets[n] || null,
    insertSheet: n => (_book.sheets[n] = new MockSheet(n)),
  };
}

const SpreadsheetApp = {
  // 本番はスプレッドシートに紐づいたスクリプトなので、こちらが使われる
  getActiveSpreadsheet: () => _mockBook(),
  openById() {
    return {
      getSheetByName: n => _book.sheets[n] || null,
      insertSheet: n => (_book.sheets[n] = new MockSheet(n)),
    };
  },
  newDataValidation: () => ({ requireValueInList: () => ({ build: () => ({}) }) }),
};

const _props = {};
const PropertiesService = {
  getScriptProperties: () => ({
    getProperty: k => (k in _props ? _props[k] : null),
    setProperty: (k, v) => { _props[k] = String(v); },
    deleteProperty: k => { delete _props[k]; },
  }),
};

let _lockHeld = false;
const LockService = {
  getScriptLock: () => ({
    waitLock(ms) { if (_lockHeld) throw new Error('lock timeout'); _lockHeld = true; },
    releaseLock() { _lockHeld = false; },
  }),
};

const _mails = [];
const MailApp = {
  sendEmail(a, b, c) {
    _mails.push(typeof a === 'object' ? a : { to: a, subject: b, body: c });
  },
  getRemainingDailyQuota: () => 100,
};

const ContentService = {
  MimeType: { JSON: 'json' },
  createTextOutput: s => ({ _text: s, setMimeType() { return this; }, getContent() { return s; } }),
};

const HtmlService = {
  // **本物に存在する値だけを並べる。** DENY を足していたせいで
  // HtmlService.XFrameOptionsMode.DENY（= undefined）を渡す欠陥を見逃した。
  // モックが本物より寛容だと、テストは通るのに本番で落ちる。
  XFrameOptionsMode: { DEFAULT: 'DEFAULT', ALLOWALL: 'ALLOWALL' },
  createHtmlOutput(html) {
    const o = {
      _html: html,
      addMetaTag() { return o; },
      setTitle() { return o; },
      setSandboxMode() { return o; },
      setXFrameOptionsMode(mode) {
        if (mode === null || mode === undefined) throw new Error('引数は null にできません: mode');
        return o;
      },
      getContent() { return html; },
    };
    return o;
  },
};

const ScriptApp = {
  getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/MOCK/exec' }),
  getProjectTriggers: () => [],
  newTrigger: () => ({ timeBased: () => ({ atHour: () => ({ everyDays: () => ({ inTimezone: () => ({ create() {} }), create() {} }) }), everyMinutes: () => ({ create() {} }) }) }),
  deleteTrigger() {},
};

module.exports = {
  Utilities, SpreadsheetApp, PropertiesService, LockService, MailApp,
  ContentService, HtmlService, ScriptApp,
  _book, _props, _mails, _stats, _resetStats,
};
