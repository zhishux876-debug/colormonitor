// Apps Script の最小モック。Booking.gs / Code.gs を Node で動かして挙動を確かめる。
'use strict';

function pad(n, w) { return String(n).padStart(w || 2, '0'); }

const Utilities = {
  formatDate(date, tz, fmt) {
    const d = new Date(date);
    const map = {
      'yyyy-MM-dd HH:mm': () => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`,
      'yyyy-MM-dd': () => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
      'yyyy-MM': () => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`,
      'M月d日 HH:mm': () => `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`,
      'M月d日': () => `${d.getMonth() + 1}月${d.getDate()}日`,
      'HH:mm': () => `${pad(d.getHours())}:${pad(d.getMinutes())}`,
      'yyyy': () => String(d.getFullYear()),
      'M': () => String(d.getMonth() + 1),
      'd': () => String(d.getDate()),
    };
    if (!map[fmt]) throw new Error('mock: unknown format ' + fmt);
    return map[fmt]();
  }
};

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
  getRange(r, c, nr, nc) {
    nr = nr === undefined ? 1 : nr; nc = nc === undefined ? 1 : nc;
    this._ensure(r + nr - 1, c + nc - 1);
    const self = this;
    return {
      getValues() {
        const out = [];
        for (let i = 0; i < nr; i++) {
          const row = [];
          for (let j = 0; j < nc; j++) row.push(self.cells[r - 1 + i][c - 1 + j]);
          out.push(row);
        }
        return out;
      },
      setValues(vals) {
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
  XFrameOptionsMode: { DENY: 'DENY' },
  createHtmlOutput(html) {
    const o = { _html: html, addMetaTag() { return o; }, setXFrameOptionsMode() { return o; },
                getContent() { return html; } };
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
  _book, _props, _mails,
};
