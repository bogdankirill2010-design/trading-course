/* Сезон дисциплины: данные, объединение и подсчёт очков. Без экранов.
   Этот же файл использует сервер (bot/worker.js), чтобы считать очки для топа по тем же правилам.
   Очки нигде не хранятся, они каждый раз считаются из записей. Поэтому объединение данных
   с двух устройств не может их задвоить.

   meta = { resetAt, season: { n, date, at, carry }, rules: { limit, risk, at }, past: [{ n, date, points, best }],
            awards: [id], cover: { from, at } }
     carry — серия, перешедшая из прошлого сезона; n = 0 — предсезон до общего старта;
     awards — достижения завершённых сезонов, у текущего они считаются из записей;
     cover — обложка профиля (from — id звания или легендарной награды)
   days = { '2026-12-26': { id: запись } }, у каждой записи есть at, при объединении берём последнюю:
   - skip: { k: 'skip', on }            день без сделок
   - case: { k: 'case', c, a, ok }      кейс дня
   - t…:   { k: 't', … }                сделка, лежит в дне открытия; cd — день закрытия
   - t…:   { k: 'x' }                   удалённая сделка */

export const SEASON_DAYS = 30;
export const STEPS = 25; // ступени сезона, каждый сезон с нуля
export const STEP_POINTS = 50;
export const DAILY_POINTS = 10;
export const WEEK_POINTS = 30;
export const FREEZES = 2;
export const MAX_TRADES = 15; // в день: записи дня должны поместиться в одно значение CloudStorage (4096 символов)
export const DAY_SIZE = 4000; // то же ограничение для дня с заметками
export const NOTE_SIZE = 160;

export const REASONS = {
  level: 'От уровня',
  breakout: 'Пробой',
  pattern: 'Паттерн',
  trend: 'По тренду',
  news: 'Новости',
  other: 'Другое',
};
export const ERRORS = {
  emotion: 'Вошёл на эмоциях',
  stop: 'Подвинул или убрал стоп',
  early: 'Закрыл раньше плана',
  size: 'Увеличил объём',
  other: 'Другое',
};
const VIOLATIONS = ['stop', 'risk', 'limit'];
export const stepOf = (points) => Math.min(1 + Math.floor(points / STEP_POINTS), STEPS);

/* Личный уровень: растёт от опыта и не сбрасывается с новым сезоном. xp — сколько опыта нужно.
   id потом не меняй: по нему хранится обложка профиля. */
export const RANKS = [
  { id: 'r1', title: 'Новичок', xp: 0 },
  { id: 'r2', title: 'Ученик', xp: 150 },
  { id: 'r3', title: 'Наблюдатель', xp: 500 },
  { id: 'r4', title: 'Аналитик', xp: 1100 },
  { id: 'r5', title: 'Стратег', xp: 2000 },
  { id: 'r6', title: 'Штурман', xp: 3200 },
  { id: 'r7', title: 'Мастер плана', xp: 4800 },
  { id: 'r8', title: 'Железная дисциплина', xp: 6800 },
  { id: 'r9', title: 'Гроссмейстер', xp: 9200 },
  { id: 'r10', title: 'Легенда', xp: 12000 },
];
// Опыт: очки всех сезонов один к одному, остальное по таблице. Награды — по редкости.
export const XP = { lesson: 20, card: 5, case: 10, award: { 1: 20, 2: 50, 3: 100, 4: 250 } };
export function rankOf(xp) {
  const index = RANKS.findLastIndex((r) => xp >= r.xp);
  const next = RANKS[index + 1];
  return { ...RANKS[index], level: index + 1, next, part: next ? (xp - RANKS[index].xp) / (next.xp - RANKS[index].xp) : 1 };
}

/* Достижения сезона: value — поле из summary().totals, tier — редкость от 1 до 4.
   Сделки засчитываются только по плану и не больше AWARD_TRADES в день на каждое направление:
   награда не должна подталкивать к лишним входам. За прибыль наград нет.
   id потом не меняй: по нему хранятся достижения прошлых сезонов. */
export const AWARD_TRADES = 2;
export const AWARDS = [
  { id: 'bull5', group: 'hunt', tier: 2, title: 'Погонщик быков', text: '5 лонгов по плану за сезон', value: 'longs', goal: 5 },
  { id: 'bull10', group: 'hunt', tier: 3, title: 'Вожак стада', text: '10 лонгов по плану за сезон', value: 'longs', goal: 10 },
  { id: 'bull15', group: 'hunt', tier: 4, title: 'Властелин быков', text: '15 лонгов по плану за сезон', value: 'longs', goal: 15 },
  { id: 'bear5', group: 'hunt', tier: 2, title: 'Медвежий след', text: '5 шортов по плану за сезон', value: 'shorts', goal: 5 },
  { id: 'bear10', group: 'hunt', tier: 3, title: 'Медвежья хватка', text: '10 шортов по плану за сезон', value: 'shorts', goal: 10 },
  { id: 'bear15', group: 'hunt', tier: 4, title: 'Властелин медведей', text: '15 шортов по плану за сезон', value: 'shorts', goal: 15 },
  { id: 'market', group: 'hunt', tier: 4, title: 'Хозяин рынка', text: 'Стать властелином и быков, и медведей', value: 'lords', goal: 2 },
  { id: 'streak3', group: 'fire', tier: 1, title: 'Разогрев', text: '3 дня подряд', value: 'best', goal: 3 },
  { id: 'streak7', group: 'fire', tier: 2, title: 'Неделя огня', text: '7 дней подряд', value: 'best', goal: 7 },
  { id: 'streak14', group: 'fire', tier: 3, title: 'Не остановить', text: '14 дней подряд', value: 'best', goal: 14 },
  { id: 'streak30', group: 'fire', tier: 4, title: 'Вечный огонь', text: '30 дней подряд без пропусков', value: 'best', goal: 30 },
  { id: 'phoenix', group: 'fire', tier: 3, title: 'Феникс', text: 'Потерять серию и снова набрать 7 дней подряд', value: 'comeback', goal: 7 },
  { id: 'start', group: 'will', tier: 1, title: 'Первый шаг', text: 'Отметить первый день сезона', value: 'active', goal: 1 },
  { id: 'honest', group: 'will', tier: 1, title: 'Честный ответ', text: 'Признать, что сделка была не по плану', value: 'honest', goal: 1 },
  { id: 'wait', group: 'will', tier: 2, title: 'Умею ждать', text: '5 дней без сделок за сезон', value: 'waits', goal: 5 },
  { id: 'armor', group: 'will', tier: 2, title: 'Держу удар', text: '5 раз закрыть минус строго по плану за сезон', value: 'hits', goal: 5 },
  { id: 'keep', group: 'will', tier: 2, title: 'Держу слово', text: '10 дней по своим правилам за сезон', value: 'kept', goal: 10 },
  { id: 'head', group: 'will', tier: 2, title: 'Холодная голова', text: '10 верных кейсов дня за сезон', value: 'cases', goal: 10 },
  { id: 'days20', group: 'will', tier: 3, title: 'Выдержка', text: '20 дней с отметкой за сезон', value: 'active', goal: 20 },
  { id: 'sniper', group: 'will', tier: 3, title: 'Снайпер', text: '10 сделок по плану без единого срыва между ними', value: 'row', goal: 10 },
  { id: 'samurai', group: 'will', tier: 4, title: 'Самурай', text: '25 дней по своим правилам за сезон', value: 'kept', goal: 25 },
  { id: 'oracle', group: 'will', tier: 4, title: 'Оракул', text: '25 верных кейсов дня за сезон', value: 'cases', goal: 25 },
];
const LORDS = ['bull15', 'bear15'];
const isLegend = (id) => AWARDS.some((a) => a.id === id && a.tier === 4);
// Порядок всегда как в списке, иначе одинаковые данные двух устройств выглядели бы разными.
const awardList = (ids) => AWARDS.map((a) => a.id).filter((id) => ids.includes(id));
export const joinAwards = (a, b) => awardList([...a, ...b]);
export const lordsOf = (ids) => LORDS.filter((id) => ids.includes(id)).length;
// Достижения с учётом прошлых сезонов (old): властелином быков и медведей можно стать в разных сезонах.
export function seasonAwards(totals, old = []) {
  const ids = joinAwards(old, AWARDS.filter((a) => totals[a.value] >= a.goal).map((a) => a.id));
  return lordsOf(ids) === LORDS.length ? joinAwards(ids, ['market']) : ids;
}

const coverExists = (from) => RANKS.some((r) => r.id === from) || isLegend(from);

/* ---------- Даты: ключ дня по местному времени ---------- */

const pad = (n) => String(n).padStart(2, '0');
export const dayKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parts = (key) => key.split('-').map(Number);
export const addDays = (key, n) => {
  const [y, m, d] = parts(key);
  return dayKey(new Date(y, m - 1, d + n, 12));
};
const utc = (key) => {
  const [y, m, d] = parts(key);
  return Date.UTC(y, m - 1, d);
};
export const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 864e5);
export const isDay = (key) => /^\d{4}-\d{2}-\d{2}$/.test(key);

/* ---------- Общий календарь: сезоны идут подряд, у всех одинаковые ---------- */

export const LAUNCH = '2027-01-01'; // первый день первого сезона, потом не меняй
export function seasonAt(day) {
  const passed = daysBetween(LAUNCH, day);
  if (passed < 0) return { n: 0, date: null, day: 0 };
  const n = Math.floor(passed / SEASON_DAYS) + 1;
  return { n, date: seasonStart(n), day: (passed % SEASON_DAYS) + 1 };
}
export const seasonStart = (n) => addDays(LAUNCH, (n - 1) * SEASON_DAYS);
export const seasonName = (n) => (n ? `Сезон ${n}` : 'Предсезон');
// Номер последнего дня сезона, который уже наступил (с нуля). Предсезон заканчивается перед общим стартом.
export function lastIndex(season, today) {
  const max = season.n ? SEASON_DAYS - 1 : Math.min(SEASON_DAYS, daysBetween(season.date, LAUNCH)) - 1;
  return Math.max(Math.min(daysBetween(season.date, today), max), 0);
}
// Кейс дня. Предсезон берёт кейсы с конца, чтобы они не повторились сразу после старта.
export const caseIndex = (n, day, count) => (n ? ((n - 1) * SEASON_DAYS + day - 1) % count : count - 1 - ((day - 1) % count));

/* ---------- Проверка данных: из хранилища может прийти что угодно ---------- */

const finite = (n, min, max) => typeof n === 'number' && n >= min && n <= max;
const flag = (value) => (value ? 1 : 0);

function cleanRecord(r) {
  if (!r || !finite(r.at, 1, Infinity)) return null;
  const { at } = r;
  if (r.k === 'skip') return { k: 'skip', at, on: flag(r.on) };
  if (r.k === 'x') return { k: 'x', at };
  if (r.k === 'case') {
    return typeof r.c === 'string' && Number.isInteger(r.a) ? { k: 'case', at, c: r.c, a: r.a, ok: flag(r.ok) } : null;
  }
  if (r.k !== 't' || !finite(r.risk, 0, 100)) return null;
  const trade = {
    k: 't',
    at,
    sym: String(r.sym || '').slice(0, 12),
    side: r.side === 'short' ? 'short' : 'long',
    why: Object.hasOwn(REASONS, r.why) ? r.why : 'other',
    risk: r.risk,
    stop: flag(r.stop),
    late: flag(r.late),
    v: VIOLATIONS.filter((id) => Array.isArray(r.v) && r.v.includes(id)),
  };
  if (['plus', 'minus', 'zero'].includes(r.res) && isDay(r.cd)) {
    trade.res = r.res;
    trade.cd = r.cd;
    trade.sum = finite(r.sum, 0, 1e12) ? r.sum : null;
    trade.ok = flag(r.ok);
    if (!trade.ok) trade.err = Object.hasOwn(ERRORS, r.err) ? r.err : 'other';
  }
  const note = typeof r.note === 'string' ? r.note.trim().slice(0, NOTE_SIZE) : '';
  if (note) trade.note = note;
  return trade;
}

export function cleanDay(raw) {
  const day = {};
  if (!raw || typeof raw !== 'object') return day;
  for (const id of Object.keys(raw).sort()) {
    const record = cleanRecord(raw[id]);
    if (record) day[id] = record;
  }
  return day;
}

export function cleanMeta(raw) {
  const meta = { resetAt: finite(raw?.resetAt, 0, Infinity) ? raw.resetAt : 0, season: null, rules: null, past: [], awards: [], cover: null };
  const { season: s, rules: r, past, awards, cover } = raw || {};
  if (s && isDay(s.date) && finite(s.n, 0, 1e4) && finite(s.at, 1, Infinity)) {
    // До общего старта сезоны были личными и начинались с номера 1.
    meta.season = { n: s.date < LAUNCH ? 0 : s.n, date: s.date, at: s.at, carry: finite(s.carry, 0, 1e4) ? s.carry : 0 };
  }
  if (r && finite(r.limit, 1, 10) && finite(r.risk, 0.1, 100) && finite(r.at, 1, Infinity)) meta.rules = { limit: r.limit, risk: r.risk, at: r.at };
  if (Array.isArray(past)) {
    meta.past = past
      .filter((p) => p && isDay(p.date) && finite(p.n, 0, 1e4) && finite(p.points, 0, 1e5))
      .map((p) => ({ n: p.n, date: p.date, points: p.points, best: finite(p.best, 0, 1e4) ? p.best : 0 }))
      .slice(-36);
  }
  if (Array.isArray(awards)) meta.awards = awardList(awards);
  if (cover && coverExists(cover.from) && finite(cover.at, 1, Infinity)) meta.cover = { from: cover.from, at: cover.at };
  return meta;
}

/* ---------- Объединение двух устройств ---------- */

export function mergeMeta(a, b) {
  const resetAt = Math.max(a.resetAt, b.resetAt);
  const alive = (x) => x && x.at > resetAt;
  // Более поздний сезон важнее. Если начали один и тот же на двух устройствах, верен первый старт.
  const seasons = [a.season, b.season].filter(alive).sort((x, y) => y.n - x.n || x.at - y.at);
  const season = seasons[0] ? { ...seasons[0], carry: Math.max(...seasons.filter((x) => x.n === seasons[0].n).map((x) => x.carry)) } : null;
  const rules = [a.rules, b.rules].filter(alive).sort((x, y) => y.at - x.at)[0] || null;
  const cover = [a.cover, b.cover].filter(alive).sort((x, y) => y.at - x.at)[0] || null;
  const awards = joinAwards(...[a, b].map((side) => (side.resetAt < resetAt ? [] : side.awards)));
  const past = new Map();
  for (const side of [a, b]) {
    if (side.resetAt < resetAt) continue; // итоги до сброса больше не нужны
    for (const p of side.past) if (!(past.get(p.n)?.points >= p.points)) past.set(p.n, p);
  }
  return { resetAt, season, rules, past: [...past.values()].sort((x, y) => x.n - y.n), awards, cover };
}

export function mergeDay(a = {}, b = {}, resetAt = 0) {
  const day = {};
  for (const id of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    const record = [a[id], b[id]].filter((r) => r && r.at > resetAt).sort((x, y) => y.at - x.at)[0];
    if (record) day[id] = record;
  }
  return day;
}

/* ---------- Подсчёты ---------- */

export const tradesOf = (days) => Object.keys(days).sort().flatMap((day) => Object.entries(days[day])
  .filter(([, r]) => r.k === 't')
  .map(([id, r]) => ({ ...r, id, day })));

// Сделка по плану: план был до входа, правила соблюдены и сам человек говорит, что следовал плану.
export const byPlan = (t) => Boolean(t.ok && !t.late && !t.v.length);
export const profit = (t) => (t.res === 'minus' ? -1 : t.res === 'plus' ? 1 : 0) * (t.sum || 0);

export const WEEK_TASKS = [
  { id: 'active', title: '6 дней с отметкой', goal: 6 },
  { id: 'clean', title: '5 дней без нарушений', goal: 5 },
  { id: 'cases', title: '4 верных кейса дня', goal: 4 },
];

function dayState(days, trades, date) {
  const records = days[date] || {};
  const opened = trades.filter((t) => t.day === date);
  const closed = trades.filter((t) => t.cd === date);
  const skip = Boolean(records.skip?.on) && !opened.length;
  const broken = opened.some((t) => t.v.length);
  const done = {
    plan: skip || opened.some((t) => !t.late),
    review: skip || closed.length > 0,
    limits: (skip || opened.length > 0) && !broken,
    case: Boolean(records.case),
  };
  const active = Object.values(done).some(Boolean) || opened.length > 0;
  return {
    date, done, skip, broken, opened, closed, active,
    caseRight: Boolean(records.case?.ok),
    losses: closed.filter((t) => t.res === 'minus').length,
    points: Object.values(done).filter(Boolean).length * DAILY_POINTS,
  };
}

/* Очки за дни сезона: list — дни подряд с первого, у каждого { active, broken, caseRight, points }. */
export function scoreOf(list) {
  // Две последние даты сезона входят в четвёртую неделю.
  const weekOf = (i) => Math.min(Math.floor(i / 7), 3);
  const weeks = Array.from({ length: weekOf(list.length - 1) + 1 }, (_, w) => {
    const week = list.filter((_, i) => weekOf(i) === w);
    const count = {
      active: week.filter((d) => d.active).length,
      clean: week.filter((d) => d.active && !d.broken).length,
      cases: week.filter((d) => d.caseRight).length,
    };
    return WEEK_TASKS.map((task) => ({ ...task, value: Math.min(count[task.id], task.goal), done: count[task.id] >= task.goal }));
  });
  const points = list.reduce((sum, d) => sum + d.points, 0) + weeks.flat().filter((t) => t.done).length * WEEK_POINTS;
  return { weeks, points };
}

/* Серия. Пропущенный день прощает заморозка. День с номером open (сегодня) ещё не закончился,
   поэтому серию не обрывает. Дни до joined человек ещё не участвовал. */
export function streakOf(list, open = list.length, { carry = 0, joined = '' } = {}) {
  let streak = carry;
  let best = carry;
  let fell = false; // серия уже обрывалась
  let comeback = 0;
  let freezes = FREEZES;
  const marks = {}; // день → done, frozen, missed, none или today
  list.forEach((d, i) => {
    if (d.active) {
      streak += 1;
      marks[d.date] = 'done';
    } else if (i < open && streak && freezes) {
      freezes -= 1;
      marks[d.date] = 'frozen';
    } else if (i < open) {
      fell = fell || streak > 0;
      streak = 0;
      marks[d.date] = d.date < joined ? 'none' : 'missed';
    } else marks[d.date] = 'today';
    best = Math.max(best, streak);
    if (fell) comeback = Math.max(comeback, streak);
  });
  return { streak, best, comeback, freezes, marks };
}

export function summary({ meta, days }, today) {
  const { season } = meta;
  const trades = tradesOf(days);
  const index = Math.max(daysBetween(season.date, today), 0);
  const last = lastIndex(season, today);
  const list = Array.from({ length: last + 1 }, (_, i) => dayState(days, trades, addDays(season.date, i)));

  const { weeks, points } = scoreOf(list);
  const { streak, best, comeback, freezes, marks } = streakOf(list, index, { carry: season.carry, joined: dayKey(new Date(season.at)) });
  const step = stepOf(points);
  // Последние семь дней до сегодня, а у завершённого сезона до его конца.
  const lastDay = list.at(-1).date;
  const recent = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(lastDay, i - 6);
    return { date, state: marks[date] || 'none', today: date === today, weekday: new Date(utc(date)).getUTCDay() };
  });
  const end = addDays(season.date, lastIndex(season, '9999-12-31'));
  const closed = trades.filter((t) => t.res && t.day >= season.date && t.day <= end);
  const count = (test) => list.filter(test).length;
  const planned = closed.filter(byPlan);
  const counted = (side) => {
    const perDay = {};
    for (const t of planned) if (t.side === side) perDay[t.day] = Math.min((perDay[t.day] || 0) + 1, AWARD_TRADES);
    return Object.values(perDay).reduce((sum, n) => sum + n, 0);
  };
  let run = 0;
  let row = 0; // самая длинная цепочка сделок по плану
  for (const t of [...closed].sort((a, b) => a.cd.localeCompare(b.cd) || a.at - b.at)) {
    run = byPlan(t) ? run + 1 : 0;
    row = Math.max(row, run);
  }
  return {
    n: season.n, day: last + 1, finished: index > last || seasonAt(today).n > season.n, start: season.date, end,
    today: dayState(days, trades, today),
    week: weeks.at(-1), weekNumber: weeks.length,
    points, step, streak, best, freezes, recent,
    open: trades.filter((t) => !t.res),
    closed,
    totals: {
      best,
      active: count((d) => d.active),
      waits: count((d) => d.skip),
      kept: count((d) => d.done.limits),
      cases: count((d) => d.caseRight),
      honest: closed.filter((t) => !t.ok).length,
      hits: planned.filter((t) => t.res === 'minus').length,
      longs: counted('long'),
      shorts: counted('short'),
      comeback,
      row,
    },
  };
}

export function report(closed) {
  const group = (list) => ({
    count: list.length,
    wins: list.filter((t) => t.res === 'plus').length,
    money: list.reduce((sum, t) => sum + profit(t), 0),
  });
  const reasonsOf = (t) => [
    ...(t.late ? ['Без плана до входа'] : []),
    ...t.v.map((id) => ({ stop: 'Без стопа', risk: 'Риск выше правила', limit: 'После дневного лимита' }[id])),
    ...(t.ok ? [] : [ERRORS[t.err]]),
  ];
  const offPlan = closed.filter((t) => !byPlan(t));
  const mistakes = [...new Set(offPlan.flatMap(reasonsOf))]
    .map((name) => ({ name, ...group(offPlan.filter((t) => reasonsOf(t).includes(name))) }))
    .sort((a, b) => a.money - b.money || b.count - a.count);
  return { all: group(closed), plan: group(closed.filter(byPlan)), off: group(offPlan), mistakes };
}

/* ---------- Награды за ступени и премиум-пропуск ----------
   Дорожка у каждого сезона одна и та же, меняется только тема рисунков (rewards.js).
   pass — предмет открывается с пропуском сезона. Пропуск не даёт очков и не влияет на топ.
   level — вариант рисунка, его же хранит сервер: потом не меняй. */
export const TRACK = [
  { kind: 'pin', level: 4, step: 1, pass: true, title: 'Звезда пропуска' },
  { kind: 'pin', level: 1, step: 5, pass: false, title: 'Бронзовый жетон' },
  { kind: 'ring', level: 1, step: 5, pass: true, title: 'Лёгкая рамка' },
  { kind: 'back', level: 1, step: 10, pass: true, title: 'Тихий фон' },
  { kind: 'pin', level: 2, step: 15, pass: false, title: 'Серебряный жетон' },
  { kind: 'ring', level: 2, step: 15, pass: true, title: 'Рамка с камнями' },
  { kind: 'back', level: 2, step: 20, pass: true, title: 'Живой фон' },
  { kind: 'pin', level: 3, step: 25, pass: false, title: 'Золотой жетон' },
  { kind: 'ring', level: 3, step: 25, pass: true, title: 'Живая рамка' },
];
export const trackItem = (kind, level) => TRACK.find((t) => t.kind === kind && t.level === level);

/* ---------- Подробный разбор ---------- */

const HOURS = [['Ночь, 0–6', 0], ['Утро, 6–12', 6], ['День, 12–18', 12], ['Вечер, 18–24', 18]];
const WEEK = ['Воскресенье', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота'];
export const ENOUGH = 3; // с меньшим числом сделок вывод о группе не делаем

// Час входа: время записи зашито в номер сделки, поле at при закрытии меняется.
function hourOf(t) {
  if (t.open) return new Date(t.open).getHours(); // сделка с биржи: время входа известно точно
  const time = new Date(parseInt(t.id.slice(1, -4), 36));
  return Number.isFinite(time.getTime()) && dayKey(time) === t.day ? time.getHours() : null;
}

export function insights(closed) {
  const known = closed.filter((t) => t.res === 'zero' || t.sum !== null); // без суммы деньги не посчитать
  const split = (nameOf, order) => {
    const groups = new Map();
    for (const t of known) {
      const name = nameOf(t);
      if (name === null) continue;
      const g = groups.get(name) || { name, count: 0, wins: 0, money: 0 };
      g.count += 1;
      g.wins += flag(t.res === 'plus');
      g.money += profit(t);
      groups.set(name, g);
    }
    const list = [...groups.values()];
    return order ? list.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name)) : list.sort((a, b) => a.money - b.money || b.count - a.count);
  };
  const average = (res) => {
    const list = known.filter((t) => t.res === res);
    return list.length ? list.reduce((sum, t) => sum + t.sum, 0) / list.length : null;
  };
  const parts = {
    hours: split((t) => {
      const hour = hourOf(t);
      return hour === null ? null : HOURS.findLast(([, from]) => hour >= from)[0];
    }, HOURS.map(([name]) => name)),
    weekdays: split((t) => WEEK[new Date(utc(t.day)).getUTCDay()], [...WEEK.slice(1), WEEK[0]]),
    coins: split((t) => t.sym || 'Без названия'),
    reasons: split((t) => REASONS[t.why]),
    sides: split((t) => (t.side === 'long' ? 'Лонги' : 'Шорты')),
  };
  const groups = Object.values(parts).flat().filter((g) => g.count >= ENOUGH && g.count < known.length);
  const { off, plan, mistakes } = report(known);
  return {
    count: known.length,
    unknown: closed.length - known.length,
    plus: average('plus'),
    minus: average('minus'),
    plan,
    off,
    mistake: mistakes.find((m) => m.money < 0) || null,
    weak: groups.filter((g) => g.money < 0).sort((a, b) => a.money - b.money).slice(0, 3),
    strong: groups.filter((g) => g.money > 0).sort((a, b) => b.money - a.money).slice(0, 2),
    ...parts,
  };
}

/* ---------- Дневник ---------- */

// Итоги закрытых сделок. Сделки без суммы в деньги не входят: сколько их, видно в unknown.
export function journal(closed) {
  const list = [...closed].sort((a, b) => a.cd.localeCompare(b.cd) || a.at - b.at);
  const known = list.filter((t) => t.res === 'zero' || t.sum !== null);
  const sums = known.map(profit);
  const plus = sums.filter((n) => n > 0);
  const minus = sums.filter((n) => n < 0);
  const add = (values) => values.reduce((sum, n) => sum + n, 0);
  let total = 0;
  return {
    count: list.length,
    unknown: list.length - known.length,
    wins: list.filter((t) => t.res === 'plus').length,
    total: add(sums), won: add(plus), lost: add(minus),
    average: known.length ? add(sums) / known.length : null,
    plus: plus.length ? add(plus) / plus.length : null,
    minus: minus.length ? add(minus) / minus.length : null,
    best: plus.length ? Math.max(...plus) : null,
    worst: minus.length ? Math.min(...minus) : null,
    line: known.map((t) => {
      total += profit(t);
      return { day: t.cd, money: profit(t), total };
    }),
  };
}
