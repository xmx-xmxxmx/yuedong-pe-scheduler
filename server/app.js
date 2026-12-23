import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { analyzeSchedule } from '../shared/conflicts.js';
import { autoSchedule } from '../shared/scheduler.js';
import {
  CATEGORIES,
  DEFAULT_RULES,
  STAGES,
  STAGE_LEVELS,
  VENUE_TYPES,
  createDefaultPeriods,
} from '../shared/constants.js';
import { dayName, deepClone, normalizeRules, uid } from '../shared/utils.js';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BODY_LIMIT = 1024 * 1024;
const MAX_LOGS = 300;

export class HttpError extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'",
};

// ---------------------------------------------------------------------------
// 小工具与校验
// ---------------------------------------------------------------------------
function ensure(condition, status, message, details = {}) {
  if (!condition) throw new HttpError(status, message, details);
}

function requireText(value, label, { max = 80 } = {}) {
  ensure(typeof value === 'string', 400, `${label}不能为空`);
  const text = value.trim();
  ensure(text.length > 0, 400, `${label}不能为空`);
  ensure(text.length <= max, 400, `${label}不能超过 ${max} 个字符`);
  return text;
}

function optionalText(value, label, { max = 200 } = {}) {
  if (value === null || value === undefined) return '';
  ensure(typeof value === 'string', 400, `${label}格式不正确`);
  const text = value.trim();
  ensure(text.length <= max, 400, `${label}不能超过 ${max} 个字符`);
  return text;
}

function intField(value, label, min, max) {
  const n = Number(value);
  ensure(value !== '' && value !== null && value !== undefined && Number.isInteger(n), 400, `${label}必须是整数`);
  ensure(n >= min && n <= max, 400, `${label}需在 ${min}–${max} 之间`);
  return n;
}

function boolField(value, label, fallback) {
  if (value === undefined) return fallback;
  ensure(typeof value === 'boolean', 400, `${label}必须是布尔值`);
  return value;
}

function uniqueBy(list, key, value, excludeId, message, status = 409) {
  const conflict = list.find((item) => item[key] === value && item.id !== excludeId);
  if (conflict) throw new HttpError(status, message);
}

function sanitizeUnavailable(input, label = '不可用时段') {
  if (input === undefined) return undefined;
  ensure(Array.isArray(input), 400, `${label}格式不正确`);
  const out = new Set();
  for (const raw of input) {
    ensure(typeof raw === 'string' && /^[1-7]-([1-9]|1[0-2])$/.test(raw), 400, `${label}包含无效值：${raw}`);
    out.add(raw);
  }
  return [...out].sort((a, b) => {
    const [ad, ap] = a.split('-').map(Number);
    const [bd, bp] = b.split('-').map(Number);
    return ad - bd || ap - bp;
  });
}

function sanitizePeriods(input) {
  ensure(Array.isArray(input) && input.length >= 1 && input.length <= 12, 400, '每天节次需为 1–12 节');
  const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
  return input.map((p, i) => {
    ensure(p && typeof p === 'object', 400, `第 ${i + 1} 节信息格式不正确`);
    const label = requireText(p.label, `第 ${i + 1} 节名称`, { max: 12 });
    const start = String(p.start || '').trim();
    const end = String(p.end || '').trim();
    ensure(timeRe.test(start) && timeRe.test(end), 400, `第 ${i + 1} 节时间格式应为 HH:MM`);
    ensure(start < end, 400, `第 ${i + 1} 节的结束时间必须晚于开始时间`);
    return { label, start, end };
  });
}

function sanitizeRules(input, base = DEFAULT_RULES) {
  const rules = normalizeRules(base);
  if (input === undefined) return rules;
  ensure(input && typeof input === 'object' && !Array.isArray(input), 400, '排课规则格式不正确');
  if (input.maxDailyPePerClass !== undefined) rules.maxDailyPePerClass = intField(input.maxDailyPePerClass, '每班每日体育课上限', 1, 10);
  if (input.maxSameActivityPerWeek !== undefined) rules.maxSameActivityPerWeek = intField(input.maxSameActivityPerWeek, '同一项目每周上限', 0, 20);
  for (const key of ['noSameActivitySameDay', 'requireSpecialty', 'enforceIntensity', 'avoidFirstPeriod', 'balanceDays']) {
    if (input[key] !== undefined) rules[key] = boolField(input[key], '规则开关', rules[key]);
  }
  return rules;
}

function sanitizeDate(value, label) {
  if (value === null || value === undefined || value === '') return '';
  ensure(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value), 400, `${label}格式应为 YYYY-MM-DD`);
  return value;
}

// ---------------------------------------------------------------------------
// 业务辅助
// ---------------------------------------------------------------------------
function getSemester(db, id) {
  const sem = db.semesters.find((s) => s.id === id);
  if (!sem) throw new HttpError(404, '未找到指定学期');
  return sem;
}

function lessonsOf(db, semesterId) {
  return db.lessons.filter((l) => l.semesterId === semesterId);
}

function addLog(db, { semesterId = null, type, title, detail }) {
  db.logs.unshift({ id: uid('log'), at: new Date().toISOString(), semesterId, type, title, detail });
  if (db.logs.length > MAX_LOGS) db.logs.length = MAX_LOGS;
}

function lessonSummary(db, lesson) {
  const cls = db.classes.find((c) => c.id === lesson.classId);
  const act = db.activities.find((a) => a.id === lesson.activityId);
  const teacher = db.teachers.find((t) => t.id === lesson.teacherId);
  const venue = db.venues.find((v) => v.id === lesson.venueId);
  return `${cls?.name || '未知班级'} ${dayName(lesson.day)}第${lesson.period}节《${act?.name || '未知项目'}》（${teacher?.name || '未知教师'} / ${venue?.name || '未知场地'}）`;
}

function isReferenced(db, field, id) {
  if (db.lessons.some((l) => l[field] === id)) return true;
  if (field === 'teacherId' && db.lessons.some((l) => l.substitution?.originalTeacherId === id)) return true;
  return db.revisions.some((r) => (r.lessons || []).some((l) => l[field] === id || (field === 'teacherId' && l.substitution?.originalTeacherId === id)));
}

function introducedConflicts(oldAnalysis, newAnalysis, extra = {}) {
  const oldIds = new Set(oldAnalysis.conflicts.map((c) => c.id));
  return newAnalysis.conflicts.filter((c) => !oldIds.has(c.id));
}

function isHexColor(value) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

// ---------------------------------------------------------------------------
// 基础数据校验器
// ---------------------------------------------------------------------------
function sanitizeGrade(db, body, existing) {
  const base = existing || {};
  const name = requireText(body.name ?? base.name, '年级名称', { max: 30 });
  const stage = body.stage ?? base.stage ?? '小学';
  ensure(STAGES.includes(stage), 400, `学段必须是：${STAGES.join('、')}`);
  const level = intField(body.level ?? base.level, '年级级别', 1, 12);
  ensure(STAGE_LEVELS[stage].includes(level), 400, `${stage}的年级级别应为 ${STAGE_LEVELS[stage][0]}–${STAGE_LEVELS[stage].at(-1)}，当前为 ${level}`);
  uniqueBy(db.grades, 'name', name, existing?.id, `已存在名为「${name}」的年级`);
  uniqueBy(db.grades, 'level', level, existing?.id, `已存在级别为 ${level} 的年级`);
  return {
    name,
    stage,
    level,
    weeklyHours: intField(body.weeklyHours ?? base.weeklyHours ?? 3, '每周课时', 1, 20),
    maxHighIntensityPerWeek: intField(body.maxHighIntensityPerWeek ?? base.maxHighIntensityPerWeek ?? 1, '高强度周上限', 0, 20),
    maxHighIntensityPerDay: intField(body.maxHighIntensityPerDay ?? base.maxHighIntensityPerDay ?? 1, '单日高强度上限', 0, 10),
    maxWeeklyLoad: intField(body.maxWeeklyLoad ?? base.maxWeeklyLoad ?? 10, '周活动负荷上限', 0, 80),
  };
}

function sanitizeClass(db, body, existing) {
  const base = existing || {};
  const name = requireText(body.name ?? base.name, '班级名称', { max: 40 });
  uniqueBy(db.classes, 'name', name, existing?.id, `已存在名为「${name}」的班级`);
  const gradeId = body.gradeId ?? base.gradeId;
  ensure(db.grades.some((g) => g.id === gradeId), 400, '请选择有效的年级');
  let override = body.weeklyHoursOverride !== undefined ? body.weeklyHoursOverride : base.weeklyHoursOverride;
  if (override === '' || override === null || override === undefined) override = null;
  else override = intField(override, '自定义每周课时', 1, 20);
  return {
    name,
    gradeId,
    studentCount: intField(body.studentCount ?? base.studentCount ?? 45, '班级人数', 1, 200),
    weeklyHoursOverride: override,
    enabled: boolField(body.enabled, '启用状态', base.enabled ?? true),
    note: optionalText(body.note ?? base.note, '备注', { max: 200 }),
  };
}

function sanitizeTeacher(db, body, existing) {
  const base = existing || {};
  const name = requireText(body.name ?? base.name, '教师姓名', { max: 30 });
  uniqueBy(db.teachers, 'name', name, existing?.id, `已存在名为「${name}」的教师`);
  let activityIds = body.activityIds !== undefined ? body.activityIds : (base.activityIds || []);
  ensure(Array.isArray(activityIds), 400, '擅长项目格式不正确');
  activityIds = [...new Set(activityIds)];
  for (const aid of activityIds) ensure(db.activities.some((a) => a.id === aid), 400, '擅长项目中包含不存在的体育项目');
  const unavailable = sanitizeUnavailable(body.unavailableSlots !== undefined ? body.unavailableSlots : base.unavailableSlots);
  return {
    name,
    title: optionalText(body.title ?? base.title, '职称', { max: 30 }),
    phone: optionalText(body.phone ?? base.phone, '联系电话', { max: 30 }),
    activityIds,
    maxWeeklyPeriods: intField(body.maxWeeklyPeriods ?? base.maxWeeklyPeriods ?? 16, '周课时上限', 1, 60),
    maxDailyPeriods: intField(body.maxDailyPeriods ?? base.maxDailyPeriods ?? 4, '日课时上限', 1, 12),
    unavailableSlots: unavailable ?? (base.unavailableSlots || []),
    enabled: boolField(body.enabled, '启用状态', base.enabled ?? true),
    note: optionalText(body.note ?? base.note, '备注', { max: 200 }),
  };
}

function sanitizeActivity(db, body, existing) {
  const base = existing || {};
  const name = requireText(body.name ?? base.name, '项目名称', { max: 40 });
  uniqueBy(db.activities, 'name', name, existing?.id, `已存在名为「${name}」的体育项目`);
  const category = body.category ?? base.category ?? '其他';
  ensure(CATEGORIES.includes(category), 400, `项目类别必须是：${CATEGORIES.join('、')}`);
  const intensity = intField(body.intensity ?? base.intensity ?? 1, '活动强度', 1, 3);
  const minGrade = intField(body.minGrade ?? base.minGrade ?? 1, '最低适用年级', 1, 12);
  const maxGrade = intField(body.maxGrade ?? base.maxGrade ?? 12, '最高适用年级', 1, 12);
  ensure(minGrade <= maxGrade, 400, '最低适用年级不能高于最高适用年级');
  const vt = body.venueTypes !== undefined ? body.venueTypes : (base.venueTypes || []);
  ensure(Array.isArray(vt) && vt.length > 0, 400, '至少选择一种场地类型');
  for (const t of vt) ensure(VENUE_TYPES.includes(t), 400, `场地类型无效：${t}`);
  const venueTypes = [...new Set(vt)];
  const eqInput = body.equipment !== undefined ? body.equipment : (base.equipment || []);
  ensure(Array.isArray(eqInput), 400, '器材需求格式不正确');
  const seenEq = new Set();
  const equipment = eqInput.map((req) => {
    ensure(req && typeof req === 'object', 400, '器材需求格式不正确');
    ensure(db.equipment.some((e) => e.id === req.equipmentId), 400, '器材需求中包含不存在的器材');
    ensure(!seenEq.has(req.equipmentId), 400, '同一器材只需配置一次');
    seenEq.add(req.equipmentId);
    return { equipmentId: req.equipmentId, quantity: intField(req.quantity, '器材数量', 1, 999) };
  });
  const color = body.color ?? base.color ?? '#2563EB';
  ensure(isHexColor(color), 400, '项目颜色应为 #RRGGBB 格式');
  return {
    name,
    category,
    intensity,
    minGrade,
    maxGrade,
    venueTypes,
    equipment,
    color: color.toUpperCase(),
    enabled: boolField(body.enabled, '启用状态', base.enabled ?? true),
    description: optionalText(body.description ?? base.description, '项目说明', { max: 300 }),
  };
}

function sanitizeVenue(db, body, existing) {
  const base = existing || {};
  const name = requireText(body.name ?? base.name, '场地名称', { max: 40 });
  uniqueBy(db.venues, 'name', name, existing?.id, `已存在名为「${name}」的场地`);
  const type = body.type ?? base.type ?? '其他';
  ensure(VENUE_TYPES.includes(type), 400, `场地类型必须是：${VENUE_TYPES.join('、')}`);
  const unavailable = sanitizeUnavailable(body.unavailableSlots !== undefined ? body.unavailableSlots : base.unavailableSlots, '场地不可用时段');
  return {
    name,
    type,
    capacity: intField(body.capacity ?? base.capacity ?? 50, '场地容量', 1, 2000),
    indoor: boolField(body.indoor, '室内/室外', base.indoor ?? false),
    unavailableSlots: unavailable ?? (base.unavailableSlots || []),
    enabled: boolField(body.enabled, '启用状态', base.enabled ?? true),
    note: optionalText(body.note ?? base.note, '备注', { max: 200 }),
  };
}

function sanitizeEquipment(db, body, existing) {
  const base = existing || {};
  const name = requireText(body.name ?? base.name, '器材名称', { max: 40 });
  uniqueBy(db.equipment, 'name', name, existing?.id, `已存在名为「${name}」的器材`);
  return {
    name,
    quantity: intField(body.quantity ?? base.quantity ?? 0, '库存数量', 0, 9999),
    unit: requireText(body.unit ?? base.unit ?? '个', '单位', { max: 8 }),
    note: optionalText(body.note ?? base.note, '备注', { max: 200 }),
  };
}

// ---------------------------------------------------------------------------
// 路由处理
// ---------------------------------------------------------------------------
function listCollection(db, name) {
  return db[name] || [];
}

function handleCollection(store, collection, method, id, body) {
  const prefixMap = { grades: 'g', classes: 'c', teachers: 't', activities: 'a', venues: 'v', equipment: 'e' };
  const labelMap = { grades: '年级', classes: '班级', teachers: '教师', activities: '体育项目', venues: '场地', equipment: '器材' };
  if (method === 'GET' && !id) return { status: 200, payload: { items: listCollection(store.db, collection) } };

  return store.mutate((db) => {
    const list = db[collection];
    const label = labelMap[collection];
    if (method === 'POST' && !id) {
      let clean;
      if (collection === 'grades') clean = sanitizeGrade(db, body, null);
      else if (collection === 'classes') clean = sanitizeClass(db, body, null);
      else if (collection === 'teachers') clean = sanitizeTeacher(db, body, null);
      else if (collection === 'activities') clean = sanitizeActivity(db, body, null);
      else if (collection === 'venues') clean = sanitizeVenue(db, body, null);
      else clean = sanitizeEquipment(db, body, null);
      const item = { id: uid(prefixMap[collection]), ...clean };
      if (collection === 'teachers' || collection === 'activities' || collection === 'venues' || collection === 'classes') {
        if (item.enabled === undefined) item.enabled = true;
      }
      list.push(item);
      return { status: 201, payload: { item, message: `已新增${label}「${item.name}」` } };
    }

    const index = list.findIndex((x) => x.id === id);
    ensure(index >= 0, 404, `未找到该${label}，可能已被删除`);

    if (method === 'PUT') {
      const existing = list[index];
      let clean;
      if (collection === 'grades') clean = sanitizeGrade(db, body, existing);
      else if (collection === 'classes') clean = sanitizeClass(db, body, existing);
      else if (collection === 'teachers') clean = sanitizeTeacher(db, body, existing);
      else if (collection === 'activities') clean = sanitizeActivity(db, body, existing);
      else if (collection === 'venues') clean = sanitizeVenue(db, body, existing);
      else clean = sanitizeEquipment(db, body, existing);
      list[index] = { ...existing, ...clean };
      return { status: 200, payload: { item: list[index], message: `已保存${label}「${list[index].name}」` } };
    }

    if (method === 'DELETE') {
      const existing = list[index];
      if (collection === 'grades') {
        const used = db.classes.filter((c) => c.gradeId === id);
        ensure(used.length === 0, 409, `该年级下还有 ${used.length} 个班级，无法删除。请先调整或删除相关班级。`);
      } else if (collection === 'classes') {
        ensure(!isReferenced(db, 'classId', id), 409, '该班级已有排课记录（含课表存档），无法删除。请先清空相关课表或存档。');
      } else if (collection === 'teachers') {
        ensure(!isReferenced(db, 'teacherId', id), 409, '该教师已有排课或代课记录（含课表存档），无法删除。可将其设为“停用”以退出后续排课。');
      } else if (collection === 'activities') {
        ensure(!isReferenced(db, 'activityId', id), 409, '该体育项目已被排入课表或课表存档，无法删除。可将其设为“停用”。');
      } else if (collection === 'venues') {
        ensure(!isReferenced(db, 'venueId', id), 409, '该场地已被排入课表或课表存档，无法删除。可将其设为“停用”。');
      } else if (collection === 'equipment') {
        const usedBy = db.activities.filter((a) => (a.equipment || []).some((r) => r.equipmentId === id));
        ensure(usedBy.length === 0, 409, `该器材被 ${usedBy.map((a) => `《${a.name}》`).join('、')} 使用，无法删除。请先在项目中移除该器材需求。`);
      }
      list.splice(index, 1);
      if (collection === 'activities') {
        for (const t of db.teachers) t.activityIds = (t.activityIds || []).filter((aid) => aid !== id);
      }
      return { status: 200, payload: { deleted: true, message: `已删除${label}「${existing.name}」` } };
    }

    throw new HttpError(405, '不支持的请求方法');
  });
}

function sanitizeLesson(db, body, existing) {
  const base = existing || {};
  let semesterId;
  if (existing) semesterId = existing.semesterId;
  else {
    ensure(body.semesterId, 400, '缺少学期信息');
    semesterId = body.semesterId;
  }
  const sem = getSemester(db, semesterId);
  const classId = body.classId ?? base.classId;
  const activityId = body.activityId ?? base.activityId;
  const teacherId = body.teacherId ?? base.teacherId;
  const venueId = body.venueId ?? base.venueId;
  ensure(db.classes.some((c) => c.id === classId), 400, '请选择有效的班级');
  ensure(db.activities.some((a) => a.id === activityId), 400, '请选择有效的体育项目');
  ensure(db.teachers.some((t) => t.id === teacherId), 400, '请选择有效的教师');
  ensure(db.venues.some((v) => v.id === venueId), 400, '请选择有效的场地');
  const day = intField(body.day ?? base.day, '星期', 1, sem.daysPerWeek);
  const period = intField(body.period ?? base.period, '节次', 1, sem.periods.length);
  return {
    id: existing?.id || uid('l'),
    semesterId,
    classId,
    activityId,
    teacherId,
    venueId,
    day,
    period,
    note: optionalText(body.note ?? base.note, '备注', { max: 200 }),
  };
}

function diffLesson(db, oldL, newL) {
  const parts = [];
  const diffField = (field, label, getName) => {
    if (oldL[field] !== newL[field]) parts.push(`${label} ${getName(oldL[field])} → ${getName(newL[field])}`);
  };
  diffField('classId', '班级', (id) => db.classes.find((c) => c.id === id)?.name || '未知');
  diffField('activityId', '项目', (id) => `《${db.activities.find((a) => a.id === id)?.name || '未知'}》`);
  diffField('teacherId', '教师', (id) => db.teachers.find((t) => t.id === id)?.name || '未知');
  diffField('venueId', '场地', (id) => db.venues.find((v) => v.id === id)?.name || '未知');
  if (Number(oldL.day) !== Number(newL.day) || Number(oldL.period) !== Number(newL.period)) {
    parts.push(`时段 ${dayName(oldL.day)}第${oldL.period}节 → ${dayName(newL.day)}第${newL.period}节`);
  }
  if ((oldL.note || '') !== (newL.note || '')) parts.push('更新备注');
  return parts.join('；') || '保存课时信息';
}

async function handleRequest(req, res, store, rootDir) {
  const publicDir = path.join(rootDir, 'public');
  const sharedDir = path.join(rootDir, 'shared');
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : '/';
  const method = req.method || 'GET';

  if (method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, name: 'yuedong-pe-scheduler', time: new Date().toISOString() });
  }

  if (pathname.startsWith('/api/')) {
    let body = {};
    if (method === 'POST' || method === 'PUT' || method === 'PATCH') body = await readJson(req);
    const result = await routeApi({ dbStore: store, method, pathname, body });
    if (result && result.raw) return result.raw(req, res);
    return sendJson(res, result.status || 200, result.payload);
  }

  if (method !== 'GET' && method !== 'HEAD') {
    return sendJson(res, 405, { error: '不支持的请求方法' });
  }
  return serveStatic(req, res, pathname, { publicDir, sharedDir });
}

function routeApi({ dbStore: store, method, pathname, body }) {
  const seg = pathname.split('/').filter(Boolean);
  // seg[0] === 'api'
  const parts = seg.slice(1);

  // /api/data
  if (parts.length === 1 && parts[0] === 'data' && method === 'GET') {
    return { status: 200, payload: { ...store.db, serverTime: new Date().toISOString() } };
  }

  // /api/meta
  if (parts.length === 1 && parts[0] === 'meta' && method === 'PUT') {
    const schoolName = requireText(body.schoolName, '学校名称', { max: 40 });
    const result = store.mutate((db) => {
      db.meta.schoolName = schoolName;
      return { meta: db.meta };
    });
    return { status: 200, payload: { ...result, message: '学校名称已保存' } };
  }

  // 基础数据集合
  const collections = ['grades', 'classes', 'teachers', 'activities', 'venues', 'equipment'];
  if (collections.includes(parts[0]) && (parts.length === 1 || parts.length === 2)) {
    const result = handleCollection(store, parts[0], method, parts[1] || null, body);
    return result;
  }

  // ----- 学期 -----
  if (parts[0] === 'semesters') {
    if (parts.length === 1 && method === 'POST') {
      ensure(body && typeof body === 'object', 400, '请求内容格式不正确');
      const result = store.mutate((db) => {
        const name = requireText(body.name, '学期名称', { max: 60 });
        uniqueBy(db.semesters, 'name', name, null, `已存在名为「${name}」的学期`);
        const source = body.copyFromSemesterId ? db.semesters.find((s) => s.id === body.copyFromSemesterId) : null;
        if (body.copyFromSemesterId) ensure(source, 400, '要复制规则的来源学期不存在');
        const fallbackSource = source || db.semesters[0] || null;
        const startDate = sanitizeDate(body.startDate, '开学日期');
        const endDate = sanitizeDate(body.endDate, '放假日期');
        if (startDate && endDate) ensure(startDate <= endDate, 400, '放假日期不能早于开学日期');
        const daysPerWeek = intField(body.daysPerWeek ?? fallbackSource?.daysPerWeek ?? 5, '每周上课天数', 1, 7);
        const periods = body.periods ? sanitizePeriods(body.periods) : deepClone(fallbackSource?.periods || createDefaultPeriods());
        const rules = body.rules ? sanitizeRules(body.rules, fallbackSource?.rules) : normalizeRules(fallbackSource?.rules);
        const activate = body.activate === true || db.semesters.length === 0;
        if (activate) for (const s of db.semesters) s.isActive = false;
        const semester = {
          id: uid('sem'),
          name,
          startDate,
          endDate,
          daysPerWeek,
          periods,
          rules,
          isActive: activate,
          createdAt: new Date().toISOString(),
        };
        db.semesters.push(semester);
        return { semester, message: `已创建学期「${name}」` };
      });
      return { status: 201, payload: result };
    }

    if (parts.length === 2 && method === 'PUT') {
      const result = store.mutate((db) => {
        const sem = getSemester(db, parts[1]);
        const name = requireText(body.name ?? sem.name, '学期名称', { max: 60 });
        uniqueBy(db.semesters, 'name', name, sem.id, `已存在名为「${name}」的学期`);
        const startDate = body.startDate !== undefined ? sanitizeDate(body.startDate, '开学日期') : (sem.startDate || '');
        const endDate = body.endDate !== undefined ? sanitizeDate(body.endDate, '放假日期') : (sem.endDate || '');
        if (startDate && endDate) ensure(startDate <= endDate, 400, '放假日期不能早于开学日期');
        const daysPerWeek = intField(body.daysPerWeek ?? sem.daysPerWeek, '每周上课天数', 1, 7);
        const periods = body.periods !== undefined ? sanitizePeriods(body.periods) : sem.periods;
        const semLessons = lessonsOf(db, sem.id);
        const bad = semLessons.filter((l) => Number(l.day) > daysPerWeek || Number(l.period) > periods.length);
        ensure(
          bad.length === 0,
          409,
          `新的作息时间无法容纳已有课表：有 ${bad.length} 节课时超出新的上课天数或节次范围，请先调整或清空这些课时。`,
          { outOfRangeCount: bad.length },
        );
        Object.assign(sem, { name, startDate, endDate, daysPerWeek, periods });
        return { semester: sem, message: `已保存学期「${name}」` };
      });
      return { status: 200, payload: result };
    }

    if (parts.length === 3 && parts[2] === 'activate' && method === 'POST') {
      const result = store.mutate((db) => {
        const sem = getSemester(db, parts[1]);
        for (const s of db.semesters) s.isActive = false;
        sem.isActive = true;
        return { semester: sem, message: `已切换到「${sem.name}」` };
      });
      return { status: 200, payload: result };
    }

    if (parts.length === 2 && method === 'DELETE') {
      const result = store.mutate((db) => {
        const sem = getSemester(db, parts[1]);
        ensure(db.semesters.length > 1, 409, '至少需要保留一个学期，无法删除最后一个学期。');
        const count = lessonsOf(db, sem.id).length;
        const revCount = db.revisions.filter((r) => r.semesterId === sem.id).length;
        ensure(count === 0 && revCount === 0, 409, `该学期还有 ${count} 节课时、${revCount} 份课表存档，无法删除。请先清空课表并删除存档。`);
        db.semesters = db.semesters.filter((s) => s.id !== sem.id);
        if (sem.isActive && !db.semesters.some((s) => s.isActive)) db.semesters[0].isActive = true;
        db.logs = db.logs.filter((l) => l.semesterId !== sem.id);
        return { deleted: true, message: `已删除学期「${sem.name}」` };
      });
      return { status: 200, payload: result };
    }

    if (parts.length === 3 && parts[2] === 'rules' && method === 'PUT') {
      const result = store.mutate((db) => {
        const sem = getSemester(db, parts[1]);
        // 先校验年级限制，保证批量保存的原子性
        const limitUpdates = [];
        if (body.gradeLimits !== undefined) {
          ensure(Array.isArray(body.gradeLimits), 400, '年级限制格式不正确');
          for (const row of body.gradeLimits) {
            ensure(row && typeof row.id === 'string', 400, '年级限制缺少年级 ID');
            const grade = db.grades.find((g) => g.id === row.id);
            ensure(grade, 404, '年级限制中包含不存在的年级');
            const next = {
              weeklyHours: intField(row.weeklyHours, `${grade.name}的每周课时`, 1, 20),
              maxHighIntensityPerWeek: intField(row.maxHighIntensityPerWeek, `${grade.name}的高强度周上限`, 0, 20),
              maxHighIntensityPerDay: intField(row.maxHighIntensityPerDay, `${grade.name}的单日高强度上限`, 0, 10),
              maxWeeklyLoad: intField(row.maxWeeklyLoad, `${grade.name}的周活动负荷上限`, 0, 80),
            };
            limitUpdates.push({ grade, next });
          }
        }
        const oldRules = normalizeRules(sem.rules);
        const nextRules = sanitizeRules(body.rules, oldRules);
        for (const { grade, next } of limitUpdates) Object.assign(grade, next);
        sem.rules = nextRules;

        const semLessons = lessonsOf(db, sem.id);
        const analysis = analyzeSchedule(db, sem, semLessons);
        const ruleKeys = Object.keys(DEFAULT_RULES).filter((k) => oldRules[k] !== nextRules[k]);
        const desc = [];
        if (ruleKeys.length > 0) desc.push(`调整规则项 ${ruleKeys.length} 个`);
        if (limitUpdates.length > 0) desc.push(`同步 ${limitUpdates.length} 个年级的课时/强度上限`);
        addLog(db, {
          semesterId: sem.id,
          type: 'rules',
          title: '更新排课规则',
          detail: `${desc.join('，') || '保存规则设置'}${analysis.conflictCount ? `；当前课表有 ${analysis.conflictCount} 项冲突待处理` : '；当前课表无冲突'}。`,
        });
        return { semester: sem, grades: db.grades, analysis, message: '排课规则已保存' };
      });
      return { status: 200, payload: result };
    }

    if (parts.length === 3 && parts[2] === 'lessons' && method === 'DELETE') {
      const result = store.mutate((db) => {
        const sem = getSemester(db, parts[1]);
        const before = lessonsOf(db, sem.id).length;
        db.lessons = db.lessons.filter((l) => l.semesterId !== sem.id);
        const analysis = analyzeSchedule(db, sem, []);
        addLog(db, { semesterId: sem.id, type: 'clear', title: '清空课表', detail: `已清空「${sem.name}」的 ${before} 节课时，可重新自动排课或手动添加。` });
        return { deletedCount: before, analysis, message: `已清空 ${before} 节课时` };
      });
      return { status: 200, payload: result };
    }
  }

  // ----- 自动排课 -----
  if (parts[0] === 'schedule' && parts[1] === 'auto' && parts.length === 2 && method === 'POST') {
    const semesterId = body.semesterId;
    ensure(semesterId, 400, '缺少学期信息');
    const semBefore = getSemester(store.db, semesterId);
    const mode = body.mode === 'fill' ? 'fill' : 'replace';
    const existingBefore = lessonsOf(store.db, semBefore.id);
    // 先只读试算：失败时完全不改动、不落盘（不会写入半成品，也不会无谓刷新数据文件）
    const engine = autoSchedule(store.db, semBefore, existingBefore, { mode, seed: body.seed });
    if (!engine.success) {
      return { status: 200, payload: { ...engine, committed: false } };
    }
    const applied = store.mutate((db) => {
      const sem = getSemester(db, semesterId);
      const existing = lessonsOf(db, sem.id);
      const kept = mode === 'fill' ? existing : [];
      const newLessons = engine.lessons.map((l) => ({ ...l, semesterId: sem.id }));
      db.lessons = db.lessons.filter((l) => l.semesterId !== sem.id).concat(newLessons);
      const analysis = analyzeSchedule(db, sem, newLessons);
      addLog(db, {
        semesterId: sem.id,
        type: 'auto',
        title: mode === 'fill' ? '自动补排完成' : '自动排课完成',
        detail: `${engine.message.replace(/^自动排课完成：|^补排完成：/, '')}${mode === 'fill' ? `保留原有 ${kept.length} 节，新增 ${engine.addedCount} 节。` : `排课耗时 ${(engine.stats?.elapsedMs ?? 0)} 毫秒。`}`,
      });
      return { sem, analysis };
    });
    return {
      status: 200,
      payload: {
        ...engine,
        committed: true,
        lessons: lessonsOf(store.db, applied.sem.id),
        analysis: applied.analysis,
      },
    };
  }

  // ----- 课时 -----
  if (parts[0] === 'lessons') {
    if (parts.length === 1 && method === 'POST') {
      const result = store.mutate((db) => {
        const clean = sanitizeLesson(db, body, null);
        ensure(!db.lessons.some((l) => l.id === clean.id), 409, '课时 ID 冲突，请重试');
        const sem = getSemester(db, clean.semesterId);
        const current = lessonsOf(db, sem.id);
        const candidate = [...current, clean];
        const analysis = analyzeSchedule(db, sem, candidate);
        const related = analysis.conflicts.filter((c) => c.lessonIds.includes(clean.id));
        if (related.length > 0) {
          throw new HttpError(409, `无法添加课时：${related[0].message}`, { conflicts: related, analysis });
        }
        db.lessons.push(clean);
        const full = analyzeSchedule(db, sem, candidate);
        addLog(db, { semesterId: sem.id, type: 'create', title: '新增课时', detail: lessonSummary(db, clean) });
        return { lesson: clean, analysis: full, message: `已添加课时：${lessonSummary(db, clean)}` };
      });
      return { status: 201, payload: result };
    }

    if (parts.length === 2 && method === 'PUT') {
      const result = store.mutate((db) => {
        const idx = db.lessons.findIndex((l) => l.id === parts[1]);
        ensure(idx >= 0, 404, '未找到该课时，可能已被删除');
        const oldL = db.lessons[idx];
        const sem = getSemester(db, oldL.semesterId);
        const clean = sanitizeLesson(db, body, oldL);
        if (clean.teacherId !== oldL.teacherId) delete clean.substitution;
        const current = lessonsOf(db, sem.id);
        const candidate = current.map((l) => (l.id === oldL.id ? clean : l));
        const analysis = analyzeSchedule(db, sem, candidate);
        const related = analysis.conflicts.filter((c) => c.lessonIds.includes(oldL.id));
        if (related.length > 0) {
          throw new HttpError(409, `无法保存课时：${related[0].message}`, { conflicts: related, analysis });
        }
        db.lessons[idx] = clean;
        const change = diffLesson(db, oldL, clean);
        addLog(db, { semesterId: sem.id, type: 'update', title: '调整课时', detail: `${lessonSummary(db, clean)}（${change}）` });
        return { lesson: clean, analysis, message: `已保存修改：${change}，冲突检测通过` };
      });
      return { status: 200, payload: result };
    }

    if (parts.length === 2 && method === 'DELETE') {
      const result = store.mutate((db) => {
        const idx = db.lessons.findIndex((l) => l.id === parts[1]);
        ensure(idx >= 0, 404, '未找到该课时，可能已被删除');
        const oldL = db.lessons[idx];
        const sem = getSemester(db, oldL.semesterId);
        const summary = lessonSummary(db, oldL);
        db.lessons.splice(idx, 1);
        const analysis = analyzeSchedule(db, sem, lessonsOf(db, sem.id));
        const cov = analysis.coverage.classes.find((c) => c.classId === oldL.classId);
        const gap = cov && cov.missing > 0 ? `；该班还差 ${cov.missing} 节达到每周课时` : '';
        addLog(db, { semesterId: sem.id, type: 'delete', title: '删除课时', detail: `${summary}${gap ? `（${gap.replace('；', '')}）` : ''}` });
        return { deleted: true, analysis, message: `已删除课时：${summary}${gap}` };
      });
      return { status: 200, payload: result };
    }

    if (parts.length === 2 && parts[1] === 'swap' && method === 'POST') {
      const result = store.mutate((db) => {
        ensure(body.aId && body.bId, 400, '请选择要互换的两节课时');
        ensure(body.aId !== body.bId, 400, '不能与自身互换，请选择另一节课时');
        const ia = db.lessons.findIndex((l) => l.id === body.aId);
        const ib = db.lessons.findIndex((l) => l.id === body.bId);
        ensure(ia >= 0 && ib >= 0, 404, '所选课时不存在，可能已被删除');
        const a = db.lessons[ia];
        const b = db.lessons[ib];
        ensure(a.semesterId === b.semesterId, 400, '只能在同一学期内调课');
        ensure(!(Number(a.day) === Number(b.day) && Number(a.period) === Number(b.period)), 400, '两节课时位于同一时段，无需互换');
        const sem = getSemester(db, a.semesterId);
        const current = lessonsOf(db, sem.id);
        const oldAnalysis = analyzeSchedule(db, sem, current);
        const nextA = { ...a, day: b.day, period: b.period };
        const nextB = { ...b, day: a.day, period: a.period };
        const candidate = current.map((l) => (l.id === a.id ? nextA : l.id === b.id ? nextB : l));
        const analysis = analyzeSchedule(db, sem, candidate);
        const introduced = introducedConflicts(oldAnalysis, analysis);
        if (introduced.length > 0) {
          throw new HttpError(409, `无法调课：互换后会产生 ${introduced.length} 项冲突`, { conflicts: introduced, analysis });
        }
        db.lessons[ia] = nextA;
        db.lessons[ib] = nextB;
        const desc = `${lessonSummary(db, nextA)} ↔ ${lessonSummary(db, nextB)}`;
        addLog(db, { semesterId: sem.id, type: 'swap', title: '调课互换', detail: desc });
        return { lessons: [nextA, nextB], analysis, message: '调课成功，三视图已同步更新，冲突检测通过' };
      });
      return { status: 200, payload: result };
    }

    if (parts.length === 2 && parts[1] === 'substitute' && method === 'POST') {
      const result = store.mutate((db) => {
        const semesterId = body.semesterId || getSemester(db, db.semesters.find((s) => s.isActive)?.id)?.id;
        ensure(semesterId, 400, '缺少学期信息');
        const sem = getSemester(db, semesterId);
        const fromTeacher = db.teachers.find((t) => t.id === body.fromTeacherId);
        const toTeacher = db.teachers.find((t) => t.id === body.toTeacherId);
        ensure(fromTeacher, 400, '请选择原教师');
        ensure(toTeacher, 400, '请选择代课教师');
        ensure(fromTeacher.id !== toTeacher.id, 400, '代课教师不能与原教师相同');
        ensure(toTeacher.enabled !== false, 400, `代课教师「${toTeacher.name}」已停用，无法接替课程`);
        const day = body.day === null || body.day === undefined || body.day === '' ? null : intField(body.day, '适用星期', 1, sem.daysPerWeek);
        const reason = optionalText(body.reason, '替换原因', { max: 80 }) || '临时替换';
        const current = lessonsOf(db, sem.id);
        const affected = current.filter((l) => l.teacherId === fromTeacher.id && (day === null || Number(l.day) === day));
        ensure(affected.length > 0, 400, `「${fromTeacher.name}」老师在所选范围内没有可替换的课时`);
        const oldAnalysis = analyzeSchedule(db, sem, current);
        const now = new Date().toISOString();
        const affectedIds = new Set(affected.map((l) => l.id));
        const candidate = current.map((l) => {
          if (!affectedIds.has(l.id)) return l;
          return {
            ...l,
            teacherId: toTeacher.id,
            substitution: {
              originalTeacherId: l.substitution?.originalTeacherId || fromTeacher.id,
              reason,
              at: now,
            },
          };
        });
        const analysis = analyzeSchedule(db, sem, candidate);
        const introduced = introducedConflicts(oldAnalysis, analysis);
        if (introduced.length > 0) {
          throw new HttpError(409, `无法安排代课：替换后会产生 ${introduced.length} 项冲突`, { conflicts: introduced, analysis });
        }
        db.lessons = db.lessons.map((l) => {
          if (l.semesterId !== sem.id || !affectedIds.has(l.id)) return l;
          return candidate.find((c) => c.id === l.id);
        });
        const updated = db.lessons.filter((l) => l.semesterId === sem.id && affectedIds.has(l.id));
        addLog(db, {
          semesterId: sem.id,
          type: 'substitute',
          title: '临时替换教师',
          detail: `${fromTeacher.name} → ${toTeacher.name}：${day ? dayName(day) : '全周'}共 ${affected.length} 节课时${reason ? `（${reason}）` : ''}。`,
        });
        return { count: affected.length, lessons: updated, analysis, message: `已为 ${affected.length} 节课时安排代课教师（${fromTeacher.name} → ${toTeacher.name}）` };
      });
      return { status: 200, payload: result };
    }

    if (parts.length === 2 && parts[1] === 'revert-substitution' && method === 'POST') {
      const result = store.mutate((db) => {
        ensure(body.semesterId, 400, '缺少学期信息');
        const sem = getSemester(db, body.semesterId);
        const originalTeacher = db.teachers.find((t) => t.id === body.originalTeacherId);
        ensure(originalTeacher, 400, '请选择原教师');
        const day = body.day === null || body.day === undefined || body.day === '' ? null : intField(body.day, '适用星期', 1, sem.daysPerWeek);
        const current = lessonsOf(db, sem.id);
        const target = current.filter(
          (l) => l.substitution?.originalTeacherId === originalTeacher.id && (day === null || Number(l.day) === day),
        );
        ensure(target.length > 0, 400, '没有找到可恢复的代课记录');
        const oldAnalysis = analyzeSchedule(db, sem, current);
        const targetIds = new Set(target.map((l) => l.id));
        const candidate = current.map((l) => {
          if (!targetIds.has(l.id)) return l;
          const next = { ...l, teacherId: originalTeacher.id };
          delete next.substitution;
          return next;
        });
        const analysis = analyzeSchedule(db, sem, candidate);
        const introduced = introducedConflicts(oldAnalysis, analysis);
        if (introduced.length > 0) {
          throw new HttpError(409, `无法恢复原教师：恢复后会产生 ${introduced.length} 项冲突`, { conflicts: introduced, analysis });
        }
        db.lessons = db.lessons.map((l) => (l.semesterId === sem.id && targetIds.has(l.id) ? candidate.find((c) => c.id === l.id) : l));
        const updated = db.lessons.filter((l) => l.semesterId === sem.id && targetIds.has(l.id));
        addLog(db, { semesterId: sem.id, type: 'revert', title: '恢复原教师', detail: `${originalTeacher.name} 老师恢复 ${day ? dayName(day) : '全周'} ${target.length} 节课时。` });
        return { count: target.length, lessons: updated, analysis, message: `已恢复 ${originalTeacher.name} 老师的 ${target.length} 节课时` };
      });
      return { status: 200, payload: result };
    }
  }

  // ----- 课表存档 -----
  if (parts[0] === 'revisions') {
    if (parts.length === 1 && method === 'POST') {
      const result = store.mutate((db) => {
        ensure(body.semesterId, 400, '缺少学期信息');
        const sem = getSemester(db, body.semesterId);
        const name = requireText(body.name, '存档名称', { max: 60 });
        const note = optionalText(body.note, '存档备注', { max: 120 });
        const current = lessonsOf(db, sem.id);
        const analysis = analyzeSchedule(db, sem, current);
        const revision = {
          id: uid('rev'),
          semesterId: sem.id,
          name,
          note,
          createdAt: new Date().toISOString(),
          lessons: deepClone(current),
          stats: {
            lessonCount: current.length,
            conflictCount: analysis.conflictCount,
            totalRequired: analysis.coverage.totalRequired,
            totalScheduled: analysis.coverage.totalScheduled,
            complete: analysis.coverage.complete,
          },
        };
        db.revisions.unshift(revision);
        addLog(db, {
          semesterId: sem.id,
          type: 'revision_create',
          title: '保存课表存档',
          detail: `存档「${name}」已保存，共 ${current.length} 节课时${analysis.conflictCount > 0 ? `（含 ${analysis.conflictCount} 项冲突）` : '，无冲突'}。`,
        });
        return { revision, message: `课表存档「${name}」已保存` };
      });
      return { status: 201, payload: result };
    }

    if (parts.length === 3 && parts[2] === 'restore' && method === 'POST') {
      const result = store.mutate((db) => {
        const rev = db.revisions.find((r) => r.id === parts[1]);
        ensure(rev, 404, '未找到该课表存档，可能已被删除');
        const sem = getSemester(db, rev.semesterId);
        const candidate = deepClone(rev.lessons || []).map((l) => ({ ...l, semesterId: sem.id }));
        const analysis = analyzeSchedule(db, sem, candidate);
        if (!analysis.ok) {
          throw new HttpError(409, `该存档在当前规则与数据下存在 ${analysis.conflictCount} 项冲突，无法直接恢复。请先调整规则/基础数据，或重新自动排课。`, { conflicts: analysis.conflicts, analysis });
        }
        db.lessons = db.lessons.filter((l) => l.semesterId !== sem.id).concat(candidate);
        const gaps = analysis.coverage.classes.filter((c) => c.missing > 0).length;
        addLog(db, {
          semesterId: sem.id,
          type: 'revision_restore',
          title: '恢复课表存档',
          detail: `已恢复存档「${rev.name}」（${candidate.length} 节课时）${gaps ? `，仍有 ${gaps} 个班级未排满` : ''}。`,
        });
        return { lessons: candidate, analysis, message: `已恢复课表存档「${rev.name}」${gaps ? `，仍有 ${gaps} 个班级未排满` : '，冲突检测通过'}` };
      });
      return { status: 200, payload: result };
    }

    if (parts.length === 2 && method === 'DELETE') {
      const result = store.mutate((db) => {
        const rev = db.revisions.find((r) => r.id === parts[1]);
        ensure(rev, 404, '未找到该课表存档，可能已被删除');
        db.revisions = db.revisions.filter((r) => r.id !== rev.id);
        addLog(db, { semesterId: rev.semesterId, type: 'revision_delete', title: '删除课表存档', detail: `已删除存档「${rev.name}」。` });
        return { deleted: true, message: `已删除课表存档「${rev.name}」` };
      });
      return { status: 200, payload: result };
    }
  }

  throw new HttpError(404, '接口不存在');
}

// ---------------------------------------------------------------------------
// HTTP 基础设施
// ---------------------------------------------------------------------------
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let finished = false;
    req.on('data', (chunk) => {
      if (finished) return;
      size += chunk.length;
      if (size > BODY_LIMIT) {
        finished = true;
        reject(new HttpError(413, '请求内容过大（上限 1 MB）'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (finished) return;
      finished = true;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        const parsed = JSON.parse(text);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new HttpError(400, '请求内容应为 JSON 对象'));
        }
        return resolve(parsed);
      } catch {
        return reject(new HttpError(400, '请求内容不是有效的 JSON'));
      }
    });
    req.on('error', (err) => {
      if (!finished) {
        finished = true;
        reject(err);
      }
    });
  });
}

function serveStatic(req, res, pathname, { publicDir, sharedDir }) {
  let baseDir;
  let rel;
  if (pathname.startsWith('/shared/')) {
    baseDir = sharedDir;
    rel = pathname.slice('/shared/'.length);
  } else {
    baseDir = publicDir;
    rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  }
  let decoded;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
    res.end('Bad Request');
    return;
  }
  if (decoded.includes('\0')) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
    res.end('Bad Request');
    return;
  }
  const full = path.resolve(baseDir, decoded);
  const baseResolved = path.resolve(baseDir);
  if (full !== baseResolved && !full.startsWith(baseResolved + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
    res.end('Forbidden');
    return;
  }
  let stat;
  try {
    stat = fs.statSync(full);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isFile()) {
    if (pathname === '/favicon.ico') {
      res.writeHead(204, SECURITY_HEADERS);
      res.end();
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
    res.end('Not Found');
    return;
  }
  const ext = path.extname(full).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache',
    ...SECURITY_HEADERS,
  };
  res.writeHead(200, headers);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(full);
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end();
  });
  stream.pipe(res);
}

export function createApp({ dataFile, rootDir = DEFAULT_ROOT, seed = true } = {}) {
  if (!dataFile) throw new Error('createApp 需要 dataFile 参数');
  const store = new Store(dataFile, { seed });
  const server = http.createServer(async (req, res) => {
    const startedAt = Date.now();
    try {
      await handleRequest(req, res, store, rootDir);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      const payload = err instanceof HttpError
        ? { error: err.message, ...err.details }
        : { error: '服务器内部错误，请稍后重试或查看服务端日志' };
      if (!(err instanceof HttpError)) console.error('[server error]', err);
      if (!res.headersSent) sendJson(res, status, payload);
      else res.end();
    } finally {
      if (req.url?.startsWith('/api/') && req.method !== 'GET') {
        // 生产排查用简要日志（不含请求体与敏感信息）
        if (process.env.NODE_ENV !== 'test') console.log(`${req.method} ${req.url} ${res.statusCode} ${Date.now() - startedAt}ms`);
      }
    }
  });
  return { server, store };
}
