"use strict";
// 公司名 / 应用名 / logo，以及全站用的线条图标。改 logo 时 index.html 启动页、app-icon.svg、scripts/make_icons.py 一起改。

const COMPANY_NAME = "天津锦利国际贸易有限公司";
const APP_NAME = "ERP";
const APP_LOGO = `
  <svg viewBox="0 0 512 512" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <defs>
      <linearGradient id="erp-bg" x1="60" y1="30" x2="440" y2="490" gradientUnits="userSpaceOnUse">
        <stop stop-color="#2BB3C9"/><stop offset=".55" stop-color="#0E7490"/><stop offset="1" stop-color="#0A4A5C"/>
      </linearGradient>
    </defs>
    <rect width="512" height="512" rx="116" fill="url(#erp-bg)"/>
    <rect x="132" y="104" width="248" height="304" rx="26" fill="#fff"/>
    <path d="M158 104H354A26 26 0 0 1 380 130V186H132V130A26 26 0 0 1 158 104Z" fill="#A8E2EE"/>
    <path d="M132 260H380M132 334H380M214 186V408" stroke="#0E7490" stroke-width="16"/>
  </svg>`;

// 线条图标：统一 24 格、1.7 线宽，用 currentColor 跟着文字颜色走
const ICONS = {
  home: `<path d="M4 10.5 12 4l8 6.5"/><path d="M6 10v9.2a.8.8 0 0 0 .8.8h10.4a.8.8 0 0 0 .8-.8V10"/>`,
  contract: `<path d="M6.5 3.5h7l4.5 4.5v11.5a1 1 0 0 1-1 1H6.5a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1z"/><path d="M13.5 3.5V8H18"/><path d="M8.5 12.5h7M8.5 16h7"/>`,
  style: `<path d="M8.5 4l3.5 2 3.5-2 3 3-2 2v11H7.5V9l-2-2z"/>`,
  mine: `<circle cx="12" cy="8" r="3.6"/><path d="M4.8 20a7.2 7.2 0 0 1 14.4 0"/>`,
  users: `<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19.5c0-3.2 2.5-5.5 5.5-5.5s5.5 2.3 5.5 5.5"/><path d="M15.5 5.6a3 3 0 0 1 0 5.8M17 14.2c2 .6 3.5 2.6 3.5 5.3"/>`,
  plus: `<path d="M12 5v14M5 12h14"/>`,
  close: `<path d="M6 6l12 12M18 6L6 18"/>`,
  search: `<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>`,
  trash: `<path d="M4 6.5h16M9 6.5V4.5h6v2M6.5 6.5l1 13h9l1-13M10 10.5v5.5M14 10.5v5.5"/>`,
  copy: `<rect x="8" y="8" width="11.5" height="11.5" rx="2"/><path d="M15.5 8V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2"/>`,
  download: `<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5"/><path d="M5 19.5h14"/>`,
  upload: `<path d="M12 15V4M7.5 8.5 12 4l4.5 4.5"/><path d="M5 19.5h14"/>`,
  edit: `<path d="M5 19l1-4L16 5l3 3L9 18z"/><path d="M14 7l3 3"/>`,
  up: `<path d="M12 18V6M6.5 11.5 12 6l5.5 5.5"/>`,
  down: `<path d="M12 6v12M6.5 12.5 12 18l5.5-5.5"/>`,
  check: `<path d="M5 12.5l4.5 4.5L19 7.5"/>`,
  warn: `<path d="M12 4 21 19.5H3z"/><path d="M12 10v4.5M12 17.2v.3"/>`,
  table: `<rect x="4" y="4.5" width="16" height="15" rx="2"/><path d="M4 9.5h16M4 14.5h16M10 9.5v10"/>`,
  layers: `<path d="M12 4 20.5 8.5 12 13 3.5 8.5z"/><path d="M3.5 12.5 12 17l8.5-4.5M3.5 16.5 12 21l8.5-4.5"/>`,
  yen: `<circle cx="12" cy="12" r="8.5"/><path d="M9 7.5l3 4.5 3-4.5M12 12v5M9.5 13h5M9.5 15.2h5"/>`,
  grid: `<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 12h16M12 4v16"/>`,
  inbox: `<path d="M4 13l2.2-7.2A1.5 1.5 0 0 1 7.6 4.7h8.8a1.5 1.5 0 0 1 1.4 1.1L20 13v5.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5z"/><path d="M4 13h4.5l1 2h5l1-2H20"/>`,
  refresh: `<path d="M19 12a7 7 0 1 1-2.05-4.95"/><path d="M19 4.5V8h-3.5"/>`,
  logout: `<path d="M14 5H6.5A1.5 1.5 0 0 0 5 6.5v11A1.5 1.5 0 0 0 6.5 19H14"/><path d="M10 12h10M16.5 8.5 20 12l-3.5 3.5"/>`,
  key: `<circle cx="8" cy="15" r="3.5"/><path d="M10.5 12.5 19 4M16 7l2.5 2.5M14 9l2 2"/>`,
  phone: `<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 17.5h2"/>`,
};
const icon = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"
  stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[k] || ""}</svg>`;
