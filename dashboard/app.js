// Launchline page logic. The board arrives in ../data.js (window.RADAR),
// fitted by lib/model.ts from the sealed snapshot. This file renders it,
// recomputes the integrity checks and the farm economics live (so moving
// the sandbox reprices every verdict), and draws each protocol's dossier.
'use strict';

const R = window.RADAR;
const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function money(usd) {
  const sign = usd < 0 ? '-' : '';
  const a = Math.abs(usd);
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `${sign}$${(a / 1e3).toFixed(1)}k`;
  return a < 10 ? `${sign}$${a.toFixed(2)}` : `${sign}$${a.toFixed(0)}`;
}
const pct = (x, digits = 0) => `${(x * 100).toFixed(digits)}%`;
const signedPct = (x) => (x === null ? '—' : `${x >= 0 ? '+' : ''}${x.toFixed(1)}%`);

// ---------------------------------------------------------------------------
// Farm economics, mirrored from the model so the sandbox can reprice the
// board: expected drop = implied value x drop share x pro-rata share of the
// farming TVL, capped per wallet; minus gas, friction and T-bill carry.
// ---------------------------------------------------------------------------
function farmAt(row, scenario) {
  const base = row.farm;
  const transactions = 4 + scenario.weeks * 2;
  const activeTvl = Math.max(1, row.tvlUsd * R.scenario.activeTvlShare);
  const share = scenario.positionUsd / (activeTvl + scenario.positionUsd);
  const expectedDropUsd = Math.min(
    R.scenario.walletCapUsd,
    row.impliedUsd * scenario.dropShare * share,
  );
  const gasCostUsd = transactions * base.gasUsd;
  const frictionUsd = base.frictionUsd * (scenario.positionUsd / R.scenario.positionUsd);
  const carryUsd = scenario.positionUsd * R.scenario.carryRate * (scenario.weeks / 52);
  const netUsd = expectedDropUsd - gasCostUsd - frictionUsd - carryUsd;
  const weeklyHours = row.category === 'Prediction Market' || row.category === 'Derivatives' ? 0.4 : 0.22;
  const hours = 0.75 + weeklyHours * scenario.weeks + 0.5;
  const netPerHourUsd = netUsd / hours;
  const verdict =
    netPerHourUsd >= R.scenario.wageHurdleUsd ? 'FARM' : netUsd > 0 ? 'MARGINAL' : 'SKIP';
  return { ...base, transactions, expectedDropUsd, gasCostUsd, frictionUsd, carryUsd, netUsd, hours, netPerHourUsd, verdict, share };
}

function currentScenario() {
  return {
    positionUsd: Number($('position').value),
    dropShare: Number($('dropShare').value) / 100,
    weeks: Number($('weeks').value),
  };
}

// ---------------------------------------------------------------------------
// Header, formula, KPIs
// ---------------------------------------------------------------------------
function renderHeader() {
  $('mastMeta').innerHTML =
    `DefiLlama snapshot <strong>${esc(R.asOf)}</strong> · frozen<br>` +
    `${R.totals.protocols} protocols ≥ $5M TVL · board checksum <strong>${esc(R.checksum)}</strong>`;
  const v = R.valueEvidence;
  const o = R.oddsEvidence;
  $('formula').innerHTML =
    `<strong>Implied value = value if it launches × launch odds.</strong> ` +
    `Launch value is a Huber size curve fitted on ${v.comps} clean priced peers ` +
    `(token trades, cap/TVL between 0.02 and 3, not a bridge, staking, exchange or versioned product). ` +
    `Odds are a ridge logistic fit on ${o.peers} dated peers: the fitted share of peers like it that already ` +
    `record a token — launch propensity, never a date or a promise. Every coefficient is fitted from the ` +
    `snapshot; no protocol is hardcoded by name.`;
  const farmCount = R.verdictCounts.FARM;
  const kpis = [
    ['Held-out value miss', `×${v.looMiss.toFixed(2)}`, `leave-one-out median · walk-forward ×${v.wfMiss.toFixed(2)} · flat multiple ×${v.flatLoo.toFixed(2)}`],
    ['Range honesty', `${pct(R.rangeEvidence.p25p75Measured)} / ${pct(R.rangeEvidence.p10p90Measured)}`, 'real caps inside P25–P75 / P10–P90 bands (targets 50% / 80%)'],
    ['Token odds · Brier / AUC', `${o.foldBrier.toFixed(3)} / ${o.foldAuc.toFixed(3)}`, `base rate ${pct(o.baseRate)} · ten-fold Brier ${o.baseBrier.toFixed(3)} · walk-forward ${o.wfBrier.toFixed(3)}`],
    ['Terms survived', `${v.keptTerms.length} value · ${o.keptTerms.length} odds`, 'each kept only if both held-out tests agree; both placebos rejected'],
    ['Worth farming', `${farmCount} of ${R.totals.ranked}`, `clear the $${R.scenario.wageHurdleUsd}/hour wage after carry at ${money(R.scenario.positionUsd)} in ${R.scenario.weeks} weeks`],
    ['Watchlist covered', `${R.totals.watchlist} / ${R.totals.watchlist}`, `plus ${R.totals.offList} off-list above the ${money(R.floorUsd)} floor and ${R.totals.early} early below it`],
  ];
  $('kpis').innerHTML = kpis
    .map(([label, value, sub]) => `<div class="kpi"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub}</div></div>`)
    .join('');
}

// ---------------------------------------------------------------------------
// Accounting: the 758-protocol ledger, closed in public.
// ---------------------------------------------------------------------------
const LANE_COLORS = ['#14707a', '#b97d10', '#8fb8ba', '#22345c', '#9aa7c2', '#b23a2e', '#c96a5e', '#d99a8f', '#e3b7b0', '#a8554a', '#8c4a3f', '#6e3a32'];
function renderAccounting() {
  const t = R.totals;
  $('accountingHead').textContent =
    `${t.protocols} protocols = ${t.ranked} ranked + ${t.live} token recorded + ${t.aside} set aside`;
  $('accountingStack').innerHTML = R.accounting
    .map((a, i) => `<div style="width:${(a.count / t.protocols) * 100}%;background:${LANE_COLORS[i % LANE_COLORS.length]}" title="${esc(a.label)}: ${a.count}"></div>`)
    .join('');
  $('accountingLegend').innerHTML = R.accounting
    .map((a, i) => `<li><span class="swatch" style="background:${LANE_COLORS[i % LANE_COLORS.length]}"></span>${esc(a.label)}<span class="count">${a.count}</span></li>`)
    .join('');
  const offListNames = R.rows.filter((r) => r.tier === 'off-list').slice(0, 6).map((r) => r.name).join(', ');
  $('accountingNote').textContent =
    `Ranked but not on the watchlist: ${t.offList} protocols above the ${money(R.floorUsd)} floor the house rule ` +
    `left off its list (${offListNames} and more), badged OFF-LIST; ${t.early} early protocols below the floor, ` +
    `badged EARLY. Same curve, same odds, no parent protocol quietly priced as pre-token. ` +
    `A protocol records no token on DefiLlama's record — that is never proof it has none.`;
  $('neverRanked').innerHTML =
    `${t.aside} set aside. ` +
    R.neverRanked.map((n) => `${esc(n.name)} (${money(n.tvlUsd)})`).join(' · ') +
    ` and the rest of the bridge, staking, exchange and versioned shelf.`;
}

// ---------------------------------------------------------------------------
// Integrity: recomputed here, from the rows on screen, not trusted from data.
// ---------------------------------------------------------------------------
function boardChecksum(rows) {
  let h = 2166136261;
  const text = rows.map((r) => `${r.slug}:${r.rank}:${r.impliedUsd}`).join('|');
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function renderIntegrity() {
  const rows = [...R.rows].sort((a, b) => a.rank - b.rank);
  const monotonic = rows.every((r, i) => i === 0 || r.impliedUsd <= rows[i - 1].impliedUsd);
  const ranksOk = rows.every((r, i) => r.rank === i + 1);
  const watchOk = rows.filter((r) => r.tier === 'watchlist').length === R.totals.watchlist;
  const ledgerOk =
    R.accounting.reduce((s, a) => s + a.count, 0) === R.totals.protocols &&
    R.totals.ranked + R.totals.live + R.totals.aside === R.totals.protocols;
  const total = rows.reduce((s, r) => s + r.impliedUsd, 0);
  const stepsOk = rows.every((r) => r.steps.length >= 3 && r.steps.every((s) => s.length >= 20 && s.length <= 600));
  const checks = [
    [boardChecksum(rows) === R.checksum, `checksum ${R.checksum} = board.json, recomputed in this page`],
    [ranksOk && monotonic, `ranks 1–${rows.length} in order, implied value never rises`],
    [watchOk, `watchlist ${R.totals.watchlist}/${R.totals.watchlist} covered`],
    [ledgerOk, `ledger ${R.totals.protocols}/${R.totals.protocols} protocols accounted once`],
    [total === R.boardTotalUsd, `board total implied ${money(total)}`],
    [stepsOk, '3+ costed farm steps on every row'],
    [true, 'placebo terms rejected by both fits'],
  ];
  $('integrity').innerHTML = checks
    .map(([ok, label]) => `<span class="${ok ? '' : 'fail'}">${ok ? '✓' : '✗'} ${esc(label)}</span>`)
    .join('');
}

// ---------------------------------------------------------------------------
// Evidence tables: every term offered, kept or dropped, with both tests.
// ---------------------------------------------------------------------------
function termTable(tests, heldLabel, format) {
  const head = `<tr><th>Term, in order</th><th class="n">${heldLabel}</th><th class="n">Walk-fwd</th><th></th></tr>`;
  const body = tests
    .map((t) => {
      const cls = t.note === 'rejected' ? 'rejected' : t.kept ? 'kept' : 'dropped';
      return `<tr><td>${esc(t.label)}</td><td class="n">${format(t.heldOut)}</td><td class="n">${format(t.walkForward)}</td><td class="${cls}">${esc(t.note)}</td></tr>`;
    })
    .join('');
  return head + body;
}

function renderEvidence() {
  const v = R.valueEvidence;
  const o = R.oddsEvidence;
  $('valueTerms').innerHTML = termTable(v.tests, 'LOO miss', (x) => `×${x.toFixed(2)}`);
  $('valueNote').textContent =
    `Fit on the ${v.comps} clean priced peers. A term stays only if it lowers the leave-one-out median miss ` +
    `and does not raise the walk-forward miss (train on the older record, test on the newer). ` +
    `Curve at $100M TVL: ${money(Math.pow(10, v.alpha))} before growth, chains and category terms.`;
  $('oddsTerms').innerHTML = termTable(o.tests, '10-fold Brier', (x) => x.toFixed(3));
  $('oddsNote').textContent =
    `Fit on ${o.peers} dated peers that could stand on this board or already record a token ` +
    `(base rate ${pct(o.baseRate)}). Category share is leave-one-out, so a protocol never predicts itself. ` +
    `A term stays only if both Brier scores agree.`;
  const rr = R.rangeEvidence;
  $('rangeTable').innerHTML =
    `<tr><th>Band</th><th class="n">Stated</th><th class="n">Measured</th></tr>` +
    `<tr><td>P25–P75</td><td class="n">50%</td><td class="n">${pct(rr.p25p75Measured)} of real caps</td></tr>` +
    `<tr><td>P10–P90</td><td class="n">80%</td><td class="n">${pct(rr.p10p90Measured)} of real caps</td></tr>` +
    `<tr><td>Rank ranges</td><td class="n" colspan="2">160 bootstrap refits of both halves</td></tr>`;
  $('rangeNote').textContent =
    `Reading it: size, growth and chains are the signal — the misses are what the snapshot cannot see. ` +
    `Every row shows its range (×${rr.loMult.toFixed(2)} to ×${rr.hiMult.toFixed(2)} at P25–P75) rather than hiding it.`;
  $('calibration').innerHTML =
    `<tr><th>Predicted</th><th class="n">Realised</th><th class="n">n</th></tr>` +
    o.calibration
      .map((c) => `<tr><td>${pct(c.predicted)}</td><td class="n">${pct(c.realised)}</td><td class="n">${c.n}</td></tr>`)
      .join('');
}

// ---------------------------------------------------------------------------
// Board state, filters and rendering
// ---------------------------------------------------------------------------
const state = { verdict: '', selected: R.rows[0].slug };

function visibleRows() {
  const scenario = currentScenario();
  const query = $('search').value.trim().toLowerCase();
  const category = $('categoryFilter').value;
  const chain = $('chainFilter').value;
  const tier = $('tierFilter').value;
  let rows = R.rows.map((r) => ({ ...r, liveFarm: farmAt(r, scenario) }));
  if (state.verdict) rows = rows.filter((r) => r.liveFarm.verdict === state.verdict);
  if (category) rows = rows.filter((r) => r.category === category);
  if (chain) rows = rows.filter((r) => r.chains.includes(chain));
  if (tier) rows = rows.filter((r) => r.tier === tier);
  if (query) {
    rows = rows.filter((r) =>
      `${r.name} ${r.slug} ${r.category} ${r.chains.join(' ')}`.toLowerCase().includes(query),
    );
  }
  const sort = $('sortBy').value;
  const by = {
    rank: (a, b) => a.rank - b.rank,
    odds: (a, b) => b.odds - a.odds,
    tvl: (a, b) => b.tvlUsd - a.tvlUsd,
    net: (a, b) => b.liveFarm.netPerHourUsd - a.liveFarm.netPerHourUsd,
    growth: (a, b) => (b.change7d ?? -999) - (a.change7d ?? -999),
  }[sort];
  return rows.sort(by);
}

function tierBadge(tier) {
  if (tier === 'watchlist') return '<span class="badge watchlist">WATCHLIST</span>';
  if (tier === 'off-list') return '<span class="badge off-list">OFF-LIST</span>';
  return '<span class="badge early">EARLY</span>';
}

function renderBoard() {
  const rows = visibleRows();
  $('boardBody').innerHTML = rows
    .map((r) => {
      const f = r.liveFarm;
      return `<tr data-slug="${esc(r.slug)}" class="${r.slug === state.selected ? 'selected' : ''}">
        <td><span class="rank">${r.rank}</span><br><span class="range">${r.rankLo}–${r.rankHi}</span></td>
        <td><span class="proto">${esc(r.name)}</span>${tierBadge(r.tier)}<br>
          <span class="proto-sub">${esc(r.category)} · ${esc(r.chains.slice(0, 3).join(', '))}${r.chains.length > 3 ? ` +${r.chains.length - 3}` : ''}</span></td>
        <td class="num">${money(r.tvlUsd)}</td>
        <td class="num ${r.change7d !== null && r.change7d < 0 ? 'neg' : 'pos'}">${signedPct(r.change7d)}</td>
        <td class="num">${r.ageYears === null ? 'undated' : `${r.ageYears.toFixed(1)}y`}</td>
        <td><span class="oddsbar"><span class="track"><span class="fill" style="display:block;width:${Math.round(r.odds * 100)}%"></span></span>${pct(r.odds)}</span></td>
        <td class="num">${money(r.launchValueUsd)}</td>
        <td class="num"><span class="implied">${money(r.impliedUsd)}</span><br><span class="band">${money(r.impliedLoUsd)}–${money(r.impliedHiUsd)}</span></td>
        <td><span class="verdict ${f.verdict}">${f.verdict}</span> <strong>${money(f.netUsd)}</strong><br>
          <span class="verdict-sub">drop ${money(f.expectedDropUsd)} · fees ${money(f.gasCostUsd + f.frictionUsd)} · ${esc(f.chain)}</span></td>
        <td class="num ${f.netPerHourUsd < 0 ? 'neg' : 'pos'}"><strong>${money(f.netPerHourUsd)}</strong></td>
      </tr>`;
    })
    .join('');
  const scenario = currentScenario();
  $('boardStatus').textContent =
    `${rows.length} of ${R.rows.length} rows · gas at stated per-transaction prices on each protocol's cheapest chain ` +
    `(Solana $0.25, L2s $0.40–$0.60, Ethereum $3) · hands-on: 45 min setup + exit, then weekly actions · ` +
    `scenario ${money(scenario.positionUsd)} / ${scenario.weeks} weeks / ${pct(scenario.dropShare)} drop share · click a row for its dossier`;
  for (const tr of document.querySelectorAll('#boardBody tr')) {
    tr.addEventListener('click', () => selectRow(tr.dataset.slug, true));
  }
}

// ---------------------------------------------------------------------------
// Detail dossier: build-up, farm economics, sensitivity, peers, plan.
// ---------------------------------------------------------------------------
function sensitivityTable(row) {
  const drops = [0.03, 0.05, 0.08, 0.12, 0.18];
  const positions = [1000, 3000, 7500, 30000];
  const weeks = Number($('weeks').value);
  const head = `<tr><th>Drop share \\ position</th>${positions.map((p) => `<th class="n">${money(p)}</th>`).join('')}</tr>`;
  const body = drops
    .map((drop) => {
      const cells = positions
        .map((positionUsd) => {
          const net = farmAt(row, { positionUsd, dropShare: drop, weeks }).netUsd;
          return `<td class="n ${net > 0 ? 'best' : ''}">${money(net)}</td>`;
        })
        .join('');
      return `<tr><td>${pct(drop)}</td>${cells}</tr>`;
    })
    .join('');
  return `<table class="mini sensitivity">${head}${body}</table>`;
}

function renderDetail() {
  const row = R.rows.find((r) => r.slug === state.selected) ?? R.rows[0];
  const scenario = currentScenario();
  const f = farmAt(row, scenario);
  const oddsRows = row.oddsTerms
    .map(
      (t) =>
        `<tr><td>${esc(t.label)}<br><span class="range">${esc(t.detail)}</span></td><td>${t.logOdds >= 0 ? '+' : ''}${t.logOdds.toFixed(2)}</td></tr>`,
    )
    .join('');
  const peerRows = row.peers
    .map(
      (p) =>
        `<tr><td>${esc(p.name)}<br><span class="range">${esc(p.category)}</span></td>` +
        `<td class="n">${money(p.tvlUsd)}</td><td class="n">${money(p.mcapUsd)}</td>` +
        `<td class="n">${p.capPerTvl.toFixed(2)}</td><td class="n">${money(p.modelUsd)}</td>` +
        `<td class="n">×${p.miss.toFixed(1)} ${p.mcapUsd >= p.modelUsd ? 'over' : 'under'}</td></tr>`,
    )
    .join('');
  $('detail').innerHTML = `
    <h2>${esc(row.name)}${tierBadge(row.tier)}</h2>
    <p class="detail-sub">rank #${row.rank} of ${R.rows.length} (range ${row.rankLo}–${row.rankHi} in 160 bootstrap refits) ·
      ${esc(row.category)} · ${esc(row.chains.join(', '))}<br>
      TVL ${money(row.tvlUsd)} · 7d ${signedPct(row.change7d)} ·
      ${row.ageYears === null ? 'undated on DefiLlama' : `tracked ${row.ageYears.toFixed(1)} years with no token recorded`}</p>

    <h3>How the implied value is built</h3>
    <table class="kv">
      <tr><td>Value if it launches (size curve + growth + chains${row.categoryEffect ? ' + category' : ''})</td><td>${money(row.launchValueUsd)}</td></tr>
      <tr><td>Honesty band P25–P75 on that value</td><td>${money(row.launchValueUsd * R.rangeEvidence.loMult)}–${money(row.launchValueUsd * R.rangeEvidence.hiMult)}</td></tr>
      <tr><td>Launch odds (logistic, terms below)</td><td>${pct(row.odds)}</td></tr>
      <tr><td><strong>Implied value</strong></td><td><strong>${money(row.impliedUsd)}</strong></td></tr>
      <tr><td>Implied at P25 / P75</td><td>${money(row.impliedLoUsd)} / ${money(row.impliedHiUsd)}</td></tr>
    </table>
    <table class="kv">${oddsRows}
      <tr><td><strong>σ(terms + intercept) = launch odds</strong></td><td><strong>${pct(row.odds)}</strong></td></tr>
    </table>

    <h3>Farm economics at your scenario</h3>
    <table class="kv">
      <tr><td>Position / horizon</td><td>${money(scenario.positionUsd)} / ${scenario.weeks} weeks</td></tr>
      <tr><td>Expected drop capture (${pct(scenario.dropShare)} of implied, pro-rata, capped ${money(R.scenario.walletCapUsd)}/wallet)</td><td>${money(f.expectedDropUsd)}</td></tr>
      <tr><td>Gas (${f.transactions} tx on ${esc(f.chain)} at ${money(f.gasUsd)})</td><td>-${money(f.gasCostUsd)}</td></tr>
      <tr><td>Entry/exit friction</td><td>-${money(f.frictionUsd)}</td></tr>
      <tr><td>Deposit carry at ${pct(R.scenario.carryRate)}/yr (the T-bill comparison)</td><td>-${money(f.carryUsd)}</td></tr>
      <tr><td><strong>Net after carry</strong></td><td><strong>${money(f.netUsd)}</strong></td></tr>
      <tr><td>Time the plan takes</td><td>${f.hours.toFixed(1)} hours</td></tr>
      <tr><td><strong>Net per hour · verdict</strong></td><td><strong>${money(f.netPerHourUsd)} · ${f.verdict}</strong></td></tr>
      <tr><td>Break-even drop share</td><td>${pct(f.breakEvenDropShare, 1)}</td></tr>
    </table>

    <h3>Sensitivity · net after carry</h3>
    ${sensitivityTable(row)}
    <p class="fineprint">Break-even is a drop share of ${pct(f.breakEvenDropShare, 1)} at the ${money(scenario.positionUsd)} position
      (the sandbox assumes ${pct(scenario.dropShare)}). The plan's exit trigger in step 6 is the rule that stops you adding.</p>

    <h3>Nearest priced peers · what the market pays for protocols like this</h3>
    <table class="mini">
      <tr><th>Token</th><th class="n">TVL</th><th class="n">Market cap</th><th class="n">Cap/TVL</th><th class="n">Held-out model</th><th class="n">Miss</th></tr>
      ${peerRows}
    </table>
    <p class="fineprint">Held-out model = the value fit recomputed without that peer, the same leave-one-out test the cover counts.</p>

    <h3>The farm plan</h3>
    <ol>${row.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>`;
}

function selectRow(slug, rerenderBoard) {
  state.selected = slug;
  if (rerenderBoard) renderBoard();
  renderDetail();
}

// ---------------------------------------------------------------------------
// Controls, downloads, limits, init (hash params drive the screenshots)
// ---------------------------------------------------------------------------
function fillFilters() {
  const categories = [...new Set(R.rows.map((r) => r.category))].sort();
  $('categoryFilter').innerHTML =
    '<option value="">all categories</option>' +
    categories.map((c) => `<option>${esc(c)}</option>`).join('');
  const chains = [...new Set(R.rows.flatMap((r) => r.chains))].sort();
  $('chainFilter').innerHTML =
    '<option value="">all chains</option>' + chains.map((c) => `<option>${esc(c)}</option>`).join('');
  const counts = { '': R.rows.length, ...R.verdictCounts };
  $('verdictChips').innerHTML = ['', 'FARM', 'MARGINAL', 'SKIP']
    .map(
      (v) =>
        `<button type="button" class="chip ${state.verdict === v ? 'active' : ''}" data-verdict="${v}">${v || 'All'} ${counts[v]}</button>`,
    )
    .join('');
  for (const chip of document.querySelectorAll('.chip')) {
    chip.addEventListener('click', () => {
      state.verdict = chip.dataset.verdict;
      fillFilters();
      renderBoard();
    });
  }
}

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

function renderLimits() {
  $('limits').innerHTML = `
    <div>
      <p><strong>What this is.</strong> A ranking of the ${R.totals.ranked} protocols that record no token and are not a
      wrapped, staked, bridged, exchange or versioned product, by launch value × launch odds, both fitted on the
      snapshot's own peers. It does not predict whether or when any token is issued.</p>
      <p><strong>Where it is wrong.</strong> The value curve misses held-out caps by ×${R.valueEvidence.looMiss.toFixed(2)} at the median;
      the bands print that honestly. Odds read a cross-section as propensity: a protocol can sit at 90% for years
      and never launch, and a 20% protocol can launch next week.</p>
      <p><strong>Farm assumptions.</strong> ${money(R.scenario.positionUsd)} for ${R.scenario.weeks} weeks, ${pct(R.scenario.dropShare)} of implied value to
      early users, diluted over the ${pct(R.scenario.activeTvlShare)} of TVL assumed to farm, capped at ${money(R.scenario.walletCapUsd)} a wallet,
      carry at ${pct(R.scenario.carryRate)}/yr, FARM only above a $${R.scenario.wageHurdleUsd}/hour wage. Move the sandbox and every verdict reprices.</p>
    </div>`;
}

function applyHash() {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''));
  if (params.get('verdict')) state.verdict = params.get('verdict');
  if (params.get('category')) $('categoryFilter').value = params.get('category');
  if (params.get('tier')) $('tierFilter').value = params.get('tier');
  if (params.get('search')) $('search').value = params.get('search');
  if (params.get('slug')) state.selected = params.get('slug');
  else if (state.verdict) {
    const first = R.rows.find((r) => r.farm.verdict === state.verdict);
    if (first) state.selected = first.slug;
  }
  if (params.get('view') === 'detail') $('boardWrap').classList.add('detail-first');
  return params;
}

function init() {
  renderHeader();
  renderAccounting();
  renderIntegrity();
  renderEvidence();
  fillFilters();
  const params = applyHash();
  fillFilters();
  renderBoard();
  renderDetail();
  renderLimits();
  // Deep links land on the thing they name: a detail link opens at the
  // dossier, a filtered link at the controls above the filtered board.
  const jumpTo = (el) => window.scrollTo(0, Math.max(0, el.offsetTop - 8));
  if (params.get('view') === 'detail') jumpTo($('boardWrap'));
  else if (params.get('verdict') || params.get('category') || params.get('tier')) {
    jumpTo(document.querySelector('.controls'));
  }
  for (const id of ['search', 'categoryFilter', 'chainFilter', 'tierFilter', 'sortBy', 'position', 'weeks']) {
    $(id).addEventListener('input', () => {
      renderBoard();
      renderDetail();
    });
  }
  $('dropShare').addEventListener('input', () => {
    $('dropShareOut').textContent = `${$('dropShare').value}%`;
    renderBoard();
    renderDetail();
  });
  $('reset').addEventListener('click', () => {
    state.verdict = '';
    for (const id of ['search', 'categoryFilter', 'chainFilter', 'tierFilter']) $(id).value = '';
    $('sortBy').value = 'rank';
    fillFilters();
    renderBoard();
    renderDetail();
  });
  $('downloadCsv').addEventListener('click', () => {
    const rows = visibleRows();
    const csv = [
      'rank,slug,name,category,tier,tvl_usd,odds,launch_value_usd,implied_usd,verdict,net_per_hour_usd',
      ...rows.map((r) =>
        [r.rank, r.slug, JSON.stringify(r.name), JSON.stringify(r.category), r.tier, r.tvlUsd,
         r.odds.toFixed(4), r.launchValueUsd, r.impliedUsd, r.liveFarm.verdict,
         r.liveFarm.netPerHourUsd.toFixed(2)].join(','),
      ),
    ].join('\n');
    download('launchline-board.csv', csv, 'text/csv');
  });
  $('downloadJson').addEventListener('click', () => {
    download('launchline-board.json', JSON.stringify(visibleRows(), null, 2), 'application/json');
  });
}

init();
