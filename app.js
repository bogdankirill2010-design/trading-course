const CLOUD_TIMEOUT = 10000;
const app = document.getElementById('app');

let course;
let lessons = [];
let patterns = null; // { title, subtitle, cards, quiz } или null, если файл не загрузился
let glossary = null; // { title, subtitle, groups } или null, если файл не загрузился
let trainer = null; // { title, subtitle, cases } или null, если файл не загрузился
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
          // Открытый урок, тест, словарь и калькулятор не перерисовываем, чтобы не потерять ввод.
          if (lessons.length && !history.state?.view && !['tools', 'glossary'].includes(history.state?.tab)) renderRoot();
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
   Раздел хранится в history.state.tab, для основного курса состояние пустое (null). */

const sectionState = (id) => (id === 'course' ? null : { tab: id });

function openSection(id) {
  history.replaceState(sectionState(id), '');
  render();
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
  </header>`;

function bindHeader() {
  app.querySelector('[data-menu]').onclick = openMenu;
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
  const tab = history.state?.tab || 'course';
  const current = tab === 'patterns' ? 'course' : tab; // паттерны — вкладка основного курса
  const passed = lessons.filter((l) => progress.items[l.id]).length;
  const learned = patterns?.cards.filter((c) => markOf(c.id) === 'learned').length;
  const solved = trainer?.cases.filter((c) => caseProgress.items[c.id]).length;
  const sections = [
    ['course', 'Основной курс', `Уроки: ${passed} из ${lessons.length}${patterns ? `, паттерны: ${learned} из ${patterns.cards.length}` : ''}`],
    ['trainer', 'Тренажёр', trainer ? `Решено кейсов: ${solved} из ${trainer.cases.length}` : 'Учебные ситуации'],
    ['glossary', 'Словарь', 'Все термины курса'],
    ['tools', 'Инструменты', 'Калькулятор и чек-лист'],
  ];

  menu.innerHTML = `
    <div class="menu-body">
      <div class="menu-head">
        <p>Разделы</p>
        <button class="menu-btn" data-close aria-label="Закрыть меню">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
        </button>
      </div>
      <nav aria-label="Разделы">
        ${sections.map(([id, name, note]) => `
          <button class="menu-item" data-section="${id}"${id === current ? ' aria-current="page"' : ''}>
            <span>${name}</span>
            <span class="hint">${note}</span>
          </button>`).join('')}
      </nav>
    </div>`;

  menu.querySelector('[data-close]').onclick = () => menu.close();
  menu.querySelectorAll('[data-section]').forEach((btn) => {
    btn.onclick = () => {
      menu.close();
      // С вкладки «Паттерны» пункт «Основной курс» ведёт к урокам.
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

    <p class="disclaimer">${esc(course.disclaimer)}</p>
    ${solved.length ? '<button class="btn btn-plain reset" data-reset>Сбросить прогресс тренажёра</button>' : ''}`;

  bindHeader();
  const start = app.querySelector('[data-start]');
  if (start) start.onclick = () => go({ view: 'case', id: next.id });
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

/* ---------- Навигация ----------
   Экран хранится в history.state, а не в адресе: в hash Telegram передаёт свои параметры.
   Внизу истории лежит раздел (null — курс, { tab } — остальные), над ним один экран.
   Поэтому «Назад» ведёт в раздел. Исключение — карточка, открытая из теста (push): из неё
   «Назад» возвращает в тест. Вторая — вкладка, открытая кнопкой из урока (fromLesson):
   из неё «Назад» возвращает в урок. Третья — урок, открытый из кейса (from: 'case'). */

const PATTERN_VIEWS = ['card', 'test', 'result'];

// Раздел, которому принадлежит внутренний экран.
const viewSection = (view) => (PATTERN_VIEWS.includes(view) ? 'patterns' : view === 'case' ? 'trainer' : 'course');

function go(state, { push = false } = {}) {
  if (history.state?.view && !push) history.replaceState(state, '');
  else history.pushState(state, '');
  render();
}

const canGoBack = () => Boolean(history.state?.view || history.state?.fromLesson);

function goBack() {
  if (menu.open) {
    menu.close();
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
  else if (tab === 'glossary') renderGlossary();
  else if (tab === 'trainer') renderTrainer();
  else if (tab === 'patterns') renderPatterns();
  else renderHome();
}

function render() {
  if (menu.open) menu.close();
  const state = history.state || {};
  const { view, id } = state;

  if (PATTERN_VIEWS.includes(view)) {
    (patternScreen(state) || renderRoot)();
  } else if (view === 'case') {
    (caseScreen(state) || renderRoot)();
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
  if (canGoBack() || menu.open) tg.BackButton.show();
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
    syncBackButton();
    syncCloud();
    // Вернулись в приложение: за это время могли пройти урок на другом устройстве.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) syncCloud();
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
    const extra = Promise.all([optional('./patterns.json'), optional('./glossary.json'), optional('./cases.json')]);
    ({ course, lessons } = await loadJson('./lessons.json'));
    [patterns, glossary, trainer] = await extra;
    document.title = course.title;
    window.addEventListener('popstate', render);
    render();
  } catch (error) {
    console.error(error);
    app.innerHTML = '<p class="status">Не удалось загрузить уроки. Проверь интернет и открой курс ещё раз.</p>';
  }
}

start();
