/* EasyDepot – PDF-Leser
 * Läuft im Browser (window.EasyParser) und in Node (module.exports) für Tests.
 * Eingabe ist immer ein Array von Textzeilen über alle Seiten.
 */
(function (root) {
  'use strict';

  // ---------- Hilfen ----------
  const ISIN_RE = /\b([A-Z]{2}[A-Z0-9]{9}\d)\b/;
  const QTY_RE = /^-?[\d.]+,\d+$/;                 // 8.800,00
  const MONEY_RE = /^(-?[\d.]+,\d+)\s*([A-Z]{3})$/; // 86,01 EUR
  const PCT_RE = /^(-?[\d.]+,\d+)\s*%$/;           // 15,38 %
  const DATE_RE = /^(\d{2})\.(\d{2})\.(\d{4})$/;    // 20.11.2026

  function num(s) {
    const m = String(s).match(/-?[\d.]+,\d+|-?\d+/);
    if (!m) return NaN;
    return parseFloat(m[0].replace(/\./g, '').replace(',', '.'));
  }
  function money(s) {
    const m = String(s).match(MONEY_RE);
    return m ? { value: num(m[1]), ccy: m[2] } : null;
  }
  function isoDate(s) {
    const m = String(s).match(DATE_RE);
    return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
  }
  function joinName(lines) {
    let out = '';
    for (const l of lines) {
      if (!out) out = l;
      else if (/[A-Za-zÄÖÜäöüß]-$/.test(out)) out += l;   // "All-" + "World" -> "All-World"
      else out += ' ' + l;
    }
    return out.replace(/\s+/g, ' ').trim();
  }
  const round2 = (x) => Math.round(x * 100) / 100;

  // ---------- Erkennung ----------
  function detect(lines) {
    const text = lines.join('\n');
    if (/wertpapiertreuhand\.de\/mywealth/i.test(text) && /Gesamt Wertpapiere/.test(text)) return 'mywealth';
    if (/UniCredit Bank/.test(text) && lines.some((l) => /^Wertpapier-Abrechnung(Kauf|Verkauf)/.test(l.replace(/\s+/g, '')))) return 'hvb-trade';
    if (/ING-DiBa/.test(text) && /Depotübersicht/.test(text) && /Einstandskurs/.test(text)) return 'ing-overview';
    if (/ING-DiBa/.test(text) && /^Depotauszug per \d{2}\.\d{2}\.\d{4}/m.test(text) && /Gesamtkurswert/.test(text)) return 'ing-statement';
    return null;
  }

  // ---------- ING ----------
  const deNum = (s) => parseFloat(String(s).replace(/\./g, '').replace(',', '.'));
  const eur = (l) => { const m = String(l).trim().match(/^(-?[\d.]+,\d+)\s*EUR$/); return m ? num(m[1]) : null; };
  // "1.972.777,83" + "EUR" in getrennten Zeilen zusammenführen
  function mergeEur(lines) {
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i].trim();
      if (/^-?[\d.]+,\d+$/.test(l) && (lines[i + 1] || '').trim() === 'EUR') { out.push(l + ' EUR'); i++; } else out.push(l);
    }
    return out;
  }
  const ingClass = (cat, name) => (/gold/i.test(name) ? 'Zertifikate' : cat || 'Aktien');

  // Depotübersicht aus dem Internetbanking / der App (jederzeit aktuell, mit Einstandskursen)
  function parseIngOverview(rawLines) {
    const lines = mergeEur(rawLines);
    const warnings = [];
    const after = (label) => { const i = lines.indexOf(label); return i > 0 ? lines[i - 1] : null; };   // Wert steht vor seinem Etikett
    const depotNr = (after('Depotnummer') || '').trim() || null;
    const holder = after('Kontoinhaber');
    const dm = (after('Datum') || '').match(/(\d{2}\.\d{2}\.\d{4})/);
    const date = dm ? isoDate(dm[1]) : null;
    const noise = /^(Seite|von|\d+|__ __|Depotwert|Depotnummer|Datum|Kontoinhaber|Depotübersicht|Gewinn \/ Verlust|Dieser Beleg.*|© ING-DiBa|AG|\. Alle Rechte vorbehalten|Einstands- und Bewertungskurse.*|Wertpapiername|ISIN|Stück \/|Nominale|Einstandskurs\*|Einstandswert\*|Kurs|Kurswert|Zeit|Handels-|platz|Gewinn\/Verlust|in Prozent)$/;
    const positions = [];
    let category = null, nameBuf = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const cat = l.match(/^(.+?) \((\d+)% des Gesamtwertes\)$/);
      if (cat) { category = cat[1]; nameBuf = []; i++; continue; }   // nächste Zeile ist die Summe der Gruppe
      if (l === 'Gesamt') break;
      if (/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(l)) {
        const qty = deNum(lines[i + 1]);
        const unit = lines[i + 2];
        const money = [];
        let k = i + 3;
        while (k < lines.length && money.length < 4) { const v = eur(lines[k]); if (v == null) break; money.push(v); k++; }
        const [buyPrice, cost, price, value] = money;
        const name = joinName(nameBuf);
        positions.push({ isin: l, name, category: ingClass(category, name), qty, unit, price, priceCcy: 'EUR', value, buyPrice, cost });
        nameBuf = [];
        // Datum, Handelsplatz, Gewinn/Verlust, Prozent überspringen
        while (k < lines.length && !/%\.*$/.test(lines[k])) k++;
        i = k;
        continue;
      }
      if (noise.test(l) || l === holder || eur(l) != null || DATE_RE.test(l) || /^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/.test(l) || /EUR \/ /.test(l)) continue;
      nameBuf.push(l);
    }
    const gi = lines.indexOf('Gesamt');
    const count = gi >= 0 ? +((lines[gi + 1] || '').match(/(\d+)\.?Depotpositionen/) || [])[1] : null;
    const tail = gi >= 0 ? lines.slice(gi + 1, gi + 6).map(eur).filter((v) => v != null) : [];
    const totalCost = tail[0], total = tail[1];
    const sum = round2(positions.reduce((s, p) => s + (p.value || 0), 0));
    positions.forEach((p) => (p.weight = total ? round2((p.value / total) * 100) : null));
    const bad = positions.filter((p) => !(p.qty && p.price && p.value) || Math.abs(p.qty * p.price / p.value - 1) > 0.005);
    const checks = [
      { ok: !!date && !!depotNr, label: 'Datum und Depotnummer gelesen' },
      { ok: count === positions.length, label: `Anzahl Positionen (${positions.length})`, expected: count, got: positions.length },
      { ok: total != null && Math.abs(sum - total) < 0.05, label: 'Summe der Positionen = Depotwert', expected: total, got: sum },
      { ok: !bad.length, label: 'Stück × Kurs = Kurswert bei jeder Position', expected: 0, got: bad.length },
    ];
    return {
      kind: 'snapshot', source: 'ing', bank: 'ING', custodian: 'ING-DiBa', depotId: 'ing-' + depotNr, depotNr, date,
      positions, cash: [], securitiesTotal: total, cashTotal: 0, total, totalCost, transactions: [],
      checks, warnings,
    };
  }

  // Depotauszug (kommt quartalsweise ins Postfach)
  function parseIngStatement(rawLines) {
    const lines = mergeEur(rawLines);
    const warnings = [];
    const date = isoDate((lines.join('\n').match(/^Depotauszug per (\d{2}\.\d{2}\.\d{4})/m) || [])[1]);
    const ni = lines.indexOf('Direkt-Depot Nr.:');
    const depotNr = ni >= 0 ? lines[ni + 1] : null;
    const positions = [];
    for (let i = 0; i < lines.length - 3; i++) {
      const m = lines[i + 1].match(/^(Stück|Nominale)\s+(.+)$/);
      if (!/^[\d.]+(,\d+)?$/.test(lines[i]) || !m) continue;
      const price = eur(lines[i + 2]), value = eur(lines[i + 3]);
      let isin = null;
      for (let k = i + 4; k < Math.min(lines.length, i + 10); k++) {
        const im = lines[k].match(/^([A-Z]{2}[A-Z0-9]{9}\d)\s*\(/);
        if (im) { isin = im[1]; break; }
      }
      positions.push({ isin, name: m[2], category: ingClass(null, m[2]), qty: deNum(lines[i]), unit: m[1], price, priceCcy: 'EUR', value });
      i += 3;
    }
    const ti = lines.indexOf('Gesamtkurswert');
    const total = ti >= 0 ? eur(lines[ti + 1]) : null;
    const count = +((lines.join('\n').match(/Anzahl Posten:\s*(\d+)/) || [])[1]);
    const sum = round2(positions.reduce((s, p) => s + (p.value || 0), 0));
    positions.forEach((p) => (p.weight = total ? round2((p.value / total) * 100) : null));
    const checks = [
      { ok: !!date && !!depotNr, label: 'Datum und Depotnummer gelesen' },
      { ok: count === positions.length, label: `Anzahl Positionen (${positions.length})`, expected: count, got: positions.length },
      { ok: total != null && Math.abs(sum - total) < 0.05, label: 'Summe der Positionen = Gesamtkurswert', expected: total, got: sum },
      { ok: positions.every((p) => p.isin), label: 'ISIN bei jeder Position' },
    ];
    return {
      kind: 'snapshot', source: 'ing', bank: 'ING', custodian: 'ING-DiBa', depotId: 'ing-' + depotNr, depotNr, date,
      positions, cash: [], securitiesTotal: total, cashTotal: 0, total, transactions: [],
      checks, warnings,
    };
  }

  // ---------- HypoVereinsbank: einzelne Kauf-/Verkaufsabrechnung aus dem Postfach ----------
  // Feldnamen und Werte stehen in getrennten Blöcken; wir suchen die Werte über ihre Form.
  function parseHvbTrade(rawLines) {
    const lines = rawLines.map((l) => l.trim());
    const warnings = [];
    const head = lines.find((l) => /^Wertpapier-Abrechnung/.test(l.replace(/\s+/g, ''))) || '';
    const type = /Verkauf$/.test(head.replace(/\s+/g, '')) ? 'Verkauf' : 'Kauf';
    const iIsin = lines.findIndex((l) => /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(l));
    if (iIsin < 2) return { kind: 'error', error: 'In dieser HVB-Abrechnung habe ich das Wertpapier nicht gefunden.' };
    const isin = lines[iIsin];
    let name = lines[iIsin - 1];
    const qtyLine = lines[iIsin - 2];
    // "ST 2.081" = 2081 Stück (Punkt als Tausendertrennzeichen, auch ohne Komma)
    const deNum = (s) => parseFloat(s.replace(/\./g, '').replace(',', '.'));
    let qty = null, nominal = false, m;
    if ((m = qtyLine.match(/^ST\s+([\d.,]+)$/))) qty = deNum(m[1]);
    else if ((m = qtyLine.match(/^[A-Z]{3}\s+([\d.,]+)$/))) { qty = deNum(m[1]); nominal = true; }
    let date = null, wkn = null, price = null, priceCcy = 'EUR', pricePct = false;
    const extra = [];
    for (let i = iIsin + 1; i < Math.min(lines.length, iIsin + 14); i++) {
      const l = lines[i];
      if (!date && DATE_RE.test(l)) { date = isoDate(l); continue; }
      if (!wkn && /^[A-Z0-9]{6}$/.test(l) && /[A-Z]/.test(l)) { wkn = l; continue; }
      if (price == null && (m = l.match(/^([A-Z]{3})\s+([\d.,]+)$/))) { priceCcy = m[1]; price = num(m[2]); continue; }
      if (price == null && (m = l.match(/^([\d.,]+)\s*%$/))) { price = num(m[1]); pricePct = true; continue; }
      if (date && !wkn && /[A-Z]{3}/.test(l) && !/^\d+$/.test(l)) extra.push(l);
    }
    if (nominal && extra.length) name = joinName([name, extra[0]]);   // Anleihen: "1,45% SPANIEN" + "EO-OBLIGACIONES 17(27)"
    const amountAfter = (re) => {
      const i = lines.findIndex((l) => re.test(l));
      if (i < 0) return null;
      for (let k = i + 1; k < Math.min(lines.length, i + 5); k++) if (/^-?[\d.]+,\d{2}$/.test(lines[k])) return num(lines[k]);
      return null;
    };
    const value = amountAfter(/^Kurswert$/);
    const total = amountAfter(/^(Belastung|Gutschrift)\b/);
    const depotNr = (lines.slice(0, 8).join('\n').match(/^0*(\d{6,12})\s+\d+$/m) || [])[1] || null;
    const ref = (lines.join('\n').match(/Umsatzreferenz:\s*(\S+)/) || [])[1] || null;
    const calc = qty != null && price != null ? round2(qty * price / (pricePct ? 100 : 1)) : null;
    const checks = [
      { ok: !!(isin && date && qty && price), label: 'Wertpapier, Datum, Stückzahl und Kurs gelesen' },
      { ok: calc != null && value != null && Math.abs(calc - value) < 0.05, label: 'Stückzahl × Kurs = Kurswert', expected: value, got: calc },
    ];
    if (!ref) warnings.push('Keine Umsatzreferenz gefunden – doppelte Abrechnungen erkenne ich dann nur am Inhalt.');
    return {
      kind: 'trade', source: 'hvb', bank: 'HypoVereinsbank', depotNr,
      id: ref || [isin, date, type, qty].join('|'),
      date, type, isin, wkn, name, qty: type === 'Verkauf' ? -qty : qty, nominal,
      price, priceCcy, pricePct, value, amount: type === 'Verkauf' ? total : -total,
      checks, warnings,
    };
  }

  // ---------- myWealth (Deutsche Wertpapiertreuhand, Webseite gedruckt) ----------
  function parseMyWealth(rawLines, pages) {
    const warnings = [];

    // 1) Kopf- und Fußzeilen des Browserdrucks entfernen, Druckzeitpunkt merken
    let printedAt = null, pageTitle = null;
    const PRINT_TS = /^(\d{2})\.(\d{2})\.(\d{2}), (\d{2}):(\d{2})$/;
    for (let i = 0; i < rawLines.length; i++) {
      const m = rawLines[i].match(PRINT_TS);
      if (m) {
        printedAt = `20${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}`;
        pageTitle = rawLines[i + 1] || null;
        break;
      }
    }
    const lines = rawLines.filter((l) =>
      !PRINT_TS.test(l) &&
      !/^https?:\/\//.test(l) &&
      !/^\d+\/\d+$/.test(l) &&
      !(pageTitle && l === pageTitle)
    );

    // 2) Kopf: Anlagestrategie, Depot, Konto
    const head = {};
    const iStrat = lines.indexOf('Anlagestrategie');
    if (iStrat >= 0) {
      head.total = money(lines[iStrat + 1])?.value;
      head.strategy = lines[iStrat + 2];
      let j = iStrat + 3;
      let dm = lines[j].match(/^Depot\s*(\d+)?$/);
      if (dm) {
        head.depotNr = dm[1] || lines[++j];
        head.securities = money(lines[++j])?.value;
        j++;
      }
      let km = (lines[j] || '').match(/^Konto\s*(\d+)?$/);
      if (km) {
        head.kontoNr = km[1] || lines[++j];
        head.cash = money(lines[++j])?.value;
      }
    }
    if (!head.depotNr) {
      const m = lines.join(' ').match(/Depot\s+(\d{6,})/);
      if (m) head.depotNr = m[1];
    }

    // 3) Positionen: von der ersten Tabellenüberschrift bis "Geldkonten"
    const iPosStart = lines.indexOf('Bezeichnung');
    const iPosEnd = lines.indexOf('Geldkonten', iPosStart);
    const TABLE_HEAD = new Set(['Bezeichnung', 'Nennwert', 'Marktkurs', 'Wert', 'Gewichtung']);
    let securitiesTotal = null;
    const posLines = [];
    for (let i = iPosStart; i >= 0 && i < iPosEnd; i++) {
      const l = lines[i];
      if (TABLE_HEAD.has(l)) continue;
      if (l === 'Gesamt Wertpapiere') {       // klebt im Druck auf jeder Seite
        securitiesTotal = money(lines[i + 1])?.value ?? securitiesTotal;
        i += 2;
        continue;
      }
      posLines.push(l);
    }

    // Zeilen zu Tabellenzeilen bündeln: Text … Stück, Kurs, Wert, Gewicht
    const rows = [];
    let text = [];
    for (let i = 0; i < posLines.length; i++) {
      const a = posLines[i], b = posLines[i + 1], c = posLines[i + 2], d = posLines[i + 3];
      if (QTY_RE.test(a) && money(b) && money(c) && PCT_RE.test(d || '')) {
        rows.push({ text, qty: num(a), price: money(b), value: money(c).value, weight: num(d) });
        text = [];
        i += 3;
      } else {
        text.push(a);
      }
    }
    if (text.length) rows.push({ text, orphan: true });

    // Seitenumbruch: Zeile ohne ISIN -> ISIN steht am Anfang der nächsten Zeile
    const CAT_RE = /(fonds|Fonds)$|^(Ausland|Inland|Multidirektionale|Gemischte|Sonstige|Offene)$/;
    for (let r = 0; r < rows.length - 1; r++) {
      const row = rows[r];
      if (row.orphan || row.text.some((l) => ISIN_RE.test(l))) continue;
      const next = rows[r + 1];
      if (next.text.length && ISIN_RE.test(next.text[0])) {
        let k = 1;
        while (k < next.text.length && k <= 3 && CAT_RE.test(next.text[k])) k++;
        row.text = row.text.concat(next.text.slice(0, k));
        next.text = next.text.slice(k);
      }
    }

    const positions = [];
    for (const row of rows) {
      if (row.orphan) { if (row.text.length) warnings.push('Unzugeordneter Text in der Positionstabelle: ' + row.text.join(' ')); continue; }
      const iIsin = row.text.findIndex((l) => ISIN_RE.test(l));
      if (iIsin < 0) { warnings.push('Position ohne ISIN: ' + joinName(row.text)); }
      const isin = iIsin >= 0 ? row.text[iIsin].match(ISIN_RE)[1] : null;
      const nameLines = iIsin >= 0 ? row.text.slice(0, iIsin) : row.text;
      const afterPipe = iIsin >= 0 ? row.text[iIsin].split('|')[1]?.trim() : '';
      const catLines = iIsin >= 0 ? row.text.slice(iIsin + 1) : [];
      positions.push({
        isin,
        name: joinName(nameLines),
        category: joinName([afterPipe, ...catLines].filter(Boolean)) || null,
        qty: row.qty,
        price: row.price.value,
        priceCcy: row.price.ccy,
        value: row.value,
        weight: row.weight,
      });
    }

    // 4) Geldkonten
    const cash = [];
    let cashTotal = null;
    const iCashTot = lines.indexOf('Gesamt Geldkonten', iPosEnd);
    if (iPosEnd >= 0 && iCashTot > 0) {
      cashTotal = money(lines[iCashTot + 1])?.value ?? null;
      const seg = lines.slice(iPosEnd + 1, iCashTot).filter((l) => !['Währung', 'Saldo', 'Gewichtung'].includes(l));
      for (let i = 0; i + 3 < seg.length + 1; i++) {
        if (/^[A-Z]{3}$/.test(seg[i + 1] || '') && money(seg[i + 2] || '') && PCT_RE.test(seg[i + 3] || '')) {
          cash.push({ name: seg[i], ccy: seg[i + 1], value: money(seg[i + 2]).value, weight: num(seg[i + 3]) });
          i += 3;
        }
      }
    }
    let total = null;
    const iTot = lines.indexOf('Gesamtes Portfolio');
    if (iTot >= 0) total = money(lines[iTot + 1])?.value ?? null;

    // 5) Transaktionen im Depot (nur die im Druck sichtbaren)
    const TX_HEAD = new Set(['Transaktionen', 'Suchen', 'Valutadatum', 'Transaktionsart', 'ISIN', 'Wertpapier',
      'Einheit', 'Anzahl', 'Marktkurs', 'Handel', 'Markt', 'Verwendungszweck', 'Buchungswert', 'Euro']);
    const iTx1 = lines.indexOf('Transaktionen');
    const iKonto2 = lines.findIndex((l, i) => i > iTx1 && /^IBAN\b/.test(l));
    const iTx2 = iKonto2 > 0 ? lines.indexOf('Transaktionen', iKonto2) : -1;
    let txCountInfo = null;

    function txSegment(from, to) {
      const seg = [];
      for (let i = from; i >= 0 && i < to; i++) {
        const l = lines[i];
        if (TX_HEAD.has(l)) continue;
        const m = l.match(/^(\d+) bis (\d+) von (\d+)$/);
        if (m) { txCountInfo = txCountInfo || { shown: +m[2], total: +m[3] }; continue; }
        if (/^\d+$/.test(l)) continue;                    // Seitengrößen-Auswahl "10"
        if (/^(\d{1,2}\. [A-Za-zäöü]+|[\d,]+ Mio\.|\d{1,3}(\.\d{3})+)$/.test(l)) continue; // Achsen des Verlaufsdiagramms
        seg.push(l);
      }
      return seg;
    }

    const transactions = [];
    if (iTx1 >= 0) {
      const end = iKonto2 > 0 ? lines.findIndex((l, i) => i > iTx1 && /^Konto\s*\d*$/.test(l)) : lines.length;
      const seg = txSegment(iTx1, end > 0 ? end : lines.length);
      let cur = null;
      for (let i = 0; i < seg.length; i++) {
        const l = seg[i];
        if (DATE_RE.test(l)) {
          cur = { date: isoDate(l), typeLines: [], isin: null, nameLines: [], unit: null, qty: null, price: null, priceCcy: null, amount: null };
          transactions.push(cur);
          continue;
        }
        if (!cur) continue;
        if (cur.amount !== null) { cur.nameLines.push(l); continue; } // Namensrest nach Seitenumbruch
        if (!cur.isin) {
          const m = l.match(ISIN_RE);
          if (m && l.trim() === m[1]) cur.isin = m[1]; else cur.typeLines.push(l);
          continue;
        }
        if (cur.unit === null) {
          if (/^(Stücke|Stück|Nominal)$/.test(l)) cur.unit = l; else cur.nameLines.push(l);
          continue;
        }
        if (cur.qty === null && QTY_RE.test(l)) { cur.qty = num(l); continue; }
        if (cur.price === null && money(l)) { const p = money(l); cur.price = p.value; cur.priceCcy = p.ccy; continue; }
        if (cur.amount === null && QTY_RE.test(l)) { cur.amount = num(l); continue; }
        cur.nameLines.push(l);
      }
    }
    // Vorzeichen nach Art setzen – das Minuszeichen ist im Druck nicht immer lesbar
    const tx = transactions.map((t) => {
      const type = joinName(t.typeLines);
      const sign = /Verkauf|Abgang|Auslieferung/i.test(type) ? -1 : /Kauf|Zugang|Einlieferung/i.test(type) ? 1 : 0;
      const abs = (x) => (x == null ? null : Math.abs(x));
      return {
        date: t.date,
        type,
        isin: t.isin,
        name: joinName(t.nameLines),
        qty: sign ? sign * abs(t.qty) : abs(t.qty),
        price: t.price,
        priceCcy: t.priceCcy,
        amount: sign ? sign * abs(t.amount) : abs(t.amount),
      };
    });

    // 6) Kontobewegungen (für Ein- und Auszahlungen)
    const cashTx = [];
    if (iTx2 >= 0) {
      const seg = txSegment(iTx2, lines.length);
      let cur = null;
      for (const l of seg) {
        if (DATE_RE.test(l)) { cur = { date: isoDate(l), type: null, text: [], amount: null }; cashTx.push(cur); continue; }
        if (!cur) continue;
        if (cur.type === null) { cur.type = l; continue; }
        const m = money(l);
        if (m && m.ccy === 'EUR' && /EUR$/.test(l)) { if (cur.amount === null) cur.amount = m.value; continue; }
        cur.text.push(l);
      }
    }

    // 7) Prüfungen
    const sumPos = round2(positions.reduce((s, p) => s + p.value, 0));
    const sumCash = round2(cash.reduce((s, c) => s + c.value, 0));
    const checks = [];
    if (securitiesTotal != null) {
      const diff = round2(securitiesTotal - sumPos);
      checks.push({ ok: Math.abs(diff) < 1, label: 'Summe der Positionen', expected: securitiesTotal, got: sumPos, diff });
    }
    if (cashTotal != null) {
      checks.push({ ok: Math.abs(cashTotal - sumCash) < 1, label: 'Summe der Geldkonten', expected: cashTotal, got: sumCash, diff: round2(cashTotal - sumCash) });
    }
    if (total != null) {
      const got = round2(sumPos + sumCash);
      checks.push({ ok: Math.abs(total - got) < 1, label: 'Gesamtes Portfolio', expected: total, got, diff: round2(total - got) });
    }
    if (!positions.length) checks.push({ ok: false, label: 'Positionen gefunden', expected: '≥ 1', got: 0 });

    const date = printedAt ? printedAt.slice(0, 10) : null;
    if (!date) warnings.push('Kein Druckdatum gefunden – bitte Stand prüfen.');

    // 8) Investmentplan der Vermögensverwaltung
    const plan = parsePlan(lines);

    // 9) Verlauf aus den Diagrammen "Depot" und "Konto" zurückrechnen
    let history = null;
    if (pages && date) {
      try {
        history = chartHistory(pages, date, securitiesTotal ?? sumPos, cashTotal ?? sumCash, warnings);
      } catch (e) {
        warnings.push('Verlauf konnte nicht gelesen werden.');
      }
    }

    return {
      kind: 'snapshot',
      source: 'mywealth',
      bank: 'myWealth',
      custodian: head.strategy || null,
      depotId: 'mywealth-' + (head.depotNr || 'unbekannt'),
      depotNr: head.depotNr || null,
      date,
      printedAt,
      positions,
      cash,
      securitiesTotal: securitiesTotal ?? sumPos,
      cashTotal: cashTotal ?? sumCash,
      total: total ?? round2(sumPos + sumCash),
      transactions: tx,
      transactionsInfo: txCountInfo,
      cashTransactions: cashTx.map((c) => ({ date: c.date, type: c.type, text: joinName(c.text), amount: c.amount })),
      plan,
      history,
      checks,
      warnings,
    };
  }

  // ---------- Investmentplan ----------
  const MONTHS = { januar: 1, februar: 2, märz: 3, maerz: 3, april: 4, mai: 5, juni: 6, juli: 7, august: 8, september: 9, oktober: 10, november: 11, dezember: 12 };
  function longDate(s) {
    const m = String(s).match(/^(\d{1,2})\.\s*([A-Za-zÄÖÜäöü]+)\s+(\d{4})$/);
    const mo = m && MONTHS[m[2].toLowerCase()];
    return mo ? `${m[3]}-${String(mo).padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
  }
  function parsePlan(lines) {
    const after = (label) => { const i = lines.indexOf(label); return i >= 0 ? lines[i + 1] : null; };
    const plan = {};
    plan.goalName = after('Ziel') && lines.indexOf('Zieldefinition') >= 0 ? lines[lines.indexOf('Zieldefinition') + 2] || null : null;
    const z = lines.map((l) => l.match(/^Meine Zuversicht ([\d.,]+) EUR mit (\d+) Jahren/)).find(Boolean);
    if (z) { plan.goalAmount = num(z[1]); plan.goalAge = +z[2]; }
    const sd = after('Startdatum'); if (sd) plan.startDate = longDate(sd);
    const sb = after('Startbetrag'); if (sb && money(sb)) plan.startAmount = money(sb).value;
    const hz = after('Anlagehorizont'); if (hz && /Jahr/.test(hz)) plan.horizonYears = num(hz);
    const zr = lines.findIndex((l) => /^Ø Zielrendite/.test(l));
    if (zr >= 0 && PCT_RE.test(lines[zr + 1] || '')) plan.targetReturn = num(lines[zr + 1]) / 100;
    plan.priority = after('Priorität von Risiko und Rendite');
    const ip = lines.indexOf('Produkt'); if (ip >= 0) plan.product = lines[ip + 1];
    const ib = lines.indexOf('Betreuung');
    if (ib >= 0) { plan.advisor = lines[ib + 1]; plan.advisorRole = lines[ib + 2]; }
    return plan.startAmount || plan.targetReturn ? plan : null;
  }

  // ---------- Verlauf aus Diagrammen ----------
  // Die Webseite zeichnet den Wert von Depot und Konto als Linie. Aus den Achsenbeschriftungen
  // lässt sich jeder Punkt in Datum und Euro zurückrechnen (Werte "ca.", auf ±0,1 % genau).
  function axisValue(s) {
    const m = s.match(/^([\d.,]+)( Mio\.)?$/);
    if (!m) return null;
    const v = m[2] ? num(m[1]) * 1e6 : parseFloat(m[1].replace(/\./g, '').replace(',', '.'));
    return isFinite(v) ? v : null;
  }
  function fit(xs, ys) {
    const n = xs.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
    let sxx = 0, sxy = 0;
    for (let i = 0; i < n; i++) { sxx += (xs[i] - mx) ** 2; sxy += (xs[i] - mx) * (ys[i] - my); }
    const b = sxy / sxx;
    const a = my - b * mx;
    const res = Math.max(...xs.map((x, i) => Math.abs(a + b * x - ys[i])));
    return { a, b, res };
  }
  function findCharts(pages, printDate) {
    const py = +printDate.slice(0, 4), pm = +printDate.slice(5, 7);
    const charts = [];
    pages.forEach((pg, pageNo) => {
      for (const path of pg.paths || []) {
        const pts = path.pts;
        if (pts.length < 30) continue;
        const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
        const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
        if (maxX - minX < 300) continue;
        if (pts.some((p, i) => i && p[0] < pts[i - 1][0] - 0.01)) continue;
        // Datumsachse unter dem Diagramm: "17. August"
        const dl = pg.lines.filter((l) => /^\d{1,2}\. [A-Za-zÄÖÜäöü]+$/.test(l.s) && MONTHS[l.s.split(' ')[1].toLowerCase()] &&
          l.y < minY + 2 && l.y > minY - 40 && l.x > minX - 40 && l.xEnd < maxX + 40);
        // Wertachse links: "0", "500.000", "1,5 Mio."
        const vl = pg.lines.filter((l) => l.xEnd <= minX + 2 && l.xEnd > minX - 60 && l.y > minY - 30 && l.y < maxY + 400 && axisValue(l.s) != null);
        if (dl.length < 2 || vl.length < 3) continue;
        // Jahr bestimmen: Monate nach dem Druckmonat gehören ins Vorjahr
        const dx = [], dt = [];
        for (const l of dl) {
          const [d, mn] = l.s.split(' ');
          const mo = MONTHS[mn.toLowerCase()];
          const yr = mo > pm ? py - 1 : py;
          dx.push((l.x + l.xEnd) / 2);
          dt.push(Date.UTC(yr, mo - 1, parseInt(d, 10)) / 864e5);
        }
        const tx = fit(dx, dt);
        const vy = fit(vl.map((l) => l.y + 0.35 * (l.h || 8)), vl.map((l) => axisValue(l.s)));
        if (tx.res > 2 || vy.res > Math.abs(vy.b) * 3) continue;
        // Welches Diagramm? Überschrift direkt darüber: "Depot …" / "Konto …", sonst Gesamtwert
        const above = pg.lines.filter((l) => l.y > maxY && l.y < maxY + 150).sort((a, b) => a.y - b.y).slice(0, 5).map((l) => l.s);
        const kind = above.some((s) => /^Konto\b/.test(s)) ? 'cash' : above.some((s) => /^Depot\b/.test(s)) ? 'securities' : 'total';
        charts.push({
          kind,
          pageNo,
          points: pts.map(([x, y]) => {
            const day = Math.round(tx.a + tx.b * x);
            return { date: new Date(day * 864e5).toISOString().slice(0, 10), value: vy.a + vy.b * y };
          }),
        });
      }
    });
    return charts;
  }
  function chartHistory(pages, printDate, secNow, cashNow, warnings) {
    const charts = findCharts(pages, printDate);
    if (!charts.length) return null;
    const dedupe = (pts) => { const m = new Map(); for (const p of pts) if (p.date <= printDate) m.set(p.date, p.value); return m; };
    const pick = (k) => charts.find((c) => c.kind === k);
    const cTot = pick('total'), cDep = pick('securities'), cKon = pick('cash');
    // Feinabgleich: der letzte Punkt muss dem heutigen exakten Wert entsprechen
    function calibrated(chart, now, label) {
      if (!chart) return null;
      const m = dedupe(chart.points);
      const last = [...m.values()].pop();
      if (now > 1000 && last > 0) {
        if (Math.abs(last / now - 1) < 0.03) { const f = now / last; for (const [d, v] of m) m.set(d, v * f); }
        else warnings.push(`Der Verlauf (${label}) passt nicht genau zum heutigen Wert und ist nur grob.`);
      }
      return m;
    }
    const tot = calibrated(cTot, secNow + cashNow, 'Gesamt');
    const dep = calibrated(cDep, secNow, 'Depot') || new Map();
    const kon = calibrated(cKon, cashNow, 'Konto') || new Map();
    const dates = [...new Set([...(tot ? tot.keys() : []), ...dep.keys(), ...kon.keys()])].sort();
    let lastK = 0, lastD = 0, lastT = 0;
    const out = [];
    for (const d of dates) {
      if (dep.has(d)) lastD = Math.max(0, dep.get(d));
      if (kon.has(d)) lastK = Math.max(0, kon.get(d));
      if (tot && tot.has(d)) lastT = Math.max(0, tot.get(d));
      out.push({ date: d, securities: Math.round(lastD), cash: Math.round(lastK), total: Math.round(tot ? lastT : lastD + lastK) });
    }
    const max = Math.max(...out.map((p) => p.total));
    const first = out.findIndex((p) => p.total > max * 0.05);   // vor der ersten Einzahlung ist alles 0
    const h = first >= 0 ? out.slice(first) : [];
    // heutigen exakten Stand anhängen
    if (h.length && h[h.length - 1].date !== printDate) h.push({ date: printDate, securities: Math.round(secNow), cash: Math.round(cashNow), total: Math.round(secNow + cashNow) });
    return h.length >= 3 ? { points: h, approx: true, source: 'Diagramm' } : null;
  }

  // ---------- MoneyMoney: CSV-Export eines Depots ----------
  // Spalten: Handelstag;Name;ISIN;WKN;Stückzahl;Einheit;Kaufkurs;…;Kurs;Kurswährung;Wert;Währung;…
  // Die Datei sagt nicht, zu welcher Bank sie gehört: das wählt man beim Einlesen.
  function splitCsv(line) {
    const out = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
      else if (ch === '"') q = true;
      else if (ch === ';') { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out.map((s) => s.trim());
  }
  const isMoneyMoneyCsv = (text) => /^\uFEFF?"?Handelstag"?;"?Name"?;"?ISIN"?/.test(text);
  function parseMoneyMoneyCsv(text) {
    const rows = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim()).map(splitCsv);
    const head = rows.shift().map((h) => h.toLowerCase());
    const n = (s) => (s == null || s === '' ? null : deNum(s));
    const toIso = (d) => { const m = String(d).match(/^(\d{2})\.(\d{2})\.(\d{4})$/); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
    return moneyMoneySnapshot(rows.map((r) => {
      const v = (name) => r[head.indexOf(name)];
      return { date: toIso(v('handelstag')), isin: v('isin'), wkn: v('wkn'), name: v('name'), qty: n(v('stückzahl')), unit: v('einheit'),
        price: n(v('kurs')), priceCcy: v('kurswährung'), value: n(v('wert')), buyPrice: n(v('kaufkurs')) };
    }));
  }
  // Automatischer Export per Skript: alle Depots in einer Property-List, je Position nur die Konto-Kennung
  const isMoneyMoneyPlist = (text) => /<plist/.test(text) && /<key>portfolio<\/key>/.test(text);
  function parseMoneyMoneyPlist(text) {
    const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, c) => String.fromCodePoint(+c)).replace(/&amp;/g, '&');
    const accounts = new Map();
    const body = text.slice(text.indexOf('<key>portfolio</key>'));
    for (const [, dict] of body.matchAll(/<dict>([\s\S]*?)<\/dict>/g)) {
      const o = {};
      for (const [, k, v] of dict.matchAll(/<key>([^<]*)<\/key>\s*<\w+>([^<]*)<\/\w+>/g)) o[k] = unxml(v);
      const n = (k) => (o[k] == null || o[k] === '' ? null : Math.round(parseFloat(o[k]) * 1e6) / 1e6);
      const row = { date: (o.tradeTimestamp || '').slice(0, 10) || null, isin: o.isin, wkn: o.securityNumber, name: o.name, qty: n('quantity'), unit: o.currencyOfQuantity,
        price: n('price'), priceCcy: o.currencyOfPrice, value: n('amount'), buyPrice: n('purchasePrice') };
      if (!accounts.has(o.accountUuid)) accounts.set(o.accountUuid, []);
      accounts.get(o.accountUuid).push(row);
    }
    return [...accounts].map(([uuid, rows]) => ({ ...moneyMoneySnapshot(rows), stem: 'mm:' + uuid }));
  }
  function moneyMoneySnapshot(rows) {
    const positions = [];
    let date = null, qtyOk = true;
    for (const r of rows) {
      if (!r.isin) continue;
      const pct = r.priceCcy === '%';
      const unitCcy = /^[A-Z]{3}$/.test(r.unit || '') ? r.unit : null;
      const nominal = pct || !!unitCcy;
      const foreign = !!unitCcy && unitCcy !== 'EUR';
      if (r.date && (!date || r.date > date)) date = r.date;
      const calc = r.qty * r.price / (pct ? 100 : 1);
      // Fremdwährungs-Anleihen: Wert schon in Euro umgerechnet, daher nicht nachrechenbar
      if (!foreign && !(Math.abs(calc - r.value) <= Math.max(0.05, r.value * 0.005))) qtyOk = false;
      positions.push({
        isin: r.isin, wkn: r.wkn || undefined, name: r.name, category: nominal ? 'Anleihe' : '',
        qty: r.qty, unit: nominal ? (unitCcy || 'EUR') + ' nominal' : 'Stück', price: r.price, priceCcy: pct ? '%' : r.priceCcy || 'EUR', value: r.value,
        buyPrice: r.buyPrice || undefined, cost: r.buyPrice && !foreign ? Math.round(r.buyPrice * r.qty / (pct ? 100 : 1) * 100) / 100 : undefined,
      });
    }
    const total = Math.round(positions.reduce((a, p) => a + p.value, 0) * 100) / 100;
    positions.forEach((p) => { p.weight = total ? Math.round((p.value / total) * 10000) / 100 : null; });
    const checks = [
      { ok: !!date, label: 'Datum gelesen' },
      { ok: positions.length > 0 && positions.length === rows.length, label: `Jede Zeile ist eine Position (${positions.length})`, expected: rows.length, got: positions.length },
      { ok: positions.every((p) => /^[A-Z]{2}[A-Z0-9]{9}\d$/.test(p.isin)), label: 'ISIN bei jeder Position' },
      { ok: qtyOk, label: 'Stück × Kurs = Wert bei jeder Position' },
    ];
    return {
      kind: 'snapshot', source: 'moneymoney', needsDepot: true, bank: null, depotId: null, depotNr: null, date,
      positions, cash: [], securitiesTotal: total, cashTotal: 0, total, transactions: [], checks, warnings: [],
    };
  }

  function parse(input) {
    const lines = Array.isArray(input) ? input : input.lines;
    const pages = Array.isArray(input) ? null : input.pages;
    const kind = detect(lines);
    if (kind === 'mywealth') return parseMyWealth(lines, pages);
    if (kind === 'hvb-trade') return parseHvbTrade(lines);
    if (kind === 'ing-overview') return parseIngOverview(lines);
    if (kind === 'ing-statement') return parseIngStatement(lines);
    return { kind: 'unknown', checks: [{ ok: false, label: 'Dokument erkannt' }], warnings: ['Dieses PDF kenne ich noch nicht.'] };
  }

  // Textzeilen aus pdf.js-TextContent bauen (Browser und Node identisch)
  function itemsToLineObjs(items) {
    const out = [];
    let cur = null;
    for (const it of items) {
      if (!it.str) continue;
      const x = it.transform[4], y = it.transform[5];
      const gap = cur ? x - cur.xEnd : 0;
      if (!cur || Math.abs(y - cur.y) > 2 || gap > 12 || gap < -5) {
        if (cur) out.push(cur);
        cur = { y, x, xEnd: x, s: '', h: Math.hypot(it.transform[2], it.transform[3]) };
      }
      cur.s += it.str;
      if (it.str.trim()) cur.xEnd = x + (it.width || 0);   // Leerzeichen-Items sind im Druck oft riesig breit
      else cur.xEnd = Math.max(cur.xEnd, x);
    }
    if (cur) out.push(cur);
    return out.map((l) => ({ ...l, s: fixGlyphs(l.s).replace(/[\s  ]+/g, ' ').trim() })).filter((l) => l.s);
  }
  function itemsToLines(items) { return itemsToLineObjs(items).map((l) => l.s); }

  // Linienzüge einer Seite aus der pdf.js-Operatorliste (in Seitenkoordinaten)
  function extractPaths(opList, OPS) {
    const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [];
    const paths = [];
    const tp = (x, y) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i], args = opList.argsArray[i];
      if (fn === OPS.save) stack.push(ctm);
      else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      else if (fn === OPS.transform) ctm = mul(ctm, args);
      else if (fn === OPS.constructPath) {
        const [ops, coords] = args;
        let k = 0, cur = null;
        for (const op of ops) {
          if (op === OPS.moveTo) { if (cur && cur.length > 1) paths.push({ pts: cur }); cur = [tp(coords[k], coords[k + 1])]; k += 2; }
          else if (op === OPS.lineTo) { (cur = cur || []).push(tp(coords[k], coords[k + 1])); k += 2; }
          else if (op === OPS.curveTo) { (cur = cur || []).push(tp(coords[k + 4], coords[k + 5])); k += 6; }
          else if (op === OPS.curveTo2 || op === OPS.curveTo3) { (cur = cur || []).push(tp(coords[k + 2], coords[k + 3])); k += 4; }
          else if (op === OPS.rectangle) { k += 4; }
        }
        if (cur && cur.length > 1) paths.push({ pts: cur });
      }
    }
    return paths;
  }

  // Ein ganzes PDF lesen (pdf.js-Dokument) -> { lines, pages }
  async function readDocument(doc, OPS) {
    const pages = [];
    let lines = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const tc = await page.getTextContent();
      const objs = itemsToLineObjs(tc.items);
      let paths = [];
      try { paths = extractPaths(await page.getOperatorList(), OPS); } catch (e) { /* ohne Diagramme weiter */ }
      pages.push({ lines: objs, paths });
      lines = lines.concat(objs.map((l) => l.s));
    }
    return { lines, pages };
  }

  // Die myWealth-Webschrift legt einige Zeichen im Private-Use-Bereich ab.
  // Ermittelt am Druck vom 25.11.2026; unbekannte Zeichen werden entfernt.
  const PUA_MAP = { '': '(', '': ')', '': '-', '': ':', '': '+' };
  function fixGlyphs(s) {
    return s
      .replace(/[-]/g, (c) => PUA_MAP[c] ?? '')
      .replace(/[−‐‑–]/g, '-')
      .replace(/­/g, '');
  }

  // Steigt, wenn neue PDF-Arten dazukommen: bisher unbekannte PDFs werden dann erneut gelesen.
  const VERSION = 5;
  const api = { VERSION, parse, detect, parseMyWealth, parseHvbTrade, parseIngOverview, parseIngStatement, parseMoneyMoneyCsv, isMoneyMoneyCsv, parseMoneyMoneyPlist, isMoneyMoneyPlist, itemsToLines, itemsToLineObjs, extractPaths, readDocument, _num: num };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.EasyParser = api;
})(typeof window !== 'undefined' ? window : globalThis);
