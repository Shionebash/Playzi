// Playzi v1.5 duotone icon system (currentColor + dynamic var(--accent))
// Strict Tauri CSP: pure static SVG strings, no inline event handlers.

const svg = (s, body, vb = "0 0 24 24", cls = "pz-ico") =>
  `<svg class="${cls}" width="${s}" height="${s}" viewBox="${vb}" fill="none" aria-hidden="true">${body}</svg>`;

export const MOON_SVG = svg(
  19,
  `<path d="M20.2 13.1A8.4 8.4 0 1 1 10.9 3.8a6.6 6.6 0 0 0 9.3 9.3Z" fill="currentColor"/>` +
    `<path class="pz-ico-accent" d="M18.2 3.2l.65 1.75 1.75.65-1.75.65-.65 1.75-.65-1.75-1.75-.65 1.75-.65.65-1.75Z" fill="var(--accent)"/>`,
);

export const SUN_SVG = svg(
  19,
  `<circle class="pz-ico-accent" cx="12" cy="12" r="4.6" fill="var(--accent)"/>` +
    `<path d="M12 2.2v2.1M12 19.7v2.1M4.9 4.9l1.5 1.5M17.6 17.6l1.5 1.5M2.2 12h2.1M19.7 12h2.1M4.9 19.1l1.5-1.5M17.6 6.4l1.5-1.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
);

export const MASCOT_SCRUBBER_SVG = svg(
  28,
  `<path class="pz-ico-accent" d="M8.4 9.2C5.2 10.2 3.3 13.8 2.8 18.8c-.3 2.5-.7 4.4-1.2 5.7 1.7-.4 3.1-1.6 3.9-3.2.1 1.1-.1 2.2-.6 3.1 1.6-.9 2.6-2.8 3.1-5.4.5-2.5.8-5.6 1-8.4Z" fill="var(--accent)"/>` +
    `<path class="pz-ico-accent" d="M19.6 9.2c3.2 1 5.1 4.6 5.6 9.6.3 2.5.7 4.4 1.2 5.7-1.7-.4-3.1-1.6-3.9-3.2-.1 1.1.1 2.2.6 3.1-1.6-.9-2.6-2.8-3.1-5.4-.5-2.5-.8-5.6-1-8.4Z" fill="var(--accent)"/>` +
    `<path d="M8.6 11.8a5.4 5.8 0 0 1 10.8 0c0 3.3-1.2 5.8-3.4 7.1q-2 1.2-4 0c-2.2-1.3-3.4-3.8-3.4-7.1Z" fill="var(--scrubber-face, var(--bg2))"/>` +
    `<path d="M12.2 18.6v2.7c-1.8.6-3.2 1.8-4 3.4h11.6c-.8-1.6-2.2-2.8-4-3.4v-2.7Z" fill="var(--scrubber-face, var(--bg2))"/>` +
    `<path class="pz-ico-accent" d="M8.3 13.8c-.2-4.6 2.1-8.8 5.7-8.8s5.9 4.2 5.7 8.8c-.5-1.5-1.2-2.7-1.9-3.4.2 1.4-.1 2.7-.6 3.6-.5-1.4-1.2-2.5-2.1-3.2-.3 1.3-.9 2.3-1.1 2.7-.2-.4-.8-1.4-1.1-2.7-.9.7-1.6 1.8-2.1 3.2-.5-.9-.8-2.2-.6-3.6-.7.7-1.4 1.9-1.9 3.4Z" fill="var(--accent)"/>` +
    `<path d="M8.8 12.2c0 3.2 1.2 5.6 3.5 6.9 1.1.6 2.3.6 3.4 0 2.3-1.3 3.5-3.7 3.5-6.9" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="M12.3 19.2v2.2c-1.6.5-2.9 1.6-3.7 3.1M15.7 19.2v2.2c1.6.5 2.9 1.6 3.7 3.1" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="M7.2 11.4v-.8a6.8 6.8 0 0 1 13.6 0v.8" stroke="currentColor" stroke-width="1.65" stroke-linecap="round"/>` +
    `<rect x="6.1" y="10.4" width="2.5" height="5.4" rx="1.25" fill="currentColor"/>` +
    `<rect x="19.4" y="10.4" width="2.5" height="5.4" rx="1.25" fill="currentColor"/>`,
  "0 0 28 28",
  "pz-ico music-scrubber-svg",
);

export const PLAYZI_SPINNER_SVG = svg(
  48,
  `<circle class="pz-spinner-track" cx="24" cy="24" r="20.5" stroke="currentColor" stroke-opacity="0.16" stroke-width="2.2"/>` +
    `<circle class="pz-spinner-groove" cx="24" cy="24" r="16.4" stroke="currentColor" stroke-opacity="0.09" stroke-width="1"/>` +
    `<g class="pz-spinner-orbit">` +
    `<circle class="pz-ico-accent pz-spinner-arc-glow" cx="24" cy="24" r="20.5" stroke="var(--accent)" stroke-opacity="0.26" stroke-width="5.2" stroke-linecap="round" stroke-dasharray="40 92" stroke-dashoffset="0"/>` +
    `<circle class="pz-ico-accent pz-spinner-arc" cx="24" cy="24" r="20.5" stroke="var(--accent)" stroke-width="2.8" stroke-linecap="round" stroke-dasharray="40 92" stroke-dashoffset="0"/>` +
    `<circle class="pz-ico-accent pz-spinner-inner-arc" cx="24" cy="24" r="16.4" stroke="var(--accent)" stroke-opacity="0.48" stroke-width="1.6" stroke-linecap="round" stroke-dasharray="20 86" stroke-dashoffset="-52"/>` +
    `</g>` +
    `<g class="pz-spinner-emblem">` +
    `<path d="M15.8 26.4v-1.5a8.2 8.2 0 0 1 16.4 0v1.5" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/>` +
    `<rect class="pz-ico-accent" x="14.2" y="24.6" width="4.2" height="7.4" rx="2.1" fill="var(--accent)"/>` +
    `<rect class="pz-ico-accent" x="29.6" y="24.6" width="4.2" height="7.4" rx="2.1" fill="var(--accent)"/>` +
    `<path d="M22.2 24.1c0-.58.64-.94 1.14-.64l4.1 2.46a.75.75 0 0 1 0 1.28l-4.1 2.46c-.5.3-1.14-.06-1.14-.64V24.1Z" fill="currentColor"/>` +
    `</g>`,
  "0 0 48 48",
  "pz-ico pz-spinner-svg",
);

export const COMPANION_SPINNER_SVG = svg(
  48,
  `<circle class="pz-spinner-track" cx="24" cy="24" r="20.5" stroke="currentColor" stroke-opacity="0.16" stroke-width="2.2"/>` +
    `<circle class="pz-spinner-groove" cx="24" cy="24" r="16.4" stroke="currentColor" stroke-opacity="0.09" stroke-width="1"/>` +
    `<g class="pz-spinner-orbit">` +
    `<circle class="pz-ico-accent pz-spinner-arc-glow" cx="24" cy="24" r="20.5" stroke="var(--accent)" stroke-opacity="0.26" stroke-width="5.2" stroke-linecap="round" stroke-dasharray="40 92" stroke-dashoffset="0"/>` +
    `<circle class="pz-ico-accent pz-spinner-arc" cx="24" cy="24" r="20.5" stroke="var(--accent)" stroke-width="2.8" stroke-linecap="round" stroke-dasharray="40 92" stroke-dashoffset="0"/>` +
    `<circle class="pz-ico-accent pz-spinner-inner-arc" cx="24" cy="24" r="16.4" stroke="var(--accent)" stroke-opacity="0.48" stroke-width="1.6" stroke-linecap="round" stroke-dasharray="20 86" stroke-dashoffset="-52"/>` +
    `</g>` +
    `<g class="pz-spinner-emblem">` +
    `<g transform="translate(11.96 11.4) scale(0.86)">` +
    `<path class="pz-ico-accent" d="M8.4 9.2C5.2 10.2 3.3 13.8 2.8 18.8c-.3 2.5-.7 4.4-1.2 5.7 1.7-.4 3.1-1.6 3.9-3.2.1 1.1-.1 2.2-.6 3.1 1.6-.9 2.6-2.8 3.1-5.4.5-2.5.8-5.6 1-8.4Z" fill="var(--accent)"/>` +
    `<path class="pz-ico-accent" d="M19.6 9.2c3.2 1 5.1 4.6 5.6 9.6.3 2.5.7 4.4 1.2 5.7-1.7-.4-3.1-1.6-3.9-3.2-.1 1.1.1 2.2.6 3.1-1.6-.9-2.6-2.8-3.1-5.4-.5-2.5-.8-5.6-1-8.4Z" fill="var(--accent)"/>` +
    `<path d="M8.6 11.8a5.4 5.8 0 0 1 10.8 0c0 3.3-1.2 5.8-3.4 7.1q-2 1.2-4 0c-2.2-1.3-3.4-3.8-3.4-7.1Z" fill="var(--bg2, #181822)"/>` +
    `<path d="M12.2 18.6v2.7c-1.8.6-3.2 1.8-4 3.4h11.6c-.8-1.6-2.2-2.8-4-3.4v-2.7Z" fill="var(--bg2, #181822)"/>` +
    `<path class="pz-ico-accent" d="M8.3 13.8c-.2-4.6 2.1-8.8 5.7-8.8s5.9 4.2 5.7 8.8c-.5-1.5-1.2-2.7-1.9-3.4.2 1.4-.1 2.7-.6 3.6-.5-1.4-1.2-2.5-2.1-3.2-.3 1.3-.9 2.3-1.1 2.7-.2-.4-.8-1.4-1.1-2.7-.9.7-1.6 1.8-2.1 3.2-.5-.9-.8-2.2-.6-3.6-.7.7-1.4 1.9-1.9 3.4Z" fill="var(--accent)"/>` +
    `<path d="M8.8 12.2c0 3.2 1.2 5.6 3.5 6.9 1.1.6 2.3.6 3.4 0 2.3-1.3 3.5-3.7 3.5-6.9" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="M12.3 19.2v2.2c-1.6.5-2.9 1.6-3.7 3.1M15.7 19.2v2.2c1.6.5 2.9 1.6 3.7 3.1" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="M7.2 11.4v-.8a6.8 6.8 0 0 1 13.6 0v.8" stroke="currentColor" stroke-width="1.65" stroke-linecap="round"/>` +
    `<rect x="6.1" y="10.4" width="2.5" height="5.4" rx="1.25" fill="currentColor"/>` +
    `<rect x="19.4" y="10.4" width="2.5" height="5.4" rx="1.25" fill="currentColor"/>` +
    `</g>` +
    `</g>`,
  "0 0 48 48",
  "pz-ico pz-spinner-svg",
);

export const NAV_ICONS = {
  home: (s = 20) =>
    svg(
      s,
      `<path class="pz-ico-accent" d="M5.2 11.4 12 5.6l6.8 5.8V19a2 2 0 0 1-2 2H7.2a2 2 0 0 1-2-2v-7.6Z" fill="var(--accent)"/>` +
        `<rect x="10.2" y="15.2" width="3.6" height="5.8" rx="1.3" fill="currentColor"/>` +
        `<path d="M3.4 13.2v-1.4a8.6 8.6 0 0 1 17.2 0v1.4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>` +
        `<rect x="2" y="12.2" width="3" height="5.2" rx="1.5" fill="currentColor"/>` +
        `<rect x="19" y="12.2" width="3" height="5.2" rx="1.5" fill="currentColor"/>`,
    ),
  recom: (s = 20) =>
    svg(
      s,
      `<path class="pz-ico-accent" d="M12 3.3l2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 15.6l-4.8 2.6.9-5.4-3.9-3.8 5.4-.8L12 3.3Z" fill="var(--accent)" stroke="var(--accent)" stroke-width="1.5" stroke-linejoin="round"/>` +
        `<path d="M12.6 8.5v5.1" stroke="currentColor" stroke-width="1.65" stroke-linecap="round"/>` +
        `<path d="M12.6 8.5l2.7-.8v1.7l-2.7.8Z" fill="currentColor"/>` +
        `<circle cx="11.1" cy="13.8" r="1.75" fill="currentColor"/>` +
        `<path class="pz-ico-accent" d="M19.8 2.2l.55 1.45 1.45.55-1.45.55-.55 1.45-.55-1.45-1.45-.55 1.45-.55.55-1.45Z" fill="var(--accent)"/>`,
    ),
  shorts: (s = 20) =>
    svg(
      s,
      `<rect x="6" y="2.8" width="12" height="18.4" rx="3.4" fill="currentColor"/>` +
        `<path class="pz-ico-accent" d="M10.2 9.1c0-.66.72-1.06 1.28-.72l4.5 2.86a.84.84 0 0 1 0 1.44l-4.5 2.86c-.56.34-1.28-.06-1.28-.72V9.1Z" fill="var(--accent)"/>`,
    ),
  channels: (s = 20) =>
    svg(
      s,
      `<path d="M4.8 7.5a9 9 0 0 0 0 9M19.2 7.5a9 9 0 0 1 0 9" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>` +
        `<circle cx="12" cy="12" r="5.6" fill="currentColor"/>` +
        `<path class="pz-ico-accent" d="M10.7 9.8c0-.5.55-.8.98-.54l3.45 2.18a.64.64 0 0 1 0 1.12l-3.45 2.18c-.43.26-.98-.04-.98-.54V9.8Z" fill="var(--accent)"/>`,
    ),
  library: (s = 20) =>
    svg(
      s,
      `<rect class="pz-ico-accent" x="7" y="3.2" width="13.5" height="13.5" rx="3" fill="var(--accent)"/>` +
        `<rect x="3.5" y="7.2" width="13.8" height="13.6" rx="3" fill="currentColor"/>` +
        `<path class="pz-ico-accent" d="M11 10.6v4.7" stroke="var(--accent)" stroke-width="1.8" stroke-linecap="round"/>` +
        `<path class="pz-ico-accent" d="M11 10.6l2.6-.7v1.7l-2.6.7Z" fill="var(--accent)"/>` +
        `<circle class="pz-ico-accent" cx="9.6" cy="15.4" r="1.75" fill="var(--accent)"/>`,
    ),
  music: (s = 20) =>
    svg(
      s,
      `<path d="M4.1 11.2a8.1 8.1 0 0 1 11.1-7.4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>` +
        `<rect x="2.6" y="10.2" width="2.6" height="4.2" rx="1.3" fill="currentColor"/>` +
        `<path class="pz-ico-accent" d="M9.6 16.8V7.2l8.9-2.2v9.6" stroke="var(--accent)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M9.6 9.6l8.9-2.2" stroke="var(--accent)" stroke-width="1.6" stroke-linecap="round"/>` +
        `<circle class="pz-ico-accent" cx="7.2" cy="17.2" r="2.7" fill="var(--accent)"/>` +
        `<circle class="pz-ico-accent" cx="16.1" cy="15" r="2.7" fill="var(--accent)"/>`,
    ),
  collections: (s = 20) =>
    svg(
      s,
      `<path d="M3.2 7.2A2.4 2.4 0 0 1 5.6 4.8h3.7c.64 0 1.25.25 1.7.7l1.2 1.2h6.2a2.4 2.4 0 0 1 2.4 2.4v8.1a2.4 2.4 0 0 1-2.4 2.4H5.6a2.4 2.4 0 0 1-2.4-2.4V7.2Z" fill="currentColor"/>` +
        `<path class="pz-ico-accent" d="M13.4 6.7h4.2v9.1l-2.1-1.55-2.1 1.55V6.7Z" fill="var(--accent)"/>`,
    ),
  downloads: (s = 20) =>
    svg(
      s,
      `<path d="M4.5 14.5v2.7a2.8 2.8 0 0 0 2.8 2.8h9.4a2.8 2.8 0 0 0 2.8-2.8v-2.7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M10.2 3.8h3.6v6.4h2.5a.9.9 0 0 1 .65 1.52l-4.3 4.48a.9.9 0 0 1-1.3 0l-4.3-4.48a.9.9 0 0 1 .65-1.52h2.5V3.8Z" fill="var(--accent)"/>`,
    ),
  history: (s = 20) =>
    svg(
      s,
      `<path d="M4.6 12a7.6 7.6 0 1 0 2.2-5.4L4.6 8.8" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path d="M4.2 4.6v4.2h4.2" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M10.6 9.3c0-.56.6-.9 1.08-.6l4.1 2.7c.42.28.42.92 0 1.2l-4.1 2.7c-.48.3-1.08-.04-1.08-.6V9.3Z" fill="var(--accent)"/>`,
    ),
  stats: (s = 20) =>
    svg(
      s,
      `<circle cx="12" cy="12" r="8.6" fill="currentColor"/>` +
        `<path class="pz-ico-accent" d="M12 12V3.4A8.6 8.6 0 0 1 20.6 12H12Z" fill="var(--accent)"/>` +
        `<circle cx="12" cy="12" r="3" fill="currentColor"/>` +
        `<circle class="pz-ico-accent" cx="12" cy="12" r="1.35" fill="var(--accent)"/>` +
        `<path class="pz-ico-accent" d="M20.2 2.4l.45 1.15 1.15.45-1.15.45-.45 1.15-.45-1.15-1.15-.45 1.15-.45.45-1.15Z" fill="var(--accent)"/>`,
    ),
  party: (s = 20) =>
    svg(
      s,
      `<path d="M3.2 10.2a9 9 0 0 1 17.6 0" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>` +
        `<circle cx="6.2" cy="11.2" r="2.6" fill="currentColor"/>` +
        `<circle cx="17.8" cy="11.2" r="2.6" fill="currentColor"/>` +
        `<path d="M5.4 13.8a6.8 6.8 0 0 0 13.2 0" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" opacity="0.5"/>` +
        `<path class="pz-ico-accent" d="M12 12.6l3.9 4.1-3.9 4.3-3.9-4.3 3.9-4.1Z" fill="var(--accent)"/>` +
        `<circle class="pz-ico-accent" cx="12" cy="6.4" r="1.7" fill="var(--accent)"/>`,
    ),
  config: (s = 20) =>
    svg(
      s,
      `<circle cx="12" cy="12" r="6.1" stroke="currentColor" stroke-width="3.2"/>` +
        `<path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>` +
        `<circle class="pz-ico-accent" cx="12" cy="12" r="2.8" fill="var(--accent)"/>`,
    ),
  donate: (s = 20) =>
    svg(
      s,
      `<path class="pz-ico-accent" d="M12 20.1s-7-4.4-7-9.3a4.2 4.2 0 0 1 7-3.1 4.2 4.2 0 0 1 7 3.1c0 4.9-7 9.3-7 9.3Z" fill="var(--accent)"/>` +
        `<path d="M4.2 11.4V10a7.8 7.8 0 0 1 15.6 0v1.4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>` +
        `<rect x="2.8" y="10.2" width="2.8" height="4.4" rx="1.4" fill="currentColor"/>` +
        `<rect x="18.4" y="10.2" width="2.8" height="4.4" rx="1.4" fill="currentColor"/>`,
    ),
};

export const UI_ICONS = {
  menu: (s = 18) =>
    svg(
      s,
      `<path d="M4 6.5h16M4 17.5h16" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>` +
        `<path class="pz-ico-accent" d="M4 12h11.5" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round"/>` +
        `<circle class="pz-ico-accent" cx="19" cy="12" r="1.4" fill="var(--accent)"/>`,
    ),
  search: (s = 18) =>
    svg(
      s,
      `<circle cx="10.8" cy="10.8" r="6.4" stroke="currentColor" stroke-width="2.1"/>` +
        `<path class="pz-ico-accent" d="M15.8 15.8l4.4 4.4" stroke="var(--accent)" stroke-width="2.4" stroke-linecap="round"/>` +
        `<circle class="pz-ico-accent" cx="8.8" cy="8.8" r="1.3" fill="var(--accent)"/>`,
    ),
  close: (s = 18) =>
    svg(
      s,
      `<path d="M6.5 6.5l11 11" stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/>` +
        `<path class="pz-ico-accent" d="M17.5 6.5l-11 11" stroke="var(--accent)" stroke-width="2.3" stroke-linecap="round"/>`,
    ),
  offline: (s = 18) =>
    svg(
      s,
      `<path d="M7.2 18.5h9.8a4.2 4.2 0 0 0 .8-8.3A5.8 5.8 0 0 0 6.9 9a3.8 3.8 0 0 0 .3 9.5Z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M4.2 4.2l15.6 15.6" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round"/>`,
    ),
  command: (s = 18) =>
    svg(
      s,
      `<rect x="8.5" y="8.5" width="7" height="7" stroke="currentColor" stroke-width="2"/>` +
        `<circle class="pz-ico-accent" cx="6.2" cy="6.2" r="2.3" stroke="var(--accent)" stroke-width="2"/>` +
        `<circle class="pz-ico-accent" cx="17.8" cy="6.2" r="2.3" stroke="var(--accent)" stroke-width="2"/>` +
        `<circle class="pz-ico-accent" cx="6.2" cy="17.8" r="2.3" stroke="var(--accent)" stroke-width="2"/>` +
        `<circle class="pz-ico-accent" cx="17.8" cy="17.8" r="2.3" stroke="var(--accent)" stroke-width="2"/>`,
    ),
  equalizer: (s = 18) =>
    svg(
      s,
      `<path d="M5.5 4v16M12 4v16M18.5 4v16" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>` +
        `<circle class="pz-ico-accent" cx="5.5" cy="9" r="2.5" fill="var(--accent)"/>` +
        `<circle class="pz-ico-accent" cx="12" cy="15" r="2.5" fill="var(--accent)"/>` +
        `<circle class="pz-ico-accent" cx="18.5" cy="7.5" r="2.5" fill="var(--accent)"/>`,
    ),
  queue: (s = 18) =>
    svg(
      s,
      `<path d="M4 6.5h16M4 12h9.5M4 17.5h9.5" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>` +
        `<path class="pz-ico-accent" d="M16 11.4c0-.5.55-.8.98-.52l3.8 2.42a.62.62 0 0 1 0 1.04l-3.8 2.42c-.43.28-.98-.02-.98-.52v-4.84Z" fill="var(--accent)"/>`,
    ),
  cast: (s = 18) =>
    svg(
      s,
      `<path d="M3 8.2V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M3 16a4 4 0 0 1 4 4M3 12a8 8 0 0 1 8 8" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/>` +
        `<circle class="pz-ico-accent" cx="3.6" cy="19.4" r="1.4" fill="var(--accent)"/>`,
    ),
  lyrics: (s = 18) =>
    svg(
      s,
      `<rect x="4" y="3" width="16" height="18" rx="3" stroke="currentColor" stroke-width="2"/>` +
        `<path d="M8 8h8M8 12h4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>` +
        `<path class="pz-ico-accent" d="M14.5 11.6v4.6" stroke="var(--accent)" stroke-width="1.8" stroke-linecap="round"/>` +
        `<path class="pz-ico-accent" d="M14.5 11.6l2.5-.6v1.5l-2.5.6Z" fill="var(--accent)"/>` +
        `<circle class="pz-ico-accent" cx="13.2" cy="16.3" r="1.65" fill="var(--accent)"/>`,
    ),
  nightMode: (s = 18) =>
    svg(
      s,
      `<path d="M19.8 13.8A8.2 8.2 0 1 1 10.2 4.2a6.4 6.4 0 0 0 9.6 9.6Z" fill="currentColor"/>` +
        `<path class="pz-ico-accent" d="M17.5 3.6v2.6l1.7 1" stroke="var(--accent)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<circle class="pz-ico-accent" cx="17.5" cy="6.2" r="1.3" fill="var(--accent)"/>`,
    ),
  notifications: (s = 18) =>
    svg(
      s,
      `<path d="M18 15.8V10a6 6 0 1 0-12 0v5.8L4.2 18h15.6L18 15.8Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>` +
        `<path d="M9.8 20.5a2.3 2.3 0 0 0 4.4 0" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>` +
        `<circle class="pz-ico-accent" cx="17.8" cy="5.8" r="2.8" fill="var(--accent)"/>`,
    ),
  profile: (s = 18) =>
    svg(
      s,
      `<path class="pz-ico-accent" d="M7.2 10.5C4.6 11.2 2.8 14 2.5 18c-.1.7.7 1 1.2.5 1.3-1.2 2.4-1.6 3.6-1.6l.8-4.5Z" fill="var(--accent)"/>` +
        `<path class="pz-ico-accent" d="M16.8 10.5c2.6.7 4.4 3.5 4.7 7.5.1.7-.7 1-1.2.5-1.3-1.2-2.4-1.6-3.6-1.6l-.8-4.5Z" fill="var(--accent)"/>` +
        `<circle cx="12" cy="12.2" r="5" fill="currentColor"/>` +
        `<path d="M5.8 11.8v-.8a6.2 6.2 0 0 1 12.4 0v.8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>` +
        `<rect x="4.6" y="10.8" width="2.4" height="4.2" rx="1.2" fill="currentColor"/>` +
        `<rect x="17" y="10.8" width="2.4" height="4.2" rx="1.2" fill="currentColor"/>`,
    ),
  palette: (s = 18) =>
    svg(
      s,
      `<path d="M12 3.2a8.8 8.8 0 0 0 0 17.6h1.2a2.6 2.6 0 0 0 1.9-4.4 2.2 2.2 0 0 1 1.6-3.7h1.4a2.7 2.7 0 0 0 2.7-2.7A7.2 7.2 0 0 0 12 3.2Z" stroke="currentColor" stroke-width="2"/>` +
        `<circle class="pz-ico-accent" cx="8.2" cy="11.2" r="1.5" fill="var(--accent)"/>` +
        `<circle class="pz-ico-accent" cx="11.6" cy="7.8" r="1.5" fill="var(--accent)"/>` +
        `<circle class="pz-ico-accent" cx="15.8" cy="9.2" r="1.5" fill="var(--accent)"/>`,
    ),
  companion: (s = 18) =>
    svg(
      s,
      `<path class="pz-ico-accent" d="M7.6 10.6C4.8 11.5 3 14.4 2.8 18.8c0 .7.8 1 1.3.5 1.4-1.3 2.7-1.8 4-1.8l.7-4.8Z" fill="var(--accent)"/>` +
        `<path class="pz-ico-accent" d="M16.4 10.6c2.8.9 4.6 3.8 4.8 8.2 0 .7-.8 1-1.3.5-1.4-1.3-2.7-1.8-4-1.8l-.7-4.8Z" fill="var(--accent)"/>` +
        `<circle cx="12" cy="12" r="4.8" fill="currentColor"/>` +
        `<circle class="pz-ico-accent" cx="7.4" cy="9.8" r="1.4" fill="var(--accent)"/>` +
        `<circle class="pz-ico-accent" cx="16.6" cy="9.8" r="1.4" fill="var(--accent)"/>`,
    ),
  filter: (s = 18) =>
    svg(
      s,
      `<path d="M4 5.5h16l-6 7.1V19l-4-2v-4.4L4 5.5Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M10 12.6L14 12.6V19l-4-2v-4.4Z" fill="var(--accent)"/>`,
    ),
  sliders: (s = 18) =>
    svg(
      s,
      `<path d="M4 7h16M4 17h16" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>` +
        `<path d="M4 12h16" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>` +
        `<circle class="pz-ico-accent" cx="9" cy="7" r="2.3" fill="var(--accent)"/>` +
        `<circle class="pz-ico-accent" cx="15.5" cy="12" r="2.3" fill="var(--accent)"/>` +
        `<circle class="pz-ico-accent" cx="8.5" cy="17" r="2.3" fill="var(--accent)"/>`,
    ),
  plug: (s = 18) =>
    svg(
      s,
      `<path class="pz-ico-accent" d="M9 3.5v4M15 3.5v4" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round"/>` +
        `<path d="M6.5 7.5h11v3.5a5.5 5.5 0 0 1-11 0V7.5Z" fill="currentColor"/>` +
        `<path d="M12 16.5v4" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>`,
    ),
  storage: (s = 18) =>
    svg(
      s,
      `<rect x="3.5" y="4.5" width="17" height="6" rx="2" stroke="currentColor" stroke-width="2"/>` +
        `<rect x="3.5" y="13.5" width="17" height="6" rx="2" stroke="currentColor" stroke-width="2"/>` +
        `<circle class="pz-ico-accent" cx="7.5" cy="7.5" r="1.4" fill="var(--accent)"/>` +
        `<circle class="pz-ico-accent" cx="7.5" cy="16.5" r="1.4" fill="var(--accent)"/>`,
    ),
  heart: (s = 18) =>
    svg(
      s,
      `<path class="pz-ico-accent" d="M12 19.8s-7.2-4.5-7.2-9.4a4.2 4.2 0 0 1 7.2-3 4.2 4.2 0 0 1 7.2 3c0 4.9-7.2 9.4-7.2 9.4Z" fill="var(--accent)"/>` +
        `<path d="M12 19.8s-7.2-4.5-7.2-9.4a4.2 4.2 0 0 1 7.2-3 4.2 4.2 0 0 1 7.2 3c0 4.9-7.2 9.4-7.2 9.4Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>`,
    ),
  playlist: (s = 18) =>
    svg(
      s,
      `<path d="M4 6.5h12M4 11.5h9M4 16.5h6" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>` +
        `<path class="pz-ico-accent" d="M16.2 9.8v7.1" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/>` +
        `<path class="pz-ico-accent" d="M16.2 9.8l3.6-1v2l-3.6 1Z" fill="var(--accent)"/>` +
        `<circle class="pz-ico-accent" cx="14.2" cy="17.1" r="2.1" fill="var(--accent)"/>`,
    ),
  radio: (s = 18) =>
    svg(
      s,
      `<path d="M5.4 5.8a9 9 0 0 0 0 12.4M18.6 5.8a9 9 0 0 1 0 12.4M8.4 8.8a5 5 0 0 0 0 6.4M15.6 8.8a5 5 0 0 1 0 6.4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>` +
        `<circle class="pz-ico-accent" cx="12" cy="12" r="2.5" fill="var(--accent)"/>`,
    ),
  sparkles: (s = 18) =>
    svg(
      s,
      `<path class="pz-ico-accent" d="M11 3l1.7 4.9L17.6 9.6l-4.9 1.7L11 16.2l-1.7-4.9-4.9-1.7 4.9-1.7L11 3Z" fill="var(--accent)"/>` +
        `<path d="M18.6 14.2l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z" fill="currentColor"/>`,
    ),
  chevronDown: (s = 18) =>
    svg(
      s,
      `<path d="M6.2 9.5l5.8 5.8 5.8-5.8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<circle class="pz-ico-accent" cx="12" cy="15.3" r="1.4" fill="var(--accent)"/>`,
    ),
  check: (s = 18) =>
    svg(
      s,
      `<circle class="pz-ico-accent" cx="12" cy="12" r="8.2" fill="var(--accent)" fill-opacity="0.22"/>` +
        `<path d="M7.5 12.4l3 3 6-6.2" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>`,
    ),
  external: (s = 18) =>
    svg(
      s,
      `<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M15 3h6v6M10.5 13.5L21 3" stroke="var(--accent)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>`,
    ),
  folder: (s = 18) =>
    svg(
      s,
      `<path d="M3.2 7.2A2.4 2.4 0 0 1 5.6 4.8h3.7c.64 0 1.25.25 1.7.7l1.2 1.2h6.2a2.4 2.4 0 0 1 2.4 2.4v8.1a2.4 2.4 0 0 1-2.4 2.4H5.6a2.4 2.4 0 0 1-2.4-2.4V7.2Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M3.8 10.5h16.4" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/>`,
    ),
  shield: (s = 18) =>
    svg(
      s,
      `<path d="M12 3.2l7 2.8v5.5c0 4.6-3 7.8-7 9.4-4-1.6-7-4.8-7-9.4V6l7-2.8Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M9.1 12.1l2 2 3.9-4.1" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
    ),
  settings: (s = 18) => NAV_ICONS.config(s),
  update: (s = 16) =>
    svg(
      s,
      `<path d="M19.6 12a7.6 7.6 0 1 1-2.2-5.4" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>` +
        `<path d="M17.4 3.4v3.8h-3.8" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M12 8.2v6.2M9.3 12.1 12 14.8l2.7-2.7" stroke="var(--accent)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>`,
    ),
  info: (s = 18) =>
    svg(
      s,
      `<circle cx="12" cy="12" r="8.6" stroke="currentColor" stroke-width="2"/>` +
        `<path class="pz-ico-accent" d="M12 11.2v5.1" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round"/>` +
        `<circle class="pz-ico-accent" cx="12" cy="7.9" r="1.4" fill="var(--accent)"/>`,
    ),
  plus: (s = 16) =>
    svg(
      s,
      `<path d="M5.5 12h13" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>` +
        `<path class="pz-ico-accent" d="M12 5.5v13" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round"/>`,
    ),
  minus: (s = 16) =>
    svg(
      s,
      `<path d="M5.5 12h13" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>` +
        `<path class="pz-ico-accent" d="M9.2 12h5.6" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round"/>`,
    ),
  popout: (s = 16) =>
    svg(
      s,
      `<rect x="3.5" y="4.5" width="12.5" height="10.5" rx="2.4" stroke="currentColor" stroke-width="2"/>` +
        `<rect class="pz-ico-accent" x="9.5" y="9.5" width="11" height="10" rx="2.4" fill="var(--accent)" fill-opacity="0.22" stroke="var(--accent)" stroke-width="2"/>`,
    ),
  chevronRight: (s = 16) =>
    svg(
      s,
      `<path d="M9.5 6.2l5.8 5.8-5.8 5.8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<circle class="pz-ico-accent" cx="15.3" cy="12" r="1.4" fill="var(--accent)"/>`,
    ),
  star: (s = 14) =>
    svg(
      s,
      `<path class="pz-ico-accent" d="M12 3.4l2.5 5.1 5.6.8-4.1 4 .96 5.6L12 16.2l-4.96 2.7.96-5.6-4.1-4 5.6-.8L12 3.4Z" fill="var(--accent)" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>`,
    ),
  edit: (s = 15) =>
    svg(
      s,
      `<path d="M4.5 19.5h4.2l9.8-9.8a2.1 2.1 0 0 0 0-3l-1.2-1.2a2.1 2.1 0 0 0-3 0L4.5 15.3v4.2Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M13.2 6.8l4 4" stroke="var(--accent)" stroke-width="2.1" stroke-linecap="round"/>`,
    ),
  thumbUp: (s = 14) =>
    svg(
      s,
      `<path d="M7 10.5V20H4.5A1.5 1.5 0 0 1 3 18.5v-6.5A1.5 1.5 0 0 1 4.5 10.5H7Z" fill="currentColor"/>` +
        `<path class="pz-ico-accent" d="M7 10.5l3.1-6.2a1.7 1.7 0 0 1 3.2.8V9h4.6a2 2 0 0 1 1.96 2.38l-1.1 5.8A2.2 2.2 0 0 1 16.6 19H7v-8.5Z" stroke="var(--accent)" stroke-width="2" stroke-linejoin="round"/>`,
    ),
  frameFull: (s = 15) =>
    svg(
      s,
      `<path d="M4.5 9V5.5A1 1 0 0 1 5.5 4.5H9M15 4.5h3.5a1 1 0 0 1 1 1V9M19.5 15v3.5a1 1 0 0 1-1 1H15M9 19.5H5.5a1 1 0 0 1-1-1V15" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<circle class="pz-ico-accent" cx="12" cy="9.5" r="2.2" fill="var(--accent)"/>` +
        `<path class="pz-ico-accent" d="M8.8 16.5a3.2 3.2 0 0 1 6.4 0" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/>`,
    ),
  frameBust: (s = 15) =>
    svg(
      s,
      `<rect x="4" y="4" width="16" height="16" rx="3.2" stroke="currentColor" stroke-width="2"/>` +
        `<circle class="pz-ico-accent" cx="12" cy="10" r="2.7" fill="var(--accent)"/>` +
        `<path class="pz-ico-accent" d="M7.6 18.2a4.6 4.6 0 0 1 8.8 0" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/>`,
    ),
  clickThrough: (s = 15) =>
    svg(
      s,
      `<path d="M6.2 4.5l11.2 6.8-4.7 1.5-2.1 4.6-4.4-12.9Z" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M14.5 14.5l5 5M19.5 14.5l-5 5" stroke="var(--accent)" stroke-width="2.1" stroke-linecap="round"/>`,
    ),
  mic: (s = 16) =>
    svg(
      s,
      `<rect class="pz-ico-accent" x="9" y="3.5" width="6" height="10.5" rx="3" fill="var(--accent)" stroke="currentColor" stroke-width="1.6"/>` +
        `<path d="M6.2 11a5.8 5.8 0 0 0 11.6 0M12 16.8V20.5M9 20.5h6" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>`,
    ),
  micOff: (s = 16) =>
    svg(
      s,
      `<rect x="9" y="3.5" width="6" height="10.5" rx="3" stroke="currentColor" stroke-width="1.8"/>` +
        `<path d="M6.2 11a5.8 5.8 0 0 0 11.6 0M12 16.8V20.5M9 20.5h6" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>` +
        `<path class="pz-ico-accent" d="M4.5 4.5l15 15" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round"/>`,
    ),
  send: (s = 16) =>
    svg(
      s,
      `<path class="pz-ico-accent" d="M4.2 5.2l16.2 6.8-16.2 6.8 3.2-6.8-3.2-6.8Z" fill="var(--accent)" fill-opacity="0.28" stroke="var(--accent)" stroke-width="1.9" stroke-linejoin="round"/>` +
        `<path d="M7.4 12h6.8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
    ),
};

export const PLAYER_ICONS = {
  play: (s = 20) =>
    svg(
      s,
      s >= 20
        ? `<path class="pz-ico-accent" d="M6.8 5.4c0-.84.92-1.35 1.63-.9l9.6 6.4c.67.42.67 1.38 0 1.8l-9.6 6.4c-.71.45-1.63-.06-1.63-.9V5.4Z" fill="var(--accent)"/>` +
            `<path d="M20 4.2v4.3" stroke="currentColor" stroke-width="1.65" stroke-linecap="round"/>` +
            `<path d="M20 4.2l2.1-.6v1.4l-2.1.6Z" fill="currentColor"/>` +
            `<circle cx="18.8" cy="8.7" r="1.4" fill="currentColor"/>`
        : `<path class="pz-ico-accent" d="M8.2 4.9c0-.88.96-1.42 1.7-.96l10.2 6.86a1.12 1.12 0 0 1 0 1.92L9.9 19.58c-.74.46-1.7-.08-1.7-.96V4.9Z" fill="var(--accent)"/>`,
    ),
  pause: (s = 20) =>
    svg(
      s,
      s >= 20
        ? `<path class="pz-ico-accent" d="M4.2 12.2v-1.5a7.8 7.8 0 0 1 15.6 0v1.5" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/>` +
            `<rect class="pz-ico-accent" x="2.8" y="11" width="2.6" height="4.4" rx="1.3" fill="var(--accent)"/>` +
            `<rect class="pz-ico-accent" x="18.6" y="11" width="2.6" height="4.4" rx="1.3" fill="var(--accent)"/>` +
            `<rect x="7.4" y="8.2" width="3.5" height="10.8" rx="1.6" fill="currentColor"/>` +
            `<rect x="13.1" y="8.2" width="3.5" height="10.8" rx="1.6" fill="currentColor"/>`
        : `<rect x="5.5" y="4.5" width="4.8" height="15" rx="1.7" fill="currentColor"/>` +
            `<rect class="pz-ico-accent" x="13.7" y="4.5" width="4.8" height="15" rx="1.7" fill="var(--accent)"/>`,
    ),
  stop: (s = 15) =>
    svg(
      s,
      `<rect x="4.8" y="4.8" width="14.4" height="14.4" rx="3" stroke="currentColor" stroke-width="2"/>` +
        `<rect class="pz-ico-accent" x="8.6" y="8.6" width="6.8" height="6.8" rx="1.5" fill="var(--accent)"/>`,
    ),
  prev: (s = 20) =>
    svg(
      s,
      `<rect class="pz-ico-accent" x="4.2" y="5.6" width="2.8" height="12.8" rx="1.3" fill="var(--accent)"/>` +
        `<path d="M17.2 6.2c.72-.44 1.65.08 1.65.94v9.72c0 .86-.93 1.38-1.65.94l-8.1-4.86a1.1 1.1 0 0 1 0-1.88l8.1-4.86Z" fill="currentColor"/>` +
        (s >= 20
          ? `<path class="pz-ico-accent" d="M20.6 2.8v3.6" stroke="var(--accent)" stroke-width="1.5" stroke-linecap="round"/><circle class="pz-ico-accent" cx="19.6" cy="6.6" r="1.25" fill="var(--accent)"/>`
          : ""),
    ),
  next: (s = 20) =>
    svg(
      s,
      `<path d="M6.8 6.2c-.72-.44-1.65.08-1.65.94v9.72c0 .86.93 1.38 1.65.94l8.1-4.86a1.1 1.1 0 0 0 0-1.88L6.8 6.2Z" fill="currentColor"/>` +
        `<rect class="pz-ico-accent" x="17" y="5.6" width="2.8" height="12.8" rx="1.3" fill="var(--accent)"/>` +
        (s >= 20
          ? `<path class="pz-ico-accent" d="M20.8 2.8v3.6" stroke="var(--accent)" stroke-width="1.5" stroke-linecap="round"/><circle class="pz-ico-accent" cx="19.8" cy="6.6" r="1.25" fill="var(--accent)"/>`
          : ""),
    ),
  shuffle: (s = 17) =>
    svg(
      s,
      `<path d="M4 17.5L19.5 6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>` +
        `<path d="M16 5.5h4.2v4.2" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M4 6.5l5.2 4.6M14.5 14.5l5 4" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/>` +
        `<path class="pz-ico-accent" d="M20.2 14.8V19H16" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
    ),
  repeat: (s = 17) =>
    svg(
      s,
      `<path d="M17 2.8l3.6 3.6L17 10M3.5 11.2V9.8a3.6 3.6 0 0 1 3.6-3.6h13.2" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M7 21.2l-3.6-3.6L7 14M20.5 12.8v1.4a3.6 3.6 0 0 1-3.6 3.6H3.7" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
    ),
  repeatOne: (s = 17) =>
    svg(
      s,
      `<path d="M17 2.8l3.6 3.6L17 10M3.5 11.2V9.8a3.6 3.6 0 0 1 3.6-3.6h13.2" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M7 21.2l-3.6-3.6L7 14M20.5 12.8v1.4a3.6 3.6 0 0 1-3.6 3.6H3.7" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M10.8 10.2h1.4v4.4" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
    ),
  sleep: (s = 15) =>
    svg(
      s,
      `<path d="M19.8 13.6A8.2 8.2 0 1 1 10.4 4.2a6.4 6.4 0 0 0 9.4 9.4Z" fill="currentColor"/>` +
        `<path class="pz-ico-accent" d="M17.8 3.2l.55 1.45 1.45.55-1.45.55-.55 1.45-.55-1.45-1.45-.55 1.45-.55.55-1.45Z" fill="var(--accent)"/>`,
    ),
  eq: (s = 15) => UI_ICONS.equalizer(s),
  lyrics: (s = 15) =>
    svg(
      s,
      `<path d="M9.2 17.5V5.2l10.6-2.4v12.3" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<circle class="pz-ico-accent" cx="6.6" cy="17.8" r="2.7" fill="var(--accent)"/>` +
        `<circle class="pz-ico-accent" cx="17.2" cy="15.4" r="2.7" fill="var(--accent)"/>`,
    ),
  pip: (s = 15) =>
    svg(
      s,
      `<rect x="2.5" y="4" width="19" height="14" rx="2.5" stroke="currentColor" stroke-width="2"/>` +
        `<rect class="pz-ico-accent" x="11.8" y="9.2" width="7.2" height="6.2" rx="1.4" fill="var(--accent)"/>`,
    ),
  volHigh: (s = 18) =>
    svg(
      s,
      `<path d="M11 5.2L6.2 9H3.2a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h3L11 18.8V5.2Z" fill="currentColor"/>` +
        `<path class="pz-ico-accent" d="M15 8.8a4.6 4.6 0 0 1 0 6.4M18.4 5.6a9.1 9.1 0 0 1 0 12.8" stroke="var(--accent)" stroke-width="2.1" stroke-linecap="round"/>`,
    ),
  volLow: (s = 18) =>
    svg(
      s,
      `<path d="M11 5.2L6.2 9H3.2a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h3L11 18.8V5.2Z" fill="currentColor"/>` +
        `<path class="pz-ico-accent" d="M15.4 8.8a4.6 4.6 0 0 1 0 6.4" stroke="var(--accent)" stroke-width="2.1" stroke-linecap="round"/>`,
    ),
  volMute: (s = 18) =>
    svg(
      s,
      `<path d="M11 5.2L6.2 9H3.2a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h3L11 18.8V5.2Z" fill="currentColor"/>` +
        `<path class="pz-ico-accent" d="M21 9.2l-5.6 5.6M15.4 9.2l5.6 5.6" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round"/>`,
    ),
  expand: (s = 16) =>
    svg(
      s,
      `<path d="M15 3.5h5.5V9M20.5 3.5L14 10" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M9 20.5H3.5V15M3.5 20.5L10 14" stroke="var(--accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
    ),
  close: (s = 16) => UI_ICONS.close(s),
  download: (s = 14) => NAV_ICONS.downloads(s),
  headphones: (s = 14) =>
    svg(
      s,
      `<path d="M3.5 14v-2.6a8.5 8.5 0 0 1 17 0V14" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/>` +
        `<rect class="pz-ico-accent" x="2.5" y="13" width="4.4" height="6.8" rx="2" fill="var(--accent)"/>` +
        `<rect class="pz-ico-accent" x="17.1" y="13" width="4.4" height="6.8" rx="2" fill="var(--accent)"/>`,
    ),
  video: (s = 14) =>
    svg(
      s,
      `<rect x="2.5" y="5" width="19" height="14" rx="2.8" stroke="currentColor" stroke-width="2"/>` +
        `<path class="pz-ico-accent" d="M10.2 9.2c0-.62.68-1 1.2-.67l4.3 2.8a.8.8 0 0 1 0 1.34l-4.3 2.8c-.52.33-1.2-.05-1.2-.67V9.2Z" fill="var(--accent)"/>`,
    ),
  external: (s = 14) => UI_ICONS.external(s),
  back: (s = 14) =>
    svg(
      s,
      `<path class="pz-ico-accent" d="M19 12H6.2" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round"/>` +
        `<path d="M11.6 6.2L5.8 12l5.8 5.8" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
    ),
  ambient: (s = 14) =>
    svg(
      s,
      `<circle class="pz-ico-accent" cx="12" cy="12" r="4.2" fill="var(--accent)"/>` +
        `<path d="M12 2.4v2.1M12 19.5v2.1M5.1 5.1l1.5 1.5M17.4 17.4l1.5 1.5M2.4 12h2.1M19.5 12h2.1M5.1 18.9l1.5-1.5M17.4 6.6l1.5-1.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>`,
    ),
  musicNote: (s = 56) =>
    svg(
      s,
      `<path d="M9.2 17.6V5.4l10.6-2.4v12.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<circle class="pz-ico-accent" cx="6.6" cy="17.8" r="2.8" fill="var(--accent)"/>` +
        `<circle class="pz-ico-accent" cx="17.2" cy="15.4" r="2.8" fill="var(--accent)"/>`,
    ),
  replay: (s = 18) =>
    svg(
      s,
      `<path d="M4.6 12a7.6 7.6 0 1 0 2.2-5.4L4.6 8.8" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M4.2 4.6v4.2h4.2" stroke="var(--accent)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>`,
    ),
  subtitles: (s = 18) =>
    svg(
      s,
      `<rect x="2.8" y="4.8" width="18.4" height="14.4" rx="2.8" stroke="currentColor" stroke-width="2"/>` +
        `<path class="pz-ico-accent" d="M6.8 11.2h4.2M13.2 11.2h4M6.8 14.8h6.4M15.4 14.8h1.8" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/>`,
    ),
  audioLang: (s = 18) =>
    svg(
      s,
      `<circle cx="12" cy="12" r="8.8" stroke="currentColor" stroke-width="2"/>` +
        `<ellipse class="pz-ico-accent" cx="12" cy="12" rx="4" ry="8.8" stroke="var(--accent)" stroke-width="1.8"/>` +
        `<path d="M3.6 9.2h16.8M3.6 14.8h16.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>`,
    ),
  quality: (s = 18) => NAV_ICONS.config(s),
  theater: (s = 18) =>
    svg(
      s,
      `<rect x="2.5" y="5.5" width="19" height="13" rx="2.4" stroke="currentColor" stroke-width="2"/>` +
        `<path class="pz-ico-accent" d="M5.6 9.2v5.6M18.4 9.2v5.6" stroke="var(--accent)" stroke-width="2" stroke-linecap="round"/>`,
    ),
  theaterActive: (s = 18) =>
    svg(
      s,
      `<rect x="2.5" y="5.5" width="19" height="13" rx="2.4" stroke="currentColor" stroke-width="2"/>` +
        `<rect class="pz-ico-accent" x="5.4" y="8.4" width="13.2" height="7.2" rx="1.2" fill="var(--accent)"/>`,
    ),
  fullscreen: (s = 18) =>
    svg(
      s,
      `<path d="M8.5 3.5H5.2A1.7 1.7 0 0 0 3.5 5.2v3.3M15.5 20.5h3.3a1.7 1.7 0 0 0 1.7-1.7v-3.3" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M20.5 8.5V5.2a1.7 1.7 0 0 0-1.7-1.7h-3.3M3.5 15.5v3.3a1.7 1.7 0 0 0 1.7 1.7h3.3" stroke="var(--accent)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>`,
    ),
  fullscreenExit: (s = 18) =>
    svg(
      s,
      `<path d="M8.5 3.5v3.3a1.7 1.7 0 0 1-1.7 1.7H3.5M15.5 20.5v-3.3a1.7 1.7 0 0 1 1.7-1.7h3.3" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<path class="pz-ico-accent" d="M15.5 3.5v3.3a1.7 1.7 0 0 0 1.7 1.7h3.3M8.5 20.5v-3.3a1.7 1.7 0 0 0-1.7-1.7H3.5" stroke="var(--accent)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>`,
    ),
  frameBack: (s = 16) =>
    svg(
      s,
      `<path d="M12.8 6.4c.72-.44 1.65.08 1.65.94v9.32c0 .86-.93 1.38-1.65.94l-7.2-4.66a1.1 1.1 0 0 1 0-1.88l7.2-4.66Z" fill="currentColor"/>` +
        `<rect class="pz-ico-accent" x="17" y="5.8" width="2.6" height="12.4" rx="1.2" fill="var(--accent)"/>`,
    ),
  frameNext: (s = 16) =>
    svg(
      s,
      `<rect class="pz-ico-accent" x="4.4" y="5.8" width="2.6" height="12.4" rx="1.2" fill="var(--accent)"/>` +
        `<path d="M11.2 6.4c-.72-.44-1.65.08-1.65.94v9.32c0 .86.93 1.38 1.65.94l7.2-4.66a1.1 1.1 0 0 0 0-1.88l-7.2-4.66Z" fill="currentColor"/>`,
    ),
};
