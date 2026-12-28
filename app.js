import * as S from './season.js';
import * as B from './binance.js';
import { DEFS, TIERS, medal, picture } from './art.js';
import { REWARD_DEFS, backdrop, badge, frame, themeOf, ring, passBack, pin } from './rewards.js';

const CLOUD_TIMEOUT = 10000;
const app = document.getElementById('app');

let course;
let lessons = [];
let patterns = null; // { title, subtitle, cards, quiz } или null, если файл не загрузился
let glossary = null; // { title, subtitle, groups } или null, если файл не загрузился
let extraCases = null; // кейсы премиум-подборки или null
let trainer = null; // { title, subtitle, cases } или null, если файл не загрузился
let dailyCases = null; // кейсы дня для сезона или null, если файл не загрузился
let tg = null; // Telegram.WebApp, если приложение открыто внутри Telegram

/* ---------- Прогресс ----------
   Записи двух видов:
   - результат теста { score, total, at }: при объединении берём лучший;
   - отметка карточки { mark, at }: при объединении берём последнюю.
   at — время записи. У записей из первой версии его нет, это считается нулём.
   resetAt — время сброса: всё, что записано раньше, больше не учитывается. */

const MARKS = ['learned', 'repeat', 'none']; // none — отметку сняли

function parse(json) {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

// Оставляет только корректные записи: данные из хранилища могут быть повреждены.
function cleanItems(raw) {
  const result = {};
  if (!raw || typeof raw !== 'object') return result;
  for (const [id, r] of Object.entries(raw)) {
    const at = Number(r?.at) || 0;
    if (Number.isFinite(r?.score) && Number.isFinite(r?.total)) {
      result[id] = { score: r.score, total: r.total, at };
    } else if (MARKS.includes(r?.mark)) {
      result[id] = { mark: r.mark, at };
    }
  }
  return result;
}

function mergeRecords(x, y) {
  if (x.mark || y.mark) return y.at > x.at ? y : x;
  return { ...(y.score > x.score ? y : x), at: Math.max(x.at, y.at) };
}

function mergeProgress(a, b) {
  const merged = { resetAt: Math.max(a.resetAt, b.resetAt), items: {} };
  for (const id of new Set([...Object.keys(a.items), ...Object.keys(b.items)])) {
    const records = [a.items[id], b.items[id]]
      .filter((r) => r && (!merged.resetAt || r.at > merged.resetAt));
    if (records.length) merged.items[id] = records.reduce(mergeRecords);
  }
  return merged;
}

const sameProgress = (a, b) => {
  const ids = Object.keys(a.items);
  return a.resetAt === b.resetAt
    && ids.length === Object.keys(b.items).length
    && ids.every((id) => JSON.stringify(a.items[id]) === JSON.stringify(b.items[id]));
};

// Показывает свежие данные после синхронизации. Открытый урок, тест, форму, словарь
// и калькулятор не перерисовываем, чтобы не потерять ввод.
function refreshRoot() {
  const { view, tab } = history.state || {};
  rememberAwards(); // пришло с другого устройства, поздравляли там
  if (lessons.length && view === 'profile') renderProfile();
  if (lessons.length && view === 'pass') renderPass();
  const choosingRules = (!tab || tab === 'season') && app.querySelector('form') && !seasonNow();
  if (lessons.length && !view && !['tools', 'glossary'].includes(tab) && !choosingRules) renderRoot();
}

/* Хранилище прогресса: localStorage и, внутри Telegram, CloudStorage.
   field — имя поля с записями в облаке. */
function createStore({ localKey, resetKey, cloudKey, field }) {
  const store = { items: {}, resetAt: 0 };
  let syncing = false;
  let syncAgain = false;

  try {
    store.items = cleanItems(parse(localStorage.getItem(localKey)));
    store.resetAt = Number(localStorage.getItem(resetKey)) || 0;
  } catch {
    // Хранилище недоступно (приватный режим): прогресс живёт до закрытия страницы.
  }

  function saveLocal() {
    try {
      localStorage.setItem(localKey, JSON.stringify(store.items));
      if (store.resetAt) localStorage.setItem(resetKey, String(store.resetAt));
    } catch {
      // См. чтение выше.
    }
  }

  // Всегда сначала читаем облако и объединяем, чтобы не затереть записи с другого устройства.
  // При любой ошибке прогресс остаётся в localStorage и уйдёт в облако в следующий раз.
  store.sync = async () => {
    if (!supports('6.9') || !tg.CloudStorage) return;
    if (syncing) {
      syncAgain = true;
      return;
    }
    syncing = true;
    try {
      do {
        syncAgain = false;
        const saved = parse(await cloudCall('getItem', cloudKey));
        const cloud = { resetAt: Number(saved?.resetAt) || 0, items: cleanItems(saved?.[field]) };
        const merged = mergeProgress(store, cloud);

        if (!sameProgress(merged, store)) {
          Object.assign(store, merged);
          saveLocal();
          refreshRoot();
        }
        if (!sameProgress(merged, cloud)) {
          await cloudCall('setItem', cloudKey, JSON.stringify({ resetAt: merged.resetAt, [field]: merged.items }));
        }
      } while (syncAgain);
    } catch (error) {
      console.warn('Облако Telegram недоступно, прогресс сохранён на устройстве:', error.message);
    } finally {
      syncing = false;
    }
  };

  store.set = (id, record) => {
    const next = { ...record, at: Date.now() };
    store.items[id] = store.items[id] && !next.mark ? mergeRecords(store.items[id], next) : next;
    saveLocal();
    queueMicrotask(noticeAwards);
    store.sync();
  };

  store.reset = () => {
    store.items = {};
    store.resetAt = Date.now();
    saveLocal();
    store.sync();
  };

  return store;
}

/* ---------- Облако Telegram ---------- */

function cloudCall(method, ...args) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), CLOUD_TIMEOUT);
    tg.CloudStorage[method](...args, (error, value) => {
      clearTimeout(timer);
      if (error) reject(new Error(error));
      else resolve(value);
    });
  });
}

const progress = createStore({
  localKey: 'trading-course:progress',
  resetKey: 'trading-course:reset-at',
  cloudKey: 'progress', // в CloudStorage двоеточие в ключах запрещено
  field: 'lessons',
});

// Ключи записей: id карточки и TEST_ID для результата теста.
const TEST_ID = '_test';
const patternProgress = createStore({
  localKey: 'trading-course:patterns',
  resetKey: 'trading-course:patterns-reset-at',
  cloudKey: 'patterns',
  field: 'items',
});

// Ключи записей: id кейса. Верный ответ — score 1, ошибка — 0; после повтора остаётся лучший.
const caseProgress = createStore({
  localKey: 'trading-course:cases',
  resetKey: 'trading-course:cases-reset-at',
  cloudKey: 'cases',
  field: 'items',
});

function syncCloud() {
  progress.sync();
  patternProgress.sync();
  caseProgress.sync();
  syncSeason();
}

/* ---------- Текст ---------- */

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const esc = (value) => String(value).replace(/[&<>"]/g, (ch) => ESCAPES[ch]);
// Акценты в lessons.json: **важно**, ==термин==, __правило__
const rich = (value) => esc(value)
  .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
  .replace(/==(.+?)==/g, '<mark class="term">$1</mark>')
  .replace(/__(.+?)__/g, '<span class="rule">$1</span>');

function plural(n, one, few, many) {
  const d = n % 10;
  const h = n % 100;
  if (d === 1 && h !== 11) return one;
  if (d >= 2 && d <= 4 && (h < 12 || h > 14)) return few;
  return many;
}

/* ---------- Блоки урока ---------- */

const BLOCKS = {
  text: (b) => `<p>${rich(b.text)}</p>`,
  heading: (b) => `<h2>${rich(b.text)}</h2>`,
  list: (b) => `<ul>${b.items.map((item) => `<li>${rich(item)}</li>`).join('')}</ul>`,
  note: (b) => `<p class="note"><b class="note-label">Важно.</b> ${rich(b.text)}</p>`,
  chart: chartBlock,
  bars: barsBlock,
  steps: stepsBlock,
  table: tableBlock,
  compare: compareBlock,
  link: linkBlock,
};

const renderBlocks = (blocks = []) => blocks.map((b) => (BLOCKS[b.type] ? BLOCKS[b.type](b) : '')).join('');

const TONES = ['green', 'red', 'gold'];
const tone = (name) => (TONES.includes(name) ? `tone c-${name}` : 'tone');

const visual = (b, body) => `<div class="visual card">
    ${b.title ? `<p class="visual-title">${rich(b.title)}</p>` : ''}
    ${body}
    ${b.result ? `<div class="result ${tone(b.result.color)}"><span>${rich(b.result.text)}</span><span>${rich(b.result.value)}</span></div>` : ''}
    ${b.caption ? `<p class="visual-caption">${rich(b.caption)}</p>` : ''}
  </div>`;

// Горизонтальные полоски: длина считается от самого большого value (или от max).
function barsBlock(b) {
  const max = b.max || Math.max(...b.items.map((item) => item.value)) || 1;
  return visual(b, `<div class="bars">${b.items.map((item) => `
    <div class="bar-row">
      <span>${rich(item.label)}</span>
      <span class="bar-track c-${esc(item.color || 'green')}"><span style="width:${Math.min((item.value / max) * 100, 100)}%"></span></span>
      <span class="bar-value ${tone(item.color)}">${rich(item.text)}</span>
    </div>`).join('')}</div>`);
}

// Шаги по порядку, справа необязательная сумма.
function stepsBlock(b) {
  return visual(b, `<ol class="steps">${b.items.map((item, i) => `
    <li>
      <span class="step-num" aria-hidden="true">${i + 1}</span>
      <span class="step-text">${rich(item.text)}</span>
      ${item.value ? `<span class="step-value ${tone(item.color)}">${rich(item.value)}</span>` : ''}
    </li>`).join('')}</ol>`);
}

function tableBlock(b) {
  return visual(b, `<div class="rows">${b.items.map((item) => `
    <div class="row"><span>${rich(item.text)}</span><span class="${tone(item.color)}">${rich(item.value)}</span></div>`).join('')}</div>`);
}

function compareBlock(b) {
  return `<div class="compare card">
    <div class="c-red"><p class="compare-label">✕ Частая ошибка</p><p>${rich(b.bad)}</p></div>
    <div class="c-green"><p class="compare-label">✓ Как лучше</p><p>${rich(b.good)}</p></div>
  </div>`;
}

// Подсказка с кнопкой перехода на другую вкладку или в раздел.
function linkBlock(b) {
  return `<div class="link-block card">
    <p class="visual-title">${rich(b.title)}</p>
    <p>${rich(b.text)}</p>
    <button class="btn" data-goto="${esc(b.tab)}">${esc(b.button)}</button>
  </div>`;
}

function chartBlock({ candles, zones = [], lines = [], segments = [], labels = [], caption = '', alt = '' }) {
  const W = 320;
  const H = 180;
  const PAD_X = 6;
  const PAD_Y = 22;
  const top = Math.max(...candles.map((c) => c[1]), ...lines.map((l) => l.price));
  const bottom = Math.min(...candles.map((c) => c[2]), ...lines.map((l) => l.price));
  const slot = (W - PAD_X * 2) / candles.length;
  const bodyW = Math.min(slot * 0.62, 30);
  // Когда свечей мало, сдвигаем их влево, чтобы справа поместились подписи.
  const x = (i) => PAD_X + slot * (i + (candles.length < 4 ? 0.25 : 0.5));
  const y = (price) => PAD_Y + ((top - price) / (top - bottom || 1)) * (H - PAD_Y * 2);
  const color = (name) => `c-${esc(name || 'gold')}`;

  const candleSvg = candles.map(([open, high, low, close], i) => `
    <g class="candle ${color(close >= open ? 'green' : 'red')}">
      <line x1="${x(i)}" x2="${x(i)}" y1="${y(high)}" y2="${y(low)}"/>
      <rect x="${x(i) - bodyW / 2}" y="${y(Math.max(open, close))}" width="${bodyW}"
        height="${Math.max(Math.abs(y(open) - y(close)), 1.5)}" rx="1.5"/>
    </g>`).join('');

  const zoneSvg = zones.map((z) => {
    const y1 = y(Math.max(z.from, z.to));
    return `<rect class="zone ${color(z.color)}" x="${PAD_X}" y="${y1}" width="${W - PAD_X * 2}" height="${y(Math.min(z.from, z.to)) - y1}"/>`;
  }).join('');

  // Подпись линии: слева (по умолчанию), по центру или справа.
  const LINE_ALIGN = { center: [W / 2, 'middle'], right: [W - PAD_X, 'end'] };
  const lineAlign = (l) => LINE_ALIGN[l.align] || [PAD_X, 'start'];

  const lineSvg = lines.map((l) => `
    <g class="${color(l.color)}">
      <line class="level" x1="${PAD_X}" x2="${W - PAD_X}" y1="${y(l.price)}" y2="${y(l.price)}"/>
      <text class="level-text" x="${lineAlign(l)[0]}" text-anchor="${lineAlign(l)[1]}" y="${y(l.price) + (l.side === 'below' ? 14 : -6)}">${esc(l.text)}</text>
    </g>`).join('');

  const segmentSvg = segments.map((s) => `
    <line class="level ${color(s.color)}" x1="${x(s.from[0])}" y1="${y(s.from[1])}" x2="${x(s.to[0])}" y2="${y(s.to[1])}"/>`).join('');

  const labelSvg = labels.map(({ at: [i, price], text, side }) => {
    if (side === 'right') {
      return `<text x="${x(i) + bodyW / 2 + 8}" y="${y(price) + 4}">${esc(text)}</text>`;
    }
    if (side === 'left') {
      return `<text x="${x(i) - bodyW / 2 - 5}" y="${y(price) + 4}" text-anchor="end">${esc(text)}</text>`;
    }
    const dy = side === 'below' ? 14 : -6;
    return `<text x="${x(i)}" y="${y(price) + dy}" text-anchor="middle">${esc(text)}</text>`;
  }).join('');

  return `<figure class="chart card">
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(alt || caption || 'График')}">${zoneSvg}${lineSvg}${candleSvg}${segmentSvg}${labelSvg}</svg>
    ${caption ? `<figcaption>${rich(caption)}</figcaption>` : ''}
  </figure>`;
}

/* ---------- Вопрос теста (общий для уроков, паттернов и тренажёра) ---------- */

const questionHtml = (q, qi, total, extra = '') => `
  <div class="question card">
    ${total ? `<p class="hint">Вопрос ${qi + 1} из ${total}</p>` : ''}
    <h3 id="q${qi}">${rich(q.question)}</h3>
    ${extra}
    <div class="options" role="group" aria-labelledby="q${qi}">
      ${q.options.map((o) => `<button class="option"><span>${rich(o.text)}</span></button>`).join('')}
    </div>
    <div class="why" aria-live="polite"></div>
  </div>`;

// Показывает правильный ответ и пояснение. Возвращает true, если выбран верный вариант.
function revealAnswer(box, { options }, picked) {
  const buttons = [...box.querySelectorAll('.option')];
  const answer = options[picked];
  const right = options.find((o) => o.correct);
  const ok = answer === right;

  buttons.forEach((b, i) => {
    b.disabled = true;
    if (options[i] === right) b.classList.add('right');
  });
  if (!ok) buttons[picked].classList.add('wrong');

  box.querySelector('.why').innerHTML = ok
    ? `<p><b class="good">Верно.</b> ${rich(answer.why)}</p>`
    : `<p><b class="bad">Не совсем.</b> ${rich(answer.why)}</p>
       <p><b class="good">Правильный ответ: ${rich(right.text)}.</b> ${rich(right.why)}</p>`;
  return ok;
}

function bindQuestion(box, q, onAnswer) {
  box.querySelectorAll('.option').forEach((btn, i) => {
    btn.onclick = () => {
      const ok = revealAnswer(box, q, i);
      haptic(ok ? 'success' : 'error');
      onAnswer(ok, i);
    };
  });
}

/* ---------- Экраны курса ---------- */

/* ---------- Шапка: меню разделов и вкладки ----------
   Раздел хранится в history.state.tab, для главной (сезона) состояние пустое (null). */

const sectionState = (id) => (id === 'season' ? null : { tab: id });

function openSection(id) {
  history.replaceState(sectionState(id), '');
  render();
}

// Рисунки разделов и заданий, линии 24×24.
const ICONS = {
  season: '<path d="M12 3c1 4 6 6 6 11a6 6 0 0 1-12 0c0-3 2-4 3-6 1 2 2 2 2 2 0-3 0-5 1-7z"/>',
  course: '<path d="M12 6c-2-1.5-5-2-8-2v14c3 0 6 .5 8 2 2-1.5 5-2 8-2V4c-3 0-6 .5-8 2zM12 6v14"/>',
  trainer: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r=".8"/>',
  glossary: '<path d="M5 20l5.5-15h1L17 20M7 15h8M19 8v6M22 11h-6"/>',
  tools: '<rect x="5" y="3" width="14" height="18" rx="2.5"/><path d="M9 7.5h6M9 12h.01M12 12h.01M15 12h.01M9 16h.01M12 16h.01M15 16h.01"/>',
  journal: '<path d="M7 3h11a1.5 1.5 0 0 1 1.5 1.500V21H7a2.500 2.500 0 0 1-2.500-2.500V5.500A2.500 2.500 0 0 1 7 3zM4.500 18.500A2.500 2.500 0 0 1 7 16h12.500M8.500 11.500l2.500-2.500 2 1.500 3-3.500"/>',
  plan: '<path d="M14 5l5 5L9 20H4v-5zM12 7l5 5"/>',
  review: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  limits: '<path d="M12 3l7.5 3v5.5c0 4.5-3 7.5-7.5 9.5-4.5-2-7.5-5-7.5-9.5V6z"/>',
  top: '<path d="M7 4h10v6a5 5 0 0 1-10 0zM7 5.5H3.5c0 4 1.5 5.5 4 5.5M17 5.5h3.5c0 4-1.5 5.5-4 5.5M12 15v4M8 20h8"/>',
  user: '<circle cx="12" cy="8.5" r="4"/><path d="M4.5 20.5c1-4 4-6 7.5-6s6.5 2 7.5 6"/>',
  flag: '<path d="M6 21V4h12l-3 4 3 4H6"/>',
  pause: '<circle cx="12" cy="12" r="8.5"/><path d="M10 9v6M14 9v6"/>',
  heart: '<path d="M12 20s-8-5-8-11a4.2 4.2 0 0 1 8-1.8A4.2 4.2 0 0 1 20 9c0 6-8 11-8 11z"/>',
  calendar: '<rect x="4" y="5" width="16" height="15" rx="2.5"/><path d="M4 10h16M8.5 3v4M15.5 3v4M9 15l2 2 4-4"/>',
  cap: '<path d="M2 9l10-5 10 5-10 5zM6 11.5V16c3 3 9 3 12 0v-4.5M22 9v6"/>',
  patterns: '<path d="M8 3v4M8 15v6M5.5 7h5v8h-5zM16 4v5M16 17v3M13.5 9h5v8h-5z"/>',
  sprout: '<path d="M12 21v-9M12 12c0-4-3-6.5-7.5-6.5C4.500 9.500 7 12 12 12zM12 15c0-3.500 2.500-5.500 7.500-5.500 0 3.500-2.500 5.500-7.500 5.500z"/>',
  eye: '<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="3"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="M16 8l-2.500 5.500L8 16l2.500-5.500z"/>',
  crown: '<path d="M4.500 19h15M4.500 15.500L3 7l5 4 4-6 4 6 5-4-1.500 8.500z"/>',
  gem: '<path d="M7 4h10l4 6-9 10.500L3 10zM3 10h18M9 10l3 10.500L15 10"/>',
  lock: '<rect x="5" y="11" width="14" height="9.500" rx="2.500"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  case: '<path d="M9.5 18h5M10.5 21h3M12 3a6 6 0 0 0-3.5 11c.7.6 1 1.2 1 2h5c0-.8.3-1.4 1-2A6 6 0 0 0 12 3z"/>',
};
const icon = (name, color) => `<span class="icon c-${color}" aria-hidden="true"><svg viewBox="0 0 24 24">${ICONS[name]}</svg></span>`;

// Огонь с длиной серии. Горит, если сегодня уже что-то сделано, иначе серый.
const flameSvg = (n, lit) => `
  <svg class="flame ${lit ? 'is-lit' : ''}" viewBox="0 0 48 56" aria-hidden="true">
    <path class="flame-out" d="M25 2c2 9 17 15 17 32a18 18 0 0 1-36 0c0-8 4-13 7-18 1 4 3 6 5 7 1-8 1-15 7-21z"/>
    <path class="flame-in" d="M24 21c2 5 12 9 12 19a12 12 0 0 1-24 0c0-8 9-11 12-19z"/>
    <text x="24" y="45" text-anchor="middle">${n}</text>
  </svg>`;
function flameButton() {
  const s = seasonNow();
  const lit = Boolean(s?.today.active);
  const n = s?.streak || 0;
  return `<button class="flame-btn" data-flame aria-label="Серия: ${days(n)}. ${lit ? 'Сегодня засчитано' : 'Сегодня ещё не засчитано'}">${flameSvg(n, lit)}</button>`;
}

// Разделы для меню и плиток на главной: id, название, подпись, цвет.
function sectionList() {
  const passed = lessons.filter((l) => progress.items[l.id]).length;
  const learned = patterns?.cards.filter((c) => markOf(c.id) === 'learned').length;
  const solved = trainer?.cases.filter((c) => caseProgress.items[c.id]).length;
  const season = seasonNow();
  return [
    ['season', 'Сезон дисциплины', season ? `Ступень ${season.step} из ${S.STEPS}, серия: ${days(season.streak)}` : '30 дней, ступени и задания', 'flame'],
    ['top', 'Топ сезона', server.state?.me ? `Твоё место: ${server.state.me.place}` : 'Рамки и кубки за дисциплину', 'gold'],
    ['journal', 'Дневник сделок', journalNote(), 'green'],
    ['course', 'Курс для новичков', `Уроки: ${passed} из ${lessons.length}${patterns ? `, паттерны: ${learned} из ${patterns.cards.length}` : ''}`, 'green'],
    ['trainer', 'Тренажёр', trainer ? `Решено кейсов: ${solved} из ${trainer.cases.length}` : 'Учебные ситуации', 'violet'],
    ['glossary', 'Словарь', 'Все термины курса', 'blue'],
    ['tools', 'Инструменты', 'Калькулятор и чек-лист', 'gold'],
  ];
}

// tabs — активная вкладка основного курса. В других разделах вкладок нет, там только кнопка меню.
const headerHtml = (tabs) => `
  <header class="topbar">
    <button class="menu-btn" data-menu aria-label="Меню разделов" aria-haspopup="dialog">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
    </button>
    ${tabs ? `<nav class="tabs" aria-label="Вкладки курса">
      ${[['course', 'Курс'], ['patterns', 'Паттерны']].map(([id, name]) => `
        <button class="tab" data-tab="${id}"${id === tabs ? ' aria-current="page"' : ''}>${name}</button>`).join('')}
    </nav>` : ''}
    ${flameButton()}
    ${profileButton()}
  </header>`;

function bindHeader() {
  app.querySelector('[data-menu]').onclick = openMenu;
  app.querySelector('[data-profile]').onclick = () => go({ view: 'profile' });
  app.querySelector('[data-flame]').onclick = () => {
    if (history.state?.tab) openSection('season');
    else window.scrollTo({ top: 0 });
  };
  app.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.onclick = () => {
      if (!btn.hasAttribute('aria-current')) openSection(btn.dataset.tab);
    };
  });
}

// Меню лежит вне #app, чтобы перерисовка экрана после синхронизации его не закрывала.
const menu = document.createElement('dialog');
menu.className = 'menu';
menu.setAttribute('aria-label', 'Меню разделов');
document.body.append(menu);
menu.addEventListener('close', () => syncBackButton());
menu.addEventListener('click', (e) => {
  if (e.target === menu) menu.close(); // нажали на затемнение
});

function openMenu() {
  const tab = history.state?.tab || 'season';
  const current = tab === 'patterns' ? 'course' : tab; // паттерны — вкладка основного курса
  menu.innerHTML = `
    <div class="menu-body">
      <div class="menu-head">
        <p>Разделы</p>
        <button class="menu-btn" data-close aria-label="Закрыть меню">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
        </button>
      </div>
      <nav aria-label="Разделы">
        ${sectionList().map(([id, name, note, color]) => `
          <button class="menu-item" data-section="${id}"${id === current ? ' aria-current="page"' : ''}>
            ${icon(id, color)}
            <span><span>${name}</span>
            <span class="hint">${note}</span></span>
          </button>`).join('')}
      </nav>
    </div>`;

  menu.querySelector('[data-close]').onclick = () => menu.close();
  menu.querySelectorAll('[data-section]').forEach((btn) => {
    btn.onclick = () => {
      menu.close();
      // С вкладки «Паттерны» пункт «Курс для новичков» ведёт к урокам.
      if (btn.dataset.section !== tab) openSection(btn.dataset.section);
    };
  });
  menu.showModal();
  syncBackButton();
}

const progressBar = (percent, label) => `
  <div class="bar" role="progressbar" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}">
    <span style="width:${percent}%"></span>
  </div>`;

function renderHome() {
  const doneCount = lessons.filter((l) => progress.items[l.id]).length;
  const percent = Math.round((doneCount / lessons.length) * 100);
  const next = lessons.find((l) => !progress.items[l.id]);

  app.innerHTML = `
    ${headerHtml('course')}
    <h1 tabindex="-1">${esc(course.title)}</h1>
    <p class="lead">${esc(course.subtitle)}</p>

    <section class="progress card">
      <div class="progress-top">
        <span>${next ? `Пройдено ${doneCount} из ${lessons.length}` : 'Курс пройден'}</span>
        <span>${percent}%</span>
      </div>
      ${progressBar(percent, 'Прогресс курса')}
      ${next ? `<button class="btn" data-open="${esc(next.id)}">${doneCount ? `Продолжить: урок ${lessons.indexOf(next) + 1}` : 'Начать первый урок'}</button>` : ''}
    </section>

    <ol class="lessons card">
      ${lessons.map((l, i) => {
        const result = progress.items[l.id];
        return `<li><button class="lesson ${result ? 'is-done' : l === next ? 'is-next' : ''}" data-open="${esc(l.id)}">
          <span class="lesson-num" aria-hidden="true">${result ? '✓' : i + 1}</span>
          <span>
            <span class="lesson-title">${esc(l.title)}</span>
            <span class="lesson-sum">${esc(l.summary)}</span>
            <span class="lesson-meta">${result ? `Пройден, верных ответов: ${result.score} из ${result.total}` : `${l.minutes} мин`}</span>
          </span>
        </button></li>`;
      }).join('')}
    </ol>

    <p class="disclaimer">${esc(course.disclaimer)}</p>
    ${doneCount ? '<button class="btn btn-plain reset" data-reset>Сбросить прогресс</button>' : ''}`;

  bindHeader();
  app.querySelectorAll('[data-open]').forEach((btn) => {
    btn.onclick = () => go({ view: 'lesson', id: btn.dataset.open });
  });
  const reset = app.querySelector('[data-reset]');
  if (reset) reset.onclick = async () => {
    if (!(await ask('Сбросить прогресс по всем урокам?'))) return;
    progress.reset();
    render();
  };
}

// Откуда открыли урок (state.from): надпись «Назад» в уроке и кнопка на экране итога.
const LESSON_BACK = {
  glossary: ['Словарь', 'К словарю'],
  case: ['К кейсу', 'К кейсу'],
};

function renderLesson(lesson) {
  const index = lessons.indexOf(lesson);
  const answers = new Array(lesson.quiz.length).fill(null); // true / false после ответа
  const { from } = history.state;

  app.innerHTML = `
    <button class="back" data-back>‹ ${LESSON_BACK[from]?.[0] || 'Все уроки'}</button>
    <header class="lesson-head">
      <h1 tabindex="-1">${esc(lesson.title)}</h1>
      <p class="hint">Урок ${index + 1} из ${lessons.length}, ${lesson.minutes} мин вместе с тестом</p>
    </header>

    <article class="content">
      ${renderBlocks(lesson.blocks)}
    </article>

    <section class="example card">
      <p class="label">Пример из жизни</p>
      <h2>${esc(lesson.example.title)}</h2>
      <p>${rich(lesson.example.text)}</p>
      ${renderBlocks(lesson.example.visual)}
    </section>

    <section class="quiz">
      <h2>Проверь себя</h2>
      ${lesson.quiz.map((q, qi) => questionHtml(q, qi, lesson.quiz.length)).join('')}
    </section>

    <div class="finish">
      <button class="btn" data-finish>Завершить урок</button>
      <p class="hint" data-left></p>
    </div>`;

  const finish = app.querySelector('[data-finish]');
  const left = app.querySelector('[data-left]');

  function updateFinish() {
    const n = answers.filter((a) => a === null).length;
    // Уже пройденный урок можно перечитать и закрыть, не решая тест заново.
    finish.disabled = n > 0 && !progress.items[lesson.id];
    left.textContent = finish.disabled
      ? `Осталось ответить на ${n} ${plural(n, 'вопрос', 'вопроса', 'вопросов')}`
      : '';
  }

  app.querySelectorAll('.question').forEach((box, qi) => {
    bindQuestion(box, lesson.quiz[qi], (ok) => {
      answers[qi] = ok;
      updateFinish();
    });
  });

  finish.onclick = () => {
    if (!answers.includes(null)) {
      progress.set(lesson.id, { score: answers.filter(Boolean).length, total: answers.length });
    }
    go({ view: 'done', id: lesson.id, from });
  };
  app.querySelectorAll('[data-goto]').forEach((btn) => {
    btn.onclick = () => {
      // Запоминаем место в уроке: «Назад» вернёт сюда же.
      history.replaceState({ ...history.state, scroll: window.scrollY }, '');
      go({ tab: btn.dataset.goto, fromLesson: true }, { push: true });
    };
  });
  app.querySelector('[data-back]').onclick = goBack;
  updateFinish();
}

function renderDone(lesson) {
  const { score, total } = progress.items[lesson.id];
  const { from } = history.state;
  const homeLabel = LESSON_BACK[from]?.[1] || 'К списку уроков';
  const index = lessons.indexOf(lesson);
  // Сначала следующий непройденный урок по порядку, затем пропущенные в начале.
  const next = [...lessons.slice(index + 1), ...lessons.slice(0, index)].find((l) => !progress.items[l.id]);

  app.innerHTML = `
    <section class="done">
      <h1 tabindex="-1">${next ? 'Урок завершён' : 'Курс пройден'}</h1>
      <p class="score">${score}/${total}</p>
      <p class="hint">${score === total ? 'Все ответы верные' : 'Лучший результат теста. Урок можно перечитать и попробовать снова.'}</p>
      ${next ? `
        <div class="next card">
          <p class="hint">Дальше: урок ${lessons.indexOf(next) + 1}, ${next.minutes} мин</p>
          <h2>${esc(next.title)}</h2>
          <button class="btn" data-next>Следующий урок</button>
        </div>
        <button class="btn btn-plain" data-home>${homeLabel}</button>`
      : `<div class="next card">
          <p>База у тебя есть. Дальше полезнее всего практика на демо-счёте и дневник сделок.</p>
        </div>
        <button class="btn" data-home>${homeLabel}</button>`}
      <p class="disclaimer">${esc(course.disclaimer)}</p>
    </section>`;

  if (next) app.querySelector('[data-next]').onclick = () => go({ view: 'lesson', id: next.id, from });
  app.querySelector('[data-home]').onclick = goBack;
}

/* ---------- Экраны паттернов ---------- */

const DIRECTIONS = { up: 'green', down: 'red', any: 'gold' };
const cardById = (id) => patterns.cards.find((c) => c.id === id);
const markOf = (id) => patternProgress.items[id]?.mark || 'none';
const directionTag = (card) => `<span class="tag ${tone(DIRECTIONS[card.direction])}">${esc(card.tag)}</span>`;

function renderPatterns() {
  if (!patterns) {
    app.innerHTML = `${headerHtml('patterns')}
      <h1 tabindex="-1">Паттерны</h1>
      <p class="status">Не удалось загрузить карточки. Проверь интернет и открой раздел ещё раз.</p>`;
    bindHeader();
    return;
  }

  const { cards, quiz } = patterns;
  const learned = cards.filter((c) => markOf(c.id) === 'learned').length;
  const repeat = cards.filter((c) => markOf(c.id) === 'repeat').map((c) => c.id);
  const next = cards.find((c) => markOf(c.id) === 'none');
  const percent = Math.round((learned / cards.length) * 100);
  const test = patternProgress.items[TEST_ID];
  const touched = Object.keys(patternProgress.items).length > 0;
  const STATUS = { learned: 'Изучено', repeat: 'На повтор', none: '' };

  app.innerHTML = `
    ${headerHtml('patterns')}
    ${history.state?.fromLesson ? '<button class="back" data-back>‹ Вернуться к уроку</button>' : ''}
    <h1 tabindex="-1">${esc(patterns.title)}</h1>
    <p class="lead">${esc(patterns.subtitle)}</p>

    <section class="progress card">
      <div class="progress-top">
        <span>Изучено ${learned} из ${cards.length}</span>
        <span>${percent}%</span>
      </div>
      ${progressBar(percent, 'Изучено карточек')}
      <button class="btn" data-deck>${next && next !== cards[0] ? 'Продолжить карточки' : 'Листать карточки'}</button>
      ${repeat.length ? `<button class="btn btn-soft" data-repeat>Повторить отмеченные: ${repeat.length}</button>` : ''}
    </section>

    <section class="test-card card">
      <div>
        <h2>Тест по паттернам</h2>
        <p class="hint">${test ? `Лучший результат: ${test.score} из ${test.total}` : `${quiz.length} ${plural(quiz.length, 'вопрос', 'вопроса', 'вопросов')} с пояснениями`}</p>
      </div>
      <button class="btn btn-soft" data-test>${test ? 'Пройти ещё раз' : 'Начать тест'}</button>
    </section>

    <ol class="lessons card">
      ${cards.map((c, i) => {
        const mark = markOf(c.id);
        return `<li><button class="lesson ${mark === 'learned' ? 'is-done' : mark === 'repeat' ? 'is-next' : ''}" data-card="${esc(c.id)}">
          <span class="lesson-num" aria-hidden="true">${mark === 'learned' ? '✓' : mark === 'repeat' ? '↻' : i + 1}</span>
          <span>
            <span class="lesson-title">${esc(c.title)}</span>
            <span class="lesson-meta">${esc(c.tag)}${STATUS[mark] ? `, ${STATUS[mark].toLowerCase()}` : ''}</span>
          </span>
        </button></li>`;
      }).join('')}
    </ol>

    <p class="disclaimer">${esc(course.disclaimer)}</p>
    ${touched ? '<button class="btn btn-plain reset" data-reset>Сбросить прогресс паттернов</button>' : ''}`;

  bindHeader();
  const back = app.querySelector('[data-back]');
  if (back) back.onclick = goBack;
  app.querySelector('[data-deck]').onclick = () => go({ view: 'card', id: (next || cards[0]).id });
  app.querySelector('[data-test]').onclick = () => go({ view: 'test', q: 0, answers: [] });
  const repeatBtn = app.querySelector('[data-repeat]');
  if (repeatBtn) repeatBtn.onclick = () => go({ view: 'card', id: repeat[0], deck: repeat });
  app.querySelectorAll('[data-card]').forEach((btn) => {
    btn.onclick = () => go({ view: 'card', id: btn.dataset.card });
  });
  const reset = app.querySelector('[data-reset]');
  if (reset) reset.onclick = async () => {
    if (!(await ask('Сбросить отметки карточек и результат теста по паттернам? Прогресс курса останется.'))) return;
    patternProgress.reset();
    render();
  };
}

/* Карточка. deck — выбранная подборка (по умолчанию все карточки),
   from: 'test' — открыта из теста или его итогов, 'glossary' — из словаря. «Назад» вернёт туда же. */
let slide = ''; // направление анимации при перелистывании

function renderCard(card, { deck, from }) {
  const ids = deck || patterns.cards.map((c) => c.id);
  const index = ids.indexOf(card.id);
  const isLast = index === ids.length - 1;
  const backLabel = { test: 'К тесту', glossary: 'Словарь' }[from] || 'Все паттерны';
  const nextLabel = !isLast ? 'Далее' : from === 'test' ? 'К тесту' : deck ? 'Готово' : 'К тесту';

  app.innerHTML = `
    <div class="deck-top">
      <button class="back" data-back>‹ ${backLabel}</button>
      <p class="counter">${index + 1} из ${ids.length}</p>
    </div>
    <article class="flash ${slide}">
      <header>
        ${directionTag(card)}
        <h1 tabindex="-1">${esc(card.title)}</h1>
      </header>
      ${chartBlock({ ...card.chart, alt: `Схема: ${card.title}` })}
      <section><h2>В чём логика</h2><p>${rich(card.logic)}</p></section>
      <section class="flash-bad c-red"><h2>Ложный сигнал</h2><p>${rich(card.mistake)}</p></section>
      <section class="flash-good c-green"><h2>Вывод</h2><p>${rich(card.takeaway)}</p></section>
      <div class="marks" role="group" aria-label="Отметка карточки">
        <button class="mark c-gold" data-mark="repeat">↻ На повтор</button>
        <button class="mark c-green" data-mark="learned">✓ Изучено</button>
      </div>
    </article>
    <div class="deck-nav">
      <button class="btn btn-soft" data-prev ${index === 0 ? 'disabled' : ''}>Назад</button>
      <button class="btn" data-next>${nextLabel}</button>
    </div>`;
  slide = '';

  const marks = [...app.querySelectorAll('[data-mark]')];
  const showMark = () => marks.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mark === markOf(card.id))));
  marks.forEach((btn) => {
    btn.onclick = () => {
      // Повторное нажатие снимает отметку.
      patternProgress.set(card.id, { mark: markOf(card.id) === btn.dataset.mark ? 'none' : btn.dataset.mark });
      showMark();
    };
  });
  showMark();

  const move = (step) => {
    const id = ids[index + step];
    if (!id) return;
    slide = step > 0 ? 'from-right' : 'from-left';
    go({ ...history.state, id });
  };
  app.querySelector('[data-back]').onclick = goBack;
  app.querySelector('[data-prev]').onclick = () => move(-1);
  app.querySelector('[data-next]').onclick = () => {
    if (!isLast) move(1);
    else if (deck) goBack();
    else go({ view: 'test', q: 0, answers: [] });
  };
  bindSwipe(app.querySelector('.flash'), move);
}

// Горизонтальный свайп. Вертикальную прокрутку оставляем браузеру (touch-action в стилях).
function bindSwipe(el, move) {
  let start = null;
  el.addEventListener('touchstart', (e) => {
    start = e.touches.length === 1 ? e.touches[0] : null;
  }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (!start) return;
    const dx = e.changedTouches[0].clientX - start.clientX;
    const dy = e.changedTouches[0].clientY - start.clientY;
    start = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) move(dx < 0 ? 1 : -1);
  }, { passive: true });
  el.addEventListener('touchcancel', () => { start = null; }, { passive: true });
}

document.addEventListener('keydown', (e) => {
  if (history.state?.view !== 'card') return;
  if (e.key === 'ArrowLeft') app.querySelector('[data-prev]:not(:disabled)')?.click();
  // На последней карточке стрелка не должна неожиданно открывать тест.
  if (e.key === 'ArrowRight' && app.querySelector('[data-next]')?.textContent === 'Далее') app.querySelector('[data-next]').click();
});

// Ответы лежат в history.state, поэтому не теряются при переходе к карточке и перезагрузке.
function renderTest({ q: qi, answers }) {
  const { quiz } = patterns;
  const q = quiz[qi];
  const card = cardById(q.card);
  const isLast = qi === quiz.length - 1;
  const chart = q.showChart ? chartBlock({ ...card.chart, labels: [], alt: 'График к вопросу' }) : '';

  app.innerHTML = `
    <button class="back" data-back>‹ Все паттерны</button>
    <h1 tabindex="-1">Тест по паттернам</h1>
    <div class="test-bar">${progressBar(Math.round((qi / quiz.length) * 100), 'Прогресс теста')}</div>
    ${questionHtml(q, qi, quiz.length, chart)}
    <div class="finish">
      <button class="btn btn-soft" data-show hidden>Открыть карточку «${esc(card.title)}»</button>
      <button class="btn" data-next disabled>${isLast ? 'Показать результат' : 'Следующий вопрос'}</button>
    </div>`;

  const box = app.querySelector('.question');
  const next = app.querySelector('[data-next]');
  const show = app.querySelector('[data-show]');
  const answered = (ok) => {
    next.disabled = false;
    show.hidden = ok;
  };

  if (answers[qi] === undefined) {
    bindQuestion(box, q, (ok, picked) => {
      history.replaceState({ ...history.state, answers: [...answers, picked] }, '');
      answered(ok);
    });
  } else {
    answered(revealAnswer(box, q, answers[qi]));
  }

  app.querySelector('[data-back]').onclick = goBack;
  show.onclick = () => go({ view: 'card', id: card.id, deck: [card.id], from: 'test' }, { push: true });
  next.onclick = () => {
    const all = history.state.answers;
    if (!isLast) {
      go({ view: 'test', q: qi + 1, answers: all });
      return;
    }
    const score = quiz.filter((item, i) => item.options[all[i]].correct).length;
    patternProgress.set(TEST_ID, { score, total: quiz.length });
    go({ view: 'result', answers: all });
  };
}

function renderResult({ answers }) {
  const { quiz } = patterns;
  const wrong = quiz.filter((q, i) => !q.options[answers[i]].correct);
  const deck = [...new Set(wrong.map((q) => q.card))];

  app.innerHTML = `
    <section class="done done-test">
      <h1 tabindex="-1">Тест пройден</h1>
      <p class="score">${quiz.length - wrong.length}/${quiz.length}</p>
      <p class="hint">${wrong.length ? 'Ниже карточки, которые стоит перечитать' : 'Все ответы верные'}</p>
      ${wrong.length ? `
        <ol class="lessons card">
          ${deck.map((id) => `<li><button class="lesson" data-card="${esc(id)}">
            <span class="lesson-num" aria-hidden="true">↻</span>
            <span>
              <span class="lesson-title">${esc(cardById(id).title)}</span>
              <span class="lesson-meta">Открыть карточку</span>
            </span>
          </button></li>`).join('')}
        </ol>
        <button class="btn" data-mark-all>Отметить их «на повтор»</button>` : ''}
      <button class="btn ${wrong.length ? 'btn-soft' : ''}" data-again>Пройти ещё раз</button>
      <button class="btn btn-plain" data-back>Все паттерны</button>
    </section>`;

  app.querySelectorAll('[data-card]').forEach((btn) => {
    btn.onclick = () => go({ view: 'card', id: btn.dataset.card, deck, from: 'test' }, { push: true });
  });
  const markAll = app.querySelector('[data-mark-all]');
  if (markAll) markAll.onclick = () => {
    deck.forEach((id) => patternProgress.set(id, { mark: 'repeat' }));
    markAll.disabled = true;
    markAll.textContent = 'Отмечено на повтор';
  };
  app.querySelector('[data-again]').onclick = () => go({ view: 'test', q: 0, answers: [] });
  app.querySelector('[data-back]').onclick = goBack;
}

// Состояние могло сохраниться от старой версии карточек или теста, поэтому проверяем его.
function patternScreen(state) {
  if (!patterns) return null;
  const { cards, quiz } = patterns;
  if (state.view === 'card') {
    const card = cards.find((c) => c.id === state.id);
    const deckOk = !state.deck || (state.deck.includes(state.id) && state.deck.every(cardById));
    return card && deckOk ? () => renderCard(card, state) : null;
  }
  const answersOk = (list, n) => Array.isArray(list) && list.length >= n && list.length <= quiz.length
    && list.every((a, i) => quiz[i].options[a]);
  if (state.view === 'test' && quiz[state.q] && answersOk(state.answers, state.q)) return () => renderTest(state);
  if (state.view === 'result' && answersOk(state.answers, quiz.length)) return () => renderResult(state);
  return null;
}

/* ---------- Тренажёр ситуаций ---------- */

const caseById = (id) => trainer.cases.find((c) => c.id === id);
const isRight = (id) => caseProgress.items[id]?.score > 0;

function renderTrainer() {
  if (!trainer) {
    app.innerHTML = `${headerHtml()}
      <h1 tabindex="-1">Тренажёр ситуаций</h1>
      <p class="status">Не удалось загрузить кейсы. Проверь интернет и открой курс ещё раз.</p>`;
    bindHeader();
    return;
  }

  const { cases } = trainer;
  const solved = cases.filter((c) => caseProgress.items[c.id]);
  const right = solved.filter((c) => isRight(c.id)).length;
  const wrong = solved.filter((c) => !isRight(c.id)).map((c) => c.id);
  const next = cases.find((c) => !caseProgress.items[c.id]);
  const percent = Math.round((solved.length / cases.length) * 100);

  app.innerHTML = `
    ${headerHtml()}
    <h1 tabindex="-1">${esc(trainer.title)}</h1>
    <p class="lead">${esc(trainer.subtitle)}</p>

    <section class="progress card">
      <div class="progress-top">
        <span>Решено ${solved.length} из ${cases.length}</span>
        <span class="right-count">Верно: ${right}</span>
      </div>
      ${progressBar(percent, 'Решено кейсов')}
      ${next ? `<button class="btn" data-start>${solved.length ? `Продолжить: кейс ${cases.indexOf(next) + 1}` : 'Начать'}</button>` : ''}
      ${wrong.length ? `<button class="btn ${next ? 'btn-soft' : ''}" data-repeat>Повторить ошибки: ${wrong.length}</button>` : ''}
      ${!next && !wrong.length ? '<p class="hint all-right">Все кейсы решены верно. Любой можно открыть и разобрать ещё раз.</p>' : ''}
    </section>

    <ol class="lessons card">
      ${cases.map((c, i) => {
        const done = Boolean(caseProgress.items[c.id]);
        const ok = isRight(c.id);
        return `<li><button class="lesson ${ok ? 'is-done' : done || c === next ? 'is-next' : ''}" data-case="${esc(c.id)}">
          <span class="lesson-num" aria-hidden="true">${ok ? '✓' : done ? '↻' : i + 1}</span>
          <span>
            <span class="lesson-title">${esc(c.title)}</span>
            <span class="lesson-meta">${esc(c.topic)}${done ? (ok ? ', решён верно' : ', была ошибка') : ''}</span>
          </span>
        </button></li>`;
      }).join('')}
    </ol>

    ${extraHtml()}
    <p class="disclaimer">${esc(course.disclaimer)}</p>
    ${solved.length ? '<button class="btn btn-plain reset" data-reset>Сбросить прогресс тренажёра</button>' : ''}`;

  bindHeader();
  const start = app.querySelector('[data-start]');
  if (start) start.onclick = () => go({ view: 'case', id: next.id });
  const more = app.querySelector('[data-extra]');
  if (more) more.onclick = () => go({ view: 'extra', id: more.dataset.extra });
  bindTeaser();
  const repeat = app.querySelector('[data-repeat]');
  if (repeat) repeat.onclick = () => go({ view: 'case', id: wrong[0], deck: wrong });
  app.querySelectorAll('[data-case]').forEach((btn) => {
    btn.onclick = () => go({ view: 'case', id: btn.dataset.case });
  });
  const reset = app.querySelector('[data-reset]');
  if (reset) reset.onclick = async () => {
    if (!(await ask('Сбросить решённые кейсы тренажёра? Уроки и паттерны останутся.'))) return;
    caseProgress.reset();
    render();
  };
}

/* Кейс. picked — выбранный ответ: лежит в history.state, поэтому не теряется при перезагрузке
   и переходе в урок. deck — подборка для повтора ошибок. */
function renderCase(item, { deck, picked }) {
  const { cases } = trainer;
  const index = cases.indexOf(item);
  const lessonIndex = lessons.findIndex((l) => l.id === item.lesson);

  // В подборке идём по порядку, иначе к ближайшему нерешённому кейсу, затем к пропущенным в начале.
  const nextCase = () => (deck
    ? caseById(deck[deck.indexOf(item.id) + 1])
    : [...cases.slice(index + 1), ...cases.slice(0, index)].find((c) => !caseProgress.items[c.id]));

  app.innerHTML = `
    <div class="deck-top">
      <button class="back" data-back>‹ Все кейсы</button>
      <p class="counter">${deck ? `Повтор: ${deck.indexOf(item.id) + 1} из ${deck.length}` : `Кейс ${index + 1} из ${cases.length}`}</p>
    </div>
    <header class="lesson-head">
      <h1 tabindex="-1">${esc(item.title)}</h1>
      <p class="hint">${esc(item.topic)}</p>
    </header>
    <article class="content">${renderBlocks(item.blocks)}</article>
    ${questionHtml(item, 0, 0)}
    <div class="case-rule" aria-live="polite"></div>
    <div class="finish">
      ${lessonIndex >= 0 ? `<button class="btn btn-soft" data-lesson hidden>Повторить тему: урок ${lessonIndex + 1}</button>` : ''}
      <button class="btn" data-next disabled>Следующий кейс</button>
    </div>`;

  const box = app.querySelector('.question');
  const next = app.querySelector('[data-next]');
  const lesson = app.querySelector('[data-lesson]');
  const answered = (ok) => {
    app.querySelector('.case-rule').innerHTML = `<p class="note"><b class="note-label">Вывод.</b> ${rich(item.rule)}</p>`;
    if (lesson) lesson.hidden = ok;
    next.disabled = false;
    next.textContent = nextCase() ? 'Следующий кейс' : 'К итогам';
  };

  if (picked === undefined) {
    bindQuestion(box, item, (ok, choice) => {
      history.replaceState({ ...history.state, picked: choice }, '');
      caseProgress.set(item.id, { score: ok ? 1 : 0, total: 1 });
      answered(ok);
    });
  } else {
    answered(revealAnswer(box, item, picked));
  }

  app.querySelector('[data-back]').onclick = goBack;
  if (lesson) lesson.onclick = () => {
    history.replaceState({ ...history.state, scroll: window.scrollY }, '');
    go({ view: 'lesson', id: item.lesson, from: 'case' }, { push: true });
  };
  next.onclick = () => {
    const following = nextCase();
    if (following) go({ view: 'case', id: following.id, deck });
    else goBack();
  };
}

// Как и в паттернах, состояние могло сохраниться от старой версии кейсов.
function caseScreen(state) {
  const item = trainer && caseById(state.id);
  if (!item) return null;
  const deckOk = !state.deck || (state.deck.includes(state.id) && state.deck.every(caseById));
  const pickedOk = state.picked === undefined || item.options[state.picked];
  return deckOk && pickedOk ? () => renderCase(item, state) : null;
}

/* ---------- Словарь ---------- */

const searchable = (text) => text.toLowerCase().replaceAll('ё', 'е');

function findTerms(query) {
  const words = searchable(query).split(/\s+/).filter(Boolean);
  return glossary.groups
    .map((g) => ({
      ...g,
      terms: g.terms.filter((t) => {
        const text = searchable(`${t.term} ${t.also || ''} ${t.text}`);
        return words.every((w) => text.includes(w));
      }),
    }))
    .filter((g) => g.terms.length);
}

// Ссылка туда, где термин объясняют подробно. Если урока или карточки уже нет, её не показываем.
function termLink(t) {
  const index = lessons.findIndex((l) => l.id === t.lesson);
  if (index >= 0) return `<button class="term-link" data-lesson="${esc(t.lesson)}">Урок ${index + 1}</button>`;
  if (t.card && patterns && cardById(t.card)) return `<button class="term-link" data-card="${esc(t.card)}">Карточка</button>`;
  return '';
}

function glossaryListHtml(query) {
  const groups = findTerms(query);
  if (!groups.length) return '<p class="status">Ничего не нашлось. Попробуй другое слово.</p>';
  return groups.map((g) => `
    <section class="terms">
      <h2>${esc(g.title)}</h2>
      <dl class="card">
        ${g.terms.map((t) => `
          <div class="term-row">
            <dt>${esc(t.term)}</dt>
            <dd>${rich(t.text)}</dd>
            <dd>${termLink(t)}</dd>
          </div>`).join('')}
      </dl>
    </section>`).join('');
}

// Запрос и прокрутка лежат в history.state, чтобы вернуться из урока на то же место.
function renderGlossary() {
  if (!glossary) {
    app.innerHTML = `${headerHtml()}
      <h1 tabindex="-1">Словарь</h1>
      <p class="status">Не удалось загрузить словарь. Проверь интернет и открой курс ещё раз.</p>`;
    bindHeader();
    return;
  }

  const query = history.state.query || '';
  app.innerHTML = `
    ${headerHtml()}
    <h1 tabindex="-1">${esc(glossary.title)}</h1>
    <p class="lead">${esc(glossary.subtitle)}</p>
    <input class="search" type="search" placeholder="Найти термин" aria-label="Найти термин" autocomplete="off" enterkeyhint="search" maxlength="60" value="${esc(query)}">
    <div class="term-list" aria-live="polite">${glossaryListHtml(query)}</div>
    <p class="disclaimer">${esc(course.disclaimer)}</p>`;

  bindHeader();
  const list = app.querySelector('.term-list');
  const search = app.querySelector('.search');
  search.oninput = () => {
    history.replaceState({ tab: 'glossary', query: search.value }, '');
    list.innerHTML = glossaryListHtml(search.value);
  };
  search.onkeydown = (e) => {
    if (e.key === 'Enter') search.blur(); // прячет клавиатуру телефона
  };
  list.onclick = (e) => {
    const link = e.target.closest('.term-link');
    if (!link) return;
    history.replaceState({ ...history.state, scroll: window.scrollY }, '');
    const { lesson, card } = link.dataset;
    if (lesson) go({ view: 'lesson', id: lesson, from: 'glossary' });
    else go({ view: 'card', id: card, deck: [card], from: 'glossary' });
  };
}

/* ---------- Инструменты: калькулятор риска и чек-лист ---------- */

const CALC_KEY = 'trading-course:calc'; // только на устройстве: это черновик, а не прогресс
const CALC_FIELDS = [
  { id: 'deposit', label: 'Депозит, $', value: '1000' },
  { id: 'risk', label: 'Риск на сделку, %', value: '1' },
  { id: 'entry', label: 'Цена входа, $', value: '100' },
  { id: 'stop', label: 'Стоп-лосс, $', value: '95' },
  { id: 'leverage', label: 'Плечо, x', value: '1' },
];

// Понимает и «0,5», и «0.5», и пробелы между разрядами.
const toNumber = (text) => {
  const clean = String(text).replace(/\s/g, '').replace(',', '.');
  return /^\d*\.?\d+$|^\d+\.$/.test(clean) ? Number(clean) : NaN;
};
const num = (value, digits = 2) => value.toLocaleString('ru-RU', { maximumFractionDigits: digits });
const price = (value) => `$${num(value)}`;
// У дешёвых монет и дробных количеств важны значащие цифры, а не два знака после запятой.
const amount = (value) => value.toLocaleString('ru-RU', value >= 100 ? { maximumFractionDigits: 2 } : { maximumSignificantDigits: 4 });

function calcRisk({ deposit, risk, entry, stop, leverage }) {
  if (![deposit, risk, entry, stop, leverage].every((n) => Number.isFinite(n) && n > 0)) {
    return { error: 'Заполни все поля числами больше нуля.' };
  }
  if (risk > 100) return { error: 'Риск не может быть больше 100% депозита.' };
  if (leverage < 1) return { error: 'Плечо не может быть меньше 1. Без плеча поставь 1.' };
  if (entry === stop) return { error: 'Стоп-лосс должен отличаться от цены входа.' };

  const loss = deposit * (risk / 100);
  const distance = Math.abs(entry - stop) / entry;
  const position = loss / distance;
  return {
    side: stop < entry ? 'Лонг' : 'Шорт',
    loss,
    distance,
    position,
    quantity: position / entry,
    margin: position / leverage,
    // Небольшой допуск, чтобы погрешность дробей не давала ложных предупреждений.
    notEnough: position / leverage > deposit * (1 + 1e-9),
    needLeverage: Math.ceil(position / deposit - 1e-9),
    liquidatedFirst: 1 / leverage <= distance * (1 + 1e-9),
  };
}

function calcResultHtml(values) {
  const r = calcRisk(values);
  if (r.error) return `<p class="calc-error">${r.error}</p>`;

  const warnings = [];
  if (r.liquidatedFirst) {
    warnings.push(['red', `При плече x${num(values.leverage)} ликвидация сработает раньше стопа. Уменьши плечо или поставь стоп ближе.`]);
  }
  if (r.notEnough) {
    warnings.push(['red', `Депозита не хватит на такую позицию: нужно плечо не меньше x${num(r.needLeverage)}. Безопаснее уменьшить риск или поставить стоп дальше.`]);
  }
  if (values.risk > 2) {
    warnings.push(['gold', 'Риск больше 2% депозита. Серия неудач при таком риске быстро съедает счёт.']);
  }

  return `
    ${tableBlock({
      items: [
        { text: 'Направление', value: r.side, color: r.side === 'Лонг' ? 'green' : 'red' },
        { text: 'Потеряешь по стопу', value: price(r.loss), color: 'red' },
        { text: 'Расстояние до стопа', value: `${num(r.distance * 100)}%` },
        { text: 'Количество монет', value: amount(r.quantity) },
        { text: 'Нужно своих денег', value: price(r.margin) },
      ],
      result: { text: 'Размер позиции', value: price(r.position), color: 'gold' },
    })}
    ${warnings.map(([color, text]) => `<p class="calc-warning c-${color}">${text}</p>`).join('')}`;
}

const CHECK_KEY = 'trading-course:checklist'; // тоже только на устройстве
const CHECK_ITEMS = [
  { id: 'reason', title: 'Есть причина для входа', text: 'Могу объяснить сценарий одним предложением.' },
  { id: 'stop', title: 'Стоп-лосс выбран', text: 'Знаю цену, при которой идея неверна, и поставлю стоп сразу.' },
  { id: 'risk', title: 'Риск и размер позиции посчитаны', text: 'По стопу потеряю не больше 1–2% депозита.' },
  { id: 'target', title: 'Цель выбрана', text: 'Знаю, где заберу прибыль, и она больше возможного убытка.' },
  { id: 'fees', title: 'Комиссия учтена', text: 'Цель в разы больше комиссии за вход и выход.' },
  { id: 'calm', title: 'Нет спешки и эмоций', text: 'Не отыгрываюсь и не боюсь упустить движение.' },
];

function loadChecks() {
  try {
    const saved = parse(localStorage.getItem(CHECK_KEY));
    return new Set(Array.isArray(saved) ? saved.filter((id) => CHECK_ITEMS.some((item) => item.id === id)) : []);
  } catch {
    return new Set();
  }
}

const checklistHtml = () => `
  <section class="tool">
    <h2>Чек-лист перед сделкой</h2>
    <p class="lead">Пройди пункты до входа, пока голова холодная.</p>
    <div class="checklist card">
      <div class="progress-top">
        <span data-check-count></span>
        <button class="check-reset" data-check-reset>Сбросить</button>
      </div>
      <div class="bar" aria-hidden="true"><span data-check-bar></span></div>
      ${CHECK_ITEMS.map((item) => `
        <label class="check">
          <input type="checkbox" value="${item.id}">
          <span>
            <span class="check-title">${item.title}</span>
            <span class="check-text">${item.text}</span>
          </span>
        </label>`).join('')}
      <p class="check-status" role="status"></p>
    </div>
  </section>`;

function bindChecklist() {
  const checked = loadChecks();
  const boxes = [...app.querySelectorAll('.check input')];
  const count = app.querySelector('[data-check-count]');
  const bar = app.querySelector('[data-check-bar]');
  const reset = app.querySelector('[data-check-reset]');
  const status = app.querySelector('.check-status');

  const update = () => {
    const total = CHECK_ITEMS.length;
    const left = total - checked.size;
    boxes.forEach((box) => { box.checked = checked.has(box.value); });
    count.textContent = `Готово: ${checked.size} из ${total}`;
    bar.style.width = `${(checked.size / total) * 100}%`;
    reset.disabled = checked.size === 0;
    status.className = `check-status ${left ? 'c-gold' : 'c-green'}`;
    status.textContent = left
      ? `Пока не готово: ${plural(left, 'остался', 'осталось', 'осталось')} ${left} ${plural(left, 'пункт', 'пункта', 'пунктов')}. Если на какой-то нет ответа, сделку лучше пропустить.`
      : 'План проверен. Прибыль это не гарантирует, зато риск посчитан заранее.';
  };
  const save = () => {
    try {
      localStorage.setItem(CHECK_KEY, JSON.stringify([...checked]));
    } catch {
      // Не сохранилось — отметки останутся до ухода с экрана.
    }
    update();
  };

  boxes.forEach((box) => {
    box.onchange = () => {
      if (box.checked) checked.add(box.value);
      else checked.delete(box.value);
      save();
      if (checked.size === CHECK_ITEMS.length) haptic('success');
    };
  });
  reset.onclick = () => {
    checked.clear();
    save();
  };
  update();
}

function renderTools() {
  let saved = {};
  try {
    saved = parse(localStorage.getItem(CALC_KEY)) || {};
  } catch {
    // Хранилище недоступно: начнём с примера.
  }

  app.innerHTML = `
    ${headerHtml()}
    <h1 tabindex="-1">Инструменты</h1>
    <section class="tool">
    <h2>Калькулятор риска</h2>
    <p class="lead">Посчитает размер сделки по правилу из урока 2.</p>

    <form class="calc card" novalidate>
      ${CALC_FIELDS.map((f) => `
        <label class="field">
          <span>${f.label}</span>
          <input name="${f.id}" inputmode="decimal" autocomplete="off" maxlength="16"
            value="${esc(typeof saved[f.id] === 'string' ? saved[f.id] : f.value)}">
        </label>`).join('')}
    </form>
    <div class="calc-result" aria-live="polite"></div>
    <p class="disclaimer">Расчёт без комиссий, фандинга и проскальзывания, ликвидация примерная.</p>
    </section>
    ${checklistHtml()}
    <p class="disclaimer">${esc(course.disclaimer)}</p>`;

  bindHeader();
  bindChecklist();
  const form = app.querySelector('.calc');
  const update = () => {
    const raw = Object.fromEntries(new FormData(form));
    const values = Object.fromEntries(Object.entries(raw).map(([id, text]) => [id, toNumber(text)]));
    app.querySelector('.calc-result').innerHTML = calcResultHtml(values);
    return raw;
  };
  form.oninput = () => {
    const raw = update();
    try {
      localStorage.setItem(CALC_KEY, JSON.stringify(raw));
    } catch {
      // Не сохранилось — не страшно, расчёт уже на экране.
    }
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    document.activeElement?.blur(); // «Готово» на клавиатуре телефона прячет её
  };
  update();
}

/* ---------- Сезон дисциплины ----------
   Правила подсчёта лежат в season.js, здесь хранение, синхронизация и экраны.
   В облаке сводка лежит в ключе season, а каждый день в своём ключе season_ГГГГ-ММ-ДД:
   одно значение CloudStorage вмещает только 4096 символов. */

const SEASON_KEY = 'trading-course:season';
const seasonStore = { meta: S.cleanMeta(null), days: {} };
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

try {
  const saved = parse(localStorage.getItem(SEASON_KEY));
  seasonStore.meta = S.cleanMeta(saved?.meta);
  for (const [day, records] of Object.entries(saved?.days || {})) seasonStore.days[day] = S.cleanDay(records);
} catch {
  // Хранилище недоступно: сезон живёт до закрытия страницы.
}

function saveSeason() {
  try {
    localStorage.setItem(SEASON_KEY, JSON.stringify(seasonStore));
  } catch {
    // См. чтение выше.
  }
}

// Дни, которые нужно сверить с облаком: текущий сезон, дни с ещё открытыми сделками и всё, что меняли в этом запуске.
const touchedDays = new Set();
function seasonDays() {
  const { meta: { season }, days } = seasonStore;
  const keys = new Set([...touchedDays, ...S.tradesOf(days).filter((t) => !t.res).map((t) => t.day)]);
  if (season) {
    const last = S.lastIndex(season, S.dayKey());
    for (let i = 0; i <= last; i += 1) keys.add(S.addDays(season.date, i));
  }
  return [...keys];
}

let seasonSyncing = false;
let seasonSyncAgain = false;

async function syncSeason() {
  if (!supports('6.9') || !tg.CloudStorage) return;
  if (seasonSyncing) {
    seasonSyncAgain = true;
    return;
  }
  seasonSyncing = true;
  try {
    do {
      seasonSyncAgain = false;
      const before = JSON.stringify(seasonStore);
      const cloudMeta = S.cleanMeta(parse(await cloudCall('getItem', 'season')));
      const meta = S.mergeMeta(seasonStore.meta, cloudMeta);
      seasonStore.meta = meta;

      const keys = seasonDays();
      const cloud = keys.length ? await cloudCall('getItems', keys.map((day) => `season_${day}`)) : {};
      // Пока ждали облако, могли появиться новые записи, поэтому берём свежее состояние.
      const { resetAt } = seasonStore.meta;
      const changed = [];
      for (const day of new Set([...Object.keys(seasonStore.days), ...keys])) {
        const cloudDay = S.cleanDay(parse(cloud[`season_${day}`]));
        const merged = S.mergeDay(seasonStore.days[day], cloudDay, resetAt);
        if (Object.keys(merged).length) seasonStore.days[day] = merged;
        else delete seasonStore.days[day];
        if (keys.includes(day) && !sameJson(merged, cloudDay)) changed.push([`season_${day}`, merged]);
      }
      if (JSON.stringify(seasonStore) !== before) {
        saveSeason();
        refreshRoot();
        pushDay();
      }
      if (!sameJson(seasonStore.meta, cloudMeta)) await cloudCall('setItem', 'season', JSON.stringify(seasonStore.meta));
      for (const [key, value] of changed) await cloudCall('setItem', key, JSON.stringify(value));
    } while (seasonSyncAgain);
  } catch (error) {
    console.warn('Облако Telegram недоступно, сезон сохранён на устройстве:', error.message);
  } finally {
    seasonSyncing = false;
  }
}

function putRecord(day, id, record) {
  const records = seasonStore.days[day] || {};
  // Время записи всегда растёт, даже если часы телефона перевели назад.
  const at = Math.max(Date.now(), (records[id]?.at || 0) + 1, seasonStore.meta.resetAt + 1);
  seasonStore.days[day] = S.cleanDay({ ...records, [id]: { ...record, at } });
  touchedDays.add(day);
  saveSeason();
  queueMicrotask(noticeAwards);
  queueMicrotask(pushDay);
  syncSeason();
}

function putMeta(change) {
  const at = Math.max(Date.now(), seasonStore.meta.resetAt + 1);
  const next = { ...seasonStore.meta, ...change };
  if (change.season) next.season = { ...change.season, at };
  if (change.rules) next.rules = { ...change.rules, at };
  if (change.cover) next.cover = { ...change.cover, at };
  seasonStore.meta = S.cleanMeta(next);
  saveSeason();
  syncSeason();
}

const seasonRules = () => seasonStore.meta.rules || { limit: 3, risk: 1 };
const seasonNow = () => (seasonStore.meta.season ? S.summary(seasonStore, S.dayKey()) : null);
const days = (n) => `${n} ${plural(n, 'день', 'дня', 'дней')}`;
const pts = (n) => `${n} ${plural(n, 'очко', 'очка', 'очков')}`;
const money = (n) => `${n < 0 ? '−' : n > 0 ? '+' : ''}$${num(Math.abs(n))}`;
const moneyColor = (n) => (n < 0 ? 'red' : n > 0 ? 'green' : undefined);
const tradeName = (t) => `${t.sym || 'Сделка'}, ${t.side === 'long' ? 'лонг' : 'шорт'}`;
const shortDay = (key) => key.split('-').reverse().slice(0, 2).join('.');

// Выбор одного варианта кнопками. Внутри обычные radio, поэтому работает и с клавиатуры.
const chips = (name, label, options, value) => `
  <fieldset class="chips">
    <legend>${label}</legend>
    <div>${options.map(([id, text]) => `
      <label class="chip"><input type="radio" name="${name}" value="${id}"${String(id) === String(value) ? ' checked' : ''}><span>${text}</span></label>`).join('')}</div>
  </fieldset>`;

const rulesFields = ({ limit, risk }) => `
  ${chips('limit', 'Сколько минусов в день допускаю', [1, 2, 3, 4, 5].map((n) => [n, n]), limit)}
  ${chips('risk', 'Максимальный риск на сделку', [0.5, 1, 1.5, 2].map((n) => [n, `${num(n)}%`]), risk)}`;
const readRules = (form) => {
  const data = new FormData(form);
  return { limit: Number(data.get('limit')), risk: Number(data.get('risk')) };
};

const backButton = (text) => `<button class="back" data-back>‹ ${text}</button>`;
const bindBack = () => { app.querySelector('[data-back]').onclick = goBack; };

function renderSeason() {
  const s = seasonNow();
  if (!s) renderSeasonStart();
  else if (s.finished) renderSeasonEnd(s);
  else renderSeasonDay(s);
  bindHeader();
  if (s) celebrate(s);
}

// Сезон по общему календарю. Серия переходит, если прошлый сезон закончился накануне.
function nextSeason(s) {
  const { n, date } = S.seasonAt(S.dayKey());
  if (!n) return { n: 0, date: S.dayKey() };
  return { n, date, carry: s && S.addDays(s.end, 1) === date ? s.streak : 0 };
}

function renderSeasonStart() {
  const cal = S.seasonAt(S.dayKey());
  app.innerHTML = `
    ${headerHtml()}
    <div class="hero card">
      ${flameSvg(30, true)}
      <h1 tabindex="-1">Сезон дисциплины</h1>
      <p>30 дней торговли по своим правилам. Очки дают за дисциплину, а не за прибыль и не за число сделок.</p>
    </div>
    <ol class="steps card season-how">
      ${['Перед входом запиши план', 'После сделки отметь результат и честно ответь, следовал ли плану', 'Нет хорошей ситуации? День без сделок тоже приносит очки', 'Каждый день решай новый короткий кейс'].map((text, i) => `
        <li><span class="step-num" aria-hidden="true">${i + 1}</span><span class="step-text">${text}</span></li>`).join('')}
    </ol>
    <p class="note top-note">${cal.n ? `Сейчас идёт <b>Сезон ${cal.n}</b>, день ${cal.day} из ${S.SEASON_DAYS}. Присоединиться можно в любой день.` : 'Сейчас предсезон: можно освоиться. <b>1 января</b> стартует общий Сезон 1, а серия сохранится.'}</p>
    <form class="season-form card">
      <h2>Мои правила</h2>
      ${rulesFields(seasonRules())}
      <button class="btn">Начать сезон</button>
    </form>
    ${tilesHtml('Только начинаешь? Загляни в курс')}
    <p class="disclaimer">Записи хранятся на твоём устройстве и в твоём облаке Telegram. Если участвуешь в топе, включишь напоминания или недельный отчёт, сервер получает отметки дня, но не сделки и суммы. Деньгами и биржей приложение не управляет.</p>`;

  bindSeasonLinks();
  app.querySelector('form').onsubmit = (e) => {
    e.preventDefault();
    putMeta({ rules: readRules(e.target), season: nextSeason() });
    haptic('success');
    render();
  };
}

// Цвет ступени: чем выше, тем горячее.
const STEP_COLORS = [[25, 'red'], [20, 'flame'], [15, 'gold'], [10, 'violet'], [5, 'green'], [1, 'blue']];
const stepColor = (step) => STEP_COLORS.find(([from]) => step >= from)[1];

const stepCard = (s) => {
  const inStep = s.points - (s.step - 1) * S.STEP_POINTS;
  const isMax = s.step === S.STEPS;
  const part = isMax ? 1 : inStep / S.STEP_POINTS;
  return `
    <section class="rank card c-${stepColor(s.step)}">
      <svg class="ring" viewBox="0 0 72 72" role="img" aria-label="Ступень ${s.step} из ${S.STEPS}">
        <circle cx="36" cy="36" r="31"/>
        <circle class="ring-value" cx="36" cy="36" r="31" pathLength="100" stroke-dasharray="${part * 100} 100"${part ? '' : ' visibility="hidden"'}/>
        <text x="36" y="45" text-anchor="middle">${s.step}</text>
      </svg>
      <div>
        <p class="level-title">Ступень ${s.step} из ${S.STEPS}</p>
        <p class="level-points">${pts(s.points)}</p>
        <p class="hint">${isMax ? 'Все ступени сезона пройдены' : `До ступени ${s.step + 1}: ${pts(S.STEP_POINTS - inStep)}`}</p>
      </div>
    </section>`;
};

// Личный уровень под ступенью сезона, нажатие открывает профиль.
const rankCard = () => {
  const r = myRank();
  return `
    <button class="near my-rank card c-${RANK_LOOK[r.id][1]}" data-to-profile>
      ${picture(RANK_LOOK[r.id][0])}
      <span>
        <span class="near-label">Личный уровень ${r.level} из ${S.RANKS.length}</span>
        <span class="lesson-title">${r.title}</span>
        ${rankBar(r)}
      </span>
    </button>`;
};
const rankBar = (r) => `<span class="near-bar"><span class="bar" aria-hidden="true"><span style="width:${r.part * 100}%"></span></span>${r.next ? `${num(r.xp)} из ${num(r.next.xp)}` : num(r.xp)}</span>`;

const WEEKDAYS = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const DAY_STATES = { done: ['✓', 'засчитан'], frozen: ['❄', 'заморозка'], missed: ['✕', 'пропущен'], today: ['', 'сегодня, ещё не засчитан'], none: ['', 'до начала сезона'] };

function streakCard(s) {
  const lit = s.today.active;
  const text = s.finished ? `Лучшая серия: ${days(s.best)}`
    : lit ? 'Сегодня засчитано, огонь горит'
      : s.streak ? 'Огонь погас. Сделай одно задание сегодня, чтобы продолжить серию' : 'Сделай одно задание, чтобы зажечь огонь';
  return `
    <section class="streak card ${lit ? 'is-lit' : ''}">
      <div class="streak-top">
        ${flameSvg(s.streak, lit)}
        <div>
          <p class="streak-title">${s.streak ? `${days(s.streak)} подряд` : 'Серии пока нет'}</p>
          <p class="hint">${text}</p>
        </div>
      </div>
      <ol class="week">
        ${s.recent.map((d) => `<li class="is-${d.state}${d.today ? ' is-now' : ''}">
          <span aria-hidden="true">${WEEKDAYS[d.weekday]}</span>
          <span class="week-mark" aria-hidden="true">${DAY_STATES[d.state][0]}</span>
          <span class="sr-only">${shortDay(d.date)}: ${DAY_STATES[d.state][1]}</span>
        </li>`).join('')}
      </ol>
      <p class="streak-foot hint"><span>Рекорд: ${days(s.best)}</span><span>❄ Заморозок: ${s.freezes}</span></p>
    </section>`;
}

const TASK_COLORS = { plan: 'blue', review: 'violet', limits: 'green', case: 'gold' };
const dailyTask = (done, id, title) => `
  <li class="${done ? 'is-done' : ''}">
    ${icon(id, TASK_COLORS[id])}
    <span>${title}${done ? '<span class="sr-only">, выполнено</span>' : ''}</span>
    <span class="task-points">${done ? '✓ ' : ''}+${S.DAILY_POINTS}</span>
  </li>`;
const weekTask = (t, color) => `
  <li class="week-task c-${color} ${t.done ? 'is-done' : ''}">
    <span>${t.title}<span class="hint"> ${t.value} из ${t.goal}</span></span>
    <span class="task-points">${t.done ? '✓ ' : ''}+${S.WEEK_POINTS}</span>
    <span class="bar" aria-hidden="true"><span style="width:${(t.value / t.goal) * 100}%"></span></span>
  </li>`;

const tilesHtml = (title) => `
  <section class="season-block">
    <h2>${title}</h2>
    <div class="tiles">
      ${sectionList().slice(3).map(([id, name, note, color]) => `
        <button class="tile card" data-tile="${id}">${icon(id, color)}<span class="lesson-title">${name}</span><span class="hint">${note}</span></button>`).join('')}
    </div>
  </section>`;

/* Награда на экране: сколько очков добавилось или новая ступень.
   Лежит вне #app, чтобы перерисовка не обрывала показ. */
const toast = document.createElement('p');
toast.className = 'toast';
toast.setAttribute('role', 'status');
document.body.append(toast);
let toasts = [];
let toastKind = null; // что показано сейчас
let toastTimer;

function nextToast() {
  clearTimeout(toastTimer);
  const next = toasts.shift();
  toastKind = next?.kind || null;
  toast.className = next ? `toast is-shown is-${next.kind}` : 'toast';
  if (!next) return;
  hidePromo();
  toast.textContent = next.text;
  toastTimer = setTimeout(nextToast, next.time);
}

// Очки заменяют друг друга, новая ступень показывается после них.
function showToast(text, kind, time) {
  if (kind === 'points') toasts = toasts.filter((t) => t.kind !== 'points');
  toasts.push({ text, kind, time });
  if (!toastKind || (kind === 'points' && toastKind === 'points')) nextToast();
}

let shown = null; // что было на экране в прошлый раз

function celebrate(s) {
  const before = shown;
  shown = { start: s.start, points: s.points, step: s.step, lit: s.today.active };
  if (!before || before.start !== s.start) return;
  if (s.today.active && !before.lit) app.querySelector('.streak .flame')?.classList.add('ignite');
  if (s.points <= before.points) return;
  if (s.step > before.step) {
    const item = s.n && S.TRACK.findLast((a) => a.step > before.step && a.step <= s.step && (!a.pass || server.state?.passes?.includes(s.n)));
    showToast(`Новая ступень: ${s.step} из ${S.STEPS}${item ? `. Награда: «${item.title}»` : ''}`, 'level', 3000);
  }
  else showToast(`+${pts(s.points - before.points)}`, 'points', 2000);
}

const openTradesHtml = (list) => (list.length ? `
  <section class="season-block">
    <h2>Открытые сделки</h2>
    <ol class="lessons card">
      ${list.map((t) => `<li><button class="lesson trade" data-trade="${esc(t.id)}" data-day="${t.day}">
        <span><span class="lesson-title">${esc(tradeName(t))}</span>
        <span class="lesson-meta">${S.REASONS[t.why]}, риск ${num(t.risk)}%, ${shortDay(t.day)}</span></span>
        <span class="trade-action">Закрыть</span>
      </button></li>`).join('')}
    </ol>
  </section>` : '');

function bindSeasonLinks() {
  const toProfile = app.querySelector('[data-to-profile]');
  if (toProfile) toProfile.onclick = () => go({ view: 'profile' });
  app.querySelectorAll('[data-tile]').forEach((btn) => {
    btn.onclick = () => {
      openSection(btn.dataset.tile);
    };
  });
  app.querySelectorAll('[data-view]').forEach((btn) => {
    btn.onclick = () => go({ view: btn.dataset.view });
  });
  app.querySelectorAll('[data-trade]').forEach((btn) => {
    btn.onclick = () => go({ view: 's-close', id: btn.dataset.trade, day: btn.dataset.day });
  });
  const reset = app.querySelector('[data-reset]');
  if (reset) reset.onclick = async () => {
    if (!(await ask('Удалить сезон со всей историей: очки, сделки, отчёт, прошлые сезоны и награды за дисциплину? Личный уровень снизится. Вернуть это будет нельзя. Уроки, паттерны и тренажёр останутся.'))) return;
    seasonStore.meta = { ...S.cleanMeta(null), resetAt: Math.max(Date.now(), seasonStore.meta.resetAt + 1) };
    seasonStore.days = {};
    forgetBinance();
    saveSeason();
    syncSeason();
    if (server.state?.joined) callServer('reset');
    pushed = '';
    render();
  };
}

function renderSeasonDay(s) {
  const { today } = s;
  const { limit, risk } = seasonRules();
  const stopped = today.losses >= limit;
  const { done } = today;

  app.innerHTML = `
    ${headerHtml()}
    <h1 tabindex="-1">Сезон дисциплины</h1>
    <p class="lead">${s.n ? `День ${s.day} из ${S.SEASON_DAYS}, Сезон ${s.n}` : 'Предсезон. 1 января стартует общий Сезон 1'}</p>
    ${streakCard(s)}
    ${stepCard(s)}
    ${topCard()}
    ${rankCard()}

    <section class="season-block">
      <h2>Сегодня <span class="today-points">${today.points} из 40 очков</span></h2>
      <div class="card season-today">
        <p class="limit ${stopped ? 'c-red' : 'c-gold'}">${stopped
          ? `<b>Дневной лимит исчерпан: ${today.losses} из ${limit}.</b> На сегодня торговля закончена, остальное завтра.`
          : `Минусов сегодня: <b>${today.losses} из ${limit}</b>. Риск на сделку до <b>${num(risk)}%</b>.`}
          <span class="pips" aria-hidden="true">${Array.from({ length: limit }, (_, i) => `<i class="${i < today.losses ? 'is-used' : ''}"></i>`).join('')}</span></p>
        <button class="btn ${stopped || today.skip ? 'btn-soft' : ''}" data-view="s-plan">Новая сделка</button>
        ${today.opened.length ? '' : `<button class="btn btn-soft" data-skip aria-pressed="${today.skip}">${today.skip ? '✓ Сегодня без сделок' : 'Сегодня без сделок'}</button>`}
        <ul class="tasks">
          ${dailyTask(done.plan, 'plan', today.skip ? 'Пауза вместо лишней сделки' : 'План до входа')}
          ${dailyTask(done.review, 'review', today.skip ? 'Разбирать нечего' : 'Закрытая сделка разобрана')}
          ${dailyTask(done.limits, 'limits', today.broken ? 'Правила сегодня нарушены' : 'Свои правила соблюдены')}
          ${dailyTask(done.case, 'case', 'Кейс дня')}
        </ul>
        ${dailyCases ? `<button class="btn btn-soft" data-view="s-case">${done.case ? 'Посмотреть кейс дня' : 'Решить кейс дня'}</button>` : ''}
      </div>
    </section>

    ${server.state && !server.state.remind && tg?.initData ? '<button class="btn btn-soft remind-hint" data-remind-on>🔔 Напоминать, если огонь не горит</button>' : ''}
    ${openTradesHtml(s.open)}

    <section class="season-block">
      <h2>Задания недели ${s.weekNumber}</h2>
      <ul class="tasks card">
        ${s.week.map((t, i) => weekTask(t, ['flame', 'green', 'violet'][i])).join('')}
      </ul>
    </section>

    ${journalCard()}
    ${passCard()}
    <button class="btn btn-soft season-report" data-view="s-report">Отчёт: сделки по плану и без</button>
    <button class="btn btn-plain" data-view="s-rules">Изменить мои правила</button>
    ${tilesHtml('Учиться и считать')}
    <p class="disclaimer">${esc(course.disclaimer)}</p>
    <button class="btn btn-plain reset" data-reset>Удалить сезон</button>`;

  bindSeasonLinks();
  const remindOn = app.querySelector('[data-remind-on]');
  if (remindOn) remindOn.onclick = () => setReminder(true, server.state.hour);
  const skip = app.querySelector('[data-skip]');
  if (skip) skip.onclick = () => {
    putRecord(S.dayKey(), 'skip', { k: 'skip', on: !today.skip });
    if (!today.skip) haptic('success');
    const y = window.scrollY;
    renderSeason();
    window.scrollTo(0, y);
    app.querySelector('[data-skip]')?.focus({ preventScroll: true });
  };
}

function renderSeasonEnd(s) {
  app.innerHTML = `
    ${headerHtml()}
    <h1 tabindex="-1">${S.seasonName(s.n)} завершён</h1>
    <p class="lead">Пройдено ступеней: ${s.step} из ${S.STEPS}</p>
    ${streakCard(s)}
    ${stepCard(s)}
    ${topCard()}
    ${rankCard()}
    ${openTradesHtml(s.open)}
    <button class="btn season-new" data-new>Перейти в Сезон ${S.seasonAt(S.dayKey()).n}</button>
    <button class="btn btn-soft season-report" data-view="s-report">Отчёт за сезон</button>
    ${journalCard()}
    ${passCard()}
    ${tilesHtml('Учиться и считать')}
    <p class="disclaimer">${esc(course.disclaimer)}</p>
    <button class="btn btn-plain reset" data-reset>Удалить сезон</button>`;
  bindSeasonLinks();
  app.querySelector('[data-new]').onclick = async () => {
    if (!(await ask('Перейти в новый сезон? Очки пойдут с нуля, а серия и итог этого сезона сохранятся. Отчёт будет уже по новым сделкам.'))) return;
    putMeta({
      past: [...seasonStore.meta.past.filter((p) => p.n !== s.n), { n: s.n, date: s.start, points: s.points, best: s.best }],
      awards: S.seasonAwards(s.totals, seasonStore.meta.awards),
      season: nextSeason(s),
    });
    render();
  };
}

/* План сделки */
function renderPlan() {
  const { limit, risk } = seasonRules();
  const { losses: own, opened } = seasonNow().today;
  const losses = own + allTrades().filter((t) => t.bin && t.res === 'minus' && t.cd === S.dayKey()).length;
  const full = Object.values(seasonStore.days[S.dayKey()] || {}).filter((r) => ['t', 'x'].includes(r.k)).length >= S.MAX_TRADES;

  app.innerHTML = `
    ${backButton('Сезон')}
    <h1 tabindex="-1">План сделки</h1>
    ${losses >= limit ? '<p class="note limit-note c-red"><b>Дневной лимит уже исчерпан.</b> По твоим правилам торговля на сегодня закончена. Если всё же войдёшь, запиши сделку честно: в отчёте она попадёт в нарушения.</p>' : ''}
    ${full ? `<p class="status">Сегодня записано уже ${opened.length} ${plural(opened.length, 'сделка', 'сделки', 'сделок')}, больше ${S.MAX_TRADES} записей в день не помещается. Возможно, пора сделать паузу.</p>` : `
    <form class="season-form card" novalidate>
      <label class="field"><span>Монета</span><input name="sym" maxlength="12" autocomplete="off" autocapitalize="characters" placeholder="BTC"></label>
      ${chips('side', 'Направление', [['long', 'Лонг'], ['short', 'Шорт']], 'long')}
      ${chips('why', 'Почему вхожу', Object.entries(S.REASONS), '')}
      <label class="field"><span>Риск, % депозита</span><input name="risk" inputmode="decimal" maxlength="6" autocomplete="off" value="${num(risk)}"></label>
      ${noteField('', 'Что видишь на графике, где стоп и цель')}
      <label class="check"><input type="checkbox" name="stop"><span><span class="check-title">Ставлю стоп сразу</span><span class="check-text">Знаю цену, при которой идея неверна.</span></span></label>
      <label class="check"><input type="checkbox" name="late"><span><span class="check-title">Я уже вошёл без плана</span><span class="check-text">Записать всё равно стоит: отчёт покажет цену таких входов.</span></span></label>
      <div class="plan-warnings" aria-live="polite"></div>
      <button class="btn">Записать сделку</button>
      <p class="form-error" role="alert"></p>
    </form>`}`;
  bindBack();
  const form = app.querySelector('form');
  if (!form) return;

  const read = () => {
    const data = new FormData(form);
    return {
      k: 't', sym: data.get('sym').trim().toUpperCase(), side: data.get('side'), why: data.get('why'),
      risk: toNumber(data.get('risk')), stop: data.has('stop'), late: data.has('late'), note: data.get('note'),
    };
  };
  form.oninput = () => {
    form.querySelector('.form-error').textContent = '';
    const { risk: value } = read();
    form.querySelector('.plan-warnings').innerHTML = value > risk
      ? `<p class="calc-warning c-red">Твоё правило: не больше ${num(risk)}%. С таким риском сделка будет нарушением.</p>` : '';
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const trade = read();
    const error = !trade.why ? 'Выбери причину входа. Если её нет, лучше пропустить сделку.'
      : !(trade.risk > 0 && trade.risk <= 100) ? 'Укажи риск числом от 0 до 100.'
        : !fitsDay(S.dayKey(), 'new', { ...trade, k: 't', at: Date.now(), sum: 1, cd: S.dayKey() }) ? NO_ROOM : '';
    if (error) {
      form.querySelector('.form-error').textContent = error;
      return;
    }
    if (!trade.stop && !(await ask('Стоп не отмечен. Записать сделку как нарушение своих правил?'))) return;
    if (!form.isConnected) return;
    trade.v = [!trade.stop && 'stop', trade.risk > risk && 'risk', losses >= limit && 'limit'].filter(Boolean);
    // Случайная часть нужна, чтобы сделки с двух устройств не получили один номер.
    const id = `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    putRecord(S.dayKey(), id, trade);
    haptic(trade.v.length ? 'warning' : 'success');
    goBack();
  };
}

const noteField = (value, hint) => `<label class="field"><span>Заметка</span><textarea name="note" rows="2" maxlength="${S.NOTE_SIZE}" placeholder="${hint}">${esc(value)}</textarea></label>`;
// Записи дня должны поместиться в одно значение облака Telegram. Запас нужен на результаты и кейс дня.
const NO_ROOM = 'Записи этого дня не помещаются. Сократи заметку.';
const fitsDay = (day, id, record) => JSON.stringify({ ...seasonStore.days[day], [id]: record }).length <= S.DAY_SIZE - (id === 'new' ? 300 : 0);

/* Результат сделки */
function renderClose({ id, day }) {
  const trade = seasonStore.days[day][id];
  const found = binLinks(S.tradesOf(seasonStore.days)).get(id);
  const real = found && binTrade(found);
  app.innerHTML = `
    ${backButton('Сезон')}
    <h1 tabindex="-1">${esc(tradeName(trade))}</h1>
    <p class="lead">${S.REASONS[trade.why]}, риск ${num(trade.risk)}%, открыта ${shortDay(day)}</p>
    ${real ? `<p class="note top-note">Эта сделка уже закрыта на Binance: ${money(S.profit(real))}. Осталось ответить, было ли по плану.</p>` : ''}
    <form class="season-form card" novalidate>
      ${chips('res', 'Результат', [['plus', 'Плюс'], ['minus', 'Минус'], ['zero', 'В ноль']], real?.res || '')}
      <label class="field" data-sum${real?.res === 'zero' ? ' hidden' : ''}><span>Сумма с учётом комиссии, $</span><input name="sum" inputmode="decimal" maxlength="14" autocomplete="off" placeholder="Можно пропустить" value="${real ? String(cents(real.sum)).replace('.', ',') : ''}"></label>
      ${chips('ok', 'Следовал плану?', [[1, 'Да'], [0, 'Нет']], '')}
      <div data-err hidden>${chips('err', 'Что пошло не так', Object.entries(S.ERRORS), '')}</div>
      <p class="hint">Честное «нет» очков не отнимает.</p>
      <button class="btn">Закрыть сделку</button>
      <p class="form-error" role="alert"></p>
    </form>
    <button class="btn btn-plain reset" data-delete>Удалить запись</button>`;
  bindBack();
  const form = app.querySelector('form');
  form.oninput = () => {
    const data = new FormData(form);
    form.querySelector('.form-error').textContent = '';
    form.querySelector('[data-err]').hidden = data.get('ok') !== '0';
    form.querySelector('[data-sum]').hidden = data.get('res') === 'zero';
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    const data = new FormData(form);
    const [res, ok, err] = ['res', 'ok', 'err'].map((name) => data.get(name));
    const text = res === 'zero' ? '0' : data.get('sum').trim();
    const sum = text ? toNumber(text) : null;
    const error = !res ? 'Выбери результат.'
      : Number.isNaN(sum) ? 'Сумму укажи числом без минуса или оставь поле пустым.'
        : !ok ? 'Отметь, следовал ли плану.'
          : ok === '0' && !err ? 'Выбери, что пошло не так.' : '';
    if (error) {
      form.querySelector('.form-error').textContent = error;
      return;
    }
    putRecord(day, id, { ...trade, res, sum, ok: ok === '1', err, cd: S.dayKey() });
    haptic('success');
    goBack();
  };
  app.querySelector('[data-delete]').onclick = async () => {
    if (!(await ask('Удалить запись о сделке?'))) return;
    putRecord(day, id, { k: 'x' });
    goBack();
  };
}

/* Кейс дня */
const caseOfDay = (s) => dailyCases[S.caseIndex(s.n, s.day, dailyCases.length)];

function renderDailyCase(s) {
  const today = S.dayKey();
  const saved = seasonStore.days[today]?.case;
  const item = dailyCases.find((c) => c.id === saved?.c) || caseOfDay(s);
  app.innerHTML = `
    ${backButton('Сезон')}
    <header class="lesson-head"><h1 tabindex="-1">Кейс дня</h1><p class="hint">День ${s.day}</p></header>
    <article class="content"><p>${rich(item.text)}</p></article>
    ${questionHtml(item, 0, 0)}
    <div class="finish"><button class="btn" data-home hidden>Вернуться в сезон</button></div>`;
  const home = app.querySelector('[data-home]');
  const box = app.querySelector('.question');
  if (saved && item.options[saved.a]) {
    revealAnswer(box, item, saved.a);
    home.hidden = false;
  } else {
    bindQuestion(box, item, (ok, picked) => {
      putRecord(today, 'case', { k: 'case', c: item.id, a: picked, ok });
      home.hidden = false;
    });
  }
  bindBack();
  home.onclick = goBack;
}

/* Правила */
function renderRules(s) {
  const locked = s.today.losses >= seasonRules().limit;
  app.innerHTML = `
    ${backButton('Сезон')}
    <h1 tabindex="-1">Мои правила</h1>
    ${locked ? '<p class="note limit-note c-red">Сегодня лимит уже исчерпан, поэтому правила можно изменить завтра. Менять их в плохой день опаснее всего.</p>' : `
    <form class="season-form card">
      ${rulesFields(seasonRules())}
      <p class="hint">Новые правила действуют для следующих сделок. Прошлые не пересчитываются.</p>
      <button class="btn">Сохранить</button>
    </form>`}`;
  bindBack();
  const form = app.querySelector('form');
  if (form) form.onsubmit = (e) => {
    e.preventDefault();
    putMeta({ rules: readRules(form) });
    goBack();
  };
}

/* Отчёт */
function renderReport(s) {
  const imported = allTrades().filter((t) => t.bin && !t.plan && t.day >= s.start && t.day <= s.end);
  const closed = [...s.closed, ...imported.filter((t) => t.filled)].sort((a, b) => a.cd.localeCompare(b.cd) || a.at - b.at);
  const waiting = imported.filter((t) => !t.filled).length;
  const r = S.report(closed);
  const row = (text, g) => ({ text: `${text}: ${g.count}`, value: money(g.money), color: moneyColor(g.money) });
  app.innerHTML = `
    ${backButton('Сезон')}
    <h1 tabindex="-1">Отчёт за сезон</h1>
    ${waiting ? `<p class="note top-note">Не учтены: ${tradesWord(waiting)} с Binance. Допиши в дневнике, почему вошёл, и они появятся здесь.</p>` : ''}
    ${!r.all.count ? '<p class="status">Пока нет закрытых сделок. Запиши план, а после сделки отметь результат, и здесь появится сравнение.</p>' : `
      <div class="report">
        ${tableBlock({
          title: 'Сколько стоит дисциплина',
          items: [row('По плану', r.plan), row('Не по плану', r.off)],
          result: { text: 'Итог', value: money(r.all.money), color: moneyColor(r.all.money) || 'gold' },
          caption: r.all.count < 10 ? 'Сделок пока мало, выводы делать рано. Картина станет яснее хотя бы после 10–20 записей.' : `Удачных сделок: ${Math.round((r.all.wins / r.all.count) * 100)}%.`,
        })}
        ${r.mistakes.length ? tableBlock({
          title: 'Нарушения и ошибки',
          items: r.mistakes.map((m) => row(m.name, m)),
          caption: 'Если в сделке несколько нарушений, она учтена в каждой строке.',
        }) : ''}
      </div>
      ${hasPass(s.n) ? insightsHtml(closed) : passTeaser('Подробный разбор', 'Самая дорогая ошибка, слабые часы, дни и монеты, средний плюс против среднего минуса.')}
      <section class="season-block">
        <h2>Закрытые сделки</h2>
        <ol class="lessons card">
          ${[...closed].reverse().map((t) => `<li><button class="lesson trade" ${t.bin ? 'data-imported' : 'data-remove'}="${esc(t.id)}" data-day="${t.day}">
            <span><span class="lesson-title">${esc(tradeName(t))}</span>
            <span class="lesson-meta">${shortDay(t.day)}, ${S.byPlan(t) ? 'по плану' : 'не по плану'}</span></span>
            <span class="${tone(moneyColor(S.profit(t)))} trade-sum">${t.sum === null ? (t.res === 'plus' ? 'плюс' : 'минус') : money(S.profit(t))}</span>
          </button></li>`).join('')}
        </ol>
        <p class="hint report-hint">Ошибся в записи? Нажми на сделку, чтобы её удалить.</p>
      </section>`}
    <p class="disclaimer">${esc(course.disclaimer)}</p>`;
  bindBack();
  bindTeaser();
  app.querySelectorAll('[data-imported]').forEach((btn) => { btn.onclick = () => go({ view: 'b-trade', id: btn.dataset.imported }, { push: true }); });
  app.querySelectorAll('[data-remove]').forEach((btn) => {
    btn.onclick = async () => {
      if (!(await ask('Удалить запись о сделке? Очки и отчёт пересчитаются.'))) return;
      putRecord(btn.dataset.day, btn.dataset.remove, { k: 'x' });
      render();
    };
  });
}

function seasonScreen({ view, id, day }) {
  const s = seasonNow();
  if (!s) return null;
  if (view === 's-report') return () => renderReport(s);
  if (view === 's-trade') return seasonStore.days[day]?.[id]?.k === 't' ? () => renderTrade({ id, day }) : null;
  if (view === 's-close') {
    const trade = seasonStore.days[day]?.[id];
    return trade?.k === 't' && !trade.res ? () => renderClose({ id, day }) : null;
  }
  if (s.finished) return null;
  if (view === 's-plan') return renderPlan;
  if (view === 's-rules') return () => renderRules(s);
  if (view === 's-case' && dailyCases) return () => renderDailyCase(s);
  return null;
}

// Приложение могли оставить открытым до следующего дня.
let shownDay = S.dayKey();
document.addEventListener('visibilitychange', () => {
  if (document.hidden || shownDay === S.dayKey()) return;
  shownDay = S.dayKey();
  if (history.state?.view === 's-case') render();
  else refreshRoot();
});

/* ---------- Дневник сделок ----------
   Все записи, не только этого сезона. Деньги считаем по дню закрытия. */

const PERIODS = [['week', '7 дней', 7], ['month', '30 дней', 30], ['season', 'Сезон'], ['all', 'Всё']];
const JOURNAL_PAGE = 40; // сделок на экране, остальные по кнопке
let journalPeriod = 'all';
let journalShown = JOURNAL_PAGE;

// Свои записи и сделки с Binance. План и его сделка на бирже показаны один раз.
const allTrades = () => {
  const plans = S.tradesOf(seasonStore.days);
  const links = binLinks(plans);
  const answered = new Set(plans.filter((t) => t.res && links.has(t.id)).map((t) => links.get(t.id).id));
  const planOf = new Map(plans.filter((t) => !t.res && links.has(t.id)).map((t) => [links.get(t.id).id, t]));
  return [
    ...plans.filter((t) => t.res || !links.has(t.id)).map((t) => {
      const real = links.get(t.id);
      return real ? { ...t, cd: S.dayKey(new Date(real.end)), sum: t.sum ?? Math.abs(real.sum) } : t;
    }),
    ...Object.values(bin.trades).filter((t) => !answered.has(t.id)).map((t) => binTrade(t, planOf.get(t.id))),
  ];
};
const tradesWord = (n) => `${n} ${plural(n, 'сделка', 'сделки', 'сделок')}`;
const journalNote = () => {
  const n = allTrades().length;
  return n ? `Записано: ${tradesWord(n)}` : 'Все сделки, итог и средние';
};
// Округляем до центов одинаково для плюса и минуса.
const cents = (n) => (Math.sign(n) * Math.round(Math.abs(n) * 100 + 1e-7)) / 100 || 0;
const moneyOr = (n) => (n === null ? '—' : money(cents(n)));

function closedIn(period) {
  const { season } = seasonStore.meta;
  const today = S.dayKey();
  const length = PERIODS.find(([id]) => id === period)[2];
  const from = length ? S.addDays(today, 1 - length) : period === 'season' && season ? season.date : '';
  return allTrades().filter((t) => t.res && t.cd >= from);
}

const journalCard = () => {
  const j = S.journal(closedIn('all'));
  return `
    <button class="near my-rank journal-card card c-green" data-tile="journal">
      ${icon('journal', 'green')}
      <span>
        <span class="near-label">Дневник сделок</span>
        <span class="lesson-title">${j.count ? `Итог: ${money(cents(j.total))}` : 'Записей пока нет'}</span>
        <span class="hint">${j.count ? `Закрыто: ${tradesWord(j.count)}, в плюс ${Math.round((j.wins / j.count) * 100)}%` : 'Здесь соберутся все сделки и средние'}</span>
      </span>
    </button>`;
};

/* Линия итога: сколько накопилось после каждой закрытой сделки. */
function lineChart(line) {
  const [W, H, top, bottom] = [320, 120, 10, 10];
  const totals = [0, ...line.map((p) => p.total)];
  const [min, max] = [Math.min(...totals), Math.max(...totals)];
  const x = (i) => (i / (totals.length - 1)) * W;
  const y = (v) => top + ((max - v) / (max - min || 1)) * (H - top - bottom);
  const path = totals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('');
  return `
    <figure class="money-line">
      <figcaption>Как менялся итог</figcaption>
      <div class="line-box" tabindex="0" role="img" aria-label="Итог после каждой сделки: минимум ${money(cents(min))}, максимум ${money(cents(max))}, сейчас ${money(cents(totals.at(-1)))}. Все сделки есть в списке ниже.">
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
          <path class="line-zero" d="M0 ${y(0).toFixed(1)}H${W}"/>
          <path class="line-area" d="${path}L${W} ${y(0).toFixed(1)}L0 ${y(0).toFixed(1)}z"/>
          <path class="line-main" d="${path}"/>
        </svg>
        <i class="line-hair" hidden></i><i class="line-dot" style="left:100%;top:${(y(totals.at(-1)) / H) * 100}%"></i>
        <span class="line-tip" hidden><b></b><span></span></span>
      </div>
      <p class="line-ends hint"><span>${shortDay(line[0].day)}</span><span>${shortDay(line.at(-1).day)}</span></p>
    </figure>`;
}
function bindLine(line) {
  const box = app.querySelector('.line-box');
  if (!box) return;
  const totals = [0, ...line.map((p) => p.total)];
  const [min, max] = [Math.min(...totals), Math.max(...totals)];
  const [hair, dot, tip] = ['.line-hair', '.line-dot', '.line-tip'].map((s) => box.querySelector(s));
  const last = line.length;
  let index = last;
  const show = (i, on = true) => {
    index = Math.min(Math.max(i, 1), last);
    const left = (index / last) * 100;
    hair.hidden = !on;
    tip.hidden = !on;
    hair.style.left = `${left}%`;
    dot.style.left = `${left}%`;
    dot.style.top = `${((10 + ((max - totals[index]) / (max - min || 1)) * 100) / 120) * 100}%`;
    tip.firstChild.textContent = money(cents(totals[index]));
    tip.lastChild.textContent = `${shortDay(line[index - 1].day)}, сделка ${money(line[index - 1].money)}`;
    tip.style.left = `${left}%`;
    tip.style.transform = `translateX(-${left}%)`;
  };
  const move = (e) => {
    const area = box.getBoundingClientRect();
    show(Math.round(((e.clientX - area.left) / area.width) * last));
  };
  box.onpointerdown = move;
  box.onpointermove = move;
  box.onpointerleave = () => show(last, false);
  box.onfocus = () => show(index);
  box.onblur = () => show(last, false);
  box.onkeydown = (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    show(index + step);
  };
}

const tradeMeta = (t) => {
  if (t.bin && !t.filled) return `<span class="tone c-gold">${t.plan ? 'Ответь: было по плану?' : 'Дополни: почему вошёл'}</span>`;
  return S.REASONS[t.why] + (t.res ? (S.byPlan(t) ? ', по плану' : ', не по плану') : `, риск ${num(t.risk)}%`);
};
const tradeRow = (t) => `<li><button class="lesson trade" data-open-trade="${esc(t.id)}" data-day="${t.day}"${t.bin ? ' data-bin' : ''}>
  <span><span class="lesson-title">${esc(tradeName(t))}</span>
  <span class="lesson-meta">${tradeMeta(t)}</span>
  ${t.note ? `<span class="lesson-meta trade-note">${esc(t.note)}</span>` : ''}</span>
  <span class="${t.res ? tone(moneyColor(t.sum === null ? (t.res === 'plus' ? 1 : -1) : S.profit(t))) : 'trade-action'} trade-sum">${!t.res ? 'Открыта' : t.res === 'zero' ? '$0' : t.sum === null ? (t.res === 'plus' ? 'плюс' : 'минус') : money(S.profit(t))}</span>
</button></li>`;

function renderJournal() {
  loadOldDays();
  const s = seasonNow();
  const closed = closedIn(journalPeriod).sort((a, b) => b.cd.localeCompare(a.cd) || b.at - a.at);
  const open = allTrades().filter((t) => !t.res).reverse();
  const j = S.journal(closed);
  const toFill = closed.filter((t) => t.bin && !t.filled).length;
  const shown = closed.slice(0, journalShown);
  const byDay = Map.groupBy ? Map.groupBy(shown, (t) => t.cd) : shown.reduce((map, t) => map.set(t.cd, [...(map.get(t.cd) || []), t]), new Map());
  const dayName = (day) => (day === S.dayKey() ? 'Сегодня' : day === S.addDays(S.dayKey(), -1) ? 'Вчера' : `${shortDay(day)}${day.slice(0, 4) === S.dayKey().slice(0, 4) ? '' : `.${day.slice(0, 4)}`}`);
  const stat = (name, value, color) => `<div><dt>${name}</dt><dd class="${tone(color)}">${value}</dd></div>`;

  app.innerHTML = `
    ${headerHtml()}
    <h1 tabindex="-1">Дневник сделок</h1>
    ${allTrades().length ? `
    <form class="journal-period">${chips('period', 'Период', PERIODS.filter(([id]) => id !== 'season' || s).map(([id, name]) => [id, name]), journalPeriod)}</form>
    <section class="card journal-total">
      <p class="hint">Итог</p>
      <p class="journal-sum ${tone(moneyColor(j.total))}">${money(cents(j.total))}</p>
      <p class="hint">${j.count ? `${tradesWord(j.count)}, в плюс ${j.wins} (${Math.round((j.wins / j.count) * 100)}%)` : 'За этот период закрытых сделок нет'}</p>
      ${j.line.length > 1 ? lineChart(j.line) : ''}
      ${j.count ? `<dl class="journal-stats">
        ${stat('Заработано', money(cents(j.won)), moneyColor(j.won))}
        ${stat('Потеряно', money(cents(j.lost)), moneyColor(j.lost))}
        ${stat('Средняя сделка', moneyOr(j.average), moneyColor(j.average || 0))}
        ${stat('Средний плюс', moneyOr(j.plus), moneyColor(j.plus || 0))}
        ${stat('Средний минус', moneyOr(j.minus), moneyColor(j.minus || 0))}
        ${stat('Лучшая', moneyOr(j.best), moneyColor(j.best || 0))}
        ${stat('Худшая', moneyOr(j.worst), moneyColor(j.worst || 0))}
      </dl>` : ''}
      ${toFill ? `<p class="hint">Ждут твоего ответа: ${tradesWord(toFill)} с Binance. Без причины входа они не попадут в отчёт.</p>` : ''}
      ${j.unknown ? `<p class="hint">Без суммы: ${tradesWord(j.unknown)}, в деньгах они не учтены. Открой сделку и допиши сумму.</p>` : ''}
    </section>` : '<p class="note top-note">Записывай план перед входом, а потом результат. Здесь появятся все сделки, общий итог, средний плюс и средний минус.</p>'}

    ${binanceCard()}
    ${s && !s.finished ? '<button class="btn journal-new" data-view="s-plan">Записать сделку</button>' : '<button class="btn journal-new" data-to-season>Открыть сезон, чтобы записывать сделки</button>'}

    ${open.length ? `<section class="season-block"><h2>Открытые <span class="today-points">${open.length}</span></h2><ol class="lessons card">${open.map(tradeRow).join('')}</ol></section>` : ''}
    ${shown.length ? `<section class="season-block"><h2>Закрытые</h2>
      ${[...byDay].map(([day, list]) => `<h3 class="journal-day"><span>${dayName(day)}</span><span>${list.some((t) => t.res !== 'zero' && t.sum === null) ? '' : money(cents(list.reduce((sum, t) => sum + S.profit(t), 0)))}</span></h3>
        <ol class="lessons card">${list.map(tradeRow).join('')}</ol>`).join('')}
      ${closed.length > shown.length ? `<button class="btn btn-soft journal-more" data-more>Показать ещё, осталось ${closed.length - shown.length}</button>` : ''}
    </section>` : ''}
    ${s ? '<button class="btn btn-soft season-report" data-view="s-report">Отчёт: сделки по плану и без</button>' : ''}
    <p class="disclaimer">Дневник хранится на твоём устройстве и в твоём облаке Telegram. На наш сервер сделки не попадают${bin.keys ? ': запросы к Binance идут прямо с этого устройства' : ''}.</p>`;

  bindHeader();
  bindBinanceCard();
  bindLine(j.line);
  const again = () => {
    const { scrollY } = window;
    renderJournal();
    window.scrollTo(0, scrollY);
  };
  app.querySelectorAll('[name=period]').forEach((input) => {
    input.onchange = () => {
      journalPeriod = input.value;
      journalShown = JOURNAL_PAGE;
      again();
      app.querySelector(`[name=period][value="${journalPeriod}"]`).focus({ preventScroll: true });
    };
  });
  app.querySelectorAll('[data-view]').forEach((btn) => { btn.onclick = () => go({ view: btn.dataset.view }); });
  app.querySelectorAll('[data-open-trade]').forEach((btn) => {
    btn.onclick = () => {
      history.replaceState({ ...history.state, scroll: window.scrollY }, '');
      const { openTrade: id, day } = btn.dataset;
      const plan = allTrades().find((t) => t.bin && t.id === id)?.plan;
      if (plan) go({ view: 's-close', ...plan });
      else go(id.includes('-') ? { view: 'b-trade', id } : { view: 's-trade', id, day });
    };
  });
  const more = app.querySelector('[data-more]');
  if (more) more.onclick = () => {
    journalShown += JOURNAL_PAGE;
    again();
  };
  const toSeason = app.querySelector('[data-to-season]');
  if (toSeason) toSeason.onclick = () => openSection('season');
}

/* Одна сделка: все поля, правка суммы, причины и заметки.
   Ответ «следовал ли плану» и нарушения не меняются: отчёт должен оставаться честным. */
function renderTrade({ id, day }) {
  const t = seasonStore.days[day][id];
  const broken = { stop: 'Без стопа', risk: 'Риск выше правила', limit: 'После дневного лимита' };
  const row = (text, value) => `<div class="row"><span>${text}</span><span>${value}</span></div>`;
  app.innerHTML = `
    ${backButton('Назад')}
    <h1 tabindex="-1">${esc(tradeName(t))}</h1>
    ${t.res ? `<p class="journal-sum ${tone(moneyColor(t.sum === null ? 0 : S.profit(t)))}">${t.sum === null && t.res !== 'zero' ? `<span class="sum-none">${t.res === 'plus' ? 'Плюс' : 'Минус'}, сумма не указана</span>` : money(S.profit(t))}</p>` : '<p class="lead">Сделка ещё открыта</p>'}
    <div class="visual card"><div class="rows">
      ${row('Открыта', shortDay(day))}
      ${t.res ? row('Закрыта', shortDay(t.cd)) : ''}
      ${row('Риск', `${num(t.risk)}%`)}
      ${row('Стоп', t.stop ? 'стоял сразу' : 'не отмечен')}
      ${t.res ? row('По плану', S.byPlan(t) ? 'да' : 'нет') : ''}
      ${[t.late && 'Вход без плана', ...t.v.map((v) => broken[v]), t.res && !t.ok && S.ERRORS[t.err]].filter(Boolean).map((text) => row('Нарушение', text)).join('')}
    </div></div>
    ${t.res ? '' : '<button class="btn trade-close" data-close-trade>Закрыть сделку</button>'}
    <form class="season-form card" novalidate>
      <h2>Правка</h2>
      ${chips('why', 'Почему вошёл', Object.entries(S.REASONS), t.why)}
      ${t.res && t.res !== 'zero' ? `${chips('res', 'Результат', [['plus', 'Плюс'], ['minus', 'Минус']], t.res)}
      <label class="field"><span>Сумма с учётом комиссии, $</span><input name="sum" inputmode="decimal" maxlength="14" autocomplete="off" value="${t.sum === null ? '' : String(t.sum).replace('.', ',')}"></label>` : ''}
      ${noteField(t.note || '', 'Что сработало, что нет, что сделаешь иначе')}
      <button class="btn">Сохранить</button>
      <p class="form-error" role="alert"></p>
    </form>
    <button class="btn btn-plain reset" data-delete>Удалить запись</button>`;
  bindBack();
  const close = app.querySelector('[data-close-trade]');
  if (close) close.onclick = () => go({ view: 's-close', id, day });
  const form = app.querySelector('form');
  form.onsubmit = (e) => {
    e.preventDefault();
    const data = new FormData(form);
    const next = { ...t, why: data.get('why'), note: data.get('note').trim() };
    if (data.has('sum')) {
      const text = data.get('sum').trim();
      next.res = data.get('res');
      next.sum = text ? toNumber(text) : null;
    }
    const error = Number.isNaN(next.sum) ? 'Сумму укажи числом без минуса или оставь поле пустым.' : !fitsDay(day, id, next) ? NO_ROOM : '';
    form.querySelector('.form-error').textContent = error;
    if (error) return;
    putRecord(day, id, next);
    haptic('success');
    goBack();
  };
  app.querySelector('[data-delete]').onclick = async () => {
    if (!(await ask('Удалить запись о сделке? Очки и отчёт пересчитаются.'))) return;
    putRecord(day, id, { k: 'x' });
    goBack();
  };
}

// Дни прошлых сезонов обычно лежат на устройстве. На новом телефоне берём их из облака, один раз за запуск.
let oldDays = '';
async function loadOldDays() {
  if (oldDays || !supports('6.9') || !tg.CloudStorage) return;
  oldDays = 'loading';
  try {
    const skip = new Set(seasonDays());
    const keys = (await cloudCall('getKeys')).filter((key) => /^season_\d{4}-\d{2}-\d{2}$/.test(key) && !skip.has(key.slice(7)));
    let changed = false;
    for (let i = 0; i < keys.length; i += 60) {
      const part = await cloudCall('getItems', keys.slice(i, i + 60));
      for (const [key, value] of Object.entries(part)) {
        const day = key.slice(7);
        const merged = S.mergeDay(seasonStore.days[day], S.cleanDay(parse(value)), seasonStore.meta.resetAt);
        if (Object.keys(merged).length && !sameJson(merged, seasonStore.days[day])) {
          seasonStore.days[day] = merged;
          changed = true;
        }
      }
    }
    if (changed) {
      saveSeason();
      refreshRoot();
    }
    oldDays = 'done';
  } catch (error) {
    oldDays = '';
    console.warn('Прошлые сделки из облака не загрузились:', error.message);
  }
}

/* ---------- Импорт с Binance ----------
   Ключ хранится только на этом устройстве: в защищённом хранилище Telegram, а где его нет — в localStorage.
   Загруженные сделки лежат на устройстве и в облаке Telegram (ключи bin_ДЕНЬ). Очков сезона они не дают:
   иначе топ зависел бы от количества сделок. */

const BIN_KEY = 'trading-course:binance';
const BIN_SECRET = 'trading-course:binance-key';
const BIN_PAUSE = 3 * 60 * 1000; // сами загружаем не чаще
const bin = { trades: {}, state: null, keys: null, busy: false, error: '', skipped: 0 };
const BIN_ERRORS = {
  net: 'Нет связи с Binance. Проверь интернет. Если он работает, Binance может быть закрыт в твоей сети или стране.',
  key: 'Binance не принял ключ. Проверь, что скопировал его целиком и что ключ не удалён.',
  wait: 'Binance просит подождать. Попробуй через несколько минут.',
  region: 'Binance не отвечает из твоей страны или сети.',
  busy: 'Сделки меняются прямо сейчас. Попробуй через минуту.',
  other: 'Binance ответил ошибкой. Попробуй позже.',
};

try {
  const saved = parse(localStorage.getItem(BIN_KEY));
  for (const [id, raw] of Object.entries(saved?.trades || {})) {
    const trade = B.unpack(id, raw);
    if (trade) bin.trades[id] = trade;
  }
  if (saved?.state?.from > 0 && saved.state.open) bin.state = { ...saved.state, missed: Array.isArray(saved.state.missed) ? saved.state.missed : undefined };
} catch {
  // Хранилище недоступно: сделки загрузятся заново.
}
function saveBin() {
  try {
    localStorage.setItem(BIN_KEY, JSON.stringify({ trades: Object.fromEntries(Object.values(bin.trades).map((t) => [t.id, B.pack(t)])), state: bin.state }));
  } catch {
    // См. чтение выше.
  }
}

const binLinks = (plans) => B.match(plans, Object.values(bin.trades));
// Сделка с биржи в том же виде, что и записанная вручную.
function binTrade(t, plan) {
  const res = Math.abs(t.sum) < 0.005 ? 'zero' : t.sum > 0 ? 'plus' : 'minus';
  return {
    k: 't', bin: true, id: t.id, sym: t.sym, side: t.side, open: t.open, at: t.end, late: 0, v: [],
    day: S.dayKey(new Date(t.open)), cd: S.dayKey(new Date(t.end)), res, sum: res === 'zero' ? 0 : Math.abs(t.sum),
    filled: Boolean(t.at), why: Object.hasOwn(S.REASONS, t.why) ? t.why : 'other', ok: t.ok || 0,
    err: Object.hasOwn(S.ERRORS, t.err) ? t.err : 'other', note: t.note || '', plan: plan && { id: plan.id, day: plan.day },
  };
}

/* Ключ */
const secureStore = () => (supports('9.0') ? tg.SecureStorage : null);
const secureCall = (method, ...args) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout')), 4000);
  secureStore()[method](...args, (error, value) => {
    clearTimeout(timer);
    if (error) reject(new Error(error));
    else resolve(value);
  });
});
const goodKeys = (k) => (/^[A-Za-z0-9]{20,128}$/.test(k?.key || '') && /^[A-Za-z0-9]{20,128}$/.test(k?.secret || '') ? { key: k.key, secret: k.secret } : null);
async function readKeys() {
  try {
    const local = goodKeys(parse(localStorage.getItem(BIN_SECRET)));
    if (local) return local;
  } catch {
    // Хранилище недоступно.
  }
  return secureStore() ? goodKeys(parse(await secureCall('getItem', 'binance').catch(() => null))) : null;
}
async function writeKeys(keys) {
  const text = JSON.stringify(keys);
  if (secureStore() && await secureCall('setItem', 'binance', text).then(() => true, () => false)) return;
  try {
    localStorage.setItem(BIN_SECRET, text);
  } catch {
    // Ключ проживёт до закрытия приложения.
  }
}
async function removeKeys() {
  try {
    localStorage.removeItem(BIN_SECRET);
  } catch {
    // См. выше.
  }
  if (secureStore()) await secureCall('removeItem', 'binance').catch(() => {});
}

/* Облако: по очереди, каждый раз сначала читаем день и объединяем */
let binCloud = Promise.resolve();
function syncBinCloud(days) {
  binCloud = binCloud.then(() => mergeBinCloud(days)).catch((error) => console.warn('Сделки с Binance остались только на устройстве:', error.message));
  return binCloud;
}
async function mergeBinCloud(days) {
  if (!supports('6.9') || !tg.CloudStorage) return;
  const keys = days || [...new Set([...(await cloudCall('getKeys')).filter((key) => /^bin_\d{4}-\d{2}-\d{2}$/.test(key)), ...Object.values(bin.trades).map(B.cloudKey)])];
  let changed = false;
  // Историю могли удалить на другом устройстве.
  for (const t of Object.values(bin.trades)) {
    if (t.end > seasonStore.meta.resetAt) continue;
    delete bin.trades[t.id];
    changed = true;
  }
  for (let i = 0; i < keys.length; i += 60) {
    const chunk = keys.slice(i, i + 60);
    const cloud = await cloudCall('getItems', chunk);
    const { resetAt } = seasonStore.meta;
    for (const key of chunk) {
      for (const [id, raw] of Object.entries(parse(cloud[key]) || {})) {
        const trade = B.unpack(id, raw);
        if (!trade || trade.end <= resetAt) continue;
        const next = B.newer(bin.trades[id], trade);
        if (next !== bin.trades[id]) {
          changed = changed || !sameJson(next, bin.trades[id]);
          bin.trades[id] = next;
        }
      }
      const day = B.packDay(Object.values(bin.trades).filter((t) => B.cloudKey(t) === key));
      if (sameJson(day, parse(cloud[key]) || {})) continue;
      if (Object.keys(day).length) await cloudCall('setItem', key, JSON.stringify(day));
      else await cloudCall('removeItem', key);
    }
  }
  if (changed) {
    saveBin();
    refreshRoot();
  }
}

/* Загрузка */
async function syncBinance({ manual = false } = {}) {
  if (bin.busy || !bin.keys || !hasPass(currentSeason())) return;
  if (!manual && Date.now() - (bin.state?.at || 0) < BIN_PAUSE) return;
  const { keys } = bin;
  const { resetAt } = seasonStore.meta;
  bin.busy = true;
  bin.error = '';
  showBin();
  try {
    const { trades, state, skipped } = await B.load(B.connect(keys), bin.state, resetAt);
    // Пока загружали, ключ могли отключить, а записи удалить.
    if (bin.keys !== keys || seasonStore.meta.resetAt !== resetAt) return;
    const touched = new Set();
    for (const t of trades) {
      const old = bin.trades[t.id];
      const next = B.cleanTrade(t.id, old ? { ...old, ...t, at: old.at } : t);
      if (!next || sameJson(next, old)) continue;
      bin.trades[t.id] = next;
      touched.add(B.cloudKey(next));
    }
    bin.state = state;
    bin.skipped = skipped;
    saveBin();
    if (touched.size) syncBinCloud([...touched]);
  } catch (error) {
    bin.error = BIN_ERRORS[error.kind] || BIN_ERRORS.other;
    console.warn('Binance:', error.kind || error.name, error.code || '');
  } finally {
    bin.busy = false;
    showBin();
  }
}
async function startBinance() {
  syncBinCloud();
  bin.keys = bin.keys || await readKeys();
  if (bin.keys) {
    showBin();
    syncBinance();
  }
}
// Перерисовываем экраны, где видно импорт. Форму сделки не трогаем.
function showBin() {
  if (!lessons.length) return;
  const { view, tab } = history.state || {};
  const { scrollY } = window;
  if (view === 'binance' && bin.keys) renderBinance();
  else if (!view && (tab === 'journal' || (!tab && seasonNow()) || tab === 'season')) refreshRoot();
  else return;
  window.scrollTo(0, scrollY);
}
function forgetBinance() {
  bin.trades = {};
  bin.state = null;
  saveBin();
  syncBinCloud();
}

// Закрытые позиции, которых нет в дневнике: их открыли раньше, чем начинается загруженная история.
function missedHint() {
  const had = new Set(Object.values(bin.trades).map((t) => `${t.id.slice(0, t.id.lastIndexOf('-'))}|${t.end}`));
  const list = (bin.state?.missed || []).filter((t) => t.end > seasonStore.meta.resetAt && !had.has(`${t.symbol}|${t.end}`)).sort((a, b) => b.end - a.end);
  if (!list.length) return '';
  const names = list.slice(0, 3).map((t) => `${esc(B.coinOf(t.symbol))} (закрыта ${shortDay(S.dayKey(new Date(t.end)))})`).join(', ');
  const one = list.length === 1;
  return `<p class="hint" data-missed>${one ? 'Не загружена' : 'Не загружены'} ${list.length} ${plural(list.length, 'позиция', 'позиции', 'позиций')}: ${names}${list.length > 3 ? ' и другие' : ''}. ${one ? 'Она открыта' : 'Они открыты'} раньше, чем начинается загруженная история, поэтому точную сумму не посчитать.</p>`;
}

const binStatus = () => {
  if (bin.busy) return 'Загружаю сделки…';
  if (bin.error) return bin.error;
  if (!hasPass(currentSeason())) return 'Загрузка остановлена: нужен пропуск этого сезона. Прошлые сделки остались в дневнике.';
  if (!bin.state?.at) return 'Сделок пока не загружали.';
  const at = new Date(bin.state.at);
  return `Обновлено ${S.dayKey(at) === S.dayKey() ? 'сегодня' : shortDay(S.dayKey(at))} в ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
};
const binanceCard = () => {
  if (!hasPass(currentSeason()) && !bin.keys) return passTeaser('Сделки из Binance', 'Загружаются в дневник сами. Останется дописать, почему вошёл.');
  return `
    <button class="near my-rank journal-card card c-gold" data-binance>
      ${icon('journal', 'gold')}
      <span>
        <span class="near-label">${bin.keys ? 'Binance подключён' : 'Премиум'}</span>
        <span class="lesson-title">${bin.keys ? 'Сделки загружаются сами' : 'Подключить Binance'}</span>
        <span class="hint" aria-live="polite">${bin.keys ? binStatus() : 'Фьючерсные сделки появятся в дневнике сами'}</span>
      </span>
    </button>`;
};
function bindBinanceCard() {
  bindTeaser();
  const card = app.querySelector('[data-binance]');
  if (card) card.onclick = () => go({ view: 'binance' });
}

function renderBinance() {
  const count = Object.keys(bin.trades).length;
  const allowed = hasPass(currentSeason());
  app.innerHTML = `
    ${backButton('Дневник')}
    <h1 tabindex="-1">Binance</h1>
    ${bin.keys ? `
      <p class="lead">Сделки загружаются, когда ты открываешь приложение.</p>
      <section class="card season-form">
        <p aria-live="polite" class="${bin.error ? 'tone c-red' : ''}">${binStatus()}</p>
        <p class="hint">В дневнике ${tradesWord(count)} с Binance.${bin.skipped ? ' Контракты не в USDT и USDC не загружаются.' : ''}</p>
        ${missedHint()}
        ${allowed ? `<button class="btn" data-load${bin.busy ? ' disabled' : ''}>${bin.busy ? 'Загружаю…' : 'Обновить сейчас'}</button>` : '<button class="btn btn-gold" data-pass>Открыть пропуск</button>'}
        <button class="btn btn-soft" data-off>Отключить</button>
      </section>
      <ul class="points card">
        <li class="c-green">Сделка появляется, когда позиция закрыта полностью. Сумма уже с комиссией и фандингом.</li>
        <li class="c-blue">Если записать план до входа, сделка с биржи сама к нему привяжется.</li>
        <li class="c-gold">Очков за загруженные сделки нет: в сезоне считается дисциплина, а не количество сделок.</li>
      </ul>` : !allowed ? passTeaser('Сделки из Binance', 'Загружаются в дневник сами. Останется дописать, почему вошёл.') : `
      <p class="lead">Закрытые сделки с фьючерсов будут появляться в дневнике сами. Для этого нужен ключ, который умеет только читать.</p>
      <ol class="card bin-steps">
        <li>На сайте или в приложении Binance открой профиль и найди <b>«Управление API»</b>.</li>
        <li>Создай ключ, который <b>генерирует система</b>.</li>
        <li>В правах оставь только <b>«Чтение»</b>. Торговлю, фьючерсы и вывод <b>не включай</b>.</li>
        <li>Скопируй оба ключа сюда. Секретный Binance показывает один раз.</li>
      </ol>
      <p class="hint report-hint">Названия в Binance могут немного отличаться. Счёт фьючерсов нужно открыть до создания ключа.</p>
      <p class="note limit-note c-red"><b>Никому не отправляй ключи.</b> Ни в чат, ни в поддержку. Мы их никогда не просим: вводи только на этом экране.</p>
      <form class="season-form card" novalidate>
        <label class="field"><span>API Key</span><input name="key" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="140"></label>
        <label class="field"><span>Secret Key</span><input name="secret" type="password" autocomplete="off" maxlength="140"></label>
        <button class="btn">Подключить</button>
        <p class="form-error" role="alert"></p>
        <p class="hint">Ключи остаются на этом устройстве. На наш сервер и в облако они не попадают.</p>
      </form>`}`;
  bindBack();
  bindTeaser();
  const click = (selector, action) => {
    const button = app.querySelector(selector);
    if (button) button.onclick = action;
  };
  click('[data-pass]', () => go({ view: 'pass' }, { push: true }));
  click('[data-load]', () => syncBinance({ manual: true }));
  click('[data-off]', async () => {
    if (!(await ask('Отключить Binance? Ключ удалится с этого устройства, загруженные сделки останутся. Сам ключ потом удали в Binance.'))) return;
    bin.keys = null;
    bin.state = null;
    bin.error = '';
    saveBin();
    await removeKeys();
    render();
  });
  const form = app.querySelector('form');
  if (!form) return;
  const error = form.querySelector('.form-error');
  const button = form.querySelector('.btn');
  form.oninput = () => { error.textContent = ''; };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (button.disabled) return;
    const keys = goodKeys({ key: form.elements.key.value.trim(), secret: form.elements.secret.value.trim() });
    if (!keys) {
      error.textContent = 'Скопируй оба ключа целиком: в них только латинские буквы и цифры.';
      return;
    }
    button.disabled = true;
    button.textContent = 'Проверяю…';
    try {
      const api = B.connect(keys);
      await api.signed('/fapi/v3/positionRisk');
      if (await B.canTrade(api)) {
        error.textContent = 'Этот ключ умеет торговать, поэтому я его не сохранил. Удали его в Binance и создай новый, только с правом «Чтение».';
        return;
      }
      await writeKeys(keys);
      bin.keys = keys;
      bin.state = null;
      haptic('success');
      if (form.isConnected) render();
      syncBinance({ manual: true });
    } catch (problem) {
      error.textContent = BIN_ERRORS[problem.kind] || BIN_ERRORS.other;
    } finally {
      button.disabled = false;
      button.textContent = 'Подключить';
    }
  };
}

/* Сделка с биржи: цифры не меняются, человек дописывает причину и честный ответ. */
function renderBinTrade(raw) {
  const t = binTrade(raw);
  const row = (text, value) => `<div class="row"><span>${text}</span><span>${value}</span></div>`;
  const time = (ms) => `${shortDay(S.dayKey(new Date(ms)))} в ${new Date(ms).toTimeString().slice(0, 5)}`;
  app.innerHTML = `
    ${backButton('Назад')}
    <h1 tabindex="-1">${esc(tradeName(t))}</h1>
    <p class="journal-sum ${tone(moneyColor(S.profit(t)))}">${money(S.profit(t))}</p>
    <div class="visual card"><div class="rows">
      ${row('Открыта', time(raw.open))}
      ${row('Закрыта', time(raw.end))}
      ${row('Откуда', 'Binance')}
    </div></div>
    <form class="season-form card" novalidate>
      ${chips('why', 'Почему вошёл', Object.entries(S.REASONS), t.filled ? t.why : '')}
      ${chips('ok', 'Следовал плану?', [[1, 'Да'], [0, 'Нет']], t.filled ? t.ok : '')}
      <div data-err${t.filled && !t.ok ? '' : ' hidden'}>${chips('err', 'Что пошло не так', Object.entries(S.ERRORS), t.filled && !t.ok ? t.err : '')}</div>
      ${noteField(t.note, 'Что сработало, что нет, что сделаешь иначе')}
      <button class="btn">Сохранить</button>
      <p class="form-error" role="alert"></p>
    </form>`;
  bindBack();
  const form = app.querySelector('form');
  form.oninput = () => {
    form.querySelector('.form-error').textContent = '';
    form.querySelector('[data-err]').hidden = new FormData(form).get('ok') !== '0';
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    const data = new FormData(form);
    const [why, ok, err, note] = ['why', 'ok', 'err', 'note'].map((name) => data.get(name));
    const error = !why ? 'Выбери, почему вошёл.' : !ok ? 'Отметь, следовал ли плану.' : ok === '0' && !err ? 'Выбери, что пошло не так.' : '';
    form.querySelector('.form-error').textContent = error;
    if (error) return;
    const now = bin.trades[raw.id] || raw;
    bin.trades[raw.id] = B.cleanTrade(raw.id, { ...now, at: Math.max(Date.now(), now.at + 1), why, ok: ok === '1', err, note });
    saveBin();
    syncBinCloud([B.cloudKey(raw)]);
    haptic('success');
    goBack();
  };
}

/* ---------- Сервер: топ сезона и напоминания ----------
   Уходят только отметки сегодняшнего дня, без сделок, монет и сумм, и только если человек
   участвует в топе, включил напоминания или недельный отчёт. Очки для топа сервер считает сам (bot/worker.js). */

const API_URL = 'https://po-planu-bot.po-planu.workers.dev/api';
const SERVER_KEY = 'trading-course:server'; // последний ответ, чтобы рамка была видна сразу
const PRIZES_KEY = 'trading-course:prizes-seen';
const server = { state: null, error: false };

function cleanServer(raw) {
  if (!raw || !Array.isArray(raw.top) || !Array.isArray(raw.places) || !Array.isArray(raw.winners)) return null;
  return raw;
}
let seenPrizes = [];
try {
  server.state = cleanServer(parse(localStorage.getItem(SERVER_KEY)));
  const saved = parse(localStorage.getItem(PRIZES_KEY));
  if (Array.isArray(saved)) seenPrizes = saved;
} catch {
  // Хранилище недоступно: дождёмся ответа сервера.
}

// Запросы идут по очереди, чтобы старый ответ не затёр новый.
let serverQueue = Promise.resolve(false);
function callServer(op, data = {}) {
  if (!tg?.initData) return Promise.resolve(false);
  serverQueue = serverQueue.then(() => askServer(op, data));
  return serverQueue;
}

async function askServer(op, data) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), CLOUD_TIMEOUT);
  const before = JSON.stringify([server.state, server.error]);
  try {
    // Строка без заголовков: такой запрос не требует предварительной проверки браузером.
    const response = await fetch(API_URL, { method: 'POST', keepalive: true, signal: stop.signal, body: JSON.stringify({ ...data, op, auth: tg.initData }) });
    const answer = await response.json().catch(() => null); // дочитываем и отказ, иначе соединение останется висеть
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const state = cleanServer(answer);
    if (!state) throw new Error('неверный ответ');
    server.link = answer.link; // ссылка на оплату, в сохранённый ответ не попадает
    delete state.link;
    server.state = state;
    server.error = false;
    try {
      localStorage.setItem(SERVER_KEY, JSON.stringify(state));
    } catch {
      // См. чтение выше.
    }
  } catch (error) {
    server.error = true;
    console.warn('Сервер недоступен:', error.message);
  } finally {
    clearTimeout(timer);
  }
  if (JSON.stringify([server.state, server.error]) !== before) refreshRoot();
  noticePrizes();
  return !server.error;
}

// Отметки сегодняшнего дня. Повторно то же самое не отправляем.
let pushTimer = 0;
let pushed = '';
function pushDay() {
  if (!server.state?.joined && !server.state?.remind && !server.state?.report) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(sendDay, 400);
}
async function sendDay() {
  clearTimeout(pushTimer);
  pushTimer = 0;
  const s = seasonNow();
  if (!s) return;
  const day = S.dayKey();
  const answer = seasonStore.days[day]?.case;
  const { done, broken, active } = s.today;
  const data = {
    day, active, broken, plan: done.plan, review: done.review, limits: done.limits,
    streak: s.streak, tz: -new Date().getTimezoneOffset(), answer: answer ? { c: answer.c, a: answer.a } : null,
  };
  const text = JSON.stringify(data);
  if (text === pushed) return;
  pushed = text;
  if (!(await callServer('day', data)) && pushed === text) pushed = '';
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (pushTimer) sendDay();
  } else if (tg) {
    callServer('state');
    pushDay();
  }
});

// Новое место в завершённом сезоне: показываем окно с кубком один раз.
function noticePrizes() {
  const fresh = (server.state?.places || []).filter((p) => !seenPrizes.includes(p.season));
  if (!fresh.length) return;
  seenPrizes.push(...fresh.map((p) => p.season));
  try {
    localStorage.setItem(PRIZES_KEY, JSON.stringify(seenPrizes));
  } catch {
    // Покажем ещё раз в следующий запуск.
  }
  newAwards.push(...fresh.map((p) => ({ ...p, prize: true })));
  showNewAward();
}

function openPrize({ season, place, points }) {
  awardBox.innerHTML = `
    <div class="award-body c-gold is-done is-new">
      <p class="award-new">Сезон ${season} завершён!</p>
      <div class="award-medal">${badge(season, place)}</div>
      <p class="tier">${pts(points)}</p>
      <h2 id="award-title">${place <= 3 ? `${place} место в топе` : `${place} место, ты в топ-${place <= 10 ? 10 : 20}`}</h2>
      <p>${place <= 3 ? 'Рамка и фон этого сезона уже надеты. Снять их можно в профиле.' : 'Значок сезона останется в профиле навсегда.'}</p>
      <button class="btn btn-soft" data-brag>Похвастаться</button>
      <button class="btn btn-plain" data-ok autofocus>Отлично</button>
    </div>`;
  bindAwardBox(null, `🏆 Сезон ${season}: ${place} место в топе`);
}

// Рамка, которую человек сейчас носит: { season, place } или null.
// Из пропуска: { season, ring }. Призовая рамка важнее.
const unpackItem = (value) => (value ? [Math.floor(value / 10), value % 10] : null);
function myWear() {
  const { state } = server;
  const prize = state?.places.find((p) => p.season === state.wear && p.place <= 3);
  if (prize) return prize;
  const [season, level] = unpackItem(state?.ring) || [];
  return season && S.trackItem('ring', level) && state.passes?.includes(season) ? { season, ring: level } : null;
}
function myBack() {
  const wear = myWear();
  if (wear?.place) return backdrop(wear.season, wear.place);
  const [season, level] = unpackItem(server.state?.back) || [];
  return season && S.trackItem('back', level) && server.state.passes?.includes(season) ? passBack(season, level) : '';
}
const framed = (avatar, wear) => `<span class="framed">${avatar}${!wear ? '' : wear.place ? frame(wear.season, wear.place) : ring(wear.season, wear.ring)}</span>`;
const nameAvatar = (name) => `<span class="avatar" aria-hidden="true">${esc([...name][0]?.toUpperCase() || '')}</span>`;

async function setReminder(on, hour) {
  if (on && supports('6.9') && !(await new Promise((resolve) => tg.requestWriteAccess(resolve)))) {
    showToast('Без разрешения бот не сможет написать', 'points', 3000);
    return;
  }
  if (!(await callServer('remind', { on, hour, tz: -new Date().getTimezoneOffset() }))) {
    showToast('Нет связи с сервером, попробуй позже', 'points', 3000);
    return;
  }
  showToast(on ? `Напомню в ${hour}:00, если огонь не горит` : 'Напоминания выключены', 'points', 3000);
  if (on) {
    pushed = '';
    sendDay();
  }
}

const reminderHtml = () => {
  if (!tg?.initData || !server.state) return '';
  const { remind, hour } = server.state;
  return `<section class="season-block">
    <h2>Напоминания</h2>
    <div class="season-form card reminder">
      <p class="hint">${remind ? `Бот напишет в ${hour}:00, если сегодня огонь ещё не горит. Если не заходить неделю, он перестанет писать.` : 'Бот напишет вечером, если сегодня огонь ещё не горит. Для этого сервер запомнит твой номер в Telegram, время и отметки дня, без сделок и сумм.'}</p>
      ${remind ? chips('hour', 'Время', [18, 20, 21, 22].map((h) => [h, `${h}:00`]), hour) : ''}
      <button class="btn ${remind ? 'btn-soft' : ''}" type="button" data-remind>${remind ? 'Выключить' : '🔔 Включить'}</button>
    </div>
  </section>`;
};

/* Топ сезона */
const topRow = (r) => `<li class="top-row ${r.me ? 'is-me' : ''} ${r.place <= 3 ? `place-${r.place}` : ''}">
  <span class="top-place">${r.place}</span>${framed(nameAvatar(r.name), r.wear)}
  <span class="top-name">${esc(r.name)}${r.pass ? ' <span class="pass-star" role="img" aria-label="премиум-пропуск">★</span>' : ''}${r.me ? '<span class="hint">это ты</span>' : ''}</span><span class="task-points">${pts(r.points)}</span></li>`;

const cupsHtml = (places) => `<div class="ranks cups">${places.map((p) => {
  const text = `${badge(p.season, p.place)}<span class="rank-name">${p.place} место</span><span class="hint">${pts(p.points)}</span>`;
  return p.place <= 3
    ? `<button class="rank-card card c-gold" data-wear="${p.season}" aria-pressed="${server.state.wear === p.season}">${text}</button>`
    : `<div class="rank-card card c-blue">${text}</div>`;
}).join('')}</div>`;

function renderTop() {
  const cal = S.seasonAt(S.dayKey());
  const n = cal.n || 1;
  const { state } = server;
  const inTelegram = Boolean(tg?.initData);
  const live = state && state.season === cal.n; // ответ сервера о текущем сезоне
  const top = live ? state.top : [];
  const left = cal.n ? S.SEASON_DAYS - cal.day + 1 : -S.daysBetween(S.LAUNCH, S.dayKey());

  app.innerHTML = `
    ${headerHtml()}
    <h1 tabindex="-1">Топ сезона</h1>
    <p class="lead">${cal.n ? `Сезон ${n}, «${themeOf(n).name}». До конца: ${days(left)}` : `Сезон 1 стартует 1 января, осталось ${days(left)}`}</p>

    ${!inTelegram ? '<p class="note top-note">Топ работает внутри Telegram: открой приложение через бота.</p>'
      : !state ? `<p class="status">${server.error ? 'Нет связи с сервером. Попробуй открыть топ позже.' : 'Загружаем топ…'}</p>`
        : `
      ${state.joined ? '' : `<section class="card join">
        <h2>Участвуешь?</h2>
        <p>Соревнуемся в дисциплине, а не в прибыли. Другие участники увидят твоё имя из Telegram, очки и рамку. Сделки и суммы на сервер не попадают.</p>
        <button class="btn" data-join>Участвовать</button>
      </section>`}
      ${top.length ? `<ol class="card top">${top.map(topRow).join('')}</ol>`
        : `<p class="note top-note">${cal.n ? 'Очков пока ни у кого нет. Отметь сегодняшний день и стань первым.' : `Очки начнут считать 1 января. ${state.joined ? 'Ты уже в списке участников!' : ''}`}</p>`}
      ${live && state.me && !top.some((r) => r.me) ? `<ol class="card top">${topRow({ ...state.me, name: userName(), me: true, pass: hasPass(cal.n), wear: myWear() })}</ol>` : ''}
      <p class="hint top-total">Участников: ${state.total}${server.error ? '. Нет связи, данные могли устареть' : ''}</p>`}

    <section class="season-block">
      <h2>Награды: Сезон ${n}, «${themeOf(n).name}»</h2>
      <p class="hint block-hint">Остаются в профиле навсегда. В следующем сезоне рамки и значки будут другими.</p>
      <div class="prizes">
        ${[1, 2, 3].map((place) => `<div class="prize place-${place}">${backdrop(n, place)}${framed(avatarHtml(), { season: n, place })}${badge(n, place)}<span>${place === 1 ? 'Корона, рамка, фон и кубок' : 'Рамка, фон и кубок'}</span></div>`).join('')}
        <div class="prize small card">${badge(n, 10)}<span>Места 4–10</span></div>
        <div class="prize small card">${badge(n, 20)}<span>Места 11–20</span></div>
      </div>
    </section>

    ${state?.winners.length ? `<section class="season-block"><h2>Победители прошлого сезона</h2><ol class="card top">${state.winners.map((r) => topRow({ ...r, wear: { season: state.season - 1, place: r.place } })).join('')}</ol></section>` : ''}

    <section class="season-block">
      <h2>Как считаем</h2>
      <ul class="card top-rules">
        <li>До 40 очков в день и по 30 за задания недели. Больше сделок не значит больше очков.</li>
        <li>День засчитывается, только если отметить его в тот же день и с интернетом. Прошлые дни дописать нельзя.</li>
        <li>В кейсе дня считается первый ответ.</li>
        <li>При равных очках выше тот, у кого больше верных кейсов, потом тот, у кого длиннее серия. Если равно всё, место общее.</li>
      </ul>
    </section>
    ${state?.joined && inTelegram ? '<button class="btn btn-plain reset" data-leave>Выйти из топа</button>' : ''}`;

  bindHeader();
  const join = app.querySelector('[data-join]');
  if (join) join.onclick = async () => {
    join.disabled = true;
    if (await callServer('join')) {
      haptic('success');
      pushed = '';
      sendDay();
    } else {
      join.disabled = false;
      showToast('Нет связи с сервером, попробуй позже', 'points', 3000);
    }
  };
  const leave = app.querySelector('[data-leave]');
  if (leave) leave.onclick = async () => {
    if (await ask('Выйти из топа? Твои очки этого сезона исчезнут из топа. Прогресс в приложении и полученные кубки останутся.')) callServer('leave');
  };
}

// Место в топе на главной, нажатие открывает топ.
const topCard = () => {
  const { state } = server;
  const cal = S.seasonAt(S.dayKey());
  const me = state?.season === cal.n ? state.me : null;
  const n = cal.n || 1;
  return `
    <button class="near my-rank card c-gold" data-tile="top">
      ${badge(n, me ? me.place : 1)}
      <span>
        <span class="near-label">Топ сезона</span>
        <span class="lesson-title">${me ? `${me.place} место` : cal.n ? (state?.joined ? 'Отметь день, чтобы попасть в топ' : 'Участвуй и получи рамку') : 'Старт 1 января'}</span>
        <span class="hint">${me ? `${pts(me.points)} в топе` : 'Первым трём: рамка, фон и кубок'}</span>
      </span>
    </button>`;
};

/* ---------- Премиум-пропуск ----------
   Покупается на один сезон за Telegram Stars, сервер выдаёт его после подтверждения оплаты.
   Очков и мест в топе не даёт. В предсезоне разбор и кейсы открыты всем. */

const currentSeason = () => S.seasonAt(S.dayKey()).n;
const hasPass = (n) => !n || Boolean(server.state?.passes?.includes(n));
const isExtra = (id) => /^x\d+$/.test(id);
const FREE_EXTRA = 3; // столько премиум-кейсов можно попробовать без пропуска

const passCard = () => {
  const cal = currentSeason();
  const n = cal || 1;
  const own = server.state?.passes?.includes(n);
  return `
    <button class="near my-rank pass-card card c-gold" data-view="pass">
      ${pin(n, 4)}
      <span>
        <span class="near-label">Премиум-пропуск</span>
        <span class="lesson-title">${own ? `Сезон ${n} открыт` : cal ? 'Разбор ошибок и живые рамки' : 'Попробуй бесплатно до 1 января'}</span>
        <span class="hint">${own ? 'Награды, разбор и кейсы' : 'Очков в топе не даёт, честно для всех'}</span>
      </span>
    </button>`;
};

const passTeaser = (title, text) => `
  <button class="near my-rank pass-card card c-gold" data-teaser>
    ${pin(currentSeason() || 1, 4)}
    <span><span class="near-label">🔒 С премиум-пропуском</span><span class="lesson-title">${title}</span><span class="hint">${text}</span></span>
  </button>`;
const bindTeaser = () => {
  const teaser = app.querySelector('[data-teaser]');
  if (teaser) teaser.onclick = () => go({ view: 'pass' }, { push: true });
};

/* Короткое предложение премиума внизу экрана для тех, у кого его нет.
   Не чаще раза в три дня, не в первый день и только на спокойных экранах: без форм, окон и не после убытка.
   Само исчезает через несколько секунд. Закрыли или открыли — неделю не показываем. */
const PROMO_KEY = 'trading-course:promo'; // только на устройстве: { next } — не показывать раньше
const PROMO_DELAY = 6000; // сколько человек спокойно смотрит на экран до показа
const PROMO_TIME = 9000;
const PROMO_TEXT = {
  season: ['Узнай свои дорогие ошибки', 'Подробный разбор с премиумом'],
  journal: ['Сделки пишутся сами', 'Премиум берёт их из Binance'],
  trainer: ['30 кейсов посложнее', 'Входят в премиум-пропуск'],
};
const promo = document.createElement('aside');
promo.className = 'promo';
promo.setAttribute('aria-label', 'Премиум-пропуск');
document.body.append(promo);
let promoTimer;

const hidePromo = () => {
  clearTimeout(promoTimer);
  promo.classList.remove('is-shown');
};
function pausePromo(days) {
  try {
    localStorage.setItem(PROMO_KEY, JSON.stringify({ next: Date.now() + days * 864e5 }));
    return true;
  } catch {
    return false; // не запомнить, значит, и не показываем: иначе будет надоедать
  }
}
// Вызывается при каждом переходе: пока человек ходит по экранам, отсчёт начинается заново.
function planPromo() {
  hidePromo();
  promoTimer = setTimeout(showPromo, PROMO_DELAY);
}
function showPromo() {
  const { view, tab = 'season' } = history.state || {};
  const text = !view && Object.hasOwn(PROMO_TEXT, tab) && PROMO_TEXT[tab];
  const { state } = server;
  const n = currentSeason();
  if (!text || !seasonNow() || !state?.price || server.error || state.passes?.includes(n || 1)) return;
  if (document.hidden || openDialog() || toastKind) return;
  const today = S.dayKey();
  if (allTrades().some((t) => t.cd === today && t.res === 'minus')) return;
  let next = 0;
  try {
    next = Number(parse(localStorage.getItem(PROMO_KEY))?.next) || 0;
  } catch {
    return;
  }
  if (!next) pausePromo(1);
  if (!next || Date.now() < next || !pausePromo(3)) return;
  promo.innerHTML = `
    <button class="promo-open">${pin(n || 1, 4)}<span><span class="lesson-title">${text[0]}</span><span class="hint">${n ? text[1] : 'До 1 января премиум бесплатный'}</span></span></button>
    <button class="menu-btn" data-close aria-label="Скрыть предложение"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;
  promo.querySelector('.promo-open').onclick = () => {
    pausePromo(7);
    go({ view: 'pass' });
  };
  promo.querySelector('[data-close]').onclick = () => {
    pausePromo(7);
    hidePromo();
  };
  promo.classList.add('is-shown');
  const finish = () => {
    if (promo.contains(document.activeElement)) promoTimer = setTimeout(finish, 2000); // выбирают с клавиатуры
    else hidePromo();
  };
  promoTimer = setTimeout(finish, PROMO_TIME);
}

/* Подробный разбор сделок */
function insightsHtml(closed) {
  const r = S.insights(closed);
  if (!r.count) return '<section class="season-block"><h2>Подробный разбор</h2><p class="note">Чтобы посчитать, во сколько обходятся ошибки, указывай сумму, когда закрываешь сделку.</p></section>';
  const table = (title, list, caption = '') => (list.length ? tableBlock({
    title, caption, items: list.map((g) => ({ text: `${g.name}: ${g.count}, в плюс ${g.wins}`, value: money(g.money), color: moneyColor(g.money) })),
  }) : '');
  const trades = (n) => `${n} ${plural(n, 'сделка', 'сделки', 'сделок')}`;
  const point = (color, text) => `<li class="c-${color}">${text}</li>`;
  const sum = (n) => `<span class="nowrap">${money(n)}</span>`;
  const points = [
    r.mistake && point('red', `Самая дорогая ошибка: <b>${esc(r.mistake.name.toLowerCase())}</b>, ${sum(r.mistake.money)} за ${r.mistake.count} ${plural(r.mistake.count, 'сделку', 'сделки', 'сделок')}.`),
    r.off.money < 0 && point('green', `Без сделок не по плану итог был бы <b>${sum(r.plan.money)}</b> вместо ${sum(r.plan.money + r.off.money)}.`),
    r.off.money > 0 && point('gold', `Сделки не по плану принесли ${sum(r.off.money)}. Это удача, а не правило: на неё нельзя рассчитывать.`),
    r.plus !== null && r.minus !== null && point(r.plus >= r.minus ? 'green' : 'red', `Средний плюс ${sum(r.plus)}, средний минус ${sum(-r.minus)}.${r.plus < r.minus ? ' Минусы больше плюсов: проверь, не закрываешь ли прибыль слишком рано.' : ''}`),
    ...r.weak.map((g) => point('red', `Слабое место: <b>${esc(g.name)}</b>, ${trades(g.count)}, ${sum(g.money)}.`)),
    ...r.strong.map((g) => point('green', `Получается лучше: <b>${esc(g.name)}</b>, ${trades(g.count)}, ${sum(g.money)}.`)),
  ].filter(Boolean);
  return `
    <section class="season-block insights">
      <h2>Подробный разбор</h2>
      ${points.length ? `<ul class="card points">${points.join('')}</ul>` : ''}
      <p class="hint report-hint">${r.count < 10 ? 'Сделок пока мало, это лишь первые подсказки. ' : ''}Прошлые результаты не обещают будущих.${r.unknown ? ` Без суммы и поэтому не учтены: ${trades(r.unknown)}.` : ''}</p>
      <div class="report">
        ${table('По времени входа', r.hours, 'По часам на твоём устройстве.')}
        ${table('По дням недели', r.weekdays)}
        ${table('По монетам', r.coins.slice(0, 8), r.coins.length > 8 ? 'Показаны восемь монет, начиная с самых убыточных.' : '')}
        ${table('По причине входа', r.reasons)}
        ${table('Лонги и шорты', r.sides)}
      </div>
    </section>`;
}

/* Кейсы для тренировки */
const extraDone = () => extraCases.filter((c) => caseProgress.items[c.id]).length;
function extraHtml() {
  if (!extraCases) return '';
  const open = hasPass(currentSeason());
  const list = open ? extraCases : extraCases.slice(0, FREE_EXTRA);
  const next = list.find((c) => !caseProgress.items[c.id]) || (open ? extraCases.find((c) => !(caseProgress.items[c.id].score > 0)) || extraCases[0] : null);
  return `
    <section class="season-block">
      <h2>Премиум-кейсы <span class="today-points">${extraDone()} из ${extraCases.length}</span></h2>
      <p class="hint block-hint">Сложнее обычных, для тренировки. Очков и опыта не дают.${open ? '' : ` Первые ${FREE_EXTRA} бесплатно.`}</p>
      ${next ? `<button class="btn btn-soft" data-extra="${next.id}">${extraDone() ? 'Продолжить' : 'Попробовать'}</button>`
        : passTeaser(`Ещё ${extraCases.length - FREE_EXTRA} кейсов`, 'Расчёты, графики, психология и защита от обмана.')}
    </section>`;
}

function renderExtra(item, picked) {
  const index = extraCases.indexOf(item);
  const following = extraCases[index + 1];
  const locked = following && index + 1 >= FREE_EXTRA && !hasPass(currentSeason());
  app.innerHTML = `
    <div class="deck-top"><button class="back" data-back>‹ Тренажёр</button><p class="counter">${index + 1} из ${extraCases.length}</p></div>
    <header class="lesson-head"><h1 tabindex="-1">Премиум-кейс</h1></header>
    <article class="content"><p>${rich(item.text)}</p></article>
    ${questionHtml(item, 0, 0)}
    <div class="finish"><button class="btn" data-next disabled>${locked ? 'Открыть остальные' : following ? 'Следующий кейс' : 'К тренажёру'}</button></div>`;
  const box = app.querySelector('.question');
  const next = app.querySelector('[data-next]');
  if (picked === undefined) {
    bindQuestion(box, item, (ok, choice) => {
      history.replaceState({ ...history.state, picked: choice }, '');
      caseProgress.set(item.id, { score: ok ? 1 : 0, total: 1 });
      next.disabled = false;
    });
  } else {
    revealAnswer(box, item, picked);
    next.disabled = false;
  }
  bindBack();
  next.onclick = () => {
    if (locked) go({ view: 'pass' });
    else if (following) go({ view: 'extra', id: following.id });
    else goBack();
  };
}
function extraScreen({ id, picked }) {
  const index = extraCases ? extraCases.findIndex((c) => c.id === id) : -1;
  if (index < 0 || (index >= FREE_EXTRA && !hasPass(currentSeason()))) return null;
  const item = extraCases[index];
  return () => renderExtra(item, item.options[picked] ? picked : undefined);
}

/* Предметы дорожки */
const itemArt = (item, n) => (item.kind === 'pin' ? pin(n, item.level)
  : item.kind === 'ring' ? framed(avatarHtml(), { season: n, ring: item.level })
    : `<span class="back-sample">${passBack(n, item.level)}</span>`);
const isWorn = (item, n) => (server.state?.[item.kind] === n * 10 + item.level) && !server.state.wear;

function dressButton(item, n) {
  const content = `${itemArt(item, n)}<span class="rank-name">${item.title}</span><span class="hint">Сезон ${n}</span>`;
  return item.kind === 'pin' ? `<div class="rank-card card c-gold">${content}</div>`
    : `<button class="rank-card card c-gold" data-dress="${item.kind}" data-season="${n}" data-level="${item.level}" aria-pressed="${isWorn(item, n)}">${content}</button>`;
}
function bindDress() {
  app.querySelectorAll('[data-dress]').forEach((btn) => {
    btn.onclick = async () => {
      const worn = btn.getAttribute('aria-pressed') === 'true';
      const { dress, season, level } = btn.dataset;
      if (!(await callServer('dress', { kind: dress, season: worn ? 0 : Number(season), level: Number(level) }))) showToast('Нет связи с сервером, попробуй позже', 'points', 3000);
    };
  });
}

// Всё, что человек уже открыл: по очкам этого и прошлых сезонов.
function collection() {
  const s = seasonNow();
  const seasons = new Map(seasonStore.meta.past.map((p) => [p.n, p.points]));
  if (s) seasons.set(s.n, s.points);
  return [...seasons].filter(([n]) => n).sort((a, b) => b[0] - a[0]).flatMap(([n, points]) => S.TRACK
    .filter((item) => S.stepOf(points) >= item.step && (!item.pass || server.state?.passes?.includes(n)))
    .map((item) => [item, n]));
}
function collectionHtml() {
  const list = collection();
  return `<section class="season-block">
    <h2>Коллекция</h2>
    ${list.length ? `${list.some(([item]) => item.kind !== 'pin') ? '<p class="hint block-hint">Нажми на рамку или фон, чтобы надеть или снять.</p>' : ''}<div class="ranks">${list.map(([item, n]) => dressButton(item, n)).join('')}</div>` : '<p class="hint block-hint">Здесь будут жетоны, рамки и фоны за ступени сезона. Первый жетон ждёт на ступени 5.</p>'}
    <button class="btn btn-soft collection-more" data-to-pass>Все награды сезона</button>
  </section>`;
}

/* Экран пропуска */
const PERKS = [
  ['journal', 'green', 'Сделки из Binance', 'Фьючерсы загружаются в дневник сами, когда открываешь приложение'],
  ['review', 'violet', 'Подробный разбор', 'Самая дорогая ошибка, слабые часы, дни и монеты'],
  ['top', 'gold', 'Вторая дорожка наград', 'Три рамки, два фона и звезда рядом с именем в топе'],
  ['calendar', 'green', 'Отчёт за неделю', 'Бот присылает его в воскресенье вечером'],
  ['trainer', 'blue', '30 премиум-кейсов', 'Сложнее обычных, для тренировки'],
];
let agreed = false; // согласие с условиями в этом запуске

function renderPass() {
  const cal = S.seasonAt(S.dayKey());
  const n = cal.n || 1;
  const s = seasonNow();
  const { state } = server;
  const own = Boolean(state?.passes?.includes(n));
  const step = s?.n === n ? s.step : 0;
  const points = s?.n === n ? s.points : 0;
  const cell = (item) => {
    if (!item) return '<span></span>';
    const got = step >= item.step && points > 0 && (!item.pass || own);
    return `<span class="loot ${got ? 'is-got' : ''}">${itemArt(item, n)}<span>${item.title}</span><span class="hint">${got ? '✓ Открыто' : item.pass && !own ? '🔒 Пропуск' : ''}</span></span>`;
  };
  const steps = [...new Set(S.TRACK.map((item) => item.step))].sort((a, b) => a - b);
  const left = S.SEASON_DAYS - cal.day + 1;

  app.innerHTML = `
    ${backButton('Назад')}
    <section class="cover card pass-hero has-backdrop has-frame c-gold">
      ${passBack(n, 2)}
      <div class="cover-face">${framed(avatarHtml(), { season: n, ring: 3 })}</div>
      <h1 tabindex="-1">Премиум-пропуск</h1>
      <p>Сезон ${n}, «${themeOf(n).name}»</p>
      ${own ? '<p class="cup-line">★ Пропуск открыт</p>' : `<p class="hint">${cal.n ? `До конца сезона: ${days(left)}` : 'Сезон начнётся 1 января'}</p>`}
    </section>

    <ul class="tasks card perks">
      ${PERKS.map(([image, color, title, text]) => `<li>${icon(image, color)}<span>${title}<span class="hint">${text}</span></span></li>`).join('')}
    </ul>
    <p class="note">Очки и место в топе купить нельзя: у всех они считаются одинаково.</p>
    ${buyHtml({ cal, n, own, left })}
    ${own && tg?.initData ? `<section class="season-block"><h2>Отчёт за неделю</h2><div class="season-form card reminder">
      <p class="hint">${state.report ? `Бот пришлёт отчёт в воскресенье в ${state.hour}:00.` : 'Дни с отметкой, правила, кейсы и место в топе. Для отчёта сервер запомнит отметки дня, без сделок и сумм.'}</p>
      <button class="btn ${state.report ? 'btn-soft' : ''}" type="button" data-report>${state.report ? 'Выключить' : 'Присылать отчёт'}</button></div></section>` : ''}

    <section class="season-block">
      <h2>Награды за ступени ${step ? `<span class="today-points">Ступень ${step} из ${S.STEPS}</span>` : ''}</h2>
      <p class="hint block-hint">${own ? 'Открытые рамки и фоны ждут в профиле, в «Коллекции».' : 'Купишь в середине сезона, и награды за пройденные ступени откроются сразу.'}</p>
      <div class="track card">
        <span class="track-head">Всем</span><span></span><span class="track-head c-gold">★ Пропуск</span>
        ${steps.map((k) => `${cell(S.TRACK.find((i) => i.step === k && !i.pass))}<span class="track-step ${step >= k && points ? 'is-got' : ''}"><span class="sr-only">Ступень </span>${k}</span>${cell(S.TRACK.find((i) => i.step === k && i.pass))}`).join('')}
      </div>
    </section>
    <p class="disclaimer">${esc(course.disclaimer)}</p>`;

  bindBack();
  const agree = app.querySelector('[data-agree]');
  const buy = app.querySelector('[data-buy]');
  if (agree) agree.onchange = () => {
    agreed = agree.checked;
    buy.disabled = !agreed;
  };
  if (buy) buy.onclick = () => buyPass(n, buy);
  const report = app.querySelector('[data-report]');
  if (report) report.onclick = () => setReport(!state.report);
}

function buyHtml({ cal, n, own, left }) {
  if (own) return '';
  const { state } = server;
  const trial = cal.n ? '' : '<p class="note top-note">До 1 января импорт из Binance, подробный разбор и премиум-кейсы открыты всем бесплатно.</p>';
  if (!tg?.initData) return `${trial}<p class="note top-note">Купить пропуск можно внутри Telegram.</p>`;
  if (!state) return `${trial}<p class="status">${server.error ? 'Нет связи с сервером. Попробуй позже.' : 'Загружаем…'}</p>`;
  if (!state.price) return `${trial}<p class="note top-note">Продажа ещё не началась. Пока можно посмотреть награды.</p>`;
  return `${trial}
    <section class="card buy">
      <details><summary>Условия покупки</summary><ul>
        <li>Пропуск действует только на Сезон ${n}${cal.n ? `, осталось ${days(left)}` : ''}. Сам не продлевается.</li>
        <li>Открытые рамки, фоны и жетоны остаются навсегда.</li>
        <li>Это учебное приложение: пропуск не обещает прибыли.</li>
        <li>Если пропуск не открылся или работает неправильно, напиши ${esc(state.support)}: разберёмся или вернём Stars. Поддержка Telegram с этой покупкой помочь не сможет.</li>
      </ul></details>
      <label class="check"><input type="checkbox" data-agree${agreed ? ' checked' : ''}><span class="check-title">Принимаю условия покупки</span></label>
      <button class="btn btn-gold" data-buy${agreed ? '' : ' disabled'}>Купить за ${num(state.price)} ⭐</button>
    </section>`;
}

async function buyPass(n, button) {
  button.disabled = true;
  server.link = '';
  const ok = await callServer('buy');
  if (server.state?.passes?.includes(n)) return; // уже куплен на другом устройстве
  if (!ok || !server.link || !supports('6.1')) {
    showToast('Не получилось открыть оплату, попробуй позже', 'points', 3000);
    if (button.isConnected) button.disabled = false;
    return;
  }
  tg.openInvoice(server.link, async (status) => {
    if (status === 'paid' || status === 'pending') {
      // Подтверждение приходит на сервер отдельно, обычно за пару секунд.
      for (let i = 0; i < 8 && !server.state?.passes?.includes(n); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, i ? 1500 : 500));
        await callServer('state');
      }
      if (server.state?.passes?.includes(n)) {
        haptic('success');
        showToast(`Пропуск Сезона ${n} открыт!`, 'level', 3500);
        return;
      }
      showToast('Оплата обрабатывается. Пропуск откроется чуть позже сам', 'points', 5000);
    } else if (status === 'failed') showToast('Оплата не прошла', 'points', 3000);
    if (history.state?.view === 'pass') renderPass();
  });
}

async function setReport(on) {
  if (on && supports('6.9') && !(await new Promise((resolve) => tg.requestWriteAccess(resolve)))) {
    showToast('Без разрешения бот не сможет написать', 'points', 3000);
    return;
  }
  if (!(await callServer('report', { on, tz: -new Date().getTimezoneOffset() }))) {
    showToast('Нет связи с сервером, попробуй позже', 'points', 3000);
    return;
  }
  if (on) {
    pushed = '';
    sendDay();
  }
}

/* ---------- Профиль ----------
   Достижения не хранятся, а считаются из прогресса и записей сезона. Исключение — прошлые сезоны
   (seasonStore.meta.awards): их дни в облаке больше не сверяются. */

const BOT_URL = 'https://t.me/girotradingcourse_bot';
const SEEN_KEY = 'trading-course:awards-seen'; // только на устройстве: какие достижения уже видели в профиле

// Рисунок и фон медали, см. art.js.
const AWARD_LOOK = {
  bull5: ['bull1', 'green'], bull10: ['bull2', 'green'], bull15: ['bull3', 'green'],
  bear5: ['bear1', 'red'], bear10: ['bear2', 'red'], bear15: ['bear3', 'red'], market: ['market', 'violet'],
  streak3: ['flame3', 'ember'], streak7: ['flame7', 'ember'], streak14: ['flame14', 'ember'], streak30: ['flame30', 'ember'], phoenix: ['phoenix', 'violet'],
  start: ['peak', 'green'], honest: ['heart', 'night'], wait: ['hourglass', 'blue'], armor: ['glove', 'night'], keep: ['shield', 'green'],
  head: ['penguin', 'blue'], days20: ['anchor', 'blue'], sniper: ['target', 'night'], samurai: ['swords', 'night'], oracle: ['orb', 'violet'],
  lesson: ['book', 'blue'], patterns: ['candles', 'night'], trainer: ['puzzle', 'night'], course: ['cap', 'amber'],
};
// Рисунок и цвет звания.
const RANK_LOOK = {
  r1: ['sprout', 'blue'], r2: ['book', 'green'], r3: ['eye', 'violet'], r4: ['lens', 'blue'], r5: ['rook', 'gold'],
  r6: ['compass', 'green'], r7: ['crown', 'flame'], r8: ['gem', 'blue'], r9: ['knight', 'red'], r10: ['legend', 'gold'],
};
const medalOf = (a) => medal(...AWARD_LOOK[a.id], a.tier);
document.body.insertAdjacentHTML('beforeend', DEFS + REWARD_DEFS);

// Все достижения по группам: [название, подпись, [{ id, title, text, tier, value, goal, done }]].
function awardGroups() {
  const totals = seasonNow()?.totals || {};
  const got = S.seasonAwards(totals, seasonStore.meta.awards);
  const now = { ...totals, lords: S.lordsOf(got) };
  const award = (a, count) => ({ ...a, value: Math.min(count, a.goal), done: count >= a.goal });
  const season = (group) => S.AWARDS.filter((a) => a.group === group).map((a) => award(a, got.includes(a.id) ? a.goal : now[a.value] || 0));
  const passed = lessons.filter((l) => progress.items[l.id]).length;
  const learn = (id, tier, title, text, count, goal) => award({ id, tier, title, text, goal }, count);
  return [
    ['Быки и медведи', `Считаются закрытые сделки по плану, не больше ${S.AWARD_TRADES} лонгов и ${S.AWARD_TRADES} шортов в день. Прибыль не важна.`, season('hunt')],
    ['Огонь', '', season('fire')],
    ['Характер', '', season('will')],
    ['Обучение', '', [
      learn('lesson', 1, 'Первый урок', 'Пройти любой урок', passed, 1),
      ...(patterns ? [learn('patterns', 2, 'Острый глаз', 'Выучить все паттерны', patterns.cards.filter((c) => markOf(c.id) === 'learned').length, patterns.cards.length)] : []),
      ...(trainer ? [learn('trainer', 2, 'Точный расчёт', 'Верно решить все кейсы тренажёра', trainer.cases.filter((c) => isRight(c.id)).length, trainer.cases.length)] : []),
      learn('course', 3, 'Выпускник', 'Пройти весь курс', passed, lessons.length),
    ]],
  ];
}
const allAwards = () => awardGroups().flatMap(([, , list]) => list);
const earnedAwards = () => allAwards().filter((a) => a.done);

// Личный уровень тоже не хранится, а считается из всего прогресса.
function myRank() {
  const s = seasonNow();
  const seasons = seasonStore.meta.past.filter((p) => p.n !== s?.n).reduce((sum, p) => sum + p.points, s?.points || 0);
  const count = (items, test) => Object.values(items).filter(test).length;
  const xp = seasons
    + lessons.filter((l) => progress.items[l.id]).length * S.XP.lesson
    + count(patternProgress.items, (r) => r.mark === 'learned') * S.XP.card
    + Object.entries(caseProgress.items).filter(([id, r]) => r.score > 0 && !isExtra(id)).length * S.XP.case // премиум-кейсы опыта не дают
    + earnedAwards().reduce((sum, a) => sum + S.XP.award[a.tier], 0);
  return { ...S.rankOf(xp), xp };
}

let seenAwards = [];
try {
  const saved = parse(localStorage.getItem(SEEN_KEY));
  if (Array.isArray(saved)) seenAwards = saved;
} catch {
  // Хранилище недоступно: точка на аватаре просто появится снова.
}

let knownAwards = null; // что уже получено в этом запуске; null — данные ещё не загружены
let knownLevel = 0;
const rememberAwards = () => {
  if (!knownAwards) return;
  knownAwards = earnedAwards().map((a) => a.id);
  knownLevel = myRank().level;
};

// Вызывается после каждого действия человека: поздравляет с новыми достижениями.
function noticeAwards() {
  if (!knownAwards) return;
  const fresh = earnedAwards().filter((a) => !knownAwards.includes(a.id));
  const level = knownLevel;
  rememberAwards();
  newAwards.push(...fresh);
  if (knownLevel > level) newAwards.push(myRank());
  showNewAward();
}

// Окно с медалью. Лежит вне #app, как и меню: перерисовка экрана его не закрывает.
const awardBox = document.createElement('dialog');
awardBox.className = 'award-box';
awardBox.setAttribute('aria-labelledby', 'award-title');
document.body.append(awardBox);
const newAwards = []; // ждут показа, если получили сразу несколько
awardBox.addEventListener('close', () => {
  syncBackButton();
  showNewAward();
});
awardBox.addEventListener('click', (e) => {
  if (e.target === awardBox) awardBox.close();
});

function showNewAward() {
  if (awardBox.open || !newAwards.length) return;
  haptic('success');
  const next = newAwards.shift();
  if (next.prize) openPrize(next);
  else if (next.level) openLevel(next);
  else openAward(next, true);
}

function openLevel(r) {
  const [image, color] = RANK_LOOK[r.id];
  awardBox.innerHTML = `
    <div class="award-body c-${color} is-done is-new">
      <p class="award-new">Новый личный уровень!</p>
      <div class="award-medal">${picture(image)}</div>
      <p class="tier">Уровень ${r.level} из ${S.RANKS.length}</p>
      <h2 id="award-title">${r.title}</h2>
      <p>Открыта новая обложка профиля.</p>
      <button class="btn btn-gold" data-set-cover>Поставить на обложку</button>
      <button class="btn btn-soft" data-brag>Похвастаться</button>
      <button class="btn btn-plain" data-ok autofocus>Отлично</button>
    </div>`;
  bindAwardBox(r.id, `⭐ Мой уровень: ${r.level} из ${S.RANKS.length}, «${r.title}»`);
}

// Кнопки окна: id — что поставить на обложку, text — чем похвастаться.
function bindAwardBox(id, text) {
  awardBox.querySelector('[data-ok]').onclick = () => awardBox.close();
  const set = awardBox.querySelector('[data-set-cover]');
  if (set) set.onclick = () => {
    putMeta({ cover: { from: id } });
    awardBox.close();
    if (history.state?.view === 'profile') render();
  };
  const brag = awardBox.querySelector('[data-brag]');
  if (brag) brag.onclick = () => shareText(`${text}\n\nТоргую по своим правилам в «Сезоне дисциплины». Присоединяйся!`);
  awardBox.showModal();
  syncBackButton();
}

function openAward(a, isNew = false) {
  const legend = a.done && a.tier === 4;
  awardBox.innerHTML = `
    <div class="award-body c-${TIERS[a.tier].color} ${a.done ? 'is-done' : ''} ${isNew ? 'is-new' : ''}">
      ${isNew ? '<p class="award-new">Новая награда!</p>' : ''}
      <div class="award-medal">${medalOf(a)}</div>
      <p class="tier">${TIERS[a.tier].name}</p>
      <h2 id="award-title">${a.title}</h2>
      <p>${a.text}</p>
      ${a.done ? '' : `<div class="award-left"><p class="hint">${a.value} из ${a.goal}</p><span class="bar" aria-hidden="true"><span style="width:${(a.value / a.goal) * 100}%"></span></span></div>`}
      ${a.tier === 4 && !a.done ? '<p class="hint">Эту награду можно будет поставить на обложку профиля.</p>' : ''}
      ${legend ? '<button class="btn btn-gold" data-set-cover>Поставить на обложку</button>' : ''}
      ${a.done ? '<button class="btn btn-soft" data-brag>Похвастаться</button>' : ''}
      <button class="btn ${isNew && !legend ? '' : 'btn-plain'}" data-ok autofocus>${isNew ? 'Отлично' : 'Закрыть'}</button>
    </div>`;
  bindAwardBox(a.id, `🏆 Моя награда: «${a.title}»\n${TIERS[a.tier].name}. ${a.text}`);
}

// Открывает в Telegram выбор чата с готовым текстом и ссылкой на бота.
function shareText(text) {
  const url = `https://t.me/share/url?url=${encodeURIComponent(`${BOT_URL}?start=friend`)}&text=${encodeURIComponent(text)}`;
  if (tg) tg.openTelegramLink(url);
  else window.open(url, '_blank', 'noopener');
}

const tgUser = () => tg?.initDataUnsafe?.user;
const userName = () => tgUser()?.first_name || 'Трейдер';
// Буква или силуэт лежит под фото и виден, если фото нет или оно не загрузилось.
function avatarHtml() {
  const user = tgUser();
  const letter = user?.first_name && [...user.first_name][0].toUpperCase();
  const photo = /^https:/.test(user?.photo_url || '') ? `<img src="${esc(user.photo_url)}" alt="" referrerpolicy="no-referrer">` : '';
  return `<span class="avatar" data-me aria-hidden="true">${letter ? esc(letter) : `<svg viewBox="0 0 24 24">${ICONS.user}</svg>`}${photo}</span>`;
}
app.addEventListener('error', (e) => {
  if (e.target.matches?.('.avatar img')) e.target.remove();
}, true);

function profileButton() {
  const fresh = earnedAwards().some((a) => !seenAwards.includes(a.id));
  return `<button class="profile-btn" data-profile aria-label="Профиль${fresh ? ', есть новое достижение' : ''}">${framed(avatarHtml(), myWear())}<span class="level-badge" aria-hidden="true">${myRank().level}</span>${fresh ? '<span class="dot"></span>' : ''}</button>`;
}

// Telegram подключается уже после первого показа, тогда подставляем имя и фото.
function showUser() {
  app.querySelectorAll('.avatar[data-me]').forEach((el) => { el.outerHTML = avatarHtml(); });
  const name = app.querySelector('[data-name]');
  if (name) name.textContent = userName();
}

function awardHtml(a) {
  const fresh = a.done && !seenAwards.includes(a.id);
  return `<li><button class="award c-${TIERS[a.tier].color} ${a.done ? 'is-done' : ''}" data-award="${a.id}">
    ${medalOf(a)}
    <span class="award-name">${a.title}</span>
    <span class="sr-only">${TIERS[a.tier].name} награда,</span>
    ${a.done ? `<span class="award-state">${fresh ? 'Новое!' : '✓ Получено'}</span>`
      : `<span class="award-state">${a.value} из ${a.goal}</span><span class="bar" aria-hidden="true"><span style="width:${(a.value / a.goal) * 100}%"></span></span>`}
  </button></li>`;
}

// Незакрытая награда, до которой осталась меньшая доля пути.
const nearestAward = (all) => all.filter((a) => !a.done).sort((a, b) => b.value / b.goal - a.value / a.goal || a.tier - b.tier || a.goal - b.goal)[0];

function renderProfile() {
  const s = seasonNow();
  const { past, cover } = seasonStore.meta;
  const rank = myRank();
  const best = Math.max(s?.best || 0, ...past.map((p) => p.best));
  const groups = awardGroups();
  const all = groups.flatMap(([, , list]) => list);
  const got = all.filter((a) => a.done).length;
  const near = nearestAward(all);
  const wear = myWear();
  const back = myBack();
  const places = server.state?.places || [];
  const older = past.filter((p) => p.n !== s?.n).reverse();
  // Обложки: звания по уровням и полученные легендарные награды.
  const cards = [
    ...S.RANKS.map(({ id, title }, i) => ({ from: id, title, open: i < rank.level, color: RANK_LOOK[id][1], image: picture(RANK_LOOK[id][0]), note: `Уровень ${i + 1}` })),
    ...all.filter((a) => a.done && a.tier === 4).map((a) => ({ from: a.id, title: a.title, open: true, color: 'gold', image: medalOf(a), note: 'Награда' })),
  ];
  // Пока обложку не выбрали, на ней звание текущего уровня.
  const current = cards.find((c) => c.open && c.from === cover?.from) || cards.find((c) => c.from === rank.id);

  app.innerHTML = `
    ${backButton('Назад')}
    <section class="cover card c-${back ? 'gold has-backdrop' : current.color} ${wear ? 'has-frame' : ''}">
      ${back}
      <div class="cover-face">${framed(avatarHtml(), wear)}${wear ? '' : `<span class="cover-badge">${current.image}</span>`}</div>
      <h1 tabindex="-1" data-name>${esc(userName())}</h1>
      <p class="level-title">${current.title}</p>
      ${wear?.place ? `<p class="cup-line">🏆 ${wear.place} место, Сезон ${wear.season}</p>` : ''}
      <div class="cover-rank"><p>Личный уровень <b>${rank.level} из ${S.RANKS.length}</b></p>${rankBar(rank)}</div>
      ${s ? `<p class="hint">${S.seasonName(s.n)}: ступень ${s.step} из ${S.STEPS}, ${pts(s.points)}</p>` : ''}
      <dl class="stats">
        <div><dt>Серия</dt><dd>${s?.streak || 0}</dd></div>
        <div><dt>Рекорд</dt><dd>${best}</dd></div>
        <div><dt>Награды</dt><dd>${got}/${all.length}</dd></div>
      </dl>
    </section>
    ${s ? '<button class="btn" data-share>Поделиться успехами</button><p class="hint share-hint">В сообщении будут серия, уровень и число наград. Сделок и сумм там нет.</p>'
      : '<button class="btn" data-start>Начать сезон</button>'}

    ${near ? `<button class="near card c-${TIERS[near.tier].color}" data-award="${near.id}">
      ${medalOf(near)}
      <span>
        <span class="near-label">Ближайшая награда</span>
        <span class="lesson-title">${near.title}</span>
        <span class="hint">${near.text}</span>
        <span class="near-bar"><span class="bar" aria-hidden="true"><span style="width:${(near.value / near.goal) * 100}%"></span></span>${near.value} из ${near.goal}</span>
      </span>
    </button>` : ''}

    <section class="season-block">
      <h2>Кубки сезонов</h2>
      ${places.length ? `${places.some((p) => p.place <= 3) ? '<p class="hint block-hint">Нажми на кубок, чтобы надеть или снять рамку и фон этого сезона.</p>' : ''}${cupsHtml(places)}` : '<button class="btn btn-soft" data-to-top>Пока пусто. Посмотреть топ и награды</button>'}
    </section>
    ${collectionHtml()}
    ${reminderHtml()}

    <section class="season-block">
      <h2>Обложки</h2>
      <p class="hint block-hint">Открываются с личным уровнем, а легендарные награды добавляются сюда сами. Нажми на открытую, чтобы поставить её в профиль.</p>
      <p class="hint block-hint">Опыт для уровня дают очки сезонов, уроки, паттерны, кейсы и награды. С новым сезоном он не сбрасывается.</p>
      <div class="ranks">
        ${cards.map((c) => `<button class="rank-card card c-${c.color}" data-cover="${c.from}" ${c.open ? `aria-pressed="${c === current}"` : 'disabled'}>
            ${c.image}
            <span class="rank-name">${c.title}</span>
            <span class="hint">${c.open ? '' : '🔒 '}${c.note}</span>
          </button>`).join('')}
      </div>
    </section>

    <h2 class="awards-title">Награды</h2>
    <p class="tiers">${Object.values(TIERS).map((t) => `<span class="c-${t.color}">${t.name}</span>`).join('')}</p>
    ${groups.map(([name, note, list]) => `
      <section class="season-block">
        <h2>${name} <span class="today-points">${list.filter((a) => a.done).length} из ${list.length}</span></h2>
        ${note ? `<p class="hint block-hint">${note}</p>` : ''}
        <ul class="awards">${list.map(awardHtml).join('')}</ul>
      </section>`).join('')}

    ${older.length ? `<section class="season-block">
      <h2>Прошлые сезоны</h2>
      <ul class="tasks card past">
        ${older.map((p) => {
          const step = S.stepOf(p.points);
          return `<li>${icon('season', stepColor(step))}
            <span>${S.seasonName(p.n)}<span class="hint">С ${shortDay(p.date)}.${p.date.slice(0, 4)}, ступень ${step} из ${S.STEPS}${p.best ? `, рекорд ${days(p.best)}` : ''}</span></span>
            <span class="task-points">${pts(p.points)}</span></li>`;
        }).join('')}
      </ul>
    </section>` : ''}`;

  app.querySelectorAll('[data-award]').forEach((btn) => {
    btn.onclick = () => openAward(all.find((a) => a.id === btn.dataset.award));
  });
  bindBack();
  app.querySelectorAll('[data-cover]').forEach((btn) => {
    btn.onclick = () => {
      const { scrollY } = window;
      putMeta({ cover: { from: btn.dataset.cover } });
      renderProfile();
      window.scrollTo(0, scrollY);
      app.querySelector(`[data-cover="${btn.dataset.cover}"]`).focus({ preventScroll: true });
    };
  });
  const toTop = app.querySelector('[data-to-top]');
  if (toTop) toTop.onclick = () => go({ tab: 'top' });
  app.querySelectorAll('[data-wear]').forEach((btn) => {
    btn.onclick = () => callServer('wear', { season: btn.getAttribute('aria-pressed') === 'true' ? 0 : Number(btn.dataset.wear) });
  });
  bindDress();
  const toPass = app.querySelector('[data-to-pass]');
  if (toPass) toPass.onclick = () => go({ view: 'pass' });
  const remind = app.querySelector('[data-remind]');
  if (remind) remind.onclick = () => setReminder(!server.state.remind, server.state.hour);
  app.querySelectorAll('[name=hour]').forEach((input) => {
    input.onchange = () => setReminder(true, Number(input.value));
  });
  const begin = app.querySelector('[data-start]');
  if (begin) begin.onclick = () => go(null);
  const share = app.querySelector('[data-share]');
  if (share) share.onclick = () => {
    const text = `🔥 Серия: ${days(s.streak)}\nУровень ${rank.level} из ${S.RANKS.length}, «${rank.title}»\nСтупень сезона: ${s.step} из ${S.STEPS}\nНаграды: ${got} из ${all.length}\n\nТоргую по своим правилам в «Сезоне дисциплины». Присоединяйся!`;
    shareText(text);
  };

  seenAwards = [...new Set([...seenAwards, ...all.filter((a) => a.done).map((a) => a.id)])];
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(seenAwards));
  } catch {
    // См. чтение выше.
  }
}

/* ---------- Навигация ----------
   Экран хранится в history.state, а не в адресе: в hash Telegram передаёт свои параметры.
   Внизу истории лежит раздел (null — главная с сезоном, { tab } — остальные), над ним один экран.
   Поэтому «Назад» ведёт в раздел. Исключение — карточка, открытая из теста (push): из неё
   «Назад» возвращает в тест. Вторая — вкладка, открытая кнопкой из урока (fromLesson):
   из неё «Назад» возвращает в урок. Третья — урок, открытый из кейса (from: 'case'). */

const PATTERN_VIEWS = ['card', 'test', 'result'];

// Раздел, которому принадлежит внутренний экран.
const viewSection = (view) => {
  if (PATTERN_VIEWS.includes(view)) return 'patterns';
  if (view === 'case' || view === 'extra') return 'trainer';
  if (view === 'binance' || view === 'b-trade') return 'journal';
  return !view || view === 'profile' || view === 'pass' || view.startsWith('s-') ? 'season' : 'course';
};

function go(state, { push = false } = {}) {
  if (history.state?.view && !push) history.replaceState(state, '');
  else history.pushState(state, '');
  render();
}

// Открытое поверх экрана окно: награда или меню.
const openDialog = () => [awardBox, menu].find((d) => d.open);

const canGoBack = () => Boolean(history.state?.view || history.state?.fromLesson);

function goBack() {
  if (openDialog()) {
    openDialog().close();
    return;
  }
  if (!canGoBack()) return;
  const { view } = history.state;
  if (history.length > 1) {
    history.back(); // экран перерисует popstate
  } else {
    // Вкладку восстановили сразу на внутреннем экране, и возвращаться в истории некуда.
    history.replaceState(sectionState(viewSection(view)), '');
    render();
  }
}

function renderRoot() {
  const { view, tab = viewSection(view) } = history.state || {};
  if (tab === 'tools') renderTools();
  else if (tab === 'top') renderTop();
  else if (tab === 'journal') renderJournal();
  else if (tab === 'glossary') renderGlossary();
  else if (tab === 'trainer') renderTrainer();
  else if (tab === 'patterns') renderPatterns();
  else if (tab === 'course') renderHome();
  else renderSeason();
}

function render() {
  if (menu.open) menu.close();
  planPromo();
  const state = history.state || {};
  const { view, id } = state;

  if (view === 'profile') {
    renderProfile();
  } else if (view === 'pass') {
    renderPass();
  } else if (view === 'binance') {
    renderBinance();
  } else if (view === 'b-trade') {
    (bin.trades[id] ? () => renderBinTrade(bin.trades[id]) : renderRoot)();
  } else if (view === 'extra') {
    (extraScreen(state) || renderRoot)();
  } else if (PATTERN_VIEWS.includes(view)) {
    (patternScreen(state) || renderRoot)();
  } else if (view === 'case') {
    (caseScreen(state) || renderRoot)();
  } else if (view && viewSection(view) === 'season') {
    (seasonScreen(state) || renderRoot)();
  } else {
    const lesson = lessons.find((l) => l.id === id);
    if (lesson && view === 'done' && progress.items[id]) renderDone(lesson);
    else if (lesson && view) renderLesson(lesson);
    else renderRoot();
  }

  window.scrollTo(0, state.scroll || 0);
  app.querySelector('h1').focus({ preventScroll: true });
  syncBackButton();
}

/* ---------- Telegram ---------- */

const supports = (version) => Boolean(tg?.isVersionAtLeast(version));

function syncBackButton() {
  if (!supports('6.1')) return;
  if (canGoBack() || openDialog()) tg.BackButton.show();
  else tg.BackButton.hide();
}

function haptic(type) {
  if (supports('6.1')) tg.HapticFeedback.notificationOccurred(type);
}

function ask(message) {
  if (supports('6.2')) return new Promise((resolve) => tg.showConfirm(message, resolve));
  return Promise.resolve(window.confirm(message));
}

// SDK подключаем только внутри Telegram: в браузере курс работает без внешних запросов.
function insideTelegram() {
  if (location.hash.includes('tgWebApp') || window.TelegramWebviewProxy) return true;
  try {
    // SDK запоминает параметры запуска: они нужны, если после перезагрузки hash пропал.
    return (sessionStorage.getItem('__telegram__initParams') || '').includes('tgWebApp');
  } catch {
    return false;
  }
}

function connectTelegram() {
  if (!insideTelegram()) return;
  const script = document.createElement('script');
  script.src = 'https://telegram.org/js/telegram-web-app.js';
  script.onload = () => {
    tg = window.Telegram?.WebApp;
    if (!tg) return;
    const applyTheme = () => {
      document.documentElement.dataset.theme = tg.colorScheme;
      // Тёмный Telegram обычно синеватый, поэтому шапку красим в чёрный фон курса.
      const bg = tg.colorScheme === 'dark' ? '#0a0a0a' : 'secondary_bg_color';
      if (supports('6.1')) tg.setBackgroundColor(bg);
      if (supports('6.9')) tg.setHeaderColor(bg);
      if (supports('7.10')) tg.setBottomBarColor(bg);
    };
    applyTheme();
    tg.onEvent('themeChanged', applyTheme);
    if (supports('6.1')) {
      document.documentElement.classList.add('in-telegram');
      tg.BackButton.onClick(goBack);
    }
    tg.ready();
    tg.expand();
    showUser();
    callServer('state').then(() => {
      pushDay();
      startBinance();
    });
    syncBackButton();
    syncCloud();
    // Вернулись в приложение: за это время могли пройти урок на другом устройстве.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      syncCloud();
      syncBinance();
    });
  };
  document.head.append(script);
}

/* ---------- Запуск ---------- */

async function loadJson(name) {
  const response = await fetch(new URL(name, import.meta.url), { cache: 'no-cache' });
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  return response.json();
}

async function start() {
  connectTelegram();
  try {
    // Без карточек, словаря и кейсов курс всё равно должен открыться, поэтому их ошибки не критичны.
    const optional = (name) => loadJson(name).catch((error) => {
      console.warn(error);
      return null;
    });
    const extra = Promise.all([optional('./patterns.json'), optional('./glossary.json'), optional('./cases.json'), optional('./season.json'), optional('./extra.json')]);
    ({ course, lessons } = await loadJson('./lessons.json'));
    [patterns, glossary, trainer, dailyCases, extraCases] = await extra;
    dailyCases = dailyCases?.cases || null;
    extraCases = extraCases?.cases || null;
    knownAwards = [];
    rememberAwards();
    window.addEventListener('popstate', render);
    render();
  } catch (error) {
    console.error(error);
    app.innerHTML = '<p class="status">Не удалось загрузить приложение. Проверь интернет и открой его ещё раз.</p>';
  }
}

start();
