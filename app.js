const STORAGE_KEY = 'trading-course:progress';
const RESET_KEY = 'trading-course:reset-at';
const CLOUD_KEY = 'progress'; // в CloudStorage двоеточие в ключах запрещено
const CLOUD_TIMEOUT = 10000;
const app = document.getElementById('app');

let course;
let lessons = [];
let tg = null; // Telegram.WebApp, если приложение открыто внутри Telegram

/* ---------- Прогресс: { [id урока]: { score, total, at } } ----------
   at — когда урок пройден. У записей из первой версии его нет, это считается нулём.
   resetAt — когда прогресс сбросили: всё, что пройдено раньше, больше не учитывается. */

let progress = {};
let resetAt = 0;
loadProgress();

function parse(json) {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

// Оставляет только корректные записи: данные из хранилища могут быть повреждены.
function cleanLessons(raw) {
  const result = {};
  if (!raw || typeof raw !== 'object') return result;
  for (const [id, r] of Object.entries(raw)) {
    if (Number.isFinite(r?.score) && Number.isFinite(r?.total)) {
      result[id] = { score: r.score, total: r.total, at: Number(r.at) || 0 };
    }
  }
  return result;
}

function loadProgress() {
  try {
    progress = cleanLessons(parse(localStorage.getItem(STORAGE_KEY)));
    resetAt = Number(localStorage.getItem(RESET_KEY)) || 0;
  } catch {
    // Хранилище недоступно (приватный режим): прогресс живёт до закрытия страницы.
  }
}

function saveLocal() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
    if (resetAt) localStorage.setItem(RESET_KEY, String(resetAt));
  } catch {
    // См. loadProgress.
  }
}

function saveProgress() {
  saveLocal();
  syncCloud();
}

// Урок пройден, если он пройден хотя бы на одном устройстве. Результат берём лучший.
function mergeProgress(a, b) {
  const merged = { resetAt: Math.max(a.resetAt, b.resetAt), lessons: {} };
  for (const id of new Set([...Object.keys(a.lessons), ...Object.keys(b.lessons)])) {
    const results = [a.lessons[id], b.lessons[id]]
      .filter((r) => r && (!merged.resetAt || r.at > merged.resetAt));
    if (!results.length) continue;
    const best = results.reduce((x, y) => (y.score > x.score ? y : x));
    merged.lessons[id] = { ...best, at: Math.max(...results.map((r) => r.at)) };
  }
  return merged;
}

const sameProgress = (a, b) => {
  const ids = Object.keys(a.lessons);
  return a.resetAt === b.resetAt
    && ids.length === Object.keys(b.lessons).length
    && ids.every((id) => {
      const [x, y] = [a.lessons[id], b.lessons[id]];
      return y && x.score === y.score && x.total === y.total && x.at === y.at;
    });
};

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

let syncing = false;
let syncAgain = false;

// Всегда сначала читаем облако и объединяем, чтобы не затереть уроки с другого устройства.
// При любой ошибке прогресс остаётся в localStorage и уйдёт в облако в следующий раз.
async function syncCloud() {
  if (!supports('6.9') || !tg.CloudStorage) return;
  if (syncing) {
    syncAgain = true;
    return;
  }
  syncing = true;
  try {
    do {
      syncAgain = false;
      const saved = parse(await cloudCall('getItem', CLOUD_KEY));
      const cloud = { resetAt: Number(saved?.resetAt) || 0, lessons: cleanLessons(saved?.lessons) };
      const local = { resetAt, lessons: progress };
      const merged = mergeProgress(local, cloud);

      if (!sameProgress(merged, local)) {
        ({ resetAt, lessons: progress } = merged);
        saveLocal();
        // Открытый урок не перерисовываем, чтобы не потерять ответы.
        if (lessons.length && !history.state?.view) renderHome();
      }
      if (!sameProgress(merged, cloud)) {
        await cloudCall('setItem', CLOUD_KEY, JSON.stringify(merged));
      }
    } while (syncAgain);
  } catch (error) {
    console.warn('Облако Telegram недоступно, прогресс сохранён на устройстве:', error.message);
  } finally {
    syncing = false;
  }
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

function chartBlock({ candles, zones = [], lines = [], segments = [], labels = [], caption = '' }) {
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
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(caption || 'График')}">${zoneSvg}${lineSvg}${candleSvg}${segmentSvg}${labelSvg}</svg>
    ${caption ? `<figcaption>${rich(caption)}</figcaption>` : ''}
  </figure>`;
}

/* ---------- Экраны ---------- */

function renderHome() {
  const doneCount = lessons.filter((l) => progress[l.id]).length;
  const percent = Math.round((doneCount / lessons.length) * 100);
  const next = lessons.find((l) => !progress[l.id]);

  app.innerHTML = `
    <h1 tabindex="-1">${esc(course.title)}</h1>
    <p class="lead">${esc(course.subtitle)}</p>

    <section class="progress card">
      <div class="progress-top">
        <span>${next ? `Пройдено ${doneCount} из ${lessons.length}` : 'Курс пройден'}</span>
        <span>${percent}%</span>
      </div>
      <div class="bar" role="progressbar" aria-label="Прогресс курса" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}">
        <span style="width:${percent}%"></span>
      </div>
      ${next ? `<button class="btn" data-open="${esc(next.id)}">${doneCount ? `Продолжить: урок ${lessons.indexOf(next) + 1}` : 'Начать первый урок'}</button>` : ''}
    </section>

    <ol class="lessons card">
      ${lessons.map((l, i) => {
        const result = progress[l.id];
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

  app.querySelectorAll('[data-open]').forEach((btn) => {
    btn.onclick = () => go({ view: 'lesson', id: btn.dataset.open });
  });
  const reset = app.querySelector('[data-reset]');
  if (reset) reset.onclick = async () => {
    if (!(await ask('Сбросить прогресс по всем урокам?'))) return;
    progress = {};
    resetAt = Date.now();
    saveProgress();
    render();
  };
}

function renderLesson(lesson) {
  const index = lessons.indexOf(lesson);
  const answers = new Array(lesson.quiz.length).fill(null); // true / false после ответа

  app.innerHTML = `
    <button class="back" data-back>‹ Все уроки</button>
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
      ${lesson.quiz.map((q, qi) => `
        <div class="question card" data-q="${qi}">
          <p class="hint">Вопрос ${qi + 1} из ${lesson.quiz.length}</p>
          <h3 id="q${qi}">${rich(q.question)}</h3>
          <div class="options" role="group" aria-labelledby="q${qi}">
            ${q.options.map((o) => `<button class="option"><span>${rich(o.text)}</span></button>`).join('')}
          </div>
          <div class="why" aria-live="polite"></div>
        </div>`).join('')}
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
    finish.disabled = n > 0 && !progress[lesson.id];
    left.textContent = finish.disabled
      ? `Осталось ответить на ${n} ${plural(n, 'вопрос', 'вопроса', 'вопросов')}`
      : '';
  }

  app.querySelectorAll('.question').forEach((box, qi) => {
    const { options } = lesson.quiz[qi];
    const buttons = [...box.querySelectorAll('.option')];
    buttons.forEach((btn, oi) => {
      btn.onclick = () => {
        const picked = options[oi];
        const right = options.find((o) => o.correct);
        const ok = picked === right;
        answers[qi] = ok;

        buttons.forEach((b, i) => {
          b.disabled = true;
          if (options[i] === right) b.classList.add('right');
        });
        if (!ok) btn.classList.add('wrong');

        box.querySelector('.why').innerHTML = ok
          ? `<p><b class="good">Верно.</b> ${rich(picked.why)}</p>`
          : `<p><b class="bad">Не совсем.</b> ${rich(picked.why)}</p>
             <p><b class="good">Правильный ответ: ${rich(right.text)}.</b> ${rich(right.why)}</p>`;

        haptic(ok ? 'success' : 'error');
        updateFinish();
      };
    });
  });

  finish.onclick = () => {
    if (!answers.includes(null)) {
      const score = answers.filter(Boolean).length;
      const best = progress[lesson.id]?.score ?? 0;
      progress[lesson.id] = { score: Math.min(Math.max(score, best), answers.length), total: answers.length, at: Date.now() };
      saveProgress();
    }
    go({ view: 'done', id: lesson.id });
  };
  app.querySelector('[data-back]').onclick = goHome;
  updateFinish();
}

function renderDone(lesson) {
  const { score, total } = progress[lesson.id];
  const index = lessons.indexOf(lesson);
  // Сначала следующий непройденный урок по порядку, затем пропущенные в начале.
  const next = [...lessons.slice(index + 1), ...lessons.slice(0, index)].find((l) => !progress[l.id]);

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
        <button class="btn btn-plain" data-home>К списку уроков</button>`
      : `<div class="next card">
          <p>База у тебя есть. Дальше полезнее всего практика на демо-счёте и дневник сделок.</p>
        </div>
        <button class="btn" data-home>К списку уроков</button>`}
      <p class="disclaimer">${esc(course.disclaimer)}</p>
    </section>`;

  if (next) app.querySelector('[data-next]').onclick = () => go({ view: 'lesson', id: next.id });
  app.querySelector('[data-home]').onclick = goHome;
}

/* ---------- Навигация ----------
   Экран хранится в history.state, а не в адресе: в hash Telegram передаёт свои параметры.
   В истории всегда максимум два шага (список → урок), поэтому «Назад» ведёт к списку. */

function go(state) {
  if (history.state?.view) history.replaceState(state, '');
  else history.pushState(state, '');
  render();
}

function goHome() {
  if (!history.state?.view) return;
  if (history.length > 1) {
    history.back(); // экран перерисует popstate
  } else {
    // Вкладку восстановили сразу на уроке, и возвращаться в истории некуда.
    history.replaceState(null, '');
    render();
  }
}

function render() {
  const { view, id } = history.state || {};
  const lesson = lessons.find((l) => l.id === id);

  if (lesson && view === 'done' && progress[id]) renderDone(lesson);
  else if (lesson && view) renderLesson(lesson);
  else renderHome();

  window.scrollTo(0, 0);
  app.querySelector('h1').focus({ preventScroll: true });
  syncBackButton();
}

/* ---------- Telegram ---------- */

const supports = (version) => Boolean(tg?.isVersionAtLeast(version));

function syncBackButton() {
  if (!supports('6.1')) return;
  if (history.state?.view) tg.BackButton.show();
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
      tg.BackButton.onClick(goHome);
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

async function start() {
  connectTelegram();
  try {
    const response = await fetch(new URL('./lessons.json', import.meta.url), { cache: 'no-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    ({ course, lessons } = await response.json());
    document.title = course.title;
    window.addEventListener('popstate', render);
    render();
  } catch (error) {
    console.error(error);
    app.innerHTML = '<p class="status">Не удалось загрузить уроки. Проверь интернет и открой курс ещё раз.</p>';
  }
}

start();
