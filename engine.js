/* EasyDepot – Rechenlogik
 * Wertentwicklung aus Kursen, nicht aus dem Depotwert:
 * Ein Kauf über 100.000 € erhöht den Wert, aber nicht die Rendite.
 */
(function (root) {
  'use strict';

  const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

  // Rendite eines Depots zwischen zwei Ständen, nur aus Kursbewegungen der gehaltenen Positionen.
  function periodReturn(s0, s1) {
    if (!s0.total) return 0;
    const now = new Map(s1.positions.map((p) => [p.isin || p.name, p]));
    let gain = 0;
    for (const p0 of s0.positions) {
      const key = p0.isin || p0.name;
      let p1Price = now.get(key)?.price;
      if (p1Price == null) {
        // inzwischen verkauft: Verkaufskurs aus den Transaktionen, sonst 0 % annehmen
        const sale = (s1.transactions || [])
          .filter((t) => t.isin === p0.isin && t.qty < 0 && t.date > s0.date && t.date <= s1.date && t.price)
          .sort(byDate).pop();
        p1Price = sale ? sale.price : p0.price;
      }
      if (p0.price) gain += p0.value * (p1Price / p0.price - 1);
    }
    return gain / s0.total;
  }

  // Ein- oder Auszahlung zwischen zwei Tageswerten aus dem Diagramm erkennen.
  // Eine Einzahlung landet auf dem Konto: Konto und Gesamtwert springen um denselben Betrag.
  // Ein Kauf verschiebt nur Geld vom Konto ins Depot, der Gesamtwert bleibt gleich.
  function stepFlow(a, b) {
    if (!(a.value > 0)) return 0;
    const dT = b.value - a.value;
    if (a.cash != null && b.cash != null) {
      const dC = b.cash - a.cash;
      return Math.abs(dC) > Math.max(0.005 * a.value, 1000) && Math.abs(dC - dT) < 0.3 * Math.abs(dC) ? dC : 0;
    }
    return Math.abs(dT) > 0.05 * a.value ? dT : 0;   // ohne Kontowerte: nur sehr große Sprünge
  }

  // Verlauf eines Depots: exakte Stände aus PDFs plus ungefähre Tageswerte aus Diagrammen (myWealth).
  // Zwischen zwei exakten Ständen zählt die Kursentwicklung der Positionen,
  // bei Diagrammwerten das Verhältnis der Werte ohne erkannte Ein- und Auszahlungen.
  // flow = Geld, das von außen dazukam (oder abging): steckt im Vermögen, aber nicht in der Rendite.
  function depotSeries(snaps) {
    const s = [...snaps].sort(byDate);
    const pts = new Map();
    for (const snap of s) {
      for (const h of snap.history?.points || []) pts.set(h.date, { date: h.date, value: h.total, securities: h.securities, cash: h.cash, approx: true });
    }
    for (const snap of s) pts.set(snap.date, { date: snap.date, value: snap.total, securities: snap.securitiesTotal, cash: snap.cashTotal, approx: false, snap });
    const list = [...pts.values()].sort(byDate);
    let idx = 1;
    for (let i = 0; i < list.length; i++) {
      list[i].flow = 0;
      if (i > 0) {
        const a = list[i - 1], b = list[i];
        let r = 1;
        if (a.snap && b.snap && a.snap.positions.length && b.snap.positions.length) r = 1 + periodReturn(a.snap, b.snap);
        else if (a.value > 0) r = (b.value - stepFlow(a, b)) / a.value;
        idx *= r;
        b.flow = b.value - a.value * r;
      }
      list[i].index = idx;
    }
    return list;
  }

  // Summe der Ein-/Auszahlungen nach d0 bis einschließlich d1
  function flowBetween(series, d0, d1) {
    return series.reduce((s, p) => (p.date > d0 && p.date <= d1 ? s + (p.flow || 0) : s), 0);
  }

  // Veränderung seit einem Stichtag (letzter Punkt am oder vor dem Tag)
  function changeSince(series, isoDate) {
    if (series.length < 2) return null;
    const last = series[series.length - 1];
    const base = [...series].reverse().find((p) => p.date <= isoDate && p !== last);
    if (!base) return null;
    return { pct: last.index / base.index - 1, eur: last.value - base.value, since: base.date, flow: flowBetween(series, base.date, last.date) };
  }

  // Was hat sich zwischen den letzten beiden PDFs im Depot geändert?
  function changesSinceLast(depot) {
    const prev = depot.prevSnap, cur = depot.latest;
    if (!prev) return null;
    const key = (p) => p.isin || p.name;
    const before = new Map(prev.positions.map((p) => [key(p), p]));
    const now = new Map(cur.positions.map((p) => [key(p), p]));
    const trades = depotTrades(depot).filter((t) => t.date > prev.date && t.date <= cur.date);
    const tradeFor = (p, sell) => trades.filter((t) => t.isin && t.isin === p.isin && (sell ? t.qty < 0 : t.qty > 0)).sort(byDate).pop() || null;
    const sold = [], added = [], more = [], less = [];
    for (const [k, p] of before) if (!now.has(k)) sold.push({ ...p, trade: tradeFor(p, true) });
    for (const [k, p] of now) {
      const q = before.get(k);
      if (!q) { added.push({ ...p, trade: tradeFor(p, false) }); continue; }
      const dq = p.qty - q.qty;
      if (q.qty && Math.abs(dq / q.qty) > 0.001) (dq > 0 ? more : less).push({ ...p, dq, trade: tradeFor(p, dq < 0) });
    }
    return { since: prev.date, until: cur.date, sold, added, more, less, flow: flowBetween(depot.series, prev.date, cur.date) };
  }

  // Käufe/Verkäufe eines Depots: aus dem Depot-PDF und aus einzelnen Abrechnungen, ohne Doppelte
  function depotTrades(depot) {
    const all = [...(depot.latest.transactions || []), ...(depot.trades || [])];
    const seen = new Set();
    return all.filter((t) => {
      const k = [t.isin, t.date, Math.round(t.qty || 0)].join('|');
      if (seen.has(k)) return false;
      seen.add(k); return true;
    }).sort((a, b) => -byDate(a, b));
  }
  function daysBefore(iso, n) {
    const d = new Date(iso + 'T12:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10);
  }

  // Ist-Stand gegen den Investmentplan (Startbetrag mit Zielrendite hochgerechnet)
  function planCompare(depot) {
    const plan = depot.latest.plan;
    if (!plan || !plan.startAmount || !plan.startDate || plan.targetReturn == null) return null;
    const years = (new Date(depot.latest.date) - new Date(plan.startDate)) / (365.25 * 864e5);
    if (years < 0) return null;
    // Ein-/Auszahlungen nach dem Start wachsen im Plan ab ihrem Datum mit
    const yrs = (iso) => (new Date(depot.latest.date) - new Date(iso)) / (365.25 * 864e5);
    const flows = (depot.series || []).filter((p) => p.date > plan.startDate && Math.abs(p.flow || 0) >= 2000);
    const expected = plan.startAmount * Math.pow(1 + plan.targetReturn, years)
      + flows.reduce((s, p) => s + p.flow * Math.pow(1 + plan.targetReturn, yrs(p.date)), 0);
    return {
      ...plan,
      years,
      expected,
      actual: depot.value,
      gap: depot.value - expected,
      flowSum: flows.reduce((s, p) => s + p.flow, 0),
      sinceStartPct: (depot.value - flows.reduce((s, p) => s + p.flow, 0)) / plan.startAmount - 1,
    };
  }

  // Abrechnung gehört zum Depot mit gleicher Depotnummer, sonst zum Depot derselben Bank
  const sameBank = (a, b) => /hypo|hvb|unicredit/i.test(a || '') === /hypo|hvb|unicredit/i.test(b || '') && /ing\b/i.test(a || '') === /ing\b/i.test(b || '');
  function tradeBelongs(t, d) {
    if (t.depotNr && d.depotNr) return t.depotNr === d.depotNr;
    return sameBank(t.bank, d.bank);
  }

  function buildModel(snapshots, depotMeta, trades = []) {
    const groups = new Map();
    for (const s of snapshots) {
      if (!groups.has(s.depotId)) groups.set(s.depotId, []);
      groups.get(s.depotId).push(s);
    }
    const depots = [];
    for (const [id, snaps] of groups) {
      const series = depotSeries(snaps);
      const sorted = [...snaps].sort(byDate);
      const latest = sorted[sorted.length - 1];
      const newest = sorted[sorted.length - 1], older = sorted.slice(0, -1);
      // Stände kommen evtl. täglich: Vergleich mit dem letzten Stand, der mindestens 7 Tage alt ist (sonst dem ältesten)
      const prevSnap = older.filter((s) => new Date(newest.date) - new Date(s.date) >= 7 * 864e5).pop() || older[0] || null;
      const last = series[series.length - 1];
      const d = {
        id,
        label: depotMeta?.[id]?.label || defaultLabel(latest),
        bank: latest.bank,
        custodian: latest.custodian,
        depotNr: latest.depotNr,
        series,
        latest,
        prevSnap,
        value: latest.total,
        approx: series.some((p) => p.approx),
        change30: changeSince(series, daysBefore(last.date, 30)),
        changeStart: series.length > 1 ? changeSince(series, series[0].date) : null,
      };
      d.trades = trades.filter((t) => tradeBelongs(t, d));
      // lesbare Namen: "ASML Holding N.V." (Depotauszug) statt "ASML HOLDINGEO -,09" (Übersicht)
      d.names = new Map();
      for (const s of sorted) for (const p of s.positions) if (p.isin && /[a-zäöü]/.test(p.name || '')) d.names.set(p.isin, p.name);
      d.plan = planCompare(d);
      // Gewinn seit Kauf, wenn die Bank zu (fast) allen Positionen den Kaufkurs liefert (ING)
      const withCost = latest.positions.filter((p) => p.cost);
      const covered = withCost.reduce((s, p) => s + p.value, 0), cost = withCost.reduce((s, p) => s + p.cost, 0);
      d.sinceBuy = cost && covered >= 0.99 * latest.securitiesTotal ? { pct: covered / cost - 1, eur: covered - cost } : null;
      d.changes = changesSinceLast(d);
      depots.push(d);
    }
    // Abrechnungen ohne passendes Depot-PDF (z. B. HVB, solange die Übersicht fehlt)
    const looseTrades = trades.filter((t) => !depots.some((d) => tradeBelongs(t, d))).sort((a, b) => -byDate(a, b));
    depots.sort((a, b) => b.value - a.value);

    // Gesamt: alle Stichtage. Fehlt ein Depot an einem Tag, wird zwischen seinen beiden Nachbarständen gleichmäßig verteilt,
    // sonst landet z. B. die Entwicklung von drei Monaten auf einem einzigen Tag.
    // Vor dem ersten Stand ist ein Depot unbekannt: im Vermögen zählt es mit seinem ersten Wert (kein scheinbarer Sprung),
    // in die Rendite geht es dort nicht ein.
    const estimates = [];
    for (const dp of depots) {
      let cum = 0;
      dp.series.forEach((p, i) => {
        cum += p.flow || 0; p.cum = cum;
        const q = dp.series[i - 1];
        if (q && new Date(p.date) - new Date(q.date) > 10 * 864e5) estimates.push({ label: dp.label, from: q.date, to: p.date });
      });
    }
    const pointAt = (series, iso) => {
      let i = -1;
      while (i + 1 < series.length && series[i + 1].date <= iso) i++;
      if (i < 0) return { value: series[0].value, index: null, cum: 0, approx: true };
      const a = series[i], b = series[i + 1];
      if (!b || a.date === iso) return a;
      const t = (new Date(iso) - new Date(a.date)) / (new Date(b.date) - new Date(a.date));
      const mix = (k) => a[k] + (b[k] - a[k]) * t;
      return { value: mix('value'), index: mix('index'), cum: mix('cum'), approx: true };
    };
    const dates = [...new Set(depots.flatMap((d) => d.series.map((p) => p.date)))].sort();
    const total = [];
    let idx = 1;
    let prevAt = null;
    for (const d of dates) {
      const at = depots.map((dp) => pointAt(dp.series, d));
      const value = at.reduce((s, p) => s + p.value, 0);
      let flow = 0;
      if (prevAt) {
        let base = 0, gain = 0;
        at.forEach((p, i) => {
          const q = prevAt[i];
          if (q.index == null) return;   // noch nicht erfasst
          base += q.value; gain += q.value * (p.index / q.index - 1);
          flow += p.cum - q.cum;
        });
        if (base) idx *= 1 + gain / base;
      }
      total.push({ date: d, value, index: idx, flow, complete: at.every((p) => p.index != null), approx: at.some((p) => p.approx) });
      prevAt = at;
    }
    const latestDate = dates[dates.length - 1] || null;
    for (const dp of depots) if (dp.series[0].date > dates[0]) estimates.push({ label: dp.label, before: dp.series[0].date });
    return {
      depots,
      total,
      value: depots.reduce((s, d) => s + d.value, 0),
      latestDate,
      approx: depots.some((d) => d.approx),
      looseTrades,
      estimates,
      change30: latestDate ? changeSince(total, daysBefore(latestDate, 30)) : null,
      changeStart: total.length > 1 ? changeSince(total, total[0].date) : null,
    };
  }

  function defaultLabel(s) {
    if (s.source === 'mywealth') return 'myWealth';
    return s.bank || 'Depot';
  }

  // Positionen eines Depots mit Veränderung gegenüber dem vorigen Stand und seit letztem Kauf
  function positionRows(depot) {
    const s = depot.latest;
    const prev = depot.prevSnap;
    const prevMap = new Map((prev?.positions || []).map((p) => [p.isin || p.name, p]));
    return s.positions.map((p) => {
      const q = prevMap.get(p.isin || p.name);
      const lastBuy = depotTrades(depot)
        .filter((t) => t.isin && t.isin === p.isin && t.qty > 0 && t.price && /Kauf/i.test(t.type))
        .sort(byDate).pop() || null;
      // seit Kauf: aus einer Abrechnung, sonst aus dem Einstandskurs der Bank (ING)
      const sinceBuy = lastBuy ? { date: lastBuy.date, price: lastBuy.price, pct: p.price / lastBuy.price - 1 }
        : p.buyPrice ? { date: null, price: p.buyPrice, pct: p.price / p.buyPrice - 1 } : null;
      return {
        ...p,
        name: depot.names?.get(p.isin) || p.name,
        changePct: q && q.price ? p.price / q.price - 1 : null,
        isNew: prev ? !q : false,
        lastBuy: sinceBuy,
      };
    });
  }

  // Grobe Aufteilung für "Teil Aktien, teil Geld"
  function assetClass(p) {
    const c = (p.category || '').toLowerCase();
    const n = (p.name || '').toLowerCase();
    // EUWAX Gold heißt im MoneyMoney-Export nur "Boerse Stuttgart Commodities"
    if (/gold(?!man)/.test(n) || /^DE000EWG/.test(p.isin || '')) return 'Gold';
    // Rentenfonds tragen dort keine Kategorie, nur Kürzel im Namen ("Corp.Bd", "L.G.B.")
    if (!c && /\bbd\b|l\.g\.b\./.test(n)) return 'Anleihen & Geldmarkt';
    if (/aktien|branchen|themen|equity|etf/.test(c)) return 'Aktien';
    if (/geldmarkt|renten|anleihe|bond/.test(c) || /bundesrepublik|anleihe|bond/.test(n)) return 'Anleihen & Geldmarkt';
    if (/misch|multidirektional/.test(c)) return 'Mischfonds';
    // ohne Kategorie (z. B. MoneyMoney-Export): Einzelwerte und ETFs als Aktien
    if (!c) return 'Aktien';
    return 'Sonstiges';
  }
  function allocation(snap) {
    const m = new Map();
    for (const p of snap.positions) m.set(assetClass(p), (m.get(assetClass(p)) || 0) + p.value);
    if (snap.cashTotal) m.set('Konto', (m.get('Konto') || 0) + snap.cashTotal);
    const total = [...m.values()].reduce((a, b) => a + b, 0) || 1;
    const order = ['Aktien', 'Mischfonds', 'Anleihen & Geldmarkt', 'Gold', 'Sonstiges', 'Konto'];
    return order.filter((k) => m.has(k)).map((k) => ({ label: k, value: m.get(k), share: m.get(k) / total }));
  }

  const api = { buildModel, periodReturn, positionRows, allocation, assetClass, changeSince, changesSinceLast, depotTrades, depotSeries };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.EasyEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
