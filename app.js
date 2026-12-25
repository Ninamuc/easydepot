/* EasyDepot – Oberfläche */
(function () {
  'use strict';
  const P = window.EasyParser, E = window.EasyEngine;
  const $app = document.getElementById('app');
  const KEY = 'easydepot.v1';

  // ---------- Speicher (bleibt auf diesem Gerät) ----------
  let storageOk = true;
  const emptyData = () => ({ snapshots: [], depotMeta: {}, trades: [], files: {} });
  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      return raw ? { ...emptyData(), ...JSON.parse(raw) } : emptyData();
    } catch (e) { storageOk = false; return emptyData(); }
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state.data)); storageOk = true; }
    catch (e) { storageOk = false; }
  }

  const state = {
    data: load(),
    view: { name: 'home' },
    chartMode: 'value',
    chartDepot: 'all',
    sort: 'value',
    pending: [],
  };

  // ---------- Format ----------
  const fmtEur = (x, d = 0) => (x == null ? '–' : x.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d }) + ' €');
  const fmtNum = (x, d = 2) => (x == null ? '–' : x.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const fmtPct = (x, d = 2) => (x == null ? '–' : (x > 0 ? '+' : x < 0 ? '−' : '±') + Math.abs(x * 100).toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d }) + ' %');
  const fmtSignedEur = (x) => (x == null ? '' : (x > 0 ? '+' : x < 0 ? '−' : '±') + Math.abs(x).toLocaleString('de-DE', { maximumFractionDigits: 0 }) + ' €');
  const fmtDate = (iso) => (iso ? new Date(iso + 'T12:00').toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '–');
  const fmtDateShort = (iso) => new Date(iso + 'T12:00').toLocaleDateString('de-DE', { day: '2-digit', month: 'short' });
  const cls = (x) => (x == null || Math.abs(x) < 0.00005 ? 'neutral' : x > 0 ? 'up' : 'down');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- PDF lesen ----------
  async function pdfLines(buf) {
    if (!window.pdfjsLib) throw new Error('Der PDF-Leser konnte nicht geladen werden. Besteht eine Internetverbindung?');
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    const doc = await pdfjsLib.getDocument({ data: buf.slice(), verbosity: 0 }).promise;
    return P.readDocument(doc, pdfjsLib.OPS);
  }

  // Fingerabdruck einer Datei: so erkennt die App PDFs wieder, die sie schon gelesen hat
  async function fileHash(buf) {
    try {
      const h = await crypto.subtle.digest('SHA-256', buf);
      return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch (e) { return null; }
  }
  // Schon gelesen? Unbekannte PDFs werden erneut versucht, sobald die App neue PDF-Arten kann.
  function alreadyRead(hash) {
    const k = hash && state.data.files[hash];
    return !!k && (k.kind !== 'unknown' || k.v === P.VERSION);
  }
  function rememberFile(hash, fileName, kind) {
    if (hash) state.data.files[hash] = { name: fileName, kind, v: P.VERSION, at: new Date().toISOString().slice(0, 10) };
  }

  // Mehrere PDFs auf einmal: bekannte werden übersprungen, Abrechnungen gesammelt bestätigt
  async function handleFiles(files, opts = {}) {
    const list = [...files].filter((f) => /\.(pdf|csv|plist)$/i.test(f.name) || f.type === 'application/pdf' || f.type === 'text/csv');
    if (!list.length) return { added: 0, open: 0 };
    if (!opts.auto) showSheet(`<h2>${list.length === 1 ? 'Datei wird' : list.length + ' Dateien werden'} gelesen …</h2><p class="muted small">${esc(list.map((f) => f.name).join(', '))}</p>`);
    const results = [], trades = [];
    let known = 0;
    for (const f of list) {
      let hash = null;
      try {
        const buf = new Uint8Array(await f.arrayBuffer());
        hash = await fileHash(buf);
        if (alreadyRead(hash)) { known++; continue; }
        let r;
        if (/\.plist$/i.test(f.name)) {
          const text = new TextDecoder('utf-8').decode(buf);
          const list = P.isMoneyMoneyPlist(text) ? P.parseMoneyMoneyPlist(text) : [];
          if (!list.length) throw new Error('In dieser MoneyMoney-Datei steht kein Depot.');
          list.forEach((x) => { x.fileName = f.name; x.hash = hash; results.push(x); });
          continue;
        }
        if (/\.csv$/i.test(f.name) || f.type === 'text/csv') {
          const text = new TextDecoder('utf-8').decode(buf);
          r = P.isMoneyMoneyCsv(text) ? P.parseMoneyMoneyCsv(text) : { kind: 'error', error: 'Diese CSV-Datei kenne ich nicht. EasyDepot liest den Depot-Export aus MoneyMoney.' };
          if (r.needsDepot) r.stem = csvStem(f.name);
        } else {
          const input = await pdfLines(buf);
          r = input.lines.length > 20 ? P.parse(input) : { kind: 'error', error: 'Im PDF ist kein lesbarer Text, nur Bilder. Bitte beim Drucken „Als PDF sichern“ verwenden, nicht PDF24 oder Microsoft Print to PDF.' };
        }
        r.fileName = f.name; r.hash = hash;
        (r.kind === 'trade' ? trades : results).push(r);
      } catch (e) {
        results.push({ kind: 'error', fileName: f.name, hash, error: e.message || String(e) });
      }
    }
    results.sort((a, b) => (a.needsDepot ? 1 : 0) - (b.needsDepot ? 1 : 0) || ((a.date || '') < (b.date || '') ? -1 : 1)); // PDFs zuerst: daran erkennt die App das Depot
    state.auto = !!opts.auto;
    if (opts.auto) return autoAccept(trades, results);
    state.pending = (trades.length ? [{ kind: 'trades', items: trades.sort((a, b) => (a.date < b.date ? 1 : -1)) }] : []).concat(results);
    state.knownCount = known;
    if (!state.pending.length) {
      showSheet(`<h2>Nichts Neues</h2><p>${known === 1 ? 'Diese Datei ist' : `Alle ${known} Dateien sind`} schon eingelesen.</p>
        <div class="actions"><button data-act="close">OK</button></div>`);
      return;
    }
    renderPending();
  }

  function storeIfClear(r) {
    if (r.kind !== 'snapshot' || !r.checks.every((c) => c.ok)) return false;
    if (r.needsDepot) { const id = guessSlot(r); if (!id) return false; assignSlot(r, id); }
    storeSnapshot(r);
    return true;
  }
  // Automatisch aus OneDrive: Eindeutiges sofort übernehmen, nur Unklares nachfragen
  function autoAccept(trades, results) {
    let added = 0;
    const okTrades = trades.filter((t) => t.checks.every((c) => c.ok));
    if (okTrades.length) { addTrades(okTrades); added += okTrades.length; }
    const open = trades.filter((t) => !okTrades.includes(t));
    const rest = [];
    for (const r of results) {
      if (storeIfClear(r)) added++; else if (r.kind === 'unknown') rememberFile(r.hash, r.fileName, 'unknown'); // Kontoauszüge, Dividenden …: still überspringen
      else if (r.kind !== 'error') rest.push(r);
    }
    save();
    state.pending = (open.length ? [{ kind: 'trades', items: open }] : []).concat(rest);
    if (state.pending.length) renderPending(); else render();
    return { added, open: state.pending.length, failed: results.filter((r) => r.kind === 'error').map((r) => r.fileName) };
  }

  // MoneyMoney-Export: Bank steht nicht in der Datei. Zuordnung über frühere Wahl (Dateiname ohne Datum) oder gleiche ISINs.
  const csvStem = (name) => name.replace(/\.csv$/i, '').replace(/[\d_\-\s.]+$/, '').toLowerCase();
  const snapSlot = (s) => (s.source === 'mywealth' || /mywealth/i.test(s.bank || '') ? 'mywealth' : /hypo|hvb|unicredit/i.test(s.bank || '') ? 'hvb' : /\bING\b|ing-diba/i.test(s.bank || '') ? 'ing' : null);
  function guessSlot(r) {
    const map = state.data.csvMap || {};
    if (map[r.stem]) return map[r.stem];
    const isins = new Set(r.positions.map((p) => p.isin));
    let best = null, bestShare = 0.5;
    for (const id of ['ing', 'hvb', 'mywealth']) {
      const snaps = state.data.snapshots.filter((s) => !s.demo && snapSlot(s) === id).sort((a, b) => (a.date < b.date ? 1 : -1));
      if (!snaps.length) continue;
      const share = snaps[0].positions.filter((p) => isins.has(p.isin)).length / Math.max(snaps[0].positions.length, isins.size);
      if (share > bestShare) { best = id; bestShare = share; }
    }
    return best;
  }
  function assignSlot(r, id) {
    const prev = state.data.snapshots.filter((s) => !s.demo && snapSlot(s) === id).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
    const hvbTrade = state.data.trades.find((t) => !t.demo && /hypo|hvb|unicredit/i.test(t.bank || '') && t.depotNr);
    const base = { ing: { bank: 'ING', custodian: 'ING-DiBa', depotId: 'ing' },
      hvb: { bank: 'HypoVereinsbank', depotId: 'hvb' + (hvbTrade ? '-' + hvbTrade.depotNr : ''), depotNr: hvbTrade?.depotNr || null },
      mywealth: { bank: 'myWealth', custodian: 'DAB BNP Paribas', depotId: 'mywealth' } }[id];
    Object.assign(r, base, prev ? { bank: prev.bank, custodian: prev.custodian, depotId: prev.depotId, depotNr: prev.depotNr } : {});
    // Kategorie (Aktien, Gold …) aus früheren Ständen übernehmen, die CSV hat keine
    const cat = new Map();
    state.data.snapshots.filter((s) => !s.demo && snapSlot(s) === id).forEach((s) => s.positions.forEach((p) => { if (p.category) cat.set(p.isin, p.category); }));
    r.positions.forEach((p) => { if (!p.category && cat.has(p.isin)) p.category = cat.get(p.isin); });
    delete r.needsDepot; delete r.guess;
    state.data.csvMap = { ...(state.data.csvMap || {}), [r.stem]: id };
  }

  function renderPending() {
    const r = state.pending[0];
    if (!r) { closeSheet(); render(); return; }
    const more = state.pending.length > 1 ? `<span class="muted small">noch ${state.pending.length - 1} weitere</span>` : '';
    const knownNote = state.knownCount ? `<p class="muted small">${state.knownCount} ${state.knownCount === 1 ? 'PDF war' : 'PDFs waren'} schon eingelesen und ${state.knownCount === 1 ? 'wurde' : 'wurden'} übersprungen.</p>` : '';
    state.knownCount = 0;
    if (r.kind === 'trades') {
      const have = new Set(state.data.trades.map((t) => t.id));
      const rows = r.items.map((t) => {
        const ok = t.checks.every((c) => c.ok);
        return `<div class="tx">
          <div class="d">${fmtDate(t.date)}</div>
          <div><span class="pill ${t.qty > 0 ? 'new' : 'neutral'}">${esc(t.type)}</span> ${esc(t.name)}</div>
          <div class="a">${fmtEur(Math.abs(t.value || 0), 2)}</div>
          <div class="x">${tradeQty(t)} zu ${tradePrice(t)} · ${esc(t.bank)}${have.has(t.id) ? ' · <b>schon vorhanden, wird ersetzt</b>' : ''}${ok ? '' : ' · <span class="down">✗ Zahlen passen nicht zusammen</span>'}</div>
        </div>`;
      }).join('');
      showSheet(`<h2>${r.items.length === 1 ? '1 Abrechnung' : r.items.length + ' Abrechnungen'} erkannt</h2>
        ${knownNote}
        <p class="muted small">Einzelne Käufe und Verkäufe. Sie erscheinen beim Depot unter „Das hat sich geändert“ und „Letzte Bewegungen“.</p>
        <div class="section">${rows}</div>
        <div class="actions">${more}<button class="ghost" data-act="skip">Verwerfen</button><button data-act="accepttrades">Übernehmen</button></div>`);
      return;
    }
    if (r.kind !== 'snapshot') {
      const msg = r.kind === 'error' ? r.error : 'Diese Art von PDF kenne ich noch nicht. Bisher liest EasyDepot: die myWealth-Übersicht (Seite „Anlageziel“, gedruckt mit „Als PDF sichern“), die ING-Depotübersicht und den ING-Depotauszug, Kauf-/Verkaufsabrechnungen der HypoVereinsbank und Depot-Exporte (CSV) aus MoneyMoney.';
      showSheet(`<h2>Nicht erkannt</h2><p class="muted small">${esc(r.fileName)}</p>${knownNote}<p>${esc(msg)}</p>
        <div class="actions">${more}<button data-act="skip">OK</button></div>`);
      return;
    }
    if (r.needsDepot) r.guess = guessSlot(r);
    const allOk = r.checks.every((c) => c.ok);
    const depotPick = r.needsDepot ? `<tr><td>Depot</td><td><select id="slotpick">${r.guess ? '' : '<option value="">bitte wählen</option>'}${[['ing', 'ING'], ['hvb', 'HypoVereinsbank'], ['mywealth', 'myWealth']].map(([id, l]) => `<option value="${id}"${r.guess === id ? ' selected' : ''}>${l}</option>`).join('')}</select><div class="meta">aus MoneyMoney${r.guess ? ', erkannt' : ' – zu welchem Depot gehört die Datei?'}</div></td></tr>` : '';
    const exists = state.data.snapshots.some((s) => s.depotId === r.depotId && s.date === r.date);
    const checks = r.checks.map((c) => `<div class="check"><span class="i ${c.ok ? 'up' : 'down'}">${c.ok ? '✓' : '✗'}</span>
        <span>${esc(c.label)}${c.ok ? '' : ` – erwartet ${typeof c.expected === 'number' ? fmtEur(c.expected, 2) : esc(c.expected)}, gelesen ${typeof c.got === 'number' ? fmtEur(c.got, 2) : esc(c.got)}`}</span></div>`).join('');
    const warn = r.warnings.map((w) => `<div class="note">${esc(w)}</div>`).join('');
    showSheet(`
      <h2>${r.needsDepot ? 'Depot-Export erkannt' : esc(r.bank) + ' erkannt'}</h2>
      <p class="muted small">${esc(r.fileName)}</p>
      ${knownNote}
      <table>
        <tr><td>Stand</td><td>${fmtDate(r.date)}</td></tr>
        ${depotPick || `<tr><td>Depot</td><td>${esc(r.depotNr || '–')}${r.custodian ? `<div class="meta">${esc(r.custodian)}</div>` : ''}</td></tr>`}
        <tr><td>Positionen</td><td>${r.positions.length}</td></tr>
        <tr><td>Wertpapiere</td><td>${fmtEur(r.securitiesTotal, 2)}</td></tr>
        ${r.cash?.length ? `<tr><td>Konto</td><td>${fmtEur(r.cashTotal, 2)}</td></tr>` : ""}
        <tr><td><b>Gesamt</b></td><td><b>${fmtEur(r.total, 2)}</b></td></tr>
        ${r.history ? `<tr><td>Verlauf</td><td>${r.history.points.length} Werte seit ${fmtDate(r.history.points[0].date)}<div class="meta">aus dem Diagramm der Seite zurückgerechnet, ca.</div></td></tr>` : ''}
        ${r.transactions?.length ? `<tr><td>Bewegungen</td><td>${r.transactions.length}${r.transactionsInfo ? ` von ${r.transactionsInfo.total}` : ''}</td></tr>` : ''}
        ${r.plan ? `<tr><td>Investmentplan</td><td>${r.plan.startAmount ? fmtEur(r.plan.startAmount) + ' ab ' + fmtDate(r.plan.startDate) : ''}${r.plan.targetReturn != null ? `<div class="meta">Ziel ${fmtNum(r.plan.targetReturn * 100, 1)} % pro Jahr</div>` : ''}</td></tr>` : ''}
      </table>
      <div class="section">${checks}</div>
      ${warn}
      ${exists ? '<div class="note">Für diesen Tag gibt es schon einen Stand. Er wird ersetzt.</div>' : ''}
      ${allOk ? '' : '<div class="note">Die Summen stimmen nicht. Bitte nur übernehmen, wenn du weißt, warum.</div>'}
      <div class="actions">${more}<button class="ghost" data-act="skip">Verwerfen</button><button data-act="accept">Übernehmen</button></div>`);
  }

  function acceptPending() {
    const r = state.pending[0];
    if (r.needsDepot) {
      const id = document.getElementById('slotpick')?.value;
      if (!id) { alert('Bitte zuerst das Depot wählen.'); return; }
      assignSlot(r, id);
    }
    state.pending.shift();
    storeSnapshot(r);
    // nach einer Zuordnung sind weitere Dateien desselben Depots eindeutig: nicht noch einmal fragen
    if (state.auto) state.pending = state.pending.filter((x) => !storeIfClear(x));
    save();
    renderPending();
  }
  function storeSnapshot(r) {
    const { checks, warnings, kind, stem, guess, needsDepot, ...snap } = r;
    snap.id = snap.depotId + '@' + snap.date;
    snap.importedAt = new Date().toISOString();
    rememberFile(r.hash, r.fileName, 'snapshot');
    // echte Daten ersetzen die Beispieldaten
    state.data.snapshots = state.data.snapshots.filter((s) => s.id !== snap.id && !s.demo).concat([snap]);
    state.data.trades = state.data.trades.filter((t) => !t.demo);
    thinOut(snap.depotId);
  }
  // Tägliche MoneyMoney-Stände: nach 40 Tagen reicht einer pro Woche, sonst wird der Speicher des Browsers voll
  function thinOut(depotId) {
    const old = new Date(Date.now() - 40 * 864e5).toISOString().slice(0, 10);
    const week = (s) => Math.floor(new Date(s.date) / (7 * 864e5));
    const mine = state.data.snapshots.filter((s) => s.depotId === depotId && s.source === 'moneymoney' && s.date < old);
    const keep = new Map();
    for (const s of mine) { const k = keep.get(week(s)); if (!k || k.date < s.date) keep.set(week(s), s); }
    const drop = new Set(mine.filter((s) => keep.get(week(s)) !== s).map((s) => s.id));
    if (drop.size) state.data.snapshots = state.data.snapshots.filter((s) => !drop.has(s.id));
  }
  function acceptTrades() {
    const r = state.pending.shift();
    addTrades(r.items);
    save();
    renderPending();
  }
  function addTrades(items) {
    const ids = new Set(items.map((t) => t.id));
    const add = items.map(({ checks, warnings, kind, ...t }) => { rememberFile(t.hash, t.fileName, 'trade'); return t; });
    state.data.trades = state.data.trades.filter((t) => !ids.has(t.id) && !t.demo).concat(add);
    state.data.snapshots = state.data.snapshots.filter((s) => !s.demo);
  }
  // Verworfen oder nicht erkannt: merken, damit "alle auswählen" nicht jedes Mal nachfragt
  function skipPending() {
    const r = state.pending.shift();
    if (r) {
      if (r.kind === 'trades') r.items.forEach((t) => rememberFile(t.hash, t.fileName, 'discarded'));
      else rememberFile(r.hash, r.fileName, r.kind === 'snapshot' ? 'discarded' : 'unknown');
      save();
    }
    renderPending();
  }
  const tradeQty = (t) => (t.nominal ? `${fmtNum(Math.abs(t.qty), 0)} € nominal` : `${fmtNum(Math.abs(t.qty), Math.abs(t.qty) % 1 ? 3 : 0)} Stück`);
  const fmtPrice = (x) => (x == null ? '–' : x.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 3 }));
  const tradePrice = (t) => (t.pricePct ? `${fmtNum(t.price)} %` : `${fmtPrice(t.price)} ${t.priceCcy === 'EUR' || !t.priceCcy ? '€' : esc(t.priceCcy)}`);

  // ---------- Beispieldaten (erfunden) ----------
  // Zwei Stände im Abstand von 35 Tagen: dazwischen 2 Verkäufe, 1 neue Position, 1 Aufstockung
  // und eine Einzahlung von 100.000 €, die das Vermögen erhöht, aber nicht die Rendite.
  function makeDemo() {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const today = new Date();
    const iso = (d) => d.toISOString().slice(0, 10);
    const day = (n) => { const d = new Date(today); d.setDate(d.getDate() - n); return iso(d); };
    const r2 = (x) => Math.round(x * 100) / 100;
    const pos = (i, name, category, qty, price) => ({ isin: 'XX00DEMO000' + i, name, category, qty, price, priceCcy: 'EUR', value: r2(qty * price) });
    // Kursniveau: m[n] = Faktor n Tage vor heute (heute = 1)
    const m = [1];
    for (let n = 1; n <= 120; n++) m[n] = m[n - 1] / (1 + (rnd() - 0.47) * 0.008);
    const latestPos = [
      pos(0, 'Aktien Welt ETF', 'Aktienfonds', 4200, 98.4), pos(1, 'Aktien Europa ETF', 'Aktienfonds', 3100, 41.2),
      pos(3, 'Staatsanleihen Euro 2028', 'Rentenfonds', 2500, 101.3), pos(5, 'Mischfonds Ausgewogen', 'Mischfonds', 650, 176.0),
      pos(6, 'Gold-Zertifikat', 'Sonstige Zertifikate', 400, 104.5), pos(7, 'Aktien USA ETF', 'Aktienfonds', 600, 160.0),
    ];
    const trades = [
      { n: 25, type: 'Verkauf', p: pos(2, 'Schwellenländer Fonds', 'Aktienfonds', 900, 152.7 * m[25]) },
      { n: 20, type: 'Verkauf', p: pos(4, 'Geldmarkt Euro Fonds', 'Geldmarktfonds', 1800, 88.1 * m[20]) },
      { n: 10, type: 'Kauf', p: pos(7, 'Aktien USA ETF', 'Aktienfonds', 600, 160.0 * m[10]) },
      { n: 6, type: 'Kauf', p: pos(1, 'Aktien Europa ETF', 'Aktienfonds', 500, 41.2 * m[6]) },
    ];
    const DEPOSIT_DAY = 15, DEPOSIT = 100000;
    // Konto: Verkäufe bringen Geld, Käufe kosten Geld, die Einzahlung kommt von außen
    const cashAt = (n) => 25000 + (n < DEPOSIT_DAY ? DEPOSIT : 0)
      + trades.reduce((s, t) => (n < t.n ? s + (t.type === 'Verkauf' ? t.p.value : -t.p.value) : s), 0);
    // Wertpapiere: heutiger Bestand mit Kursniveau, vor einem Kauf ohne die gekaufte Menge, vor einem Verkauf mit der verkauften
    const secAt = (n) => {
      let s = latestPos.reduce((a, p) => a + p.value, 0) * m[n];
      for (const t of trades) if (n >= t.n) s += (t.type === 'Verkauf' ? 1 : -1) * t.p.value / m[t.n] * m[n];
      return s;
    };
    const points = [];
    for (let n = 120; n >= 0; n--) points.push({ date: day(n), securities: Math.round(secAt(n)), cash: Math.round(cashAt(n)), total: Math.round(secAt(n) + cashAt(n)) });
    const snap = (n, positions, transactions, history) => {
      const sec = positions.reduce((s, p) => s + p.value, 0), cash = r2(cashAt(n));
      positions.forEach((p) => (p.weight = r2((p.value / (sec + cash)) * 100)));
      return {
        demo: true, source: 'mywealth', bank: 'Beispiel', custodian: 'Beispielbank', depotId: 'demo', depotNr: '0000000000',
        id: 'demo@' + day(n), date: day(n), positions, cash: [{ name: 'Euro', ccy: 'EUR', value: cash, weight: 1 }],
        securitiesTotal: sec, cashTotal: cash, total: sec + cash, transactions, history,
        plan: { startDate: day(120), startAmount: 1000000, targetReturn: 0.045, horizonYears: 9, product: 'Beispiel-Vermögensverwaltung' },
      };
    };
    const P35 = 35;
    const prevPos = [
      pos(0, 'Aktien Welt ETF', 'Aktienfonds', 4200, 98.4 * m[P35]), pos(1, 'Aktien Europa ETF', 'Aktienfonds', 2600, 41.2 * m[P35]),
      pos(2, 'Schwellenländer Fonds', 'Aktienfonds', 900, 152.7 * m[P35]), pos(3, 'Staatsanleihen Euro 2028', 'Rentenfonds', 2500, 101.3 * m[P35]),
      pos(4, 'Geldmarkt Euro Fonds', 'Geldmarktfonds', 1800, 88.1 * m[P35]), pos(5, 'Mischfonds Ausgewogen', 'Mischfonds', 650, 176.0 * m[P35]),
      pos(6, 'Gold-Zertifikat', 'Sonstige Zertifikate', 400, 104.5 * m[P35]),
    ];
    const tx = trades.map((t) => ({ date: day(t.n), type: t.type, isin: t.p.isin, name: t.p.name, qty: t.type === 'Verkauf' ? -t.p.qty : t.p.qty, price: r2(t.p.price), priceCcy: 'EUR', amount: t.p.value }));
    const prev = snap(P35, prevPos, [], null);
    // Diagrammpunkt am Tag des ersten Stands an den exakten Stand angleichen
    const at35 = points.find((p) => p.date === prev.date);
    if (at35) { at35.securities = Math.round(prev.securitiesTotal); at35.total = Math.round(prev.total); }
    const latest = snap(0, latestPos, tx, { points, approx: true });
    return [prev, latest];
  }

  // ---------- Sheet ----------
  let sheetEl = null;
  function showSheet(html) {
    if (!sheetEl) {
      sheetEl = document.createElement('div');
      sheetEl.className = 'sheet-bg';
      sheetEl.addEventListener('click', (e) => { if (e.target === sheetEl && !state.pending.length) closeSheet(); });
      document.body.appendChild(sheetEl);
    }
    sheetEl.innerHTML = `<div class="card sheet">${html}</div>`;
  }
  function closeSheet() { if (sheetEl) { sheetEl.remove(); sheetEl = null; } }

  // ---------- Diagramm ----------
  // Interaktiv: Finger oder Maus über die Linie bewegen zeigt Datum und Wert.
  const charts = new Map();
  let chartSeq = 0;
  function chartBlock(points, mode) {
    const id = 'c' + (++chartSeq);
    charts.set(id, { points, mode });
    return `<div class="chart-wrap" data-chart="${id}">${chartSvg(points, mode)}<div class="tip" hidden></div></div>`;
  }
  function wireCharts() {
    document.querySelectorAll('[data-chart]').forEach((wrap) => {
      const c = charts.get(wrap.dataset.chart);
      const svg = wrap.querySelector('svg');
      if (!c || !svg || c.points.length < 2) return;
      const tip = wrap.querySelector('.tip');
      const cursor = svg.querySelector('.cursor');
      const dot = svg.querySelector('.cursor-dot');
      const geo = JSON.parse(svg.dataset.geo);
      const move = (ev) => {
        const r = svg.getBoundingClientRect();
        const sx = ((ev.clientX - r.left) / r.width) * geo.W;
        let best = 0, bd = Infinity;
        c.points.forEach((p, i) => { const d = Math.abs(geo.xs[i] - sx); if (d < bd) { bd = d; best = i; } });
        const p = c.points[best];
        const v = c.mode === 'value' ? p.value : p.index - 1;
        cursor.setAttribute('x1', geo.xs[best]); cursor.setAttribute('x2', geo.xs[best]); cursor.style.display = '';
        dot.setAttribute('cx', geo.xs[best]); dot.setAttribute('cy', geo.ys[best]); dot.style.display = '';
        tip.hidden = false;
        tip.innerHTML = `<b>${c.mode === 'value' ? fmtEur(p.value) : fmtPct(v)}</b><br>${fmtDate(p.date)}${p.approx ? ' · ca.' : ''}`;
        const px = (geo.xs[best] / geo.W) * r.width;
        tip.style.left = Math.min(Math.max(px - 70, 0), r.width - 140) + 'px';
      };
      const leave = () => { tip.hidden = true; cursor.style.display = 'none'; dot.style.display = 'none'; };
      svg.addEventListener('pointermove', move);
      svg.addEventListener('pointerdown', move);
      svg.addEventListener('pointerleave', leave);
    });
  }

  const isGap = (a, b) => new Date(b.date) - new Date(a.date) > 10 * 864e5;
  function chartSvg(points, mode) {
    const W = Math.round(Math.max(300, Math.min(1000, ($app.clientWidth || 960) - 40))), H = 260, L = 64, R = 16, T = 16, B = 30;
    if (!points.length) return '';
    const vals = points.map((p) => (mode === 'value' ? p.value : (p.index - 1)));
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (mode === 'perf') { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
    if (hi - lo < 1e-9) { const pad = mode === 'value' ? Math.max(hi * 0.02, 1) : 0.01; lo -= pad; hi += pad; }
    // Achse mit runden Werten (0 %, −1 %, −2 % …) statt krummer Randwerte
    const raw = (hi - lo) / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 5, 10].map((k) => k * mag).find((k) => k >= raw * 0.999);
    const n0 = Math.floor(lo / step + 1e-6), n1 = Math.ceil(hi / step - 1e-6);
    lo = n0 * step; hi = n1 * step;
    const t0 = new Date(points[0].date).getTime(), t1 = new Date(points[points.length - 1].date).getTime();
    const x = (d) => (points.length === 1 ? (L + W - R) / 2 : L + ((new Date(d).getTime() - t0) / (t1 - t0)) * (W - L - R));
    const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    const grid = [];
    const dMio = step < 1e4 ? 3 : 2, dPct = step >= 0.00999 ? 0 : step >= 0.000999 ? 1 : 2;
    for (let k = n0; k <= n1; k++) {
      const v = k * step;
      const lbl = mode === 'value' ? (Math.abs(v) >= 1e6 ? (v / 1e6).toLocaleString('de-DE', { maximumFractionDigits: dMio }) + ' Mio.' : Math.round(v / 1000).toLocaleString('de-DE') + ' T') : fmtPct(v, dPct);
      grid.push(`<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${lbl}</text>`);
    }
    if (mode === 'perf') grid.push(`<line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" stroke="var(--muted)" stroke-dasharray="3 4"/>`);
    const xl = points.length === 1 ? [points[0]] : [points[0], points[Math.floor(points.length / 2)], points[points.length - 1]].filter((p, i, a) => a.indexOf(p) === i);
    const xlabels = xl.map((p, i) => `<text x="${x(p.date)}" y="${H - 8}" text-anchor="${i && i === xl.length - 1 ? 'end' : 'middle'}">${fmtDateShort(p.date)}</text>`).join('');
    const color = mode === 'perf' ? ((points[points.length - 1].index - 1) >= 0 ? 'var(--up)' : 'var(--down)') : 'var(--accent)';
    const val = (p) => (mode === 'value' ? p.value : p.index - 1);
    const xs = points.map((p) => +x(p.date).toFixed(1)), ys = points.map((p) => +y(val(p)).toFixed(1));
    const path = xs.map((px, i) => `${i ? 'L' : 'M'}${px},${ys[i]}`).join(' ');
    // Lücken über 10 Tage gestrichelt: dazwischen ist der Verlauf nicht bekannt
    const gap = (i) => i > 0 && isGap(points[i - 1], points[i]);
    const solid = xs.map((px, i) => `${i && !gap(i) ? 'L' : 'M'}${px},${ys[i]}`).join(' ');
    const dashed = xs.map((px, i) => (gap(i) ? `M${xs[i - 1]},${ys[i - 1]} L${px},${ys[i]}` : '')).join(' ').trim();
    const base = mode === 'perf' ? y(0) : H - B;
    const area = points.length > 1 ? `${path} L${xs[xs.length - 1]},${base} L${xs[0]},${base} Z` : '';
    // Punkte nur für exakte Stände aus PDFs; Diagrammwerte sind nur Linie
    const dots = points.map((p, i) => (p.approx ? '' : `<circle cx="${xs[i]}" cy="${ys[i]}" r="4.5" fill="var(--card)" stroke="${color}" stroke-width="2.5"/>`)).join('');
    const geo = JSON.stringify({ W, xs, ys });
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Verlauf" data-geo='${geo}'>
      ${grid.join('')}${xlabels}
      ${points.length > 1 ? `<path d="${area}" fill="${color}" opacity=".08"/><path d="${solid}" fill="none" stroke="${color}" stroke-width="2.25" stroke-linejoin="round"/>${dashed ? `<path d="${dashed}" fill="none" stroke="${color}" stroke-width="2.25" stroke-dasharray="5 5"/>` : ''}` : ''}
      ${dots}
      <line class="cursor" y1="${T}" y2="${H - B}" stroke="var(--muted)" stroke-dasharray="3 3" style="display:none"/>
      <circle class="cursor-dot" r="5" fill="${color}" style="display:none"/></svg>`;
  }

  // ---------- Bausteine ----------
  function changeChip(label, ch, emptyText) {
    if (!ch) return `<div class="chip"><div class="k">${label}</div><div class="v muted">–</div><div class="e">${emptyText}</div></div>`;
    const gain = ch.eur - ch.flow;
    return `<div class="chip"><div class="k">${label}</div><div class="v ${cls(ch.pct)}">${fmtPct(ch.pct)}</div>
      <div class="e">${gain >= 0 ? 'Gewinn' : 'Verlust'} ${fmtSignedEur(gain)}${flowText(ch.flow) ? `<br>dazu ${flowText(ch.flow)}` : ''}</div></div>`;
  }
  // Zeiträume mit Datum benennen: "seit Beginn" klingt nach "seit Kauf", gemeint ist der erste eingelesene Stand
  function periodChips(x, end) {
    const a = x.change30, b = x.changeStart;
    if (!b) return changeChip('Entwicklung', null, 'ab dem zweiten Stand');
    const recent = a && a.since !== b.since && (new Date(end) - new Date(a.since)) / 864e5 <= 45;
    return (recent ? changeChip(`Letzte 30 Tage (seit ${fmtDate(a.since)})`, a) : '') + changeChip(`Seit ${fmtDate(b.since)} (erste Daten)`, b);
  }
  // Ein-/Auszahlungen nur nennen, wenn sie ins Gewicht fallen (kleine Reste sind Rundung, Zinsen, Ausschüttungen)
  function flowText(flow) {
    if (!flow || Math.abs(flow) < 2000) return '';
    return flow > 0 ? `eingezahlt ${fmtSignedEur(flow)}` : `ausgezahlt ${fmtSignedEur(flow)}`;
  }
  const pill = (x) => `<span class="pill ${cls(x)}">${fmtPct(x)}</span>`;
  const daysAgo = (iso) => Math.round((Date.now() - new Date(iso + 'T12:00').getTime()) / 864e5);

  // Kurz: was hat sich seit dem letzten PDF geändert?
  function changeSummary(c) {
    if (!c) return '';
    const parts = [];
    if (c.sold.length) parts.push(`${c.sold.length} verkauft`);
    if (c.added.length) parts.push(`${c.added.length} neu`);
    if (c.more.length) parts.push(`${c.more.length} aufgestockt`);
    if (c.less.length) parts.push(`${c.less.length} reduziert`);
    if (flowText(c.flow)) parts.push(flowText(c.flow));
    return parts.join(' · ');
  }
  function changesBlock(d) {
    const c = d.changes;
    if (!c) return '';
    const posVal = (p) => fmtEur(p.value);
    const group = (title, list, pillCls, detail) => !list.length ? '' : `
      <div class="chg-group"><div class="chg-h"><span class="pill ${pillCls}">${title}</span></div>
        ${list.map((p) => `<div class="chg-row"><div class="nm">${esc(p.name)}</div><div class="meta">${detail(p)}</div></div>`).join('')}</div>`;
    const nothing = !c.sold.length && !c.added.length && !c.more.length && !c.less.length;
    return `<section class="card section changes">
      <h2>Das hat sich geändert <span class="muted small">${fmtDate(c.since)} → ${fmtDate(c.until)}</span></h2>
      ${flowText(c.flow) ? `<div class="flow"><b>${flowText(c.flow).replace(/^./, (x) => x.toUpperCase())}</b> – steckt im Vermögen, zählt aber nicht als Gewinn.</div>` : ''}
      ${nothing ? '<p class="muted">Keine Käufe oder Verkäufe.</p>' : ''}
      ${group('Verkauft', c.sold, 'down', (p) => p.trade ? `${tradeQty(p.trade)} zu ${tradePrice(p.trade)} am ${fmtDateShort(p.trade.date)}` : `zuletzt ${posVal(p)} wert`)}
      ${group('Neu gekauft', c.added, 'new', (p) => `${fmtNum(p.qty, p.qty % 1 ? 2 : 0)} Stück · heute ${posVal(p)}${p.trade ? ` · gekauft ${fmtDateShort(p.trade.date)}` : ''}`)}
      ${group('Aufgestockt', c.more, 'up', (p) => `+${fmtNum(p.dq, p.dq % 1 ? 2 : 0)} Stück · jetzt ${posVal(p)}`)}
      ${group('Reduziert', c.less, 'neutral', (p) => `−${fmtNum(-p.dq, p.dq % 1 ? 2 : 0)} Stück · jetzt ${posVal(p)}`)}
    </section>`;
  }
  // Liste einzelner Abrechnungen (z. B. HVB)
  function tradeList(list) {
    return list.map((t) => `<div class="tx">
      <div class="d">${fmtDate(t.date)}</div>
      <div><span class="pill ${t.qty > 0 ? 'new' : 'neutral'}">${esc(t.type)}</span> ${esc(t.name)}</div>
      <div class="a">${t.value != null ? fmtEur(Math.abs(t.value)) : t.amount != null ? fmtEur(Math.abs(t.amount)) : ''}</div>
      <div class="x">${tradeQty(t)} zu ${tradePrice(t)}</div></div>`).join('');
  }

  // Anleitung: wie die PDFs vom Handy in die App kommen
  function showHowto() {
    showSheet(`<h2>So kommen die Daten in die App</h2>
      <div class="howto-steps">
        <p><b>Einmal einrichten</b></p>
        <ol>
          <li>Oben auf <b>Mit OneDrive verbinden</b> tippen und bei Microsoft anmelden.</li>
          <li><b>Nur falls EasyDepot noch nicht als Symbol auf dem Home-Bildschirm liegt:</b> die Seite im Browser öffnen → Teilen-Symbol tippen (Quadrat mit Pfeil nach oben; bei neueren iPhones erst unten rechts auf <b>•••</b>) → <b>Zum Home-Bildschirm</b>. Danach EasyDepot immer über dieses Symbol öffnen, dort bleiben die Daten gespeichert.</li>
        </ol>
        <p><b>Aktualisierung der Daten</b></p>
        <ol>
          <li><b>ING und HypoVereinsbank:</b> MoneyMoney auf dem Mac legt die Depots in den OneDrive-Ordner <b>EasyDepot</b>.</li>
          <li><b>myWealth:</b> am Computer die Seite <b>Anlageziel</b> öffnen, ganz nach unten scrollen, drucken → <b>Als PDF sichern</b> → in denselben Ordner legen.</li>
          <li>EasyDepot öffnen: Neue Dateien liest die App selbst ein. Mit <b>Jetzt prüfen</b> schaut sie sofort nach.</li>
        </ol>
        <p class="muted small">Ohne OneDrive: auf <b>Dateien einlesen</b> tippen und die Dateien auswählen. Schon gelesene überspringt die App.</p>
      </div>
      <div class="actions"><button data-act="close">Verstanden</button></div>`);
  }

  // ---------- Ansichten ----------
  function render() {
    charts.clear();
    renderInner();
    wireCharts();
    // auf dem Handy: gewählten Reiter sichtbar machen, falls die Leiste seitlich scrollt
    const tabs = document.querySelector('.tabs'), on = tabs && tabs.querySelector('.on');
    if (on && on.offsetLeft + on.offsetWidth > tabs.clientWidth) tabs.scrollLeft = on.offsetLeft - 8;
  }
  function renderInner() {
    const model = E.buildModel(state.data.snapshots, state.data.depotMeta, state.data.trades);
    if (!model.depots.length) {
      const s = state.view.name === 'slot' && slotList(model).find((x) => x.id === state.view.id);
      return s ? renderSlot(model, s) : renderStart(model);
    }
    if (state.view.name === 'depot') {
      const d = model.depots.find((x) => x.id === state.view.id);
      if (d) return renderDepot(model, d);
      state.view = { name: 'home' };
    }
    if (state.view.name === 'slot') {
      const s = slotList(model).find((x) => x.id === state.view.id);
      if (s && s.depot) return renderDepot(model, s.depot);
      if (s) return renderSlot(model, s);
      state.view = { name: 'home' };
    }
    if (state.view.name === 'manage') return renderManage(model);
    renderHome(model);
  }

  // Start ohne Daten: gleiche Struktur wie später, dazu Beispiel zum Ausprobieren
  function renderStart(m) {
    $app.innerHTML = `
      ${topBar()}
      ${depotTabs(m, 'home')}
      <div class="card empty">
        <h1>Alle Depots auf einen Blick</h1>
        <p>Lies die PDFs deiner Banken ein. EasyDepot rechnet aus, wie sich das Vermögen entwickelt – Käufe und Einzahlungen zählen dabei nicht als Gewinn.</p>
        <div class="actions" style="justify-content:center">
          <button data-act="pick">Dateien einlesen</button>
          <button class="soft" data-act="demo">Beispiel ansehen</button>
        </div>
        <p class="muted small" style="margin-top:10px">„Beispiel ansehen“ zeigt erfundene Zahlen, damit du alles ausprobieren kannst. Sie verschwinden, sobald du ein echtes PDF einliest.</p>
        ${m.looseTrades.length ? `<div class="note">${m.looseTrades.length} ${m.looseTrades.length === 1 ? 'Abrechnung' : 'Abrechnungen'} eingelesen – siehe Reiter HypoVereinsbank. Für den Depotwert fehlt noch eine Depotübersicht.</div>` : ''}
        ${C && C.configured() && !C.connected() ? '<p style="margin-top:14px"><button class="soft" data-act="cloudlogin">Mit OneDrive verbinden</button><br><span class="muted small">Dann liest EasyDepot neue Dateien aus OneDrive beim Öffnen selbst ein.</span></p>' : ''}
        <p style="margin-top:18px"><button class="ghost" data-act="howto">So kommen die Daten in die App ›</button></p>
      </div>
      ${privacyNote()}`;
  }

  function topBar(back) {
    return `<header class="top">
      ${back ? '<button class="ghost back" data-act="home">‹ Übersicht</button>' : '<div class="brand"><img src="icon.svg" alt=""><b>Easy<span>Depot</span></b></div>'}
      <button data-act="pick">Dateien einlesen</button></header>
      ${cloudLine()}
      ${state.data.snapshots.some((s) => s.demo) ? `<div class="note demo-bar"><span><b>Beispieldaten</b> – erfundene Zahlen zum Ausprobieren.</span><button class="ghost" data-act="undemo">Beispiel entfernen</button></div>` : ''}
      ${storageOk ? '' : '<div class="note" style="margin-bottom:12px">Dieser Browser erlaubt kein dauerhaftes Speichern. Die Daten gehen beim Schließen verloren – bitte „Sicherung speichern“ nutzen.</div>'}`;
  }
  function privacyNote() {
    return `<p class="privacy">Die PDFs werden nur auf diesem Gerät gelesen. Nichts wird hochgeladen.</p>`;
  }

  function renderHome(m) {
    const n = m.depots.length;
    const series = state.chartDepot === 'all' ? m.total : (m.depots.find((d) => d.id === state.chartDepot)?.series || m.total);
    const oldest = m.depots.reduce((a, d) => (d.latest.date < a ? d.latest.date : a), m.latestDate);
    $app.innerHTML = `
      ${topBar()}
      ${depotTabs(m, 'home')}
      <section class="card hero">
        <div class="label">Gesamtvermögen aller Depots · ${n} von ${slotList(m).length} erfasst · Stand ${fmtDate(m.latestDate)}</div>
        <div class="big">${fmtEur(m.value)}</div>
        <div class="chips">
          ${periodChips(m, m.latestDate)}
        </div>
        ${oldest < m.latestDate ? `<div class="note">Nicht alle Depots sind vom selben Tag. Ältester Stand: ${fmtDate(oldest)}.</div>` : ''}
        ${dueNote(m)}
      </section>

      ${m.depots.some((d) => changeSummary(d.changes)) ? `<section class="card section">
        <h2>Das hat sich geändert</h2>
        ${m.depots.filter((d) => changeSummary(d.changes)).map((d) => `
          <button class="chg-link" data-act="depot" data-v="${esc(d.id)}"><b>${esc(slotLabel(m, d))}</b><span>${esc(changeSummary(d.changes))}</span><span class="muted">›</span></button>`).join('')}
      </section>` : ''}

      <section class="card">
        <div class="row-between">
          <h2 style="margin:0">Verlauf</h2>
          ${modeSwitch()}
        </div>
        ${n > 1 ? `<div class="seg" style="margin-top:10px">${[['all', 'Alle'], ...m.depots.map((d) => [d.id, d.label])].map(([id, l]) => `<button class="${state.chartDepot === id ? 'on' : ''}" data-act="chartdepot" data-v="${esc(id)}">${esc(l)}</button>`).join('')}</div>` : ''}
        ${chartBlock(series, state.chartMode)}
        ${chartNote(series, m.approx)}
        ${series === m.total ? estimateNote(m) : ''}
      </section>

      <section class="section">
        <h2>Depots</h2>
        <div class="depots">
          ${slotList(m).map(({ depot: d, ...s }) => !d ? `
            <button class="card depot placeholder" data-act="slot" data-v="${esc(s.id)}">
              <div><div class="name">${esc(s.label)}</div><div class="sub">${esc(s.sub)}</div></div>
              <div><div class="val muted">–</div><div class="chg"><span class="pill neutral">Platzhalter</span></div></div>
              <div class="sub" style="grid-column:1 / -1">Lorem ipsum dolor sit amet, consectetur.</div>
            </button>` : `
            <button class="card depot" data-act="depot" data-v="${esc(d.id)}">
              <div><div class="name">${esc(s.label)}</div><div class="sub">${esc(d.custodian || '')}${d.depotNr ? ' · ' + esc(d.depotNr) : ''}</div></div>
              <div><div class="val">${fmtEur(d.value)}</div><div class="chg">${d.sinceBuy ? pill(d.sinceBuy.pct) + ' <span class="sub">seit Kauf</span>' : d.change30 || d.changeStart ? ((c) => pill(c.pct) + ` <span class="sub">seit ${fmtDateShort(c.since)}</span>`)(d.change30 || d.changeStart) : '<span class="pill neutral">1. Stand</span>'}</div></div>
              <div class="sub">Stand ${fmtDate(d.latest.date)}${daysAgo(d.latest.date) > 1 ? ` (vor ${daysAgo(d.latest.date)} Tagen)` : ''} · ${d.latest.positions.length} Positionen</div>
              <div class="sub" style="text-align:right">${fmtNum((d.value / m.value) * 100, 0)} % vom Gesamt</div>
              <div class="share"><i style="width:${(d.value / m.value) * 100}%"></i></div>
            </button>`).join('')}
        </div>
      </section>
      ${footerTools()}
      ${privacyNote()}`;
  }

  function renderDepot(m, d) {
    const rows = E.positionRows(d);
    const hasChange = !!d.prevSnap;
    // Kennt die Bank die Kaufkurse (ING), steht wie in deren App der Gewinn seit Kauf vorn
    const byCost = !!d.sinceBuy;
    const main = (r) => (byCost && r.buyPrice ? r.price / r.buyPrice - 1 : r.changePct ?? r.lastBuy?.pct);
    const sorters = {
      value: (a, b) => b.value - a.value,
      up: (a, b) => (main(b) ?? -9) - (main(a) ?? -9),
      down: (a, b) => (main(a) ?? 9) - (main(b) ?? 9),
    };
    rows.sort(sorters[state.sort] || sorters.value);
    const alloc = E.allocation(d.latest);
    const colors = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)', 'var(--c5)', 'var(--c6)'];
    const tx = E.depotTrades(d).slice(0, 15);
    const posMap = new Map(d.latest.positions.map((p) => [p.isin, p]));
    const anyBuy = rows.some((r) => r.lastBuy);

    const pl = d.plan;
    $app.innerHTML = `
      ${topBar()}
      ${depotTabs(m, d.id)}
      <section class="card hero">
        <div class="label">${esc(d.custodian || d.label)} · Depot ${esc(d.depotNr || '')} · Stand ${fmtDate(d.latest.date)}</div>
        <div class="big">${fmtEur(d.value)}</div>
        <div class="chips">
          ${d.sinceBuy ? `<div class="chip"><div class="k">Seit Kauf (heutige Positionen)</div><div class="v ${cls(d.sinceBuy.pct)}">${fmtPct(d.sinceBuy.pct)}</div><div class="e">${d.sinceBuy.eur >= 0 ? 'Gewinn' : 'Verlust'} ${fmtSignedEur(d.sinceBuy.eur)}</div></div>` : ''}
          ${periodChips(d, d.latest.date)}
          <div class="chip"><div class="k">Wertpapiere</div><div class="v">${fmtEur(d.latest.securitiesTotal)}</div><div class="e">${d.latest.positions.length} Positionen</div></div>
          ${d.latest.cash?.length ? `<div class="chip"><div class="k">Konto</div><div class="v">${fmtEur(d.latest.cashTotal)}</div><div class="e">${fmtNum((d.latest.cashTotal / d.value) * 100, 1)} % vom Depot</div></div>` : ""}
        </div>
        ${dueNote(m, d)}
      </section>

      ${changesBlock(d)}

      <section class="card">
        <div class="row-between">
          <h2 style="margin:0">Verlauf</h2>
          ${modeSwitch()}
        </div>
        ${chartBlock(d.series, state.chartMode)}
        ${chartNote(d.series, d.approx)}
      </section>

      ${pl ? `<section class="card section">
        <h2>Plan und Wirklichkeit</h2>
        <div class="plan">
          <div><div class="k">Laut Plan heute</div><div class="v">${fmtEur(pl.expected)}</div>
            <div class="e">${fmtEur(pl.startAmount)} ab ${fmtDate(pl.startDate)}, ${fmtNum(pl.targetReturn * 100, 1)} % pro Jahr</div></div>
          <div><div class="k">Tatsächlich</div><div class="v">${fmtEur(pl.actual)}</div>
            <div class="e">${fmtPct(pl.sinceStartPct)} gegenüber dem Startbetrag</div></div>
          <div><div class="k">Abstand zum Plan</div><div class="v ${cls(pl.gap)}">${fmtSignedEur(pl.gap)}</div>
            <div class="e">${pl.gap < 0 ? 'liegt unter dem Plan' : 'liegt über dem Plan'}</div></div>
        </div>
        <p class="muted small" style="margin:12px 0 0">Die Zielrendite gilt laut myWealth „nach Kosten und Steuern“ und ist ein Durchschnitt über ${fmtNum(pl.horizonYears || 0, 0)} Jahre. Nach ${pl.years < 1 ? Math.round(pl.years * 12) + ' Monaten' : fmtNum(pl.years, 1) + ' Jahren'} sagt der Abstand noch wenig. ${pl.flowSum ? `Seit dem Start ${flowText(pl.flowSum)} – im Plan und im Prozentwert berücksichtigt.` : 'Seit dem Start keine Ein- oder Auszahlung erkannt.'}
        ${pl.goalAmount ? `<br>Ziel im Plan: ${fmtEur(pl.goalAmount)} mit ${pl.goalAge} Jahren.` : ''}
        ${pl.product ? `<br>${esc(pl.product)}${pl.advisor ? ` · Betreuung: ${esc(pl.advisor)}` : ''}` : ''}</p>
      </section>` : ''}

      <section class="card section">
        <h2>Aufteilung</h2>
        <div class="alloc">${alloc.map((a, i) => `<i style="width:${a.share * 100}%;background:${colors[i % colors.length]}" title="${esc(a.label)}"></i>`).join('')}</div>
        <div class="legend">${alloc.map((a, i) => `<span><b style="background:${colors[i % colors.length]}"></b>${esc(a.label)} <span class="muted">${fmtNum(a.share * 100, a.share < 0.02 ? 1 : 0)} % · ${fmtEur(a.value)}</span></span>`).join('')}</div>
      </section>

      <section class="card section">
        <div class="row-between" style="margin-bottom:6px">
          <h2 style="margin:0">Positionen</h2>
          <div class="seg">
            <button class="${state.sort === 'value' ? 'on' : ''}" data-act="sort" data-v="value">Größte</button>
            <button class="${state.sort === 'up' ? 'on' : ''}" data-act="sort" data-v="up">Steigt</button>
            <button class="${state.sort === 'down' ? 'on' : ''}" data-act="sort" data-v="down">Fällt</button>
          </div>
        </div>
        ${!hasChange ? `<p class="muted small" style="margin:4px 0 8px">Erster Stand: Die Veränderung pro Position erscheint ab dem nächsten PDF.${anyBuy ? ' Bei kürzlich gekauften Positionen siehst du schon jetzt, wie sie sich seit dem Kauf entwickelt haben.' : ''}</p>` : ''}
        <table>
          <thead><tr><th>Wertpapier</th><th class="hide-sm">Stück</th><th class="hide-sm">Kurs</th><th>Wert</th><th class="hide-sm">Anteil</th><th>${hasChange && !byCost ? 'Seit ' + fmtDateShort(d.prevSnap.date) : 'Seit Kauf'}</th></tr></thead>
          <tbody>${rows.map((r) => `
            <tr>
              <td><div class="nm">${esc(r.name)}</div><div class="meta">${esc(r.isin || '')}${r.category ? ' · ' + esc(r.category) : ''}</div></td>
              <td class="hide-sm">${fmtNum(r.qty, r.qty % 1 ? 2 : 0)}</td>
              <td class="hide-sm">${fmtNum(r.price)} ${esc(r.priceCcy === 'EUR' ? '€' : r.priceCcy)}</td>
              <td>${fmtEur(r.value)}</td>
              <td class="hide-sm">${fmtNum(r.weight, 1)} %</td>
              <td>${byCost && r.buyPrice
                ? pill(main(r)) + (r.isNew ? '<div class="meta"><span class="pill new">neu</span></div>' : r.changePct != null ? `<div class="meta">seit ${fmtDateShort(d.prevSnap.date)} ${fmtPct(r.changePct, 1)}</div>` : '')
                : hasChange
                ? (r.isNew ? '<span class="pill new">neu</span>' : pill(r.changePct)) + (r.lastBuy ? `<div class="meta">seit Kauf ${fmtPct(r.lastBuy.pct, 1)}</div>` : '')
                : (r.lastBuy ? `${pill(r.lastBuy.pct)}<div class="meta">${r.lastBuy.date ? `Kauf ${fmtDateShort(r.lastBuy.date)} zu` : 'Einstand'} ${fmtPrice(r.lastBuy.price)} €</div>` : '<span class="muted">–</span>')}</td>
            </tr>`).join('')}</tbody>
        </table>
      </section>

      ${tx.length ? `<section class="card section">
        <h2>Letzte Bewegungen</h2>
        <p class="muted small" style="margin:-6px 0 6px">Was zuletzt gekauft und verkauft wurde – aus den Depot-PDFs und eingelesenen Abrechnungen.</p>
        ${tx.map((t) => {
          const isBuy = t.qty > 0 && /Kauf/i.test(t.type), isSell = t.qty < 0;
          const cur = posMap.get(t.isin);
          const since = (isBuy || isSell) && cur && t.price ? cur.price / t.price - 1 : null;
          return `<div class="tx">
            <div class="d">${fmtDate(t.date)}</div>
            <div><span class="pill ${isBuy ? 'new' : isSell ? 'neutral' : 'up'}">${esc(t.type)}</span> ${esc(t.name)}</div>
            <div class="a">${t.amount != null ? fmtEur(Math.abs(t.amount)) : ''}</div>
            <div class="x">${t.qty != null && (isBuy || isSell) ? `${fmtNum(Math.abs(t.qty), 0)} Stück zu ${fmtNum(t.price)} ${t.priceCcy === 'EUR' ? '€' : esc(t.priceCcy || '')}` : ''}${since != null ? ` · heute ${fmtNum(cur.price)} € (${fmtPct(since, 1)})` : ''}</div>
          </div>`;
        }).join('')}
      </section>` : ''}
      ${privacyNote()}`;
  }

  function renderManage(m) {
    const snaps = [...state.data.snapshots].sort((a, b) => (a.date < b.date ? 1 : -1));
    $app.innerHTML = `
      ${topBar(true)}
      <section class="card">
        <h2>Gespeicherte Stände</h2>
        <div class="snaplist">${snaps.map((s) => `
          <div class="s"><div><b>${esc(m.depots.find((d) => d.id === s.depotId)?.label || s.bank)}</b> · ${fmtDate(s.date)}
            <div class="muted small">${fmtEur(s.total)} · ${s.positions.length} Positionen · ${esc(s.fileName || '')}</div></div>
            <button class="danger" data-act="delsnap" data-v="${esc(s.id)}">Löschen</button></div>`).join('')}</div>
      </section>
      <section class="card section">
        <h2>Abrechnungen und gelesene PDFs</h2>
        <p class="muted small">${state.data.trades.filter((t) => !t.demo).length} einzelne Kauf-/Verkaufsabrechnungen gespeichert. Die App kennt ${Object.keys(state.data.files).length} PDFs und überspringt sie beim Einlesen.</p>
        <div class="actions" style="justify-content:flex-start">
          <button class="soft" data-act="forget">Gelesene PDFs vergessen</button>
          <button class="danger" data-act="deltrades">Abrechnungen löschen</button>
        </div>
      </section>
      ${cloudSection()}
      <section class="card section">
        <h2>Sicherung</h2>
        <p class="muted small">Die Daten liegen nur in diesem Browser auf diesem Gerät. Eine Sicherung ist eine kleine Datei, die du z. B. in iCloud ablegen und auf einem anderen Gerät wieder laden kannst.</p>
        <div class="actions" style="justify-content:flex-start">
          <button class="soft" data-act="backup">Sicherung speichern</button>
          <button class="soft" data-act="restore">Sicherung laden</button>
          <button class="danger" data-act="wipe">Alles löschen</button>
        </div>
      </section>`;
  }

  function modeSwitch() {
    return `<div class="seg" role="tablist">
      <button class="${state.chartMode === 'value' ? 'on' : ''}" data-act="mode" data-v="value">Vermögen €</button>
      <button class="${state.chartMode === 'perf' ? 'on' : ''}" data-act="mode" data-v="perf">Wertentwicklung %</button></div>`;
  }
  function estimateNote(m) {
    const t = m.estimates.map((e) => (e.before ? `${e.label}: vor dem ${fmtDate(e.before)} keine Daten, im Vermögen mit dem ersten Wert gezeichnet` : `${e.label}: zwischen ${fmtDate(e.from)} und ${fmtDate(e.to)} gleichmäßig verteilt (geschätzt)`));
    return t.length ? `<div class="chart-note">${t.map(esc).join('.<br>')}.</div>` : '';
  }
  function chartNote(series, approx) {
    if (series.length < 2) return '<div class="chart-note">Ab dem zweiten Stand entsteht hier eine Kurve. Er kommt mit den nächsten Daten.</div>';
    const what = state.chartMode === 'value'
      ? 'Vermögen in Euro, inklusive Ein- und Auszahlungen.'
      : 'Nur die Wertentwicklung: Käufe und Umschichtungen zählen hier nicht als Gewinn.';
    const src = approx ? ' Tageswerte aus dem myWealth-Diagramm zurückgerechnet (ca.), Punkte = exakte Stände aus PDFs.' : '';
    const gaps = series.some((p, i) => i && isGap(series[i - 1], p));
    const few = series.length < 4
      ? ` Bisher gibt es nur ${series.length} Stände (${series.map((p) => fmtDate(p.date)).join(', ')}). Die gestrichelte Linie verbindet sie nur, das Auf und Ab dazwischen fehlt.`
      : gaps ? ' Gestrichelt: dazwischen gibt es keine Daten.' : '';
    return `<div class="chart-note">${what}${src}${gaps ? few : ''}<br><span class="small">Zum Ablesen mit dem Finger über die Linie fahren.</span></div>`;
  }
  // Die drei Depots des Schwagers – feste Reihenfolge, auch wenn noch kein PDF da ist
  const SLOTS = [
    { id: 'ing', label: 'ING', sub: 'Direkt-Depot', match: (d) => /\bING\b|ing-diba/i.test(d.bank || ''), matchTrade: (t) => /\bING\b|ing-diba/i.test(t.bank || '') },
    { id: 'hvb', label: 'HypoVereinsbank', sub: 'Vermögensverwaltung', match: (d) => /hypo|hvb|unicredit/i.test(d.bank || ''), matchTrade: (t) => /hypo|hvb|unicredit/i.test(t.bank || '') },
    { id: 'mywealth', label: 'myWealth', sub: 'Deutsche Wertpapiertreuhand', match: (d) => d.latest.source === 'mywealth' || /mywealth/i.test(d.bank || '') },
  ];
  const LOREM = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.';
  function slotList(m) {
    const used = new Set();
    const list = SLOTS.map((s) => {
      const d = m.depots.find((x) => !used.has(x.id) && s.match(x)) || null;
      if (d) used.add(d.id);
      return { ...s, depot: d };
    });
    for (const d of m.depots) if (!used.has(d.id)) list.push({ id: d.id, label: d.label, sub: d.custodian || '', depot: d });
    return list;
  }
  const slotLabel = (m, d) => slotList(m).find((s) => s.depot === d)?.label || d.label;

  // Erinnerung: Stand älter als eine Woche (bei Beispieldaten nie)
  const DUE_DAYS = 7;
  function dueNote(m, only) {
    const due = (only ? [only] : m.depots).filter((d) => !d.latest.demo && daysAgo(d.latest.date) > DUE_DAYS);
    if (!due.length) return '';
    return `<div class="note due"><span>Zahlen nicht mehr ganz aktuell: ${due.map((d) => `${esc(slotLabel(m, d))} (Stand vor ${daysAgo(d.latest.date)} Tagen)`).join(', ')}</span>
      <button class="ghost" data-act="pick">Dateien einlesen</button></div>`;
  }

  // Wechsel zwischen "Alle Depots" und den einzelnen Depots – immer sichtbar
  function depotTabs(m, currentKey) {
    const items = [{ key: 'home', label: 'Alle Depots', val: fmtEur(m.value), act: 'home' }]
      .concat(slotList(m).map((s) => s.depot
        ? { key: s.depot.id, label: s.label, val: fmtEur(s.depot.value), act: 'depot', v: s.depot.id }
        : { key: 'slot:' + s.id, label: s.label, val: 'noch leer', act: 'slot', v: s.id, empty: true }));
    return `<nav class="tabs" aria-label="Depot wählen">${items.map((t) =>
      `<button class="${t.key === currentKey ? 'on' : ''} ${t.empty ? 'empty' : ''}" data-act="${t.act}" data-v="${esc(t.v || '')}">
        <span class="t">${esc(t.label)}</span><span class="tv">${esc(t.val)}</span></button>`).join('')}</nav>`;
  }

  function renderSlot(m, s) {
    const trades = m.looseTrades.filter((t) => s.matchTrade && s.matchTrade(t));
    if (trades.length) {
      $app.innerHTML = `
      ${topBar()}
      ${depotTabs(m, 'slot:' + s.id)}
      <section class="card hero">
        <div class="label">${esc(s.label)} · ${esc(s.sub)}</div>
        <div class="big muted">Depotwert fehlt noch</div>
        <p class="muted">Hier sind die eingelesenen Kauf- und Verkaufsabrechnungen. Für Depotwert, Verlauf und Positionen braucht die App zusätzlich eine Depotübersicht als PDF.</p>
      </section>
      <section class="card section">
        <h2>Käufe und Verkäufe</h2>
        ${tradeList(trades)}
      </section>
      ${footerTools()}
      ${privacyNote()}`;
      return;
    }
    $app.innerHTML = `
      ${topBar()}
      ${depotTabs(m, 'slot:' + s.id)}
      <section class="card hero">
        <div class="label">${esc(s.label)} · ${esc(s.sub)}</div>
        <div class="big muted">noch keine Daten</div>
        <p class="muted">${LOREM}</p>
        <div class="note">Platzhalter: Das Einlesen von ${esc(s.label)}-PDFs ist noch nicht eingebaut. Dafür brauche ich eine Depotübersicht als Beispiel-PDF.</div>
      </section>
      <section class="card section">
        <h2>Positionen</h2>
        <p class="muted">${LOREM} Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris.</p>
      </section>
      ${privacyNote()}`;
  }

  function footerTools() {
    return `<footer class="tools"><button class="ghost" data-act="howto">So kommen die Daten in die App</button><button class="ghost" data-act="manage">Stände & Sicherung</button></footer>`;
  }

  // ---------- OneDrive: beim Öffnen nach neuen Dateien schauen ----------
  const C = window.EasyCloud;
  const cloudCfg = () => (state.data.cloud = state.data.cloud || { folder: 'EasyDepot', seen: {} });
  let syncing = false;
  async function syncCloud(manual) {
    if (!C || !C.connected() || syncing || state.pending.length) return;
    const cfg = cloudCfg();
    syncing = true; state.cloudMsg = 'OneDrive wird geprüft …'; renderCloudLine();
    try {
      const items = (await C.listFolder(cfg.folder)).filter((it) => cfg.seen[it.id] !== it.modified && it.size < 30e6);
      const files = [];
      for (const it of items) files.push(await C.download(it));
      const res = files.length ? await handleFiles(files, { auto: true }) : { added: 0, open: 0 };
      items.forEach((it) => { if (!(res.failed || []).includes(it.name)) cfg.seen[it.id] = it.modified; });
      cfg.lastSync = new Date().toISOString();
      save();
      state.cloudMsg = res.added ? `OneDrive: ${res.added === 1 ? '1 neuer Stand' : res.added + ' neue Stände'} eingelesen` : manual ? 'OneDrive: nichts Neues' : '';
      if (res.added) toast(state.cloudMsg);
    } catch (e) {
      if (e.code === 'login' || C.needsLogin()) {
        // einmal pro Sitzung still neu anmelden (meist ohne Eingabe, Microsoft kennt das Gerät)
        if (!sessionStorage.getItem('easydepot.silent')) { sessionStorage.setItem('easydepot.silent', '1'); syncing = false; C.login(true); return; }
        state.cloudMsg = 'OneDrive: bitte kurz neu anmelden';
      } else state.cloudMsg = 'OneDrive: ' + (e.message || e);
    }
    syncing = false;
    if (!state.pending.length) render();
  }
  function cloudLine() {
    if (!C || !C.configured()) return '';
    if (!C.connected()) return '<div class="cloud-line" id="cloudline"><span>☁︎ Neue Dateien aus OneDrive automatisch einlesen</span><button class="ghost" data-act="cloudlogin">Mit OneDrive verbinden</button></div>';
    const cfg = cloudCfg();
    const relogin = C.needsLogin();
    const msg = state.cloudMsg || (cfg.lastSync ? `OneDrive geprüft ${new Date(cfg.lastSync).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : 'OneDrive verbunden');
    return `<div class="cloud-line${relogin ? ' warn' : ''}" id="cloudline"><span>☁︎ ${esc(msg)}</span>${relogin ? '<button class="ghost" data-act="cloudlogin">Neu anmelden</button>' : '<button class="ghost" data-act="cloudsync">Jetzt prüfen</button>'}</div>`;
  }
  function renderCloudLine() { const el = document.getElementById('cloudline'); if (el) el.outerHTML = cloudLine(); }
  function cloudSection() {
    if (!C) return '';
    const cfg = cloudCfg();
    if (!C.configured()) return `<section class="card section"><h2>OneDrive</h2><p class="muted small">Automatisches Einlesen aus OneDrive ist noch nicht eingerichtet.</p></section>`;
    return `<section class="card section">
      <h2>OneDrive</h2>
      ${C.connected()
        ? `<p class="muted small">Verbunden${C.account() ? ' als ' + esc(C.account()) : ''}. Beim Öffnen liest EasyDepot neue Dateien aus dem Ordner <b>${esc(cfg.folder)}</b> (nur lesen, es wird nichts hochgeladen).${cfg.lastSync ? ' Zuletzt geprüft: ' + new Date(cfg.lastSync).toLocaleString('de-DE') + '.' : ''}</p>
          <div class="actions" style="justify-content:flex-start"><button class="soft" data-act="cloudsync">Jetzt prüfen</button><button class="soft" data-act="cloudfolder">Ordner ändern</button><button class="danger" data-act="cloudlogout">Trennen</button></div>`
        : `<p class="muted small">Einmal anmelden: Danach schaut EasyDepot bei jedem Öffnen im OneDrive-Ordner <b>${esc(cfg.folder)}</b> nach neuen PDFs und Exporten und liest sie selbst ein. EasyDepot darf dort nur lesen.</p>
          <div class="actions" style="justify-content:flex-start"><button data-act="cloudlogin">Mit OneDrive verbinden</button><button class="soft" data-act="cloudfolder">Ordner ändern</button></div>`}
    </section>`;
  }
  let toastT = null;
  function toast(msg) {
    let el = document.getElementById('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; document.body.appendChild(el); }
    el.textContent = msg; el.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('on'), 4000);
  }

  // ---------- Aktionen ----------
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const v = b.dataset.v;
    switch (b.dataset.act) {
      case 'pick': document.getElementById('file').click(); break;
      case 'accept': acceptPending(); break;
      case 'skip': skipPending(); break;
      case 'accepttrades': acceptTrades(); break;
      case 'close': closeSheet(); render(); break;
      case 'howto': showHowto(); break;
      case 'deltrades':
        if (confirm('Alle eingelesenen Abrechnungen löschen?')) { state.data.trades = []; for (const [h, f] of Object.entries(state.data.files)) if (f.kind === 'trade') delete state.data.files[h]; save(); render(); }
        break;
      case 'forget':
        if (confirm('Liste der gelesenen PDFs leeren? Beim nächsten Einlesen fragt die App dann wieder bei jedem PDF nach.')) { state.data.files = {}; save(); render(); }
        break;
      case 'mode': state.chartMode = v; render(); break;
      case 'chartdepot': state.chartDepot = v; render(); break;
      case 'depot': state.view = { name: 'depot', id: v }; state.sort = 'value'; render(); window.scrollTo(0, 0); break;
      case 'home': state.view = { name: 'home' }; render(); window.scrollTo(0, 0); break;
      case 'slot': state.view = { name: 'slot', id: v }; render(); window.scrollTo(0, 0); break;
      case 'demo': state.data.snapshots = state.data.snapshots.filter((s) => !s.demo).concat(makeDemo()); save(); state.view = { name: 'home' }; render(); break;
      case 'undemo': state.data.snapshots = state.data.snapshots.filter((s) => !s.demo); save(); state.view = { name: 'home' }; render(); break;
      case 'manage': state.view = { name: 'manage' }; render(); window.scrollTo(0, 0); break;
      case 'sort': state.sort = v; render(); break;
      case 'delsnap':
        if (confirm('Diesen Stand löschen?')) { const s = state.data.snapshots.find((x) => x.id === v); if (s && s.hash) delete state.data.files[s.hash]; if (s && s.source === 'moneymoney') { state.data.csvMap = {}; cloudCfg().seen = {}; } state.data.snapshots = state.data.snapshots.filter((x) => x.id !== v); save(); render(); }
        break;
      case 'backup': {
        const blob = new Blob([JSON.stringify(state.data, null, 1)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `EasyDepot-Sicherung-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        break;
      }
      case 'restore': document.getElementById('restore').click(); break;
      case 'cloudlogin': sessionStorage.removeItem('easydepot.silent'); C.login(false); break;
      case 'cloudsync': syncCloud(true); break;
      case 'cloudlogout': if (confirm('OneDrive trennen? Die eingelesenen Stände bleiben erhalten.')) { C.logout(); state.cloudMsg = ''; render(); } break;
      case 'cloudfolder': {
        const f = prompt('Name des Ordners in OneDrive (Unterordner mit /):', cloudCfg().folder);
        if (f && f.trim()) { cloudCfg().folder = f.trim().replace(/^\/+|\/+$/g, ''); cloudCfg().seen = {}; save(); render(); }
        break;
      }
      case 'wipe':
        if (confirm('Wirklich alle Stände löschen? Das lässt sich nicht rückgängig machen.')) { state.data = emptyData(); save(); state.view = { name: 'home' }; render(); }
        break;
    }
  });

  document.getElementById('file').addEventListener('change', (e) => { handleFiles(e.target.files); e.target.value = ''; });
  document.getElementById('restore').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (!Array.isArray(d.snapshots)) throw new Error();
      if (!confirm(`Sicherung mit ${d.snapshots.length} Ständen laden? Die aktuellen Daten werden ersetzt.`)) return;
      state.data = { ...emptyData(), snapshots: d.snapshots, depotMeta: d.depotMeta || {}, trades: d.trades || [], files: d.files || {} }; save(); state.view = { name: 'home' }; render();
    } catch { alert('Diese Datei ist keine EasyDepot-Sicherung.'); }
  });

  // Ziehen & Ablegen (Mac)
  const drop = document.getElementById('drop');
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => { if ([...(e.dataTransfer?.types || [])].includes('Files')) { dragDepth++; drop.classList.add('on'); e.preventDefault(); } });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) drop.classList.remove('on'); });
  window.addEventListener('drop', (e) => { e.preventDefault(); dragDepth = 0; drop.classList.remove('on'); if (e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files); });

  let rT = null, lastW = window.innerWidth;
  window.addEventListener('resize', () => {
    if (Math.abs(window.innerWidth - lastW) < 40) return;
    lastW = window.innerWidth;
    clearTimeout(rT); rT = setTimeout(() => { if (!state.pending.length) render(); }, 200);
  });

  render();
  (async () => {
    if (!C) return;
    const back = await C.handleRedirect();
    if (back && !back.ok && !back.silent) alert('OneDrive-Anmeldung hat nicht geklappt: ' + back.error);
    if (back && back.ok && !back.silent) { state.view = { name: 'home' }; toast('OneDrive verbunden'); }
    render();
    syncCloud(false);
  })();
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hiddenAt = Date.now();
    else if (hiddenAt && Date.now() - hiddenAt > 5 * 60e3) syncCloud(false);
  });
  window.EasyApp = { syncCloud };
})();
