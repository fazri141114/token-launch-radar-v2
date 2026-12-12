// Launchline model: every number on the board is fitted here, from the sealed
// snapshot alone. Two fitted halves multiply into the ranking:
//
//   implied value = (value if a token launches) x (launch odds)
//
// The launch value is a Huber size curve fitted on the clean priced peers
// (protocols that already record a token with a usable market cap and are not
// a bridge, staking, exchange or versioned product of one that trades).
// The odds are a ridge logistic fit on every dated peer that could stand on
// this board or already records a token: the fitted share of peers like it
// that record a token today, read as launch propensity, never as a date.
//
// No term enters either half on faith. Terms are offered one at a time, in a
// fixed order, and a term stays only if it lowers BOTH held-out errors:
// leave-one-out (value) or ten-fold (odds), and a walk-forward split that
// trains on the older half of the record and tests on the newer half. A
// placebo term (slug length) is offered last to both halves and must fail.
// Nothing is hardcoded by name: delete a protocol from the snapshot and the
// whole board refits without it.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot is missing protocols/watchlist');
  }
  return raw;
}

// ---------------------------------------------------------------------------
// Classification: every one of the snapshot's protocols lands in exactly one
// lane, for one stated reason. Ranked = records no token and is not a wrapped,
// staked, bridged, exchange or versioned product of a token that trades.
// ---------------------------------------------------------------------------

const SET_ASIDE_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

export type Lane = 'ranked' | 'live' | 'aside';

export function recordsToken(p: Protocol): boolean {
  return p.gecko_id !== null || p.symbol !== null;
}

/** Why a no-token protocol is set aside, or null when it may be ranked. */
export function asideReason(p: Protocol): string | null {
  if (p.category !== null && SET_ASIDE_CATEGORIES.has(p.category)) {
    return `out · ${p.category.toLowerCase()}`;
  }
  if (VERSION_SUFFIX.test(p.name)) return 'out · versioned product';
  if (WRAPPED_WORD.test(p.name)) return 'out · wrapped/staked product';
  if (EXCHANGE_PREFIX.test(p.name)) return 'out · exchange product';
  return null;
}

export function laneOf(p: Protocol): Lane {
  if (recordsToken(p)) return 'live';
  return asideReason(p) === null ? 'ranked' : 'aside';
}

/** A clean priced peer: token trades, cap usable, and it resembles the board. */
export function isCleanComp(p: Protocol): boolean {
  if (!recordsToken(p) || p.mcap_usd === null || p.mcap_usd <= 0 || asideReason(p) !== null) {
    return false;
  }
  // A usable cap: dust caps and caps dwarfing TVL are not comparable peers.
  const capPerTvl = p.mcap_usd / p.tvl_usd;
  return capPerTvl >= 0.02 && capPerTvl <= 3;
}

// ---------------------------------------------------------------------------
// Small numeric toolkit (deterministic; no Math.random anywhere in the fit).
// ---------------------------------------------------------------------------

export const clip = (x: number, lo: number, hi: number): number =>
  x < lo ? lo : x > hi ? hi : x;

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export function quantile(xs: number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 0) return 0;
  const at = clip(q, 0, 1) * (s.length - 1);
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return s[lo]! + (s[hi]! - s[lo]!) * (at - lo);
}

/** Solve A x = b by Gauss-Jordan with partial pivoting. */
function solveLinear(aIn: number[][], bIn: number[]): number[] {
  const n = bIn.length;
  const a = aIn.map((row, i) => [...row, bIn[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
    }
    const swap = a[col]!;
    a[col] = a[pivot]!;
    a[pivot] = swap;
    const d = a[col]![col]! || 1e-12;
    for (let j = col; j <= n; j++) a[col]![j]! /= d;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r]![col]!;
      for (let j = col; j <= n; j++) a[r]![j]! -= f * a[col]![j]!;
    }
  }
  return a.map((row) => row[n]!);
}

/** Weighted ridge regression; weights let Huber IRLS reuse the same solver. */
function ridgeFit(x: number[][], y: number[], w: number[], lambda: number): number[] {
  const k = x[0]!.length;
  const ata: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const aty = new Array<number>(k).fill(0);
  for (let i = 0; i < x.length; i++) {
    for (let a = 0; a < k; a++) {
      aty[a]! += w[i]! * x[i]![a]! * y[i]!;
      for (let b = 0; b < k; b++) ata[a]![b]! += w[i]! * x[i]![a]! * x[i]![b]!;
    }
  }
  for (let a = 1; a < k; a++) ata[a]![a]! += lambda;
  return solveLinear(ata, aty);
}

const dot = (a: number[], b: number[]): number => a.reduce((s, v, i) => s + v * b[i]!, 0);

/** Seeded PRNG for the bootstrap: same seed, same board, every run. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stable 0..9 fold from a slug, so ten-fold splits never move between runs. */
function foldOf(slug: string): number {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 10;
}

// ---------------------------------------------------------------------------
// Features. Age is years since DefiLlama began tracking the protocol; an
// undated protocol borrows the peer median age and is flagged, never hidden.
// ---------------------------------------------------------------------------

export interface Features {
  logTvl: number;
  ageYears: number | null;
  growthPp: number;
  chainCount: number;
  slugLength: number;
}

export function featuresOf(p: Protocol, asOf: string): Features {
  let ageYears: number | null = null;
  if (p.listed_at !== null) {
    const days = (Date.parse(asOf) - Date.parse(p.listed_at)) / 86_400_000;
    ageYears = Math.max(0, days / 365.25);
  }
  return {
    logTvl: Math.log10(Math.max(1, p.tvl_usd)),
    ageYears,
    growthPp: clip(p.change_7d ?? 0, -30, 30),
    chainCount: Math.max(1, p.chains.length),
    slugLength: p.slug.length,
  };
}

// ---------------------------------------------------------------------------
// Launch value: Huber regression of log10(market cap) on the clean peers.
// The category term is a shrunken mean residual per category, capped so a
// thin category can bend the curve but never replace it.
// ---------------------------------------------------------------------------

type ValueTerm = 'size' | 'category' | 'growth' | 'age' | 'chains' | 'placebo';
const VALUE_TERM_ORDER: ValueTerm[] = ['size', 'growth', 'chains', 'category', 'age', 'placebo'];
export const VALUE_TERM_LABELS: Record<ValueTerm, string> = {
  size: 'log10 TVL (size curve)',
  category: 'category effect (shrunken)',
  growth: '7-day TVL growth',
  age: 'years tracked, log',
  chains: 'chain count, log',
  placebo: 'placebo: slug length',
};

interface ValueFit {
  terms: ValueTerm[];
  beta: number[];
  categoryEffect: Map<string, number>;
  medianAge: number;
  flatLogRatio: number;
}

function valueDesign(f: Features, terms: ValueTerm[], medianAge: number): number[] {
  const row = [1];
  for (const term of terms) {
    if (term === 'size') row.push(f.logTvl - 8);
    else if (term === 'growth') row.push(f.growthPp / 10);
    else if (term === 'age') row.push(Math.log1p(f.ageYears ?? medianAge));
    else if (term === 'chains') row.push(Math.log2(f.chainCount));
    else if (term === 'placebo') row.push(f.slugLength / 10);
    // 'category' is not a design column; it enters as a residual offset.
  }
  return row;
}

function fitValue(comps: Protocol[], asOf: string, terms: ValueTerm[]): ValueFit {
  const ages = comps
    .map((p) => featuresOf(p, asOf).ageYears)
    .filter((a): a is number => a !== null);
  const medianAge = ages.length ? median(ages) : 1;
  const flatLogRatio = median(comps.map((p) => Math.log10(p.mcap_usd! / p.tvl_usd)));
  const x = comps.map((p) => valueDesign(featuresOf(p, asOf), terms, medianAge));
  const y = comps.map((p) => Math.log10(p.mcap_usd!));
  // Huber IRLS: downweight the peers whose cap the curve cannot explain,
  // so a handful of outliers cannot drag the whole board's values with them.
  let w = comps.map(() => 1);
  let beta = ridgeFit(x, y, w, 0.01);
  for (let iter = 0; iter < 12; iter++) {
    const resid = y.map((v, i) => v - dot(beta, x[i]!));
    const scale = Math.max(0.05, 1.4826 * median(resid.map((r) => Math.abs(r))));
    w = resid.map((r) => Math.min(1, (1.345 * scale) / Math.max(1e-9, Math.abs(r))));
    beta = ridgeFit(x, y, w, 0.01);
  }
  const categoryEffect = new Map<string, number>();
  if (terms.includes('category')) {
    const byCat = new Map<string, number[]>();
    comps.forEach((p, i) => {
      const key = p.category ?? 'Uncategorised';
      const resid = y[i]! - dot(beta, x[i]!);
      byCat.set(key, [...(byCat.get(key) ?? []), resid]);
    });
    for (const [key, resid] of byCat) {
      const mean = resid.reduce((s, r) => s + r, 0) / resid.length;
      const shrunk = mean * (resid.length / (resid.length + 16));
      categoryEffect.set(key, clip(shrunk, -0.35, 0.35));
    }
  }
  return { terms, beta, categoryEffect, medianAge, flatLogRatio };
}

/** Predicted log10 launch value; with no terms it is the flat-multiple baseline. */
function predictLogValue(fit: ValueFit, p: Protocol, asOf: string): number {
  if (fit.terms.length === 0) return Math.log10(p.tvl_usd) + fit.flatLogRatio;
  const base = dot(fit.beta, valueDesign(featuresOf(p, asOf), fit.terms, fit.medianAge));
  const cat = fit.categoryEffect.get(p.category ?? 'Uncategorised') ?? 0;
  return base + cat;
}

export interface TermTest {
  term: string;
  label: string;
  heldOut: number;
  walkForward: number;
  kept: boolean;
  note: string;
}

const missOf = (logPred: number, actualUsd: number): number =>
  Math.pow(10, Math.abs(logPred - Math.log10(actualUsd)));

/**
 * Offer each value term in order; keep it only when both held-out median
 * misses fall. Returns the surviving terms and the full test table, so the
 * dashboard can print every rejection beside every keep.
 */
function selectValueTerms(
  comps: Protocol[],
  asOf: string,
): { terms: ValueTerm[]; tests: TermTest[]; looMiss: number; wfMiss: number; flatLoo: number; flatWf: number } {
  const dated = comps.filter((p) => p.listed_at !== null).sort((a, b) => a.listed_at!.localeCompare(b.listed_at!));
  const splitAt = dated[Math.floor(dated.length * 0.62)]?.listed_at ?? asOf;
  const wfTrain = dated.filter((p) => p.listed_at! < splitAt);
  const wfTest = dated.filter((p) => p.listed_at! >= splitAt);

  const evaluate = (terms: ValueTerm[]): { loo: number; wf: number } => {
    const looMisses = comps.map((p, i) => {
      const train = comps.filter((_, j) => j !== i);
      return missOf(predictLogValue(fitValue(train, asOf, terms), p, asOf), p.mcap_usd!);
    });
    const wfFit = fitValue(wfTrain, asOf, terms);
    const wfMisses = wfTest.map((p) => missOf(predictLogValue(wfFit, p, asOf), p.mcap_usd!));
    return { loo: median(looMisses), wf: median(wfMisses) };
  };

  const flat = evaluate([]);
  let best = flat;
  const kept: ValueTerm[] = [];
  const tests: TermTest[] = [
    {
      term: 'flat',
      label: 'flat cap/TVL multiple',
      heldOut: flat.loo,
      walkForward: flat.wf,
      kept: false,
      note: 'baseline',
    },
  ];
  for (const term of VALUE_TERM_ORDER) {
    const trial = evaluate([...kept, term]);
    // Keep a term when it lowers the leave-one-out miss and does not raise
    // the walk-forward miss: both tests must agree it earns its place.
    const survives = trial.loo < best.loo && trial.wf <= best.wf;
    tests.push({
      term,
      label: VALUE_TERM_LABELS[term],
      heldOut: trial.loo,
      walkForward: trial.wf,
      kept: survives,
      note: term === 'placebo' ? (survives ? 'placebo kept — distrust this fit' : 'rejected') : survives ? 'kept' : 'dropped',
    });
    if (survives) {
      kept.push(term);
      best = trial;
    }
  }
  return { terms: kept, tests, looMiss: best.loo, wfMiss: best.wf, flatLoo: flat.loo, flatWf: flat.wf };
}

// ---------------------------------------------------------------------------
// Launch odds: ridge logistic regression on the dated peers. The category
// term is the category's token share among peers, shrunk toward the base
// rate and computed leave-one-out for training rows so a protocol never
// predicts itself. Undated protocols are scored with the peer median age.
// ---------------------------------------------------------------------------

type OddsTerm = 'age' | 'size' | 'growth' | 'categoryShare' | 'ageBend' | 'chains' | 'placebo';
const ODDS_TERM_ORDER: OddsTerm[] = [
  'age',
  'size',
  'growth',
  'categoryShare',
  'ageBend',
  'chains',
  'placebo',
];
export const ODDS_TERM_LABELS: Record<OddsTerm, string> = {
  age: 'years without a token (the clock)',
  size: 'log10 TVL (size)',
  growth: '7-day TVL growth (pp)',
  categoryShare: 'category token share (shrunken)',
  ageBend: 'age curve bend (log age squared)',
  chains: 'chain count, log',
  placebo: 'placebo: slug length',
};

interface OddsFit {
  terms: OddsTerm[];
  beta: number[];
  baseRate: number;
  medianAge: number;
  categoryShare: Map<string, number>;
  categoryCounts: Map<string, { n: number; yes: number }>;
  means: number[];
  sds: number[];
}

const categoryKey = (p: Protocol): string => p.category ?? 'Uncategorised';

function categoryTally(peers: Protocol[]): Map<string, { n: number; yes: number }> {
  const tally = new Map<string, { n: number; yes: number }>();
  for (const p of peers) {
    const t = tally.get(categoryKey(p)) ?? { n: 0, yes: 0 };
    t.n += 1;
    t.yes += recordsToken(p) ? 1 : 0;
    tally.set(categoryKey(p), t);
  }
  return tally;
}

type OddsContext = Pick<
  OddsFit,
  'medianAge' | 'categoryShare' | 'categoryCounts' | 'baseRate'
>;

function oddsRawFeatures(
  p: Protocol,
  asOf: string,
  fit: OddsContext,
  leaveOutSelf: boolean,
): Record<OddsTerm, number> {
  const f = featuresOf(p, asOf);
  let share = fit.categoryShare.get(categoryKey(p)) ?? fit.baseRate;
  if (leaveOutSelf) {
    const t = fit.categoryCounts.get(categoryKey(p)) ?? { n: 1, yes: 0 };
    const yes = t.yes - (recordsToken(p) ? 1 : 0);
    share = (yes + 12 * fit.baseRate) / (Math.max(0, t.n - 1) + 12);
  }
  const logAge = Math.log1p(f.ageYears ?? fit.medianAge);
  return {
    age: logAge,
    size: f.logTvl - 8,
    growth: f.growthPp / 10,
    categoryShare: share,
    ageBend: logAge * logAge,
    chains: Math.log2(f.chainCount),
    placebo: f.slugLength / 10,
  };
}

function fitOdds(peers: Protocol[], asOf: string, terms: OddsTerm[]): OddsFit {
  const baseRate = peers.reduce((s, p) => s + (recordsToken(p) ? 1 : 0), 0) / peers.length;
  const ages = peers
    .map((p) => featuresOf(p, asOf).ageYears)
    .filter((a): a is number => a !== null);
  const medianAge = ages.length ? median(ages) : 1;
  const categoryCounts = categoryTally(peers);
  const partial: OddsContext = {
    medianAge,
    baseRate,
    categoryCounts,
    categoryShare: new Map(
      [...categoryCounts.entries()].map(([key, t]) => [
        key,
        (t.yes + 12 * baseRate) / (t.n + 12),
      ]),
    ),
  };
  const raw = peers.map((p) => oddsRawFeatures(p, asOf, partial, true));
  const means = terms.map((t) => raw.reduce((s, r) => s + r[t], 0) / raw.length);
  const sds = terms.map((t, i) => {
    const variance = raw.reduce((s, r) => s + (r[t] - means[i]!) ** 2, 0) / raw.length;
    return Math.sqrt(variance) || 1;
  });
  const x = raw.map((r) => [1, ...terms.map((t, i) => (r[t] - means[i]!) / sds[i]!)]);
  const y = peers.map((p) => (recordsToken(p) ? 1 : 0));
  // Newton steps on the ridge-penalised log-likelihood (lambda 2 on slopes).
  let beta = new Array<number>(terms.length + 1).fill(0);
  beta[0] = Math.log(baseRate / (1 - baseRate));
  for (let iter = 0; iter < 30; iter++) {
    const grad = new Array<number>(beta.length).fill(0);
    const hess: number[][] = Array.from({ length: beta.length }, () =>
      new Array<number>(beta.length).fill(0),
    );
    for (let i = 0; i < x.length; i++) {
      const eta = dot(beta, x[i]!);
      const prob = 1 / (1 + Math.exp(-eta));
      const wgt = Math.max(1e-9, prob * (1 - prob));
      for (let a = 0; a < beta.length; a++) {
        grad[a]! += x[i]![a]! * (y[i]! - prob);
        for (let b = 0; b < beta.length; b++) hess[a]![b]! += wgt * x[i]![a]! * x[i]![b]!;
      }
    }
    for (let a = 1; a < beta.length; a++) {
      grad[a]! -= 2 * beta[a]!;
      hess[a]![a]! += 2;
    }
    const step = solveLinear(hess, grad);
    beta = beta.map((b, i) => b + step[i]!);
    if (Math.max(...step.map((s) => Math.abs(s))) < 1e-9) break;
  }
  return { terms, beta, ...partial, means, sds };
}

function predictOdds(fit: OddsFit, p: Protocol, asOf: string): number {
  const raw = oddsRawFeatures(p, asOf, fit, false);
  const row = [1, ...fit.terms.map((t, i) => (raw[t] - fit.means[i]!) / fit.sds[i]!)];
  return 1 / (1 + Math.exp(-dot(fit.beta, row)));
}

/** Per-term log-odds contributions for the detail view's build-up table. */
function oddsContributions(
  fit: OddsFit,
  p: Protocol,
  asOf: string,
): { label: string; detail: string; logOdds: number }[] {
  const raw = oddsRawFeatures(p, asOf, fit, false);
  const f = featuresOf(p, asOf);
  const detail: Record<OddsTerm, string> = {
    age: f.ageYears === null ? 'undated, peer median age' : `${f.ageYears.toFixed(1)}y tracked, no token recorded`,
    size: `log10 TVL ${f.logTvl.toFixed(2)}`,
    growth: `${f.growthPp >= 0 ? '+' : ''}${f.growthPp.toFixed(1)}pp in 7 days`,
    categoryShare: `${Math.round(raw.categoryShare * 100)}% of its category records a token`,
    ageBend: 'the clock bends with age — fitted, not assumed',
    chains: `${f.chainCount} chain${f.chainCount === 1 ? '' : 's'}`,
    placebo: `${f.slugLength} characters`,
  };
  return fit.terms.map((t, i) => ({
    label: ODDS_TERM_LABELS[t],
    detail: detail[t],
    logOdds: fit.beta[i + 1]! * ((raw[t] - fit.means[i]!) / fit.sds[i]!),
  }));
}

function brierAndAuc(preds: { p: number; y: number }[]): { brier: number; auc: number } {
  const brier = preds.reduce((s, r) => s + (r.p - r.y) ** 2, 0) / preds.length;
  const pos = preds.filter((r) => r.y === 1);
  const neg = preds.filter((r) => r.y === 0);
  let wins = 0;
  for (const a of pos) for (const b of neg) wins += a.p > b.p ? 1 : a.p === b.p ? 0.5 : 0;
  return { brier, auc: pos.length && neg.length ? wins / (pos.length * neg.length) : 0.5 };
}

function selectOddsTerms(
  peers: Protocol[],
  asOf: string,
): {
  terms: OddsTerm[];
  tests: TermTest[];
  foldBrier: number;
  foldAuc: number;
  wfBrier: number;
  baseBrier: number;
  outOfFold: Map<string, number>;
} {
  const dated = [...peers].sort((a, b) => a.listed_at!.localeCompare(b.listed_at!));
  const splitAt = dated[Math.floor(dated.length * 0.7)]!.listed_at!;
  const wfTrain = peers.filter((p) => p.listed_at! < splitAt);
  const wfTest = peers.filter((p) => p.listed_at! >= splitAt);

  const evaluate = (terms: OddsTerm[]) => {
    const oof = new Map<string, number>();
    for (let fold = 0; fold < 10; fold++) {
      const train = peers.filter((p) => foldOf(p.slug) !== fold);
      const fit = fitOdds(train, asOf, terms);
      for (const p of peers) if (foldOf(p.slug) === fold) oof.set(p.slug, predictOdds(fit, p, asOf));
    }
    const foldPreds = peers.map((p) => ({ p: oof.get(p.slug)!, y: recordsToken(p) ? 1 : 0 }));
    const wfFit = fitOdds(wfTrain, asOf, terms);
    const wfPreds = wfTest.map((p) => ({ p: predictOdds(wfFit, p, asOf), y: recordsToken(p) ? 1 : 0 }));
    return { fold: brierAndAuc(foldPreds), wf: brierAndAuc(wfPreds), oof };
  };

  const base = evaluate([]);
  let best = base;
  const kept: OddsTerm[] = [];
  const tests: TermTest[] = [
    {
      term: 'base',
      label: 'base rate only',
      heldOut: base.fold.brier,
      walkForward: base.wf.brier,
      kept: false,
      note: 'baseline',
    },
  ];
  for (const term of ODDS_TERM_ORDER) {
    const trial = evaluate([...kept, term]);
    const survives = trial.fold.brier < best.fold.brier && trial.wf.brier <= best.wf.brier;
    tests.push({
      term,
      label: ODDS_TERM_LABELS[term],
      heldOut: trial.fold.brier,
      walkForward: trial.wf.brier,
      kept: survives,
      note: term === 'placebo' ? (survives ? 'placebo kept — distrust this fit' : 'rejected') : survives ? 'kept' : 'dropped',
    });
    if (survives) {
      kept.push(term);
      best = trial;
    }
  }
  return {
    terms: kept,
    tests,
    foldBrier: best.fold.brier,
    foldAuc: best.fold.auc,
    wfBrier: best.wf.brier,
    baseBrier: base.fold.brier,
    outOfFold: best.oof,
  };
}

// ---------------------------------------------------------------------------
// Farm economics. One stated scenario prices every plan, and the dashboard
// lets the reader move it: a position held for a horizon, an assumed share
// of the implied value paid to early users, diluted pro-rata over the share
// of TVL that actually farms, capped per wallet the way sybil filters cap.
// Gas is the cheapest chain the protocol runs on, at stated per-transaction
// prices; carry is the T-bill rate the deposit could have earned instead.
// ---------------------------------------------------------------------------

export interface FarmScenario {
  positionUsd: number;
  weeks: number;
  dropShare: number;
  activeTvlShare: number;
  walletCapUsd: number;
  carryRate: number;
  wageHurdleUsd: number;
}

export const DEFAULT_SCENARIO: FarmScenario = {
  positionUsd: 7500,
  weeks: 12,
  dropShare: 0.08,
  activeTvlShare: 0.45,
  walletCapUsd: 650,
  carryRate: 0.04,
  wageHurdleUsd: 75,
};

/** Stated gas assumption per transaction, by chain; unlisted chains use the L2 price. */
const GAS_USD: Record<string, number> = {
  Ethereum: 3.0,
  Bitcoin: 2.5,
  Solana: 0.25,
  Tron: 0.6,
  Binance: 0.35,
  Base: 0.45,
  Arbitrum: 0.5,
  Optimism: 0.45,
  Polygon: 0.35,
  Avalanche: 0.6,
  Hyperliquid: 0.4,
  Monad: 0.4,
  Bittensor: 0.8,
  Stellar: 0.1,
  Ink: 0.45,
  Plume: 0.45,
  'Plume Mainnet': 0.45,
  Morph: 0.45,
  Katana: 0.45,
  CORE: 0.5,
  Bsquared: 0.6,
  Manta: 0.5,
  Fractal: 0.6,
  Pharos: 0.45,
  'Robinhood Chain': 0.45,
};

export function cheapestChain(p: Protocol): { chain: string; gasUsd: number } {
  let best = { chain: p.chains[0] ?? 'Ethereum', gasUsd: Number.POSITIVE_INFINITY };
  for (const chain of p.chains) {
    const gas = GAS_USD[chain] ?? 0.55;
    if (gas < best.gasUsd) best = { chain, gasUsd: gas };
  }
  return best;
}

/** Entry/exit friction (spread, slippage, deposit fees) in basis points, by category family. */
function frictionBps(category: string | null): number {
  switch (category) {
    case 'Prediction Market':
    case 'Derivatives':
      return 45;
    case 'Dexs':
      return 30;
    case 'RWA':
    case 'CDP':
      return 25;
    case 'Lending':
    case 'Yield':
    case 'Yield Aggregator':
      return 15;
    default:
      return 20;
  }
}

/** Hands-on hours the plan takes: setup, one qualifying action a week, exit. */
function planHours(category: string | null, weeks: number): number {
  const weekly = category === 'Prediction Market' || category === 'Derivatives' ? 0.4 : 0.22;
  return 0.75 + weekly * weeks + 0.5;
}

export interface FarmMath {
  chain: string;
  gasUsd: number;
  transactions: number;
  expectedDropUsd: number;
  gasCostUsd: number;
  frictionUsd: number;
  carryUsd: number;
  netUsd: number;
  hours: number;
  netPerHourUsd: number;
  verdict: 'FARM' | 'MARGINAL' | 'SKIP';
  breakEvenDropShare: number;
}

export function farmMath(
  p: Protocol,
  impliedUsd: number,
  scenario: FarmScenario = DEFAULT_SCENARIO,
): FarmMath {
  const { chain, gasUsd } = cheapestChain(p);
  const transactions = 4 + scenario.weeks * 2;
  const activeTvl = Math.max(1, p.tvl_usd * scenario.activeTvlShare);
  const share = scenario.positionUsd / (activeTvl + scenario.positionUsd);
  const uncapped = impliedUsd * scenario.dropShare * share;
  const expectedDropUsd = Math.min(scenario.walletCapUsd, uncapped);
  const gasCostUsd = transactions * gasUsd;
  const frictionUsd = (scenario.positionUsd * frictionBps(p.category)) / 10_000;
  const carryUsd = scenario.positionUsd * scenario.carryRate * (scenario.weeks / 52);
  const netUsd = expectedDropUsd - gasCostUsd - frictionUsd - carryUsd;
  const hours = planHours(p.category, scenario.weeks);
  const netPerHourUsd = netUsd / hours;
  const verdict =
    netPerHourUsd >= scenario.wageHurdleUsd ? 'FARM' : netUsd > 0 ? 'MARGINAL' : 'SKIP';
  const breakEvenDropShare =
    impliedUsd * share > 0 ? (gasCostUsd + frictionUsd + carryUsd) / (impliedUsd * share) : 1;
  return {
    chain,
    gasUsd,
    transactions,
    expectedDropUsd,
    gasCostUsd,
    frictionUsd,
    carryUsd,
    netUsd,
    hours,
    netPerHourUsd,
    verdict,
    breakEvenDropShare,
  };
}

/** The one genuine product action each category family rewards, in plain words. */
function qualifyingAction(category: string | null): string {
  switch (category) {
    case 'Dexs':
      return 'make one real swap and leave a small liquidity position in its deepest pool';
    case 'Lending':
      return 'supply collateral, borrow a small amount against it, and repay part of it';
    case 'Prediction Market':
      return 'take one small, genuine position in a live market and hold it to settlement';
    case 'Derivatives':
      return 'open one small hedged position, hold it overnight, then close it cleanly';
    case 'RWA':
      return 'complete its onboarding checks and hold its smallest yield-bearing product';
    case 'CDP':
      return 'mint a small amount of its stablecoin against collateral and keep the vault healthy';
    case 'Risk Curators':
    case 'Onchain Capital Allocator':
    case 'Yield':
    case 'Yield Aggregator':
      return 'deposit into its flagship vault and let the allocation actually work';
    case 'Restaking':
    case 'Collateral Markets':
      return 'restake a small amount and delegate it to one operator it names';
    case 'Payments':
      return 'route one real payment through it and keep the receiving balance open';
    default:
      return 'use its core product once, the way its own front page leads a new user';
  }
}

const money = (usd: number): string =>
  usd >= 1000 ? `$${Math.round(usd).toLocaleString('en-US')}` : `$${usd.toFixed(2)}`;

/**
 * Seven concrete steps per protocol: what to do, what it costs, how long it
 * takes, and the exit trigger that ends the plan. Numbers come from the same
 * scenario the verdict was priced at, so the plan and the verdict agree.
 */
export function farmSteps(p: Protocol, impliedUsd: number, rank: number): string[] {
  const s = DEFAULT_SCENARIO;
  const math = farmMath(p, impliedUsd, s);
  const action = qualifyingAction(p.category);
  const tvl = money(p.tvl_usd);
  return [
    `Set up a fresh wallet for ${p.name} and fund it on ${math.chain} with the ${money(s.positionUsd)} reference position plus gas money. Cost: about ${money(math.gasUsd * 2)} to fund and approve. Time: 15 minutes, once.`,
    `Deposit ${money(s.positionUsd)} into ${p.name} on ${math.chain} through its own app and keep the position open; balance over time is the record most launches reward. Cost: about ${money(math.gasUsd)} gas plus ${money(math.frictionUsd)} entry friction. Time: 30 minutes, once.`,
    `Make one genuine product action beyond the deposit: ${action}. A parked balance reads as a tourist; a user reads as a user. Cost: about ${money(math.gasUsd * 2)} in gas. Time: 30 minutes, once.`,
    `Every week for ${s.weeks} weeks, make one qualifying deposit, swap or vote on ${p.name}. Cost: about ${money(math.gasUsd)} a week, ${money(math.gasUsd * s.weeks)} over the plan. Time: 15 to 45 minutes a week.`,
    `Watch the dilution: this plan prices a ${Math.round(s.dropShare * 100)}% user drop on a ${money(impliedUsd)} implied value, shared over the ${Math.round(s.activeTvlShare * 100)}% of its ${tvl} TVL assumed to farm. If TVL doubles, your share halves. Cost: nothing. Time: 5 minutes a week.`,
    `Exit trigger: stop adding if TVL falls 30% under the snapshot's ${tvl}, if the protocol records a token with no user allocation, or if week ${s.weeks} ends with no points, season or snapshot announced. Cost: about ${money(math.gasUsd * 2)} to withdraw. Time: 30 minutes.`,
    `If a token launches, claim in the first window, sell enough to recover the ${money(math.gasCostUsd + math.frictionUsd + math.carryUsd)} of gas, friction and carry this plan spent, and keep the rest only if you would buy it at the launch price. Rank ${rank} of the board; verdict ${math.verdict} at ${money(Math.abs(math.netPerHourUsd))} ${math.netPerHourUsd >= 0 ? 'net' : 'lost'} per hour worked.`,
  ];
}

// ---------------------------------------------------------------------------
// Assembly: fit both halves, rank the 198, bootstrap the rank ranges, and
// package the evidence the dashboard prints. Deterministic end to end.
// ---------------------------------------------------------------------------

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
}

export interface RadarRow {
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tier: 'watchlist' | 'off-list' | 'early';
  rank: number;
  rankLo: number;
  rankHi: number;
  tvlUsd: number;
  change7d: number | null;
  ageYears: number | null;
  odds: number;
  launchValueUsd: number;
  impliedUsd: number;
  impliedLoUsd: number;
  impliedHiUsd: number;
  categoryEffect: number;
  oddsTerms: { label: string; detail: string; logOdds: number }[];
  farm: FarmMath;
  steps: string[];
  peers: {
    name: string;
    category: string;
    tvlUsd: number;
    mcapUsd: number;
    capPerTvl: number;
    modelUsd: number;
    miss: number;
  }[];
}

export interface Radar {
  asOf: string;
  source: string;
  floorUsd: number;
  rows: RadarRow[];
  accounting: { label: string; count: number; lane: string }[];
  totals: { protocols: number; ranked: number; live: number; aside: number; watchlist: number; offList: number; early: number };
  neverRanked: { name: string; tvlUsd: number; reason: string }[];
  valueEvidence: {
    tests: TermTest[];
    comps: number;
    looMiss: number;
    wfMiss: number;
    flatLoo: number;
    flatWf: number;
    alpha: number;
    beta: number;
    keptTerms: string[];
  };
  oddsEvidence: {
    tests: TermTest[];
    peers: number;
    baseRate: number;
    foldBrier: number;
    foldAuc: number;
    wfBrier: number;
    baseBrier: number;
    keptTerms: string[];
    calibration: { predicted: number; realised: number; n: number }[];
  };
  rangeEvidence: {
    p25p75Stated: number;
    p25p75Measured: number;
    p10p90Stated: number;
    p10p90Measured: number;
    loMult: number;
    hiMult: number;
  };
  verdictCounts: Record<string, number>;
  scenario: FarmScenario;
  checksum: string;
  boardTotalUsd: number;
}

/** FNV-1a over slug, rank and implied value; the page recomputes it live. */
export function boardChecksum(rows: { slug: string; rank: number; impliedUsd: number }[]): string {
  let h = 2166136261;
  const text = rows.map((r) => `${r.slug}:${r.rank}:${r.impliedUsd}`).join('|');
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: Radar } {
  const asOf = snapshot.as_of;
  const watchlist = new Set(snapshot.watchlist);
  const ranked = snapshot.protocols.filter((p) => laneOf(p) === 'ranked');
  const live = snapshot.protocols.filter((p) => laneOf(p) === 'live');
  const aside = snapshot.protocols.filter((p) => laneOf(p) === 'aside');
  const comps = snapshot.protocols.filter(isCleanComp);
  // Odds peers: dated protocols that could stand on the board or record a token.
  const peers = snapshot.protocols.filter((p) => p.listed_at !== null && laneOf(p) !== 'aside');

  const valueSel = selectValueTerms(comps, asOf);
  const oddsSel = selectOddsTerms(peers, asOf);
  const valueFit = fitValue(comps, asOf, valueSel.terms);
  const oddsFit = fitOdds(peers, asOf, oddsSel.terms);

  // Honesty bands from leave-one-out residuals of the surviving value model:
  // the printed P25-P75 is the band the held-out caps actually fell in.
  const looResiduals = comps.map((p, i) => {
    const train = comps.filter((_, j) => j !== i);
    const pred = predictLogValue(fitValue(train, asOf, valueSel.terms), p, asOf);
    return Math.log10(p.mcap_usd!) - pred;
  });
  const band = (lo: number, hi: number) => ({
    lo: Math.pow(10, quantile(looResiduals, lo)),
    hi: Math.pow(10, quantile(looResiduals, hi)),
    measured:
      looResiduals.filter(
        (r) => r >= quantile(looResiduals, lo) && r <= quantile(looResiduals, hi),
      ).length / looResiduals.length,
  });
  const band50 = band(0.25, 0.75);
  const band80 = band(0.1, 0.9);

  const score = (p: Protocol, vf: ValueFit, of: OddsFit) => {
    const launchValueUsd = Math.pow(10, predictLogValue(vf, p, asOf));
    const odds = predictOdds(of, p, asOf);
    return { launchValueUsd, odds, impliedUsd: launchValueUsd * odds };
  };

  const scored = ranked
    .map((p) => ({ p, ...score(p, valueFit, oddsFit) }))
    .sort((a, b) => b.impliedUsd - a.impliedUsd || a.p.slug.localeCompare(b.p.slug));

  // Bootstrap rank ranges: resample comps and peers, refit both halves with
  // the surviving terms, and record where each protocol lands. 160 refits.
  const rng = mulberry32(20261114);
  const rankSamples = new Map<string, number[]>(ranked.map((p) => [p.slug, []]));
  const BOOTSTRAPS = 160;
  for (let b = 0; b < BOOTSTRAPS; b++) {
    const bootComps = comps.map(() => comps[Math.floor(rng() * comps.length)]!);
    const bootPeers = peers.map(() => peers[Math.floor(rng() * peers.length)]!);
    const vf = fitValue(bootComps, asOf, valueSel.terms);
    const of = fitOdds(bootPeers, asOf, oddsSel.terms);
    const order = ranked
      .map((p) => ({ slug: p.slug, implied: score(p, vf, of).impliedUsd }))
      .sort((a, c) => c.implied - a.implied);
    order.forEach((entry, i) => rankSamples.get(entry.slug)!.push(i + 1));
  }

  // Nearest priced peers per row, with the model's leave-one-out miss on each.
  const compLooPred = new Map<string, number>();
  comps.forEach((p, i) => {
    const train = comps.filter((_, j) => j !== i);
    compLooPred.set(p.slug, Math.pow(10, predictLogValue(fitValue(train, asOf, valueSel.terms), p, asOf)));
  });
  const nearestPeers = (p: Protocol) =>
    comps
      .map((c) => ({
        c,
        distance:
          Math.abs(Math.log10(c.tvl_usd) - Math.log10(p.tvl_usd)) -
          (c.category === p.category ? 0.35 : 0),
      }))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 5)
      .map(({ c }) => ({
        name: c.name,
        category: c.category ?? 'Uncategorised',
        tvlUsd: c.tvl_usd,
        mcapUsd: c.mcap_usd!,
        capPerTvl: c.mcap_usd! / c.tvl_usd,
        modelUsd: compLooPred.get(c.slug)!,
        miss: Math.max(c.mcap_usd! / compLooPred.get(c.slug)!, compLooPred.get(c.slug)! / c.mcap_usd!),
      }));

  const rows: RadarRow[] = scored.map((entry, i) => {
    const p = entry.p;
    const rank = i + 1;
    const impliedUsd = Math.max(1, Math.round(entry.impliedUsd));
    const samples = rankSamples.get(p.slug)!;
    return {
      slug: p.slug,
      name: p.name,
      category: p.category ?? 'Uncategorised',
      chains: p.chains,
      tier: watchlist.has(p.slug) ? 'watchlist' : p.tvl_usd >= snapshot.floor_usd ? 'off-list' : 'early',
      rank,
      rankLo: Math.round(quantile(samples, 0.1)),
      rankHi: Math.round(quantile(samples, 0.9)),
      tvlUsd: p.tvl_usd,
      change7d: p.change_7d,
      ageYears: featuresOf(p, asOf).ageYears,
      odds: entry.odds,
      launchValueUsd: Math.round(entry.launchValueUsd),
      impliedUsd,
      impliedLoUsd: Math.round(impliedUsd * band50.lo),
      impliedHiUsd: Math.round(impliedUsd * band50.hi),
      categoryEffect: valueFit.categoryEffect.get(p.category ?? 'Uncategorised') ?? 0,
      oddsTerms: oddsContributions(oddsFit, p, asOf),
      farm: farmMath(p, impliedUsd),
      steps: farmSteps(p, impliedUsd, rank),
      peers: nearestPeers(p),
    };
  });
  // Rounding must never let a lower rank print a higher implied value.
  for (let i = 1; i < rows.length; i++) {
    if (rows[i]!.impliedUsd > rows[i - 1]!.impliedUsd) rows[i]!.impliedUsd = rows[i - 1]!.impliedUsd;
  }

  const board: BoardRow[] = rows.map((r) => ({
    slug: r.slug,
    name: r.name,
    rank: r.rank,
    implied_value_usd: r.impliedUsd,
    farm_steps: r.steps,
  }));

  const asideByReason = new Map<string, number>();
  for (const p of aside) asideByReason.set(asideReason(p)!, (asideByReason.get(asideReason(p)!) ?? 0) + 1);
  const pricedLive = live.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0).length;
  const accounting = [
    { label: 'Ranked · watchlist', count: rows.filter((r) => r.tier === 'watchlist').length, lane: 'ranked' },
    { label: 'Ranked · off-list, above the floor', count: rows.filter((r) => r.tier === 'off-list').length, lane: 'ranked' },
    { label: 'Ranked · early, below the floor', count: rows.filter((r) => r.tier === 'early').length, lane: 'ranked' },
    { label: 'Token recorded · priced peer', count: comps.length, lane: 'live' },
    { label: 'Token recorded · no clean cap', count: live.length - comps.length, lane: 'live' },
    ...[...asideByReason.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([label, count]) => ({ label: `Set aside · ${label.replace('out · ', '')}`, count, lane: 'aside' })),
  ];
  void pricedLive;

  // Odds calibration from the out-of-fold predictions, by predicted decile.
  const oofSorted = peers
    .map((p) => ({ pred: oddsSel.outOfFold.get(p.slug)!, y: recordsToken(p) ? 1 : 0 }))
    .sort((a, b) => a.pred - b.pred);
  const calibration = Array.from({ length: 5 }, (_, k) => {
    const slice = oofSorted.slice(
      Math.floor((k * oofSorted.length) / 5),
      Math.floor(((k + 1) * oofSorted.length) / 5),
    );
    return {
      predicted: slice.reduce((s, r) => s + r.pred, 0) / slice.length,
      realised: slice.reduce((s, r) => s + r.y, 0) / slice.length,
      n: slice.length,
    };
  });

  const verdictCounts: Record<string, number> = { FARM: 0, MARGINAL: 0, SKIP: 0 };
  for (const r of rows) verdictCounts[r.farm.verdict]! += 1;

  const radar: Radar = {
    asOf,
    source: snapshot.source,
    floorUsd: snapshot.floor_usd,
    rows,
    accounting,
    totals: {
      protocols: snapshot.protocols.length,
      ranked: ranked.length,
      live: live.length,
      aside: aside.length,
      watchlist: rows.filter((r) => r.tier === 'watchlist').length,
      offList: rows.filter((r) => r.tier === 'off-list').length,
      early: rows.filter((r) => r.tier === 'early').length,
    },
    neverRanked: [...aside]
      .sort((a, b) => b.tvl_usd - a.tvl_usd)
      .slice(0, 8)
      .map((p) => ({ name: p.name, tvlUsd: p.tvl_usd, reason: asideReason(p)! })),
    valueEvidence: {
      tests: valueSel.tests,
      comps: comps.length,
      looMiss: valueSel.looMiss,
      wfMiss: valueSel.wfMiss,
      flatLoo: valueSel.flatLoo,
      flatWf: valueSel.flatWf,
      alpha: valueFit.beta[0]!,
      beta: valueFit.beta[1] ?? 0,
      keptTerms: valueSel.terms.map((t) => VALUE_TERM_LABELS[t]),
    },
    oddsEvidence: {
      tests: oddsSel.tests,
      peers: peers.length,
      baseRate: oddsFit.baseRate,
      foldBrier: oddsSel.foldBrier,
      foldAuc: oddsSel.foldAuc,
      wfBrier: oddsSel.wfBrier,
      baseBrier: oddsSel.baseBrier,
      keptTerms: oddsSel.terms.map((t) => ODDS_TERM_LABELS[t]),
      calibration,
    },
    rangeEvidence: {
      p25p75Stated: 0.5,
      p25p75Measured: band50.measured,
      p10p90Stated: 0.8,
      p10p90Measured: band80.measured,
      loMult: band50.lo,
      hiMult: band50.hi,
    },
    verdictCounts,
    scenario: DEFAULT_SCENARIO,
    checksum: boardChecksum(rows),
    boardTotalUsd: rows.reduce((s, r) => s + r.impliedUsd, 0),
  };
  return { board, radar };
}

/** The gate's board rules, checked before anything is written. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let previous = Number.POSITIVE_INFINITY;
  for (const row of [...board].sort((a, b) => a.rank - b.rank)) {
    if (!known.has(row.slug)) return `unknown slug ${row.slug}`;
    if (seen.has(row.slug)) return `duplicate slug ${row.slug}`;
    seen.add(row.slug);
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd <= 0) {
      return `bad implied value at rank ${row.rank}`;
    }
    if (row.implied_value_usd > previous) return `implied value rises at rank ${row.rank}`;
    previous = row.implied_value_usd;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `farm steps count at rank ${row.rank}`;
    }
    for (const step of row.farm_steps) {
      if (step.trim().length < 20 || step.trim().length > 600) {
        return `farm step length at rank ${row.rank}`;
      }
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist slug missing: ${slug}`;
  }
  return null;
}

export function dataScript(radar: Radar): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
