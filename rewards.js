/* Награды топа: рамка аватара, фон профиля и значок. У каждого сезона своя тема, дальше они идут по кругу.
   Рисунки опираются на общие градиенты из art.js (m-gold, m-silver, m-bronze). */

// piece — узор вокруг рамки: растёт из точки (0,0) вверх, высота около 20.
const THEMES = [
  {
    id: 'ice', name: 'Ледяной', colors: ['#f2fdff', '#6fd3ff', '#1c6fd1'], back: ['#17539b', '#0a1c3c', '#060d1c'], glow: '#8fe3ff',
    piece: '<path d="M-5 2L-3.5-11 0-20 3.5-11 5 2z" fill="url(#t-ice)"/><path d="M0-20L-1 2-5 2-3.5-11z" fill="#fff" opacity=".45"/>',
    flake: '<path d="M0-10V10M-8.7-5L8.7 5M-8.7 5L8.7-5M-2.5-8L0-5.5 2.5-8M-2.5 8L0 5.5 2.5 8" fill="none" stroke="#dff6ff" stroke-width="1.5" stroke-linecap="round"/>',
  },
  {
    id: 'fire', name: 'Огненный', colors: ['#fff0a0', '#ff8a2a', '#d3201a'], back: ['#8a2c0e', '#34100a', '#120605'], glow: '#ffa24a',
    piece: '<path d="M-5.5 2C-8-6-2-9-2.5-20 4-14 7-7 5.5 2z" fill="url(#t-fire)"/><path d="M-2.5 2C-4-3-1-6-1-11 2-7 3.5-3 2.5 2z" fill="#fff2a8" opacity=".85"/>',
    flake: '<path d="M0-9C1-3 6-2 5 4A5 5 0 0 1-5 4C-6-1-1-3 0-9z" fill="#ffb347"/>',
  },
  {
    id: 'sakura', name: 'Цветущий', colors: ['#fff0f7', '#ff9cc7', '#c03a7e'], back: ['#7d2a5e', '#2f1030', '#140714'], glow: '#ffb3d6',
    piece: '<path d="M0 2C-9-4-8-14-2.5-19L0-16.5 2.5-19C8-14 9-4 0 2z" fill="url(#t-sakura)"/><path d="M0 1V-9" stroke="#c03a7e" stroke-width="1" opacity=".6"/>',
    flake: '<path d="M0 6C-7 2-6-6-1.8-9L0-7 1.8-9C6-6 7 2 0 6z" fill="#ffc0dc"/>',
  },
  {
    id: 'storm', name: 'Грозовой', colors: ['#f4e9ff', '#a77bff', '#4b1fc0'], back: ['#3c2a94', '#160f3c', '#090618'], glow: '#c3a4ff',
    piece: '<path d="M-3 2L-6-9H-1.500L-3-20 6-6H1.500L4 2z" fill="url(#t-storm)"/>',
    flake: '<path d="M2-10L-5 1H0L-2 10 5-2H0z" fill="#d7c2ff"/>',
  },
];
export const themeOf = (season) => THEMES[(Math.max(season, 1) - 1) % THEMES.length];

const METALS = { 1: 'gold', 2: 'silver', 3: 'bronze' };
const point = (angle, r) => [60 + r * Math.sin(angle), 60 - r * Math.cos(angle)].map((v) => v.toFixed(1));
const around = (count, r, draw) => Array.from({ length: count }, (_, i) => {
  const angle = (2 * Math.PI * i) / count;
  const [x, y] = point(angle, r);
  return `<g transform="translate(${x} ${y}) rotate(${((angle * 180) / Math.PI).toFixed(1)}) ${draw(i)}</g>`;
}).join('');

const CROWN = `<path d="M43 25L38 5l12 8L60-1l10 14 12-8-5 20z" fill="url(#m-gold)" stroke="#8a5200" stroke-width="1.2" stroke-linejoin="round"/>
  <path d="M43 25h34v4H43z" fill="#c97a06"/><circle cx="60" cy="17" r="3.2" fill="#e5383b"/><circle cx="50.5" cy="19.5" r="2.1" fill="#38b6ff"/><circle cx="69.5" cy="19.5" r="2.1" fill="#38b6ff"/>`;
const tiara = (metal, gem) => `<path d="M46 24c4-3 7-8 8-13l6-8 6 8c1 5 4 10 8 13-9-3-19-3-28 0z" fill="url(#m-${metal})" stroke="#0005" stroke-width="1"/><path d="M60 7l4.5 6L60 20l-4.5-7z" fill="${gem}"/><path d="M60 7l-4.5 6H60z" fill="#fff" opacity=".6"/>`;

/* Рамка: квадрат 120×120, аватар лежит под ней в круге радиусом 37. */
export function frame(season, place) {
  const theme = themeOf(season);
  const metal = METALS[place];
  const [count, long, short] = { 1: [22, 1, 0.62], 2: [18, 0.78, 0.45], 3: [14, 0.58, 0.58] }[place];
  return `<svg class="frame place-${place}" viewBox="0 0 120 120" aria-hidden="true">
    <g class="frame-aura">${around(count, 41, (i) => `scale(${place === 1 ? 1 : 0.92} ${i % 2 ? short : long})">${theme.piece}`)}</g>
    <circle cx="60" cy="60" r="40.5" fill="none" stroke="#0008" stroke-width="9.5"/>
    <circle cx="60" cy="60" r="40.5" fill="none" stroke="url(#m-${metal})" stroke-width="7.5"/>
    <circle cx="60" cy="60" r="37" fill="none" stroke="${theme.colors[1]}" stroke-width="1.5"/>
    ${around(place === 1 ? 12 : 8, 40.5, () => `scale(1)"><circle r="1.7" fill="${theme.colors[2]}"/><circle r=".7" cx="-.4" cy="-.4" fill="#fff"/>`)}
    ${place === 1 ? CROWN : tiara(metal, theme.colors[place === 2 ? 1 : 2])}
    <path d="M30 95l-9 3 5 6-3 8 14-3z" fill="${theme.colors[2]}"/><path d="M90 95l9 3-5 6 3 8-14-3z" fill="${theme.colors[2]}"/>
    <path d="M28 93c20 8 44 8 64 0v14c-20 8-44 8-64 0z" fill="url(#m-${metal})" stroke="#0006" stroke-width="1"/>
    <text x="60" y="108.5" text-anchor="middle" font-size="11" font-weight="800" fill="#2b1a05">${place} МЕСТО</text>
  </svg>`;
}

const ribbon = (season, color) => `<path d="M16 78l-9 4 5 6-3 8 13-3zM80 78l9 4-5 6 3 8-13-3z" fill="${color}" opacity=".85"/>
  <path d="M14 74c22 7 46 7 68 0v15c-22 7-46 7-68 0z" fill="${color}" stroke="#fff" stroke-opacity=".45" stroke-width="1"/>
  <text x="48" y="90" text-anchor="middle" font-size="10.5" font-weight="800" fill="#fff">СЕЗОН ${season}</text>`;

/* Значок: кубок за первые три места, жетон за топ-10 и топ-20. */
export function badge(season, place) {
  const theme = themeOf(season);
  const [, , deep] = theme.colors;
  if (place <= 3) {
    const metal = METALS[place];
    return `<svg class="season-badge" viewBox="0 0 96 100" aria-hidden="true">
      <circle cx="48" cy="42" r="38" fill="url(#t-${theme.id}-back)"/><g transform="translate(48 42) scale(3.4)" opacity=".16">${theme.flake}</g>
      <path d="M28 18C10 14 12 44 34 46M68 18c18-4 16 26-6 28" fill="none" stroke="url(#m-${metal})" stroke-width="5" stroke-linecap="round"/>
      <path d="M26 10h44c1 24-6 40-22 42C32 50 25 34 26 10z" fill="url(#m-${metal})" stroke="#0004" stroke-width="1"/><path d="M32 15c0 14 3 24 9 29" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity=".6"/>
      <path d="M43 51h10l2 12h12v8H29v-8h12z" fill="url(#m-${metal})" stroke="#0004" stroke-width="1"/>
      <text x="49" y="40" text-anchor="middle" font-size="25" font-weight="900" fill="#3a2205">${place}</text>${ribbon(season, deep)}</svg>`;
  }
  const top = place <= 10 ? 10 : 20;
  return `<svg class="season-badge" viewBox="0 0 96 100" aria-hidden="true">
    <path d="M48 2l34 14v26c0 20-14 32-34 42C28 74 14 62 14 42V16z" fill="url(#m-${top === 10 ? 'gold' : 'silver'})"/><path d="M48 8l28 12v22c0 17-11 27-28 35-17-8-28-18-28-35V20z" fill="url(#t-${theme.id}-back)"/>
    <g transform="translate(48 40) scale(2.6)" opacity=".2">${theme.flake}</g>
    <text x="48" y="29" text-anchor="middle" font-size="12" font-weight="800" fill="${theme.colors[1]}">ТОП</text><text x="48" y="61" text-anchor="middle" font-size="33" font-weight="900" fill="#fff">${top}</text>${ribbon(season, deep)}</svg>`;
}

/* Фон профиля: места 1–3, чем выше, тем насыщеннее. */
export function backdrop(season, place) {
  const theme = themeOf(season);
  // Постоянный «случайный» узор, чтобы фон не менялся при перерисовке.
  const spot = (i, k) => Math.abs((Math.sin(i * 127.1 + k * 311.7) * 43758.5) % 1);
  const flakes = Array.from({ length: { 1: 26, 2: 16, 3: 10 }[place] }, (_, i) => `<g transform="translate(${(spot(i, 1) * 400).toFixed(0)} ${(spot(i, 2) * 300).toFixed(0)}) rotate(${(spot(i, 3) * 360).toFixed(0)}) scale(${(0.35 + spot(i, 4) * 0.9).toFixed(2)})" opacity="${(0.15 + spot(i, 5) * 0.45).toFixed(2)}">${theme.flake}</g>`).join('');
  const edge = (x, dir) => Array.from({ length: { 1: 9, 2: 7, 3: 5 }[place] }, (_, i) => `<g transform="translate(${x + dir * i * 17} 306) rotate(${dir * (4 + i * 5)}) scale(${(3.4 - i * 0.2).toFixed(1)} ${(6.5 - i * 0.62).toFixed(2)})" opacity=".36">${theme.piece}</g>`).join('');
  return `<svg class="backdrop" viewBox="0 0 400 300" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
    <rect width="400" height="300" fill="url(#t-${theme.id}-back)"/>
    ${place === 1 ? `<g opacity=".13" fill="${theme.glow}">${Array.from({ length: 12 }, (_, i) => `<path d="M200 95L${(200 + 420 * Math.cos((i * Math.PI) / 6)).toFixed(0)} ${(95 + 420 * Math.sin((i * Math.PI) / 6)).toFixed(0)} ${(200 + 420 * Math.cos((i * Math.PI) / 6 + 0.2)).toFixed(0)} ${(95 + 420 * Math.sin((i * Math.PI) / 6 + 0.2)).toFixed(0)}z"/>`).join('')}</g>` : ''}
    ${edge(-6, 1)}${edge(406, -1)}<g class="flakes">${flakes}</g>
  </svg>`;
}

export const REWARD_DEFS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${THEMES.map((t) => `
  <linearGradient id="t-${t.id}" x1="0" y1="0" x2="0" y2="1">${t.colors.map((c, i) => `<stop offset="${i / 2}" stop-color="${c}"/>`).join('')}</linearGradient>
  <radialGradient id="t-${t.id}-back" cx=".5" cy=".25" r=".85">${t.back.map((c, i) => `<stop offset="${i / 2}" stop-color="${c}"/>`).join('')}</radialGradient>`).join('')}</defs></svg>`;
