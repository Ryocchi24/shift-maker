// 勤務表を、店で使っている Excel の形で書き出す(ExcelJS を使う)
// 形: 上に会社名・年月・店名、表は 日 / 曜日 / 人員(予算の列は 2026-12-14 に不要と決まった) / スタッフごとの列 / 備考、
//     下に 勤務日数・休日数・有休日数 と、早・中・遅の回数
(function (root) {
  'use strict';
  const BLUE = 'FFBDD7EE';   // 休みのマス
  const RED = 'FFE0002A';
  const SAT = 'FF1F5FBF';
  const thin = { style: 'thin', color: { argb: 'FFBFBFBF' } };
  const box = { top: thin, left: thin, bottom: thin, right: thin };

  // opts: { E, cfg, staff, schedule, requests, paidMarks, company, store, budget: {日:万}, notes: {日:文字} }
  async function buildWorkbook(ExcelJS, o) {
    const { E, cfg, staff, schedule, requests } = o;
    const days = E.daysInMonth(cfg.year, cfg.month);
    const WD = '日月火水木金土';
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet(`${cfg.year}年${cfg.month}月`, { views: [{ state: 'frozen', xSplit: 3, ySplit: 6 }] });
    const nS = staff.length;
    const col = (i) => ws.getColumn(i).letter;
    const C_DAY = 1, C_WD = 2, C_N = 3, C_S0 = 4, C_NOTE = 4 + nS;
    ws.getColumn(C_DAY).width = 12; ws.getColumn(C_WD).width = 6; ws.getColumn(C_N).width = 7;
    for (let i = 0; i < nS; i++) ws.getColumn(C_S0 + i).width = 9;
    ws.getColumn(C_NOTE).width = 14;
    const font = { name: 'Yu Gothic', size: 11 };

    ws.getCell(1, 1).value = o.company || '';
    ws.getCell(1, 1).font = { ...font, bold: true };
    ws.getCell(2, 1).value = cfg.year; ws.getCell(2, 2).value = '年'; ws.getCell(2, 3).value = cfg.month; ws.getCell(2, 4).value = '月';
    for (let c = 1; c <= 4; c++) { ws.getCell(2, c).font = { ...font, bold: true }; ws.getCell(2, c).alignment = { horizontal: 'center' }; ws.getCell(2, c).border = { bottom: { style: 'medium' } }; }
    ws.getCell(4, 1).value = o.store || '';
    ws.getCell(4, 1).font = { ...font, bold: true };

    // 見出し
    const head = ['日', '曜日', '人員', ...staff.map((s) => s.name), '備考'];
    head.forEach((h, i) => {
      const c = ws.getCell(6, i + 1);
      c.value = h; c.font = { ...font, bold: true }; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; c.border = box;
    });
    ws.getRow(6).height = 30;

    const R0 = 7;
    const sL = col(C_S0), sR = col(C_S0 + nS - 1);
    for (let d = 1; d <= days; d++) {
      const r = R0 + d - 1;
      const w = E.weekdayOf(cfg.year, cfg.month, d);
      const red = w === 0 || E.isHoliday(cfg, d) || E.isClosed(cfg, d);
      const color = red ? RED : w === 6 ? SAT : 'FF000000';
      const dc = ws.getCell(r, C_DAY); dc.value = d; dc.font = { ...font, bold: true, color: { argb: color } };
      const wc = ws.getCell(r, C_WD); wc.value = WD[w]; wc.font = { ...font, color: { argb: color } };
      // 人員 = 早・中・遅の人数
      const nc = ws.getCell(r, C_N);
      let have = 0;
      staff.forEach((s) => { if (schedule[s.id][d]) have++; });
      nc.value = { formula: `COUNTIF(${sL}${r}:${sR}${r},"早")+COUNTIF(${sL}${r}:${sR}${r},"中")+COUNTIF(${sL}${r}:${sR}${r},"遅")`, result: have };
      const need = Object.values(E.demandOf(cfg, d)).reduce((a, x) => a + x, 0);
      nc.font = { ...font, color: { argb: have < need ? RED : 'FF000000' } };
      staff.forEach((s, i) => {
        const c = ws.getCell(r, C_S0 + i);
        const v = schedule[s.id][d];
        const t = v && E.shiftById(cfg, v);
        const rq = (requests[s.id] || {})[d] || '';
        const paid = (o.paidMarks && o.paidMarks[s.id] && o.paidMarks[s.id][d]);
        if (t) { c.value = t.short; c.font = font; }
        else if (paid) { c.value = '有休'; c.font = font; }
        else {
          c.value = '休';
          c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BLUE } };
          // 本人の休み希望は赤字
          c.font = { ...font, color: { argb: E.isOff(rq) ? RED : 'FF000000' } };
        }
      });
      const note = ws.getCell(r, C_NOTE); note.value = (o.notes || {})[d] || (E.isClosed(cfg, d) ? '店休日' : '');
      note.font = font;
      for (let c = 1; c <= C_NOTE; c++) {
        const cell = ws.getCell(r, c);
        cell.border = box;
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      }
    }
    const RL = R0 + days - 1;
    // 合計の行
    // 表に書いた文字を数える(Excel で開く前でも数字が見えるよう、計算結果も入れておく)
    const cnt = (c, words) => { let n = 0; for (let r = R0; r <= RL; r++) if (words.includes(ws.getCell(r, c).value)) n++; return n; };
    const sumRows = [
      ['勤務日数', (L) => `COUNTIF(${L}${R0}:${L}${RL},"早")+COUNTIF(${L}${R0}:${L}${RL},"中")+COUNTIF(${L}${R0}:${L}${RL},"遅")`],
      ['休日数', (L) => `COUNTIF(${L}${R0}:${L}${RL},"休")`],
      ['有休日数', (L) => `COUNTIF(${L}${R0}:${L}${RL},"有休")`],
    ];
    sumRows.forEach(([label, f], k) => {
      const r = RL + 1 + k;
      ws.getCell(r, C_DAY).value = label;
      ws.mergeCells(r, C_DAY, r, C_WD);
      if (k === 0) {
        let tot = 0; for (let rr = R0; rr <= RL; rr++) tot += (ws.getCell(rr, C_N).value || {}).result || 0;
        ws.getCell(r, C_N).value = { formula: `SUM(${col(C_N)}${R0}:${col(C_N)}${RL})`, result: tot };
      }
      const words = [['早', '中', '遅'], ['休'], ['有休']][k];
      staff.forEach((s, i) => { ws.getCell(r, C_S0 + i).value = { formula: f(col(C_S0 + i)), result: cnt(C_S0 + i, words) }; });
      for (let c = 1; c <= C_NOTE - 1; c++) { const cell = ws.getCell(r, c); cell.font = { ...font, bold: k === 0 }; cell.alignment = { horizontal: 'center' }; cell.border = box; }
    });
    // 早・中・遅の回数
    const r1 = RL + 5;
    cfg.shiftTypes.forEach((t, k) => {
      const r = r1 + k;
      const lab = ws.getCell(r, C_WD); lab.value = t.short;
      const L = (c) => col(c);
      let all = 0;
      staff.forEach((s, i) => { const n = cnt(C_S0 + i, [t.short]); all += n; ws.getCell(r, C_S0 + i).value = { formula: `COUNTIF(${L(C_S0 + i)}${R0}:${L(C_S0 + i)}${RL},"${t.short}")`, result: n }; });
      ws.getCell(r, C_N).value = { formula: `COUNTIF(${sL}${R0}:${sR}${RL},"${t.short}")`, result: all };
      for (let c = C_WD; c <= C_NOTE - 1; c++) { const cell = ws.getCell(r, c); cell.font = font; cell.alignment = { horizontal: 'center' }; cell.border = box; }
    });
    if (o.footerLabels) o.footerLabels.forEach((txt, k) => { ws.getCell(r1 + k, C_DAY).value = txt; ws.getCell(r1 + k, C_DAY).font = font; });
    ws.pageSetup = { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 1 };
    return wb;
  }

  root.ShiftXlsx = { buildWorkbook };
  if (typeof module === 'object' && module.exports) module.exports = root.ShiftXlsx;
})(typeof self !== 'undefined' ? self : this);
