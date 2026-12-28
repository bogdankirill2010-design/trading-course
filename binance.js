/* Импорт сделок с Binance Futures (USDⓈ-M). Без экранов.
   Запросы идут прямо с устройства: наш сервер не видит ни ключ, ни сделки.
   Сделка — вся позиция от открытия до полного закрытия, сколько бы ордеров в ней ни было.
   Итог сделки = прибыль − комиссии ± фандинг, в долларах.

   Запись: { id, sym, side, open, end, sum, at, why, ok, err, note }
     open, end — время в миллисекундах; sum — со знаком;
     at — когда человек заполнил причину (0 — ещё нет). */

const HOST = 'https://fapi.binance.com';
const DAY = 864e5;
const HOUR = 36e5;
export const FIRST_DAYS = 30; // за сколько дней берём сделки при подключении
const MAX_DAYS = 85; // Binance хранит историю около трёх месяцев
const WINDOW = 7 * DAY - 1; // больше за один запрос сделок не дают
const LIMIT = 1000;
const LANES = 4; // столько запросов одновременно
const STABLE = ['USDT', 'USDC', 'FDUSD', 'BUSD', 'USD', 'BFUSD', 'LDUSDT'];
const EXTRA = ['FUNDING_FEE', 'SPECIAL_FUNDING_FEE', 'INSURANCE_CLEAR'];

/* ---------- Запросы ---------- */

// kind: net — нет связи, key — ключ не подошёл, wait — слишком часто, region — закрыто в этой стране, other
export class BinanceError extends Error {
  constructor(kind, code = 0, message = kind) {
    super(message);
    this.kind = kind;
    this.code = code;
  }
}

const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
export async function signature(text, secret) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(text)));
}

async function send(path, { method = 'GET', headers } = {}) {
  let response;
  let body;
  try {
    response = await fetch(HOST + path, { method, headers, signal: AbortSignal.timeout(15000), cache: 'no-store', referrerPolicy: 'no-referrer' });
    body = await response.json().catch(() => null);
  } catch {
    throw new BinanceError('net');
  }
  if (response.ok && body) return body;
  const code = Number(body?.code) || 0;
  const { status } = response;
  const kind = status === 429 || status === 418 || code === -1003 ? 'wait'
    : status === 451 || (status === 403 && !code) ? 'region'
      : [-2014, -2015, -1022, -2008].includes(code) ? 'key' : 'other';
  throw new BinanceError(kind, code, String(body?.msg || status));
}

export function connect({ key, secret }) {
  let offset = null; // часы телефона могут спешить или отставать
  const readClock = async () => { offset = (await send('/fapi/v1/time')).serverTime - Date.now(); };
  async function signed(path, params = {}, method = 'GET', again = true) {
    if (offset === null) await readClock();
    const query = new URLSearchParams({ ...params, recvWindow: 10000, timestamp: Math.round(Date.now() + offset) }).toString();
    try {
      return await send(`${path}?${query}&signature=${await signature(query, secret)}`, { method, headers: { 'X-MBX-APIKEY': key } });
    } catch (error) {
      if (error.code !== -1021 || !again) throw error;
      await readClock();
      return signed(path, params, method, false);
    }
  }
  return {
    signed,
    open: (path, params) => send(`${path}?${new URLSearchParams(params)}`),
    now: async () => {
      await readClock();
      return Math.round(Date.now() + offset);
    },
  };
}

/* Может ли ключ торговать. Проверочный ордер Binance проверяет и не передаёт на биржу.
   Ключу только для чтения он отвечает отказом -2015. null — понять не удалось. */
export async function canTrade(api) {
  try {
    await api.signed('/fapi/v1/order/test', { symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: '0.002' }, 'POST');
    return true;
  } catch (error) {
    if (error.code === -2015) return false;
    if (['net', 'wait', 'region'].includes(error.kind)) throw error;
    return error.code <= -2000 ? true : null;
  }
}

/* ---------- Сбор сделок ---------- */

async function pool(jobs) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(LANES, jobs.length) }, async () => {
    while (next < jobs.length) {
      const i = next;
      next += 1;
      results[i] = await jobs[i]();
    }
  }));
  return results;
}

// Если ответ заполнен до предела, делим время пополам: порядок записей в ответе неважен.
async function range(load, from, to) {
  const list = await load(from, to);
  if (list.length < LIMIT || to <= from) return list;
  const middle = Math.floor((from + to) / 2);
  return [...await range(load, from, middle), ...await range(load, middle + 1, to)];
}

const flat = (n) => Math.abs(n) < 1e-9;
const round = (n, digits) => Number(n.toFixed(digits));

/* Одна монета и одна сторона учёта. amount — сколько в позиции сейчас: по нему узнаём,
   была ли позиция открыта ещё до первой загруженной сделки. Такую не считаем: её начала не видно. */
export function positions(fills, amount) {
  const list = [...fills].sort((a, b) => a.time - b.time || a.id - b.id);
  let held = round(amount - list.reduce((sum, f) => sum + f.qty, 0), 9);
  let current = flat(held) ? null : { partial: true, sum: 0 };
  const closed = [];
  const begin = (f, qty, sum, id) => ({ id, open: f.time, side: qty > 0 ? 'long' : 'short', sum });
  for (const f of list) {
    const next = round(held + f.qty, 9);
    if (flat(held)) current = begin(f, f.qty, f.pnl - f.fee, `${f.id}`);
    else if (held * next < 0 && !flat(next)) {
      // Один ордер закрыл позицию и сразу открыл обратную: комиссию делим по объёму.
      const part = Math.abs(held / f.qty);
      closed.push({ ...current, sum: current.sum + f.pnl - f.fee * part, end: f.time });
      current = begin(f, next, -f.fee * (1 - part), `${f.id}r`);
    } else current.sum += f.pnl - f.fee;
    held = next;
    if (flat(held)) {
      closed.push({ ...current, end: f.time });
      current = null;
    }
  }
  return {
    closed: closed.filter((t) => !t.partial),
    missed: closed.filter((t) => t.partial),
    open: current && !current.partial ? current : null,
    // Когда позиция была открыта: нужно, чтобы делить фандинг между лонгом и шортом одной монеты.
    spans: [...closed, ...(current ? [current] : [])].map((t) => [t.partial ? 0 : t.open, t.end ?? Infinity]),
  };
}

const quoteOf = (symbol) => ['USDT', 'USDC'].find((q) => symbol.endsWith(q));
export const coinOf = (symbol) => symbol.slice(0, -4).slice(0, 12);

/* state — что запомнили в прошлый раз: { from, open: { 'BTCUSDT|BOTH': { id, open } }, missed: [{ symbol, end }] }.
   missed — закрытые позиции, начала которых не видно. Среди них бывают и уже загруженные раньше.
   Возвращает новые сделки и state для следующего раза. */
export async function load(api, state = null, resetAt = 0) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = await tryLoad(api, state, resetAt);
    if (result) return result;
  }
  throw new BinanceError('busy');
}

async function amounts(api) {
  const list = await api.signed('/fapi/v3/positionRisk');
  return Object.fromEntries(list.filter((p) => !flat(Number(p.positionAmt))).map((p) => [`${p.symbol}|${p.positionSide || 'BOTH'}`, Number(p.positionAmt)]).sort());
}

async function tryLoad(api, state, resetAt) {
  const now = await api.now();
  const before = await amounts(api);
  // Пока нет списка пропущенных, один раз смотрим весь первый срок.
  const since = Math.min(state?.from ?? now, state?.missed ? now : now - FIRST_DAYS * DAY);
  const from = Math.max(since, now - MAX_DAYS * DAY, resetAt);

  const incomeOf = (startTime, endTime) => api.signed('/fapi/v1/income', { startTime, endTime, limit: LIMIT });
  const weeks = [];
  for (let start = from; start <= now; start += WINDOW + 1) weeks.push([start, Math.min(start + WINDOW, now)]);
  const seen = new Set();
  const income = (await pool(weeks.map(([a, b]) => () => range(incomeOf, a, b)))).flat().filter((r) => {
    const id = `${r.incomeType}|${r.tranId}|${r.asset}|${r.symbol}|${r.time}|${r.income}`;
    return !seen.has(id) && seen.add(id);
  });

  // Сделки спрашиваем только по монетам и неделям, где что-то происходило.
  const active = new Map();
  const mark = (symbol, week) => {
    if (!active.has(symbol)) active.set(symbol, new Set());
    active.get(symbol).add(week);
  };
  for (const r of income) if (r.symbol) mark(r.symbol, Math.floor((r.time - from) / (WINDOW + 1)));
  const known = state?.open || {};
  for (const id of [...Object.keys(before), ...Object.keys(known)]) weeks.forEach((_, w) => mark(id.split('|')[0], w));

  let skipped = 0; // контракты не в долларах
  const jobs = [];
  for (const [symbol, set] of active) {
    if (!quoteOf(symbol)) {
      skipped += 1;
      continue;
    }
    for (const w of set) {
      if (weeks[w]) jobs.push(() => range((startTime, endTime) => api.signed('/fapi/v1/userTrades', { symbol, startTime, endTime, limit: LIMIT }), ...weeks[w]));
    }
  }
  const trades = (await pool(jobs)).flat();
  // Пока загружали, позиция могла измениться: тогда расчёт не сойдётся, начинаем заново.
  if (JSON.stringify(await amounts(api)) !== JSON.stringify(before)) return null;

  const rates = await ratesFor(api, [...trades.map((t) => t.commissionAsset), ...income.filter((r) => EXTRA.includes(r.incomeType)).map((r) => r.asset)], from);
  const groups = new Map(Object.keys(before).filter((id) => quoteOf(id.split('|')[0])).map((id) => [id, new Map()]));
  for (const t of trades) {
    const id = `${t.symbol}|${t.positionSide || 'BOTH'}`;
    if (!groups.has(id)) groups.set(id, new Map());
    groups.get(id).set(t.id, {
      id: t.id, time: t.time, qty: (t.side === 'BUY' ? 1 : -1) * Number(t.qty), pnl: Number(t.realizedPnl), fee: Number(t.commission) * rates(t.commissionAsset, t.time),
    });
  }

  const found = [];
  const open = {};
  const spans = {};
  const missed = new Map((state?.missed || []).filter((t) => t.end > now - FIRST_DAYS * DAY).map((t) => [`${t.symbol}|${t.end}`, t]));
  for (const [id, fills] of groups) {
    const r = positions([...fills.values()], before[id] || 0);
    const symbol = id.split('|')[0];
    for (const { end } of r.missed) missed.set(`${symbol}|${end}`, { symbol, end });
    (spans[symbol] ||= []).push(...r.spans);
    found.push(...r.closed.map((t) => ({ ...t, symbol })));
    if (r.open) open[id] = { id: r.open.id, open: r.open.open, symbol };
  }
  // Закрытие могло ещё не попасть в историю. Помним такую позицию три дня.
  const ids = new Set([...found, ...Object.values(open)].map((t) => `${t.symbol}|${t.id}`));
  for (const [id, p] of Object.entries(known)) {
    if (!ids.has(`${p.symbol}|${p.id}`) && !open[id] && !(now - (p.lost || now) > 3 * DAY)) open[id] = { ...p, lost: p.lost || now };
  }

  // Фандинг относим к позиции, которая была открыта в это время.
  for (const r of income) {
    if (!EXTRA.includes(r.incomeType)) continue;
    const late = r.incomeType === 'INSURANCE_CLEAR' ? 6e4 : 0; // списание после ликвидации приходит чуть позже
    const covers = ([start, end]) => start <= r.time && r.time <= end + late;
    const share = (Number(r.income) * rates(r.asset, r.time)) / ((spans[r.symbol] || []).filter(covers).length || 1);
    for (const t of found) if (t.symbol === r.symbol && covers([t.open, t.end])) t.sum += share;
  }

  return {
    trades: found.filter((t) => t.end > resetAt).map((t) => ({
      id: `${t.symbol}-${t.id}`, sym: coinOf(t.symbol), side: t.side, open: t.open, end: t.end, sum: round(t.sum, 4), at: 0,
    })),
    state: { from: Math.min(now - HOUR, ...Object.values(open).map((p) => p.open)), open, missed: [...missed.values()], at: Date.now() },
    skipped,
  };
}

// Комиссию часто списывают в BNB: переводим по цене закрытия того дня.
async function ratesFor(api, assets, from) {
  const table = {};
  for (const asset of new Set(assets)) {
    if (!asset || STABLE.includes(asset)) continue;
    const rows = await api.open('/fapi/v1/klines', { symbol: `${asset}USDT`, interval: '1d', startTime: from - DAY, limit: 100 }).catch((error) => {
      if (error.kind === 'other') return []; // такой пары нет
      throw error;
    });
    table[asset] = rows.map((r) => [r[0], Number(r[4])]);
  }
  return (asset, time) => {
    if (!table[asset]) return 1;
    const row = table[asset].findLast(([start]) => start <= time) || table[asset][0];
    return row ? row[1] : 0;
  };
}

/* ---------- Хранение ---------- */

export const NOTE_SIZE = 160;
export function cleanTrade(id, r) {
  const okTime = (n) => typeof n === 'number' && n > 1e12 && n < 1e14;
  if (!r || typeof r !== 'object' || !/^[\p{L}\p{N}_]{1,40}-\d+r?$/u.test(id) || !okTime(r.open) || !okTime(r.end) || typeof r.sum !== 'number' || !(Math.abs(r.sum) < 1e12)) return null;
  const trade = { id, sym: String(r.sym || '').slice(0, 12), side: r.side === 'short' ? 'short' : 'long', open: r.open, end: r.end, sum: r.sum, at: okTime(r.at) ? r.at : 0 };
  if (trade.at) Object.assign(trade, { why: String(r.why || 'other'), ok: r.ok ? 1 : 0, err: r.ok ? '' : String(r.err || 'other'), note: String(r.note || '').trim().slice(0, NOTE_SIZE) });
  return trade;
}
// Заполненная человеком запись важнее новой пустой, из двух заполненных верна последняя.
export const newer = (a, b) => (!a ? b : !b ? a : b.at > a.at ? { ...b } : a);

export const pack = (t) => [t.sym, t.side === 'long' ? 1 : 0, t.open, t.end, t.sum, ...(t.at ? [t.at, t.why, t.ok, t.err, t.note] : [])];
export const unpack = (id, r) => (Array.isArray(r) ? cleanTrade(id, { sym: r[0], side: r[1] ? 'long' : 'short', open: r[2], end: r[3], sum: r[4], at: r[5], why: r[6], ok: r[7], err: r[8], note: r[9] }) : null);
export const cloudKey = (t) => `bin_${new Date(t.end).toISOString().slice(0, 10)}`; // день по UTC, одинаковый на всех устройствах

// День должен поместиться в одно значение облака. Заполненные сделки важнее: пустые можно загрузить заново.
export function packDay(trades, size = 4000) {
  const day = {};
  let length = 2;
  for (const t of [...trades].sort((a, b) => Boolean(b.at) - Boolean(a.at) || a.end - b.end || (a.id < b.id ? -1 : 1))) {
    const more = JSON.stringify({ [t.id]: pack(t) }).length - 1;
    if (length + more > size) continue;
    length += more;
    day[t.id] = pack(t);
  }
  return day;
}

/* ---------- Связь с планами ----------
   План, записанный в приложении, и сделка с биржи — одно и то же, если совпали монета и сторона,
   а позицию открыли в течение суток после записи. Возвращает Map: номер плана → сделка. */
const coin = (text) => text.toUpperCase().replace(/[^\p{L}\p{N}]/gu, '').replace(/(USDT|USDC|USD)?(PERP|P)?$/, (tail) => (/^US/.test(tail) || tail === 'PERP' ? '' : tail)).replace(/^10{3,}/, '');
export function match(plans, trades) {
  const links = new Map();
  const used = new Set();
  const made = (p) => parseInt(p.id.slice(1, -4), 36);
  for (const plan of plans.filter((p) => p.sym && made(p)).sort((a, b) => made(a) - made(b))) {
    const time = made(plan);
    const [from, to] = plan.late ? [time - DAY, time + 6e5] : [time - 6e5, time + DAY];
    const fit = trades.filter((t) => !used.has(t.id) && t.side === plan.side && coin(t.sym) === coin(plan.sym) && t.open >= from && t.open <= to);
    if (!fit.length) continue;
    const best = fit.reduce((a, b) => (Math.abs(b.open - time) < Math.abs(a.open - time) ? b : a));
    used.add(best.id);
    links.set(plan.id, best);
  }
  return links;
}
