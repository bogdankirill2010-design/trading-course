/* Рисунки медалей и карточек званий. Цвета свои, от темы не зависят.
   Рисунок лежит в квадрате 48×48, медаль — в квадрате 96×96. */

export const TIERS = {
  1: { name: 'Обычная', color: 'bronze' },
  2: { name: 'Редкая', color: 'blue' },
  3: { name: 'Эпическая', color: 'violet' },
  4: { name: 'Легендарная', color: 'gold' },
};

/* ---------- Детали ---------- */

const mirror = (body) => `${body}<g transform="matrix(-1 0 0 1 48 0)">${body}</g>`;
const crownAt = (y) => `<g transform="translate(0 ${y})">
  <path d="M13 13L11 2l7 5 6-7 6 7 7-5-2 11z" fill="url(#m-gold)" stroke="#8a5200" stroke-width="1"/>
  <circle cx="24" cy="8.5" r="1.9" fill="#e5383b"/><circle cx="17.5" cy="9.5" r="1.3" fill="#38b6ff"/><circle cx="30.5" cy="9.5" r="1.3" fill="#38b6ff"/></g>`;

const flame = (n) => `<path d="M25 1c2 8 15 13 15 28a16 16 0 0 1-32 0c0-7 4-11 6-16 1 4 3 5 5 6 1-7 1-13 6-18z" fill="url(#m-fire)"/>
  <path d="M24 18c2 4 11 8 11 16a11 11 0 0 1-22 0c0-7 8-9 11-16z" fill="#ffe27a"/>
  <text x="24" y="41" text-anchor="middle" font-size="16" font-weight="800" fill="#5a1f00">${n}</text>`;

// Бык: с каждой ступенью суровее — кольцо в носу, затем корона.
const bull = (rank) => `${mirror(`
    <path d="M15 17C6 18 1 12 3 3c3 5 7 7 14 8z" fill="#ffeccb" stroke="#7a4a22" stroke-width="1"/>
    <path d="M13 19c-4-1-7 0-8 3 3 2 7 2 9 0z" fill="#8f3f1f"/>`)}
  <path d="M13 14c4-4 18-4 22 0 2 5 1 10-1 14l-2 10c-1 6-15 6-16 0l-2-10c-2-4-3-9-1-14z" fill="${rank > 1 ? '#a8401f' : '#b8693a'}"/>
  <path d="M18 11c4-2 8-2 12 0l-3 6-3-2-3 2z" fill="#5e2412"/>
  <ellipse cx="24" cy="38" rx="8.5" ry="5.8" fill="#f0bd97"/>
  ${mirror(`<path d="M15.5 21l6 3" stroke="#3b1408" stroke-width="2" stroke-linecap="round"/>
    <circle cx="18.5" cy="25.5" r="2" fill="${rank > 2 ? '#ffd23f' : '#fff'}"/><circle cx="18.8" cy="25.6" r="1.1" fill="#2a0d05"/>
    <ellipse cx="20.8" cy="37" rx="1.3" ry="1.7" fill="#6b2d18"/>`)}
  ${rank > 1 ? '<path d="M20.5 40c0 7 7 7 7 0" fill="none" stroke="url(#m-gold)" stroke-width="2.2" stroke-linecap="round"/>' : ''}
  ${rank > 2 ? crownAt(-2) : ''}`;

// Медведь: шрам, затем корона.
const bear = (rank) => `${mirror('<circle cx="11.5" cy="14" r="6" fill="#6b4632"/><circle cx="11.5" cy="14" r="3" fill="#c79373"/>')}
  <path d="M24 9c11 0 17 7 17 17 0 11-8 18-17 18S7 37 7 26C7 16 13 9 24 9z" fill="${rank > 1 ? '#6b4632' : '#8a5f45'}"/>
  <ellipse cx="24" cy="34" rx="9" ry="7.5" fill="#e3bb98"/>
  <path d="M20 30c1-2 7-2 8 0 0 3-3 4.5-4 4.500S20 33 20 30z" fill="#2b1710"/>
  <path d="M24 34v3M19.5 38c2 1.5 7 1.5 9 0" fill="none" stroke="#2b1710" stroke-width="1.5" stroke-linecap="round"/>
  ${mirror(`<path d="M12.5 19l7 3" stroke="#2b1710" stroke-width="2.2" stroke-linecap="round"/>
    <circle cx="16.5" cy="24.5" r="2" fill="${rank > 2 ? '#ffd23f' : '#fff'}"/><circle cx="16.8" cy="24.6" r="1.1" fill="#1c0d07"/>`)}
  ${rank > 1 ? '<path d="M30 16l5 14M33.5 15l3 9" stroke="#e89a86" stroke-width="1.5" stroke-linecap="round"/>' : ''}
  ${rank > 2 ? crownAt(-1) : ''}`;

const candles = `<path d="M12 12v28M36 6v28" stroke="#fff" stroke-width="2" stroke-linecap="round"/>
  <rect x="7" y="18" width="10" height="16" rx="2" fill="#ff6b61"/><rect x="31" y="11" width="10" height="17" rx="2" fill="#3fe0a8"/>
  <path d="M24 17v26" stroke="#fff" stroke-width="2" stroke-linecap="round"/><rect x="19" y="23" width="10" height="13" rx="2" fill="#3fe0a8"/>`;

const book = `<path d="M24 12C19 8 11 7 4 8v29c7-1 15 0 20 4 5-4 13-5 20-4V8c-7-1-15 0-20 4z" fill="#fff6e0"/>
  <path d="M24 12v29" stroke="#c98d3a" stroke-width="2"/>
  <path d="M9 15c4 0 8 .5 11 2M9 21c4 0 8 .5 11 2M9 27c4 0 8 .5 11 2M39 15c-4 0-8 .5-11 2M39 21c-4 0-8 .5-11 2" fill="none" stroke="#d8b888" stroke-width="1.8" stroke-linecap="round"/>
  <path d="M33 25v13l3-3 3 3V24z" fill="#ef4f4f"/>`;

const sword = '<path d="M9 5l22 24-3 3L5 9z" fill="#eef4fa" stroke="#74869a" stroke-width=".8"/><path d="M25 34l9-9" stroke="url(#m-gold)" stroke-width="3.5" stroke-linecap="round"/><path d="M31 31l9 10" stroke="#3a1420" stroke-width="4.5" stroke-linecap="round"/>';

/* ---------- Рисунки ---------- */

const ART = {
  flame3: flame(3), flame7: flame(7), flame14: flame(14), flame30: flame(30),
  bull1: bull(1), bull2: bull(2), bull3: bull(3),
  bear1: bear(1), bear2: bear(2), bear3: bear(3),
  candles,
  book,
  // Гора с флагом
  peak: `<path d="M3 42L19 17l8 11 5-6 13 20z" fill="#dfeee9"/><path d="M19 17l-6 9 4-1 3 3 3-4 3 2z" fill="#fff"/><path d="M27 28l5-6 13 20H31z" fill="#a9cfc3"/>
    <path d="M19 18V3" stroke="#6b3d14" stroke-width="2" stroke-linecap="round"/><path d="M20 3h14l-4 4.5 4 4.500H20z" fill="#ff5a4f"/>`,
  // Песочные часы
  hourglass: `<path d="M13 8h22c0 9-8 11-8 16s8 7 8 16H13c0-9 8-11 8-16s-8-7-8-16z" fill="#e8f6ff" opacity=".9"/>
    <path d="M16 13h16c-2 5-6 6-8 9-2-3-6-4-8-9zM14.5 39c1-6 7-6 9.5-10 2.5 4 8.5 4 9.5 10z" fill="#ffc53d"/><path d="M24 22v9" stroke="#ffc53d" stroke-width="1.6"/>
    <path d="M10 6.500h28M10 41.500h28" stroke="url(#m-gold)" stroke-width="5" stroke-linecap="round"/>`,
  heart: `<path d="M24 43S5 31 5 17A10 10 0 0 1 24 12a10 10 0 0 1 19 5c0 14-19 26-19 26z" fill="#ff5b6b"/><path d="M11 17a5.5 5.5 0 0 1 6-5" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" opacity=".7"/>
    <path d="M16 24l6 6 11-12" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`,
  shield: `<path d="M24 3l17 6v13c0 11-7 18-17 23C14 40 7 33 7 22V9z" fill="url(#m-silver)"/><path d="M24 8l12.5 4.500V22c0 8-5 13.5-12.5 17.500z" fill="#14a37f"/><path d="M24 8L11.5 12.500V22c0 8 5 13.5 12.5 17.500z" fill="#2fd3a5"/>
    <path d="M16 23l6 6 11-12" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`,
  // Пингвин для «Холодной головы»
  penguin: `<path d="M24 4c9 0 13 8 13 19s-4 20-13 20-13-9-13-20S15 4 24 4z" fill="#1d2b44"/>${mirror('<path d="M12 21c-5 4-7 9-6 13 4-1 7-4 8-8z" fill="#1d2b44"/><ellipse cx="18" cy="43" rx="5" ry="2.5" fill="#ffa62b"/>')}
    <path d="M24 16c3-5 9-3 9 3 0 3-1 4-1 9 0 8-3 13-8 13s-8-5-8-13c0-5-1-6-1-9 0-6 6-8 9-3z" fill="#fff"/>${mirror('<circle cx="19.5" cy="18" r="1.9" fill="#14203a"/><circle cx="19" cy="17.3" r=".6" fill="#fff"/>')}
    <path d="M20.5 21.500h7L24 26z" fill="#ffa62b"/>`,
  // Хрустальный шар
  orb: `<path d="M12 38h24l4 7H8z" fill="url(#m-gold)"/><circle cx="24" cy="22" r="18" fill="url(#m-orb)"/>
    <path d="M12 28l7-7 5 4 10-11" fill="none" stroke="#fff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M29 13.500h6v6" fill="none" stroke="#fff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M12 14a14 14 0 0 1 7-6" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" opacity=".7"/>`,
  anchor: `<g fill="none" stroke="url(#m-silver)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><circle cx="24" cy="9" r="4.5"/><path d="M24 14v28M15 20h18M7 28c1 9 8 14 17 14s16-5 17-14"/><path d="M4 32l3-5 5 4M44 32l-3-5-5 4" stroke-width="4"/></g>`,
  target: `<circle cx="22" cy="26" r="19" fill="#fff"/><circle cx="22" cy="26" r="14.5" fill="#ef4444"/><circle cx="22" cy="26" r="9.5" fill="#fff"/><circle cx="22" cy="26" r="5" fill="#ef4444"/>
    <path d="M22 26L40 8" stroke="#5a3210" stroke-width="3" stroke-linecap="round"/><path d="M36 12l1-8 4 3 3 4-8 1z" fill="#ffc53d" stroke="#8a5200" stroke-width=".8"/>`,
  // Боксёрская перчатка
  glove: `<path d="M15 9c8-7 25-5 26 10 0 7-3 11-6 15H16C14 29 8 26 8 19c0-5 3-8 7-10z" fill="#ef3e45"/><path d="M8 20c0-5 5-7 10-5 5 1 8 4 7 8-1 3-4 3-7 2" fill="#ff6a6a" stroke="#a81d28" stroke-width="1.5"/>
    <path d="M22 10c5-2 11 0 13 5" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" opacity=".6"/><rect x="14" y="34" width="22" height="10" rx="3" fill="#fff4e0"/><path d="M14 39h22" stroke="#ef3e45" stroke-width="2.5"/>`,
  swords: `<circle cx="24" cy="21" r="14" fill="#ff4d4d"/>${mirror(sword)}`,
  phoenix: `<path d="M24 5c3 3 3 6 2 9 8 0 15-4 19-12 2 13-4 23-14 26 2 6-1 12-7 18-6-6-9-12-7-18C7 25 1 15 3 2c4 8 11 12 19 12-1-3-1-6 2-9z" fill="url(#m-fire)"/>
    <path d="M24 14c1 4 4 5 9 4 2 0 4-1 5-2-2 6-6 9-11 9 1 6 0 10-3 14-3-4-4-8-3-14-5 0-9-3-11-9 1 1 3 2 5 2 5 1 8 0 9-4z" fill="#ffe27a"/><path d="M24 8.500l3 2.5-3 2z" fill="#8a2a00"/><circle cx="23.2" cy="10" r=".9" fill="#4a1500"/>`,
  // Корона над рынком: зелёная и красная свечи
  market: `<path d="M12 24v21M36 24v21" stroke="#fff" stroke-width="2" stroke-linecap="round"/><rect x="6.5" y="27" width="11" height="14" rx="2" fill="#2fe0a5"/><rect x="30.5" y="27" width="11" height="14" rx="2" fill="#ff6b61"/>
    <path d="M10 26L6 8l10 7 8-12 8 12 10-7-4 18z" fill="url(#m-gold)" stroke="#8a5200" stroke-width="1"/><circle cx="24" cy="19" r="3" fill="#e5383b"/><circle cx="15" cy="20.5" r="2" fill="#38b6ff"/><circle cx="33" cy="20.5" r="2" fill="#38b6ff"/><path d="M24 31l2 4 4 .6-3 2.9.7 4.100L24 40.600l-3.7 2 .7-4.1-3-2.9 4-.6z" fill="#fff"/>`,
  cap: `<path d="M11 23v11c6 7 20 7 26 0V23z" fill="#28406b"/><path d="M24 8L2 19l22 11 22-11z" fill="#3b5fa0"/><path d="M24 8L2 19l22 4 22-4z" fill="#5a83cc"/><path d="M24 19l17 4v11" fill="none" stroke="#ffc53d" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M38.5 33h5l1 8h-7z" fill="#ffc53d"/>`,
  puzzle: `<path d="M6 14h11c-3-8 11-8 8 0h11v11c8-3 8 11 0 8v11H25c3-7-11-7-8 0H6V33c7 3 7-11 0-8z" fill="#b69cff" stroke="#fff" stroke-width="2" stroke-linejoin="round"/><path d="M13 27l6 6 10-11" fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>`,
  sprout: `<path d="M24 44V22" stroke="#2c8c4a" stroke-width="4" stroke-linecap="round"/><path d="M24 24C24 12 16 6 4 6c0 12 8 18 20 18z" fill="#5fe08a"/><path d="M24 31c0-10 7-15 19-15 0 10-7 15-19 15z" fill="#37c56d"/><path d="M10 11l12 11M37 20l-11 9" stroke="#fff" stroke-width="1.6" stroke-linecap="round" opacity=".6"/>`,
  eye: `<path d="M2 24S10 9 24 9s22 15 22 15-8 15-22 15S2 24 2 24z" fill="#fff"/><circle cx="24" cy="24" r="10.5" fill="#8a6bff"/><circle cx="24" cy="24" r="5" fill="#1e1242"/><circle cx="27.5" cy="20" r="2.5" fill="#fff"/>`,
  rook: `<path d="M10 5h7v5h4V5h6v5h4V5h7v13l-5 4 2 15H13l2-15-5-4z" fill="#fff0cf"/><path d="M27 5h0v5h4V5h7v13l-5 4 2 15h-9z" fill="#e6c27a"/><rect x="8" y="37" width="32" height="7" rx="2.5" fill="url(#m-gold)"/>`,
  crown: `<path d="M8 38L3 12l12 9 9-16 9 16 12-9-5 26z" fill="url(#m-gold)" stroke="#8a5200" stroke-width="1"/><path d="M8 38h32v5H8z" fill="#d98a10"/><circle cx="24" cy="29" r="4" fill="#e5383b"/><circle cx="13.5" cy="31" r="2.5" fill="#38b6ff"/><circle cx="34.5" cy="31" r="2.5" fill="#38b6ff"/>`,
  lens: `<path d="M31 31l12 12" stroke="#8a5200" stroke-width="7" stroke-linecap="round"/><path d="M32 32l10 10" stroke="url(#m-gold)" stroke-width="4" stroke-linecap="round"/><circle cx="20" cy="20" r="16" fill="url(#m-silver)"/><circle cx="20" cy="20" r="12.5" fill="#12355f"/>
    <path d="M12 25l5-6 4 3 7-9" fill="none" stroke="#3fe0a8" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M11 15a10 10 0 0 1 6-4" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" opacity=".7"/>`,
  compass: `<circle cx="24" cy="24" r="21" fill="url(#m-gold)"/><circle cx="24" cy="24" r="16.5" fill="#f4fbff"/><path d="M24 10v3M24 35v3M10 24h3M35 24h3" stroke="#5b7086" stroke-width="2" stroke-linecap="round"/><path d="M33 15l-6 12-6-6z" fill="#ef4444"/><path d="M15 33l6-12 6 6z" fill="#2b4a78"/><circle cx="24" cy="24" r="2" fill="#fff"/>`,
  knight: `<path d="M14 38c0-9 9-12 9-18-3 3-7 6-11 5-3-1-4-4-3-6L20 9l1-6 5 4c10 1 14 9 14 18 0 5-1 9-2 13z" fill="#fff0cf"/><path d="M26 7c10 1 14 9 14 18 0 5-1 9-2 13h-8c4-10 4-22-4-31z" fill="#dba94a"/><circle cx="21" cy="14" r="1.6" fill="#3a2408"/><rect x="10" y="38" width="31" height="7" rx="2.5" fill="url(#m-gold)"/>`,
  legend: `${mirror('<path d="M22 32C9 34 1 25 1 11c4 4 8 5 12 5l9 4z" fill="#eaf4ff"/><path d="M4 17c4 4 9 5 14 5M7 24c4 2 8 3 12 2" fill="none" stroke="#8fb4dc" stroke-width="1.8" stroke-linecap="round"/>')}
    <path d="M24 5l5.6 11.6 12.7 1.7-9.3 8.8 2.3 12.6L24 33.6l-11.3 6.1L15 27.1l-9.3-8.8 12.7-1.7z" fill="url(#m-gold)" stroke="#8a5200" stroke-width="1" stroke-linejoin="round"/><path d="M24 14l3 6.200 6.8.9-5 4.7 1.200 6.7-6-3.200z" fill="#fff3b0" opacity=".75"/>`,
  gem: `<path d="M12 6h24l10 13-22 25L2 19z" fill="#58c7ff"/><path d="M12 6l5 13H2zM36 6l-5 13h15zM24 6l-7 13h14z" fill="#b9ecff"/><path d="M17 19h14l-7 25z" fill="#8bdcff"/><path d="M31 19h15L24 44z" fill="#2c9be0"/>`,
};

const art = (name, inside = '') => `<g ${inside}>${ART[name]}</g>`;
export const picture = (name) => `<svg class="picture" viewBox="0 0 48 48" aria-hidden="true">${art(name)}</svg>`;

/* ---------- Медаль: чем реже награда, тем богаче оправа ---------- */

function star(points, outer, inner) {
  return Array.from({ length: points * 2 }, (_, i) => {
    const angle = (Math.PI * i) / points - Math.PI / 2;
    const r = i % 2 ? inner : outer;
    return `${(48 + r * Math.cos(angle)).toFixed(1)},${(48 + r * Math.sin(angle)).toFixed(1)}`;
  }).join(' ');
}
const dots = (n, r, size, fill) => Array.from({ length: n }, (_, i) => {
  const angle = (2 * Math.PI * i) / n - Math.PI / 2;
  return `<circle cx="${(48 + r * Math.cos(angle)).toFixed(1)}" cy="${(48 + r * Math.sin(angle)).toFixed(1)}" r="${size}" fill="${fill}"/>`;
}).join('');

const FRAMES = {
  1: '<circle cx="48" cy="48" r="41" fill="url(#m-bronze)"/>',
  2: `<polygon points="${star(6, 45, 40)}" fill="url(#m-silver)" stroke="url(#m-silver)" stroke-width="3" stroke-linejoin="round"/>${dots(6, 41, 1.8, '#4aa8ff')}`,
  3: `<polygon points="${star(8, 46, 39)}" fill="url(#m-epic)" stroke="url(#m-epic)" stroke-width="2" stroke-linejoin="round"/>${dots(8, 40.5, 2, '#ffd7ff')}`,
  4: `<polygon points="${star(16, 47.5, 39)}" fill="url(#m-gold)"/><circle cx="48" cy="48" r="40" fill="#a85f00"/><circle cx="48" cy="48" r="39" fill="url(#m-gold)"/>${dots(8, 36.8, 1.7, '#e5383b')}`,
};

export const medal = (name, hue, tier) => `<svg class="medal tier-${tier}" viewBox="0 0 96 96" aria-hidden="true">
  ${FRAMES[tier]}
  <circle cx="48" cy="48" r="34" fill="url(#m-${hue})" stroke="#000" stroke-opacity=".28" stroke-width="1.5"/>
  <path d="M20 40a30 30 0 0 1 56 0c-14-7-42-7-56 0z" fill="#fff" opacity=".13"/>
  ${art(name, 'transform="translate(20.6 20.6) scale(1.14)"')}
</svg>`;

/* Общие градиенты: один раз на страницу, все рисунки ссылаются на них. */
const linear = (id, ...stops) => `<linearGradient id="m-${id}" x1="0" y1="0" x2=".6" y2="1">${stops.map((c, i) => `<stop offset="${i / (stops.length - 1)}" stop-color="${c}"/>`).join('')}</linearGradient>`;
const radial = (id, a, b) => `<radialGradient id="m-${id}" cx=".5" cy=".3" r=".8"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></radialGradient>`;
export const DEFS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
  ${linear('bronze', '#ffd0a6', '#c67a45', '#7d4220')}
  ${linear('silver', '#ffffff', '#b9c7d6', '#74869a')}
  ${linear('epic', '#f0d9ff', '#a36bff', '#5a2bc4')}
  ${linear('gold', '#fff3b0', '#ffc02e', '#c97a06')}
  ${linear('fire', '#ffb13d', '#ff6a1f', '#e0301e')}
  ${radial('orb', '#d9c2ff', '#5b34c9')}
  ${radial('green', '#2b9c7c', '#0a3b30')}${radial('blue', '#3a86d8', '#10294f')}${radial('red', '#c23b48', '#470f1c')}
  ${radial('violet', '#7a58dc', '#261353')}${radial('ember', '#7a3a1c', '#250d08')}${radial('amber', '#c98a1c', '#4a2806')}${radial('night', '#3b4a72', '#0f1528')}
</defs></svg>`;
