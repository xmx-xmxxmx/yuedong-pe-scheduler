import { analyzeSchedule, buildHealthSummary } from '/shared/conflicts.js';
import {
  CONFLICT_TYPES,
  DAY_NAMES,
  HEALTH_DIMENSIONS,
  INTENSITY,
} from '/shared/constants.js';
import { dayName, getRequiredHours, normalizeRules } from '/shared/utils.js';
import { brandMark, icon } from './icons.js';

// ---------------------------------------------------------------------------
// 全局状态
// ---------------------------------------------------------------------------
export const state = {
  data: null,
  semesterId: null,
  view: 'dashboard',
  analysis: null,
  health: null,
  rulesDirty: false,
  onRulesDiscard: null,
  dataTab: 'grades',
  scheduleView: { type: 'class', id: null },
  recordsTab: 'revisions',
  lastAutoReport: null,
  highlightLessonId: null,
  conflictFilter: 'all',
  miniClassId: null,
  dataSearch: {},
  dataFilters: {},
};

const VIEWS = new Map();

const VIEW_META = {
  dashboard: { title: '工作台', subtitle: '排课进度、资源健康度与待办一览', crumb: '工作台', tip: '拖动课表里的课卡就能调课，系统会实时帮你检查冲突。' },
  timetable: { title: '周课表', subtitle: '按班级、教师或场地查看；支持拖拽调课、互换、代课、导出与打印', crumb: '周课表', tip: '点击空白格可直接添加课时；点击课卡可编辑或发起调课。' },
  scheduler: { title: '自动排课', subtitle: '按年级适配、活动强度与资源约束，一键生成无冲突周课表', crumb: '自动排课', tip: '首次排课或大调整建议选择“重新排全部”；小范围缺课用“仅补排未满课时”。' },
  conflicts: { title: '冲突检测', subtitle: '从教师、班级、场地、器材、年级适配与强度六个维度实时体检', crumb: '冲突检测', tip: '调课失败时系统会在这里列出具体原因，修改数据或规则后也会自动重检。' },
  data: { title: '基础数据', subtitle: '维护年级、班级、教师、体育项目、场地、器材与学期', crumb: '基础数据', tip: '教师“擅长项目”留空表示可任教任意项目；带“不可用时段”的教师不会被自动排课选中。' },
  rules: { title: '排课规则', subtitle: '硬约束会被严格执行，软偏好只在自动排课时尽量满足', crumb: '排课规则', tip: '修改规则后当前课表会自动重检；如果出现冲突或课时不足，重新自动排课即可。' },
  records: { title: '存档与记录', subtitle: '保存课表快照、恢复历史版本、追溯每一次调整', crumb: '存档与记录', tip: '重要调整前先保存一份课表存档，出问题可以随时恢复。' },
};

const NAV_GROUPS = [
  {
    label: '教学工作',
    items: [
      { id: 'dashboard', icon: 'dashboard', label: '工作台' },
      { id: 'timetable', icon: 'calendar', label: '周课表' },
      { id: 'scheduler', icon: 'sparkles', label: '自动排课' },
    ],
  },
  {
    label: '规则与资源',
    items: [
      { id: 'conflicts', icon: 'shield', label: '冲突检测', badge: 'conflicts' },
      { id: 'data', icon: 'database', label: '基础数据' },
      { id: 'rules', icon: 'sliders', label: '排课规则' },
    ],
  },
  {
    label: '档案',
    items: [{ id: 'records', icon: 'archive', label: '存档与记录' }],
  },
];

export function registerView(name, renderFn) {
  VIEWS.set(name, renderFn);
}

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------
export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function hexToRgba(hex, alpha = 1) {
  const h = String(hex || '#2563EB').replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0').slice(0, 6);
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function fmtDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtFullDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function relativeTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const p = (n) => String(n).padStart(2, '0');
  const yesterday = new Date(now.getTime() - 86400000);
  if (sameDay) return `今天 ${p(d.getHours())}:${p(d.getMinutes())}`;
  if (d.toDateString() === yesterday.toDateString()) return `昨天 ${p(d.getHours())}:${p(d.getMinutes())}`;
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function pct(a, b) {
  if (!b) return 0;
  return Math.max(0, Math.min(100, Math.round((a / b) * 100)));
}

export function lookup(collection, id) {
  if (!state.data) return null;
  return (state.data[collection] || []).find((item) => item.id === id) || null;
}

export const getSemesterById = (id) => lookup('semesters', id);
export const getSemester = () => lookup('semesters', state.semesterId);
export const currentLessons = (semesterId = state.semesterId) => (state.data?.lessons || []).filter((l) => l.semesterId === semesterId);
export const getActivity = (id) => lookup('activities', id);
export const getClass = (id) => lookup('classes', id);
export const getTeacher = (id) => lookup('teachers', id);
export const getVenue = (id) => lookup('venues', id);
export const getGrade = (id) => lookup('grades', id);
export const getEquipment = (id) => lookup('equipment', id);

export function currentRules() {
  return normalizeRules(getSemester()?.rules);
}

export function ensureScheduleSelection() {
  const { type } = state.scheduleView;
  const collection = type === 'teacher' ? 'teachers' : type === 'venue' ? 'venues' : 'classes';
  const list = state.data?.[collection] || [];
  const exists = list.some((x) => x.id === state.scheduleView.id);
  if (!exists) state.scheduleView = { type, id: list[0]?.id || null };
}

export function ensureMiniClass() {
  const classes = state.data?.classes || [];
  if (!state.miniClassId || !classes.some((c) => c.id === state.miniClassId)) {
    state.miniClassId = classes[0]?.id || null;
  }
}

export function recompute() {
  const sem = getSemester();
  if (!sem) {
    state.analysis = null;
    state.health = [];
    return;
  }
  state.analysis = analyzeSchedule(state.data, sem, currentLessons(sem.id));
  state.health = buildHealthSummary(state.analysis);
}

// ---------------------------------------------------------------------------
// 保存状态
// ---------------------------------------------------------------------------
let savePill = { state: 'saved', text: '所有更改已保存' };
let pendingSaves = 0;

export function paintSavePill() {
  const el = document.getElementById('save-pill');
  if (!el) return;
  el.dataset.state = savePill.state;
  const textEl = el.querySelector('.save-pill-text');
  if (textEl) textEl.textContent = savePill.text;
  const iconEl = el.querySelector('.save-pill-icon');
  if (iconEl) iconEl.innerHTML = savePill.state === 'saving' ? '<span class="spinner spinner-sm"></span>' : icon(savePill.state === 'saved' ? 'check' : savePill.state === 'error' ? 'alert' : 'edit', 14);
}

export function setSavePill(nextState, text) {
  savePill = { state: nextState, text };
  paintSavePill();
}

export function setRulesDirty(dirty) {
  state.rulesDirty = Boolean(dirty);
  if (pendingSaves === 0) {
    if (dirty) setSavePill('dirty', '规则有未保存修改');
    else setSavePill('saved', '所有更改已保存');
  }
}

export class ApiError extends Error {
  constructor(message, status = 0, payload = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
    this.conflicts = payload.conflicts || null;
    this.analysis = payload.analysis || null;
  }
}

export async function api(method, path, body) {
  pendingSaves += 1;
  setSavePill('saving', '正在保存…');
  try {
    const res = await fetch(path, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let payload = {};
    try {
      payload = await res.json();
    } catch {
      payload = {};
    }
    pendingSaves = Math.max(0, pendingSaves - 1);
    if (!res.ok) {
      setSavePill('error', '保存未完成');
      throw new ApiError(payload.error || `请求失败（HTTP ${res.status}）`, res.status, payload);
    }
    if (pendingSaves === 0) {
      if (state.rulesDirty) setSavePill('dirty', '规则有未保存修改');
      else setSavePill('saved', '所有更改已保存');
    }
    return payload;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    pendingSaves = Math.max(0, pendingSaves - 1);
    setSavePill('error', '无法连接服务器');
    throw new ApiError('无法连接服务器，请确认服务正在运行后重试。', 0, {});
  }
}

export async function loadData() {
  const res = await fetch('/api/data', { cache: 'no-store' });
  if (!res.ok) throw new Error('加载数据失败，请确认服务正在运行');
  const data = await res.json();
  state.data = data;
  if (!state.semesterId || !data.semesters.some((s) => s.id === state.semesterId)) {
    state.semesterId = (data.semesters.find((s) => s.isActive) || data.semesters[0])?.id || null;
  }
  recompute();
  ensureScheduleSelection();
  ensureMiniClass();
}

export async function refreshAll() {
  await loadData();
  renderApp();
}

// ---------------------------------------------------------------------------
// Toast / Modal / Confirm
// ---------------------------------------------------------------------------
export function toast(message, type = 'success', { title, duration = 4600 } = {}) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const icons = { success: 'check', error: 'alert', warning: 'alert', info: 'info' };
  const titles = { success: '操作成功', error: '操作未完成', warning: '请注意', info: '提示' };
  while (root.children.length >= 4) root.firstElementChild.remove();
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = `
    <div class="toast-icon">${icon(icons[type] || 'info', 18)}</div>
    <div class="toast-content">
      <div class="toast-title">${esc(title ?? titles[type] ?? '提示')}</div>
      <div class="toast-msg">${esc(message)}</div>
    </div>
    <button class="toast-x" type="button" aria-label="关闭提示">${icon('x', 15)}</button>`;
  const remove = () => {
    if (!el.isConnected) return;
    el.classList.add('toast-out');
    setTimeout(() => el.remove(), 220);
  };
  el.querySelector('.toast-x').addEventListener('click', remove);
  root.appendChild(el);
  const timer = setTimeout(remove, duration);
  el.addEventListener('mouseenter', () => clearTimeout(timer), { once: true });
}

let modalOnClose = null;
let modalEl = null;

export function openModal({
  title,
  subtitle = '',
  iconName = '',
  iconTone = 'brand',
  body = '',
  footer = '',
  size = 'md',
  dismissible = true,
  onMount = null,
  onClose = null,
  className = '',
}) {
  closeModal();
  const root = document.getElementById('modal-root');
  const iconHtml = iconName ? `<div class="modal-icon tone-${iconTone}">${icon(iconName, 22)}</div>` : '';
  root.innerHTML = `
    <div class="modal-overlay">
      <div class="modal modal-${size} ${className}" role="dialog" aria-modal="true" aria-labelledby="modal-title" tabindex="-1">
        <div class="modal-head">
          <div class="modal-head-left">
            ${iconHtml}
            <div>
              <h2 id="modal-title">${esc(title)}</h2>
              ${subtitle ? `<p class="modal-sub">${esc(subtitle)}</p>` : ''}
            </div>
          </div>
          ${dismissible ? `<button class="icon-btn modal-close" type="button" aria-label="关闭弹窗" data-modal-x>${icon('x', 20)}</button>` : ''}
        </div>
        <div class="modal-body">${body}</div>
        ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
      </div>
    </div>`;
  document.body.classList.add('modal-open');
  modalEl = root.querySelector('.modal');
  modalOnClose = onClose;
  const overlay = root.querySelector('.modal-overlay');
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay && dismissible) dismissModal();
  });
  const xBtn = root.querySelector('[data-modal-x]');
  if (xBtn) xBtn.addEventListener('click', () => dismissModal());
  root.querySelectorAll('[data-modal-close]').forEach((btn) => btn.addEventListener('click', () => dismissModal()));
  if (onMount) onMount({ modal: modalEl, body: root.querySelector('.modal-body'), footer: root.querySelector('.modal-foot') });
  setTimeout(() => modalEl?.focus?.({ preventScroll: true }), 30);
  return { modal: modalEl, body: root.querySelector('.modal-body'), footer: root.querySelector('.modal-foot'), close: dismissModal };
}

export function closeModal() {
  const root = document.getElementById('modal-root');
  if (!root) return;
  root.innerHTML = '';
  document.body.classList.remove('modal-open');
  modalOnClose = null;
  modalEl = null;
}

function dismissModal() {
  const cb = modalOnClose;
  closeModal();
  if (cb) cb();
}

export function confirmDialog({
  title = '请确认操作',
  message = '',
  detail = '',
  confirmText = '确认',
  cancelText = '取消',
  tone = 'primary',
  iconName = 'info',
}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      closeModal();
      resolve(value);
    };
    const toneClass = tone === 'danger' ? 'btn-danger' : 'btn-primary';
    openModal({
      title,
      iconName,
      iconTone: tone === 'danger' ? 'danger' : 'brand',
      size: 'sm',
      body: `
        <div class="confirm-body">
          <p class="confirm-msg">${esc(message)}</p>
          ${detail ? `<div class="confirm-detail">${esc(detail)}</div>` : ''}
        </div>`,
      footer: `
        <button class="btn btn-ghost" type="button" data-confirm-cancel>${esc(cancelText)}</button>
        <button class="btn ${toneClass}" type="button" data-confirm-ok>${esc(confirmText)}</button>`,
      onClose: () => finish(false),
      onMount: ({ footer }) => {
        footer.querySelector('[data-confirm-cancel]').addEventListener('click', () => finish(false));
        footer.querySelector('[data-confirm-ok]').addEventListener('click', () => finish(true));
      },
    });
  });
}

export function conflictTypeBadge(conflict) {
  const meta = CONFLICT_TYPES[conflict.type] || { label: conflict.label || conflict.type, short: '冲突' };
  return `<span class="badge badge-conflict">${icon('alert', 12)} ${esc(meta.label)}</span>`;
}

export function conflictListHtml(conflicts, { showSlot = true } = {}) {
  if (!conflicts || conflicts.length === 0) return '';
  return `<div class="conflict-list">${conflicts
    .map((c) => {
      const meta = CONFLICT_TYPES[c.type] || { label: c.label || c.type };
      return `<div class="conflict-item">
        <div class="conflict-item-icon">${icon('alert', 16)}</div>
        <div class="conflict-item-main">
          <div class="conflict-item-head"><span class="conflict-tag">${esc(meta.label || c.label)}</span>${showSlot && c.day ? `<span class="conflict-slot">${dayName(c.day)}${c.period != null ? ` 第${c.period}节` : '（全天）'}</span>` : ''}</div>
          <div class="conflict-item-msg">${esc(c.message)}</div>
        </div>
      </div>`;
    })
    .join('')}</div>`;
}

export function openConflictDialog(title, conflicts, subtitle = '请根据以下原因调整，系统不会保存存在冲突的修改。') {
  openModal({
    title,
    subtitle,
    iconName: 'alert',
    iconTone: 'danger',
    size: 'md',
    className: 'modal-conflict',
    body: `${conflictListHtml(conflicts)}`,
    footer: `<button class="btn btn-primary" type="button" data-modal-close>知道了，去调整</button>`,
  });
}

export function showApiError(err, fallback = '操作未完成') {
  if (err instanceof ApiError && err.conflicts && err.conflicts.length > 0) {
    openConflictDialog(err.message || fallback, err.conflicts);
    return;
  }
  toast(err?.message || fallback, 'error');
}

export function emptyState(iconName, title, desc = '', actionHtml = '') {
  return `<div class="empty-state">
    <div class="empty-icon">${icon(iconName, 26)}</div>
    <div class="empty-title">${esc(title)}</div>
    ${desc ? `<div class="empty-desc">${esc(desc)}</div>` : ''}
    ${actionHtml ? `<div class="empty-action">${actionHtml}</div>` : ''}
  </div>`;
}

export function intensityBadge(intensity, { withIcon = true } = {}) {
  const meta = INTENSITY[Number(intensity)] || INTENSITY[1];
  return `<span class="badge intensity-badge intensity-${Number(intensity) || 1}">${withIcon ? icon('activity', 12) : ''}${esc(meta.label)}</span>`;
}

export function typeBadge(type) {
  const map = {
    hard: '<span class="badge badge-hard">硬约束</span>',
    soft: '<span class="badge badge-soft">软偏好</span>',
  };
  return map[type] || '';
}

export function logTypeMeta(type) {
  const map = {
    auto: { label: '自动排课', tone: 'brand', iconName: 'sparkles' },
    create: { label: '新增课时', tone: 'blue', iconName: 'plus' },
    update: { label: '调整课时', tone: 'amber', iconName: 'edit' },
    delete: { label: '删除课时', tone: 'red', iconName: 'trash' },
    swap: { label: '调课互换', tone: 'violet', iconName: 'swap' },
    substitute: { label: '临时替换', tone: 'amber', iconName: 'userSwap' },
    revert: { label: '恢复教师', tone: 'brand', iconName: 'undo' },
    clear: { label: '清空课表', tone: 'red', iconName: 'trash' },
    rules: { label: '规则变更', tone: 'violet', iconName: 'sliders' },
    revision_create: { label: '保存存档', tone: 'brand', iconName: 'save' },
    revision_restore: { label: '恢复存档', tone: 'blue', iconName: 'history' },
    revision_delete: { label: '删除存档', tone: 'red', iconName: 'trash' },
    system: { label: '系统', tone: 'gray', iconName: 'info' },
  };
  return map[type] || { label: '操作', tone: 'gray', iconName: 'info' };
}

// ---------------------------------------------------------------------------
// 壳层渲染与导航
// ---------------------------------------------------------------------------
function sidebarHtml() {
  const sem = getSemester();
  const meta = VIEW_META[state.view] || VIEW_META.dashboard;
  const conflictCount = state.analysis?.conflictCount || 0;
  const groups = NAV_GROUPS.map((group) => {
    const items = group.items
      .map((item) => {
        const active = state.view === item.id;
        let badge = '';
        if (item.badge === 'conflicts') {
          badge = conflictCount > 0
            ? `<span class="nav-badge nav-badge-danger">${conflictCount}</span>`
            : `<span class="nav-badge nav-badge-ok">${icon('check', 11)}</span>`;
        }
        return `<button class="nav-item ${active ? 'active' : ''}" type="button" data-nav="${item.id}" ${active ? 'aria-current="page"' : ''}>
          <span class="nav-icon">${icon(item.icon, 19)}</span>
          <span class="nav-label">${esc(item.label)}</span>
          ${badge}
        </button>`;
      })
      .join('');
    return `<div class="nav-group"><div class="nav-group-label">${esc(group.label)}</div>${items}</div>`;
  }).join('');

  const schoolName = esc(state.data?.meta?.schoolName || '我的学校');
  return `
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-mark">${brandMark(40)}</div>
        <div>
          <div class="brand-name">跃动排课</div>
          <div class="brand-sub">体育活动编排系统</div>
        </div>
      </div>
      <div class="school-card">
        <div class="school-card-icon">${icon('school', 17)}</div>
        <div class="school-card-text">
          <div class="school-name">${schoolName}</div>
          <div class="school-meta">${sem ? esc(sem.name) : '尚未设置学期'}</div>
        </div>
      </div>
      <nav class="nav" aria-label="主导航">${groups}</nav>
      <div class="sidebar-foot">
        <div class="side-tip">
          <div class="side-tip-icon">${icon('lightbulb', 17)}</div>
          <div>
            <div class="side-tip-title">排课小贴士</div>
            <div class="side-tip-text">${esc(meta.tip)}</div>
          </div>
        </div>
        <div class="side-version">跃动排课 v1.0 · 本地数据自动持久化</div>
      </div>
    </aside>`;
}

function topbarHtml() {
  const meta = VIEW_META[state.view] || VIEW_META.dashboard;
  const semesters = state.data?.semesters || [];
  const options = semesters
    .map((s) => `<option value="${esc(s.id)}" ${s.id === state.semesterId ? 'selected' : ''}>${esc(s.name)}</option>`)
    .join('');
  const pillIcon = savePill.state === 'saving' ? '<span class="spinner spinner-sm"></span>' : icon(savePill.state === 'saved' ? 'check' : savePill.state === 'error' ? 'alert' : 'edit', 14);
  return `
    <header class="topbar">
      <div class="topbar-left">
        <div class="page-crumb"><span>跃动排课</span>${icon('chevronRight', 12)}<span>${esc(meta.crumb)}</span></div>
        <div class="page-title-row">
          <h1 class="page-title">${esc(meta.title)}</h1>
          <span class="page-subtitle">${esc(meta.subtitle)}</span>
        </div>
      </div>
      <div class="topbar-right">
        <div class="save-pill" id="save-pill" data-state="${savePill.state}" title="数据修改会自动保存到本机数据文件">
          <span class="save-pill-icon">${pillIcon}</span>
          <span class="save-pill-text">${esc(savePill.text)}</span>
        </div>
        <label class="semester-switch" title="切换学期">
          <span class="semester-switch-icon">${icon('calendar', 16)}</span>
          <select id="semester-select" aria-label="选择学期">${options}</select>
          ${icon('chevronDown', 14)}
        </label>
        <div class="user-chip" title="当前以教务管理身份使用">
          <div class="avatar">教</div>
          <div class="user-text">
            <div class="user-name">教务老师</div>
            <div class="user-role">教务管理端</div>
          </div>
        </div>
      </div>
    </header>`;
}

export function renderApp() {
  const app = document.getElementById('app');
  if (!app || !state.data) return;
  if (!VIEWS.has(state.view)) state.view = 'dashboard';
  app.innerHTML = `<div class="app-shell">${sidebarHtml()}<div class="main-area">${topbarHtml()}<main id="view-root" class="view-root"></main></div></div>`;
  paintSavePill();
  renderView();
}

export function renderView() {
  const root = document.getElementById('view-root');
  if (!root) return;
  const fn = VIEWS.get(state.view);
  if (!fn) return;
  try {
    fn(root);
  } catch (err) {
    console.error('视图渲染失败', err);
    root.innerHTML = emptyState('alert', '页面渲染遇到问题', err?.message || '请刷新页面重试');
  }
  if (state.highlightLessonId) {
    const id = state.highlightLessonId;
    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-lesson-id="${id}"]`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }
}

export async function navigate(view, params = {}) {
  if (!VIEW_META[view]) return;
  if (state.view === 'rules' && view !== 'rules' && state.rulesDirty) {
    const ok = await confirmDialog({
      title: '放弃未保存的规则修改？',
      message: '你在「排课规则」页有尚未保存的修改，离开后这些修改将丢失。',
      confirmText: '放弃并离开',
      cancelText: '继续编辑',
      tone: 'danger',
      iconName: 'alert',
    });
    if (!ok) return;
    state.rulesDirty = false;
    if (state.onRulesDiscard) state.onRulesDiscard();
    setSavePill('saved', '所有更改已保存');
  }
  state.view = view;
  if (params.dataTab) state.dataTab = params.dataTab;
  if (params.recordsTab) state.recordsTab = params.recordsTab;
  if (params.scheduleView) state.scheduleView = { ...params.scheduleView };
  if (params.highlightLessonId !== undefined) state.highlightLessonId = params.highlightLessonId;
  if (params.conflictFilter) state.conflictFilter = params.conflictFilter;
  if (params.autoTab) state.autoTab = params.autoTab;
  ensureScheduleSelection();
  window.scrollTo({ top: 0 });
  renderApp();
}

export async function switchSemester(id) {
  if (id === state.semesterId) return;
  if (state.rulesDirty) {
    const ok = await confirmDialog({
      title: '放弃未保存的规则修改？',
      message: '切换学期前需要放弃当前未保存的规则修改。',
      confirmText: '放弃并切换',
      tone: 'danger',
      iconName: 'alert',
    });
    if (!ok) {
      renderApp();
      return;
    }
    state.rulesDirty = false;
    if (state.onRulesDiscard) state.onRulesDiscard();
  }
  try {
    const res = await api('POST', `/api/semesters/${id}/activate`, {});
    state.semesterId = id;
    state.highlightLessonId = null;
    state.scheduleView = { type: state.scheduleView.type, id: null };
    await refreshAll();
    toast(res.message || '已切换学期', 'success');
  } catch (err) {
    showApiError(err, '切换学期失败');
    renderApp();
  }
}

function bindGlobalEvents() {
  document.addEventListener('click', (e) => {
    const nav = e.target.closest('[data-nav]');
    if (nav) {
      e.preventDefault();
      navigate(nav.dataset.nav);
    }
  });
  document.addEventListener('change', (e) => {
    if (e.target && e.target.id === 'semester-select') {
      switchSemester(e.target.value);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const modal = document.querySelector('#modal-root .modal');
      if (modal) {
        e.preventDefault();
        dismissModal();
      }
    }
  });
  window.addEventListener('beforeunload', (e) => {
    if (state.rulesDirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

export async function bootstrap() {
  bindGlobalEvents();
  try {
    await loadData();
  } catch (err) {
    document.getElementById('app').innerHTML = `
      <div class="boot-error">
        <div class="boot-error-card">
          ${emptyState('alert', '无法加载排课数据', err?.message || '请确认服务已启动（npm start），然后重试。', '<button class="btn btn-primary" type="button" id="boot-retry">重新加载</button>')}
        </div>
      </div>`;
    document.getElementById('boot-retry')?.addEventListener('click', () => location.reload());
    return;
  }
  renderApp();
}

// 一些供视图复用的派生数据
export function getHealthByKey(key) {
  return (state.health || []).find((h) => h.key === key) || { key, ok: true, count: 0, detail: '', conflicts: [], gaps: [] };
}

export function ruleSummaryChips(rules = currentRules()) {
  const chips = [
    { text: `每班每日 ≤ ${rules.maxDailyPePerClass} 节`, kind: 'hard' },
    { text: rules.maxSameActivityPerWeek > 0 ? `同一项目每周 ≤ ${rules.maxSameActivityPerWeek} 节` : '同一项目每周不限', kind: 'hard' },
    rules.noSameActivitySameDay ? { text: '同日不重复同一项目', kind: 'hard' } : null,
    rules.enforceIntensity ? { text: '执行年级强度控制', kind: 'hard' } : { text: '未启用强度控制', kind: 'off' },
    rules.requireSpecialty ? { text: '教师须任教擅长项目', kind: 'hard' } : { text: '教师专长仅作优先', kind: 'soft' },
    rules.avoidFirstPeriod ? { text: '尽量避开第 1 节', kind: 'soft' } : null,
    rules.balanceDays ? { text: '课时均衡分布到不同日期', kind: 'soft' } : null,
  ].filter(Boolean);
  return chips.map((c) => `<span class="rule-chip rule-chip-${c.kind}">${esc(c.text)}</span>`).join('');
}

export { CONFLICT_TYPES, DAY_NAMES, HEALTH_DIMENSIONS, INTENSITY, dayName, getRequiredHours, icon };
