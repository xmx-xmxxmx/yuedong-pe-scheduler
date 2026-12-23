import { DEFAULT_RULES, DAY_NAMES } from './constants.js';

let uidCounter = 0;

export function uid(prefix = 'id') {
  uidCounter = (uidCounter + 1) % 100000;
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}${uidCounter.toString(36)}${rand}`;
}

export function slotKey(day, period) {
  return `${Number(day)}-${Number(period)}`;
}

export function parseSlotKey(key) {
  const [day, period] = String(key).split('-').map(Number);
  return { day, period };
}

export function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function normalizeRules(rules) {
  return { ...DEFAULT_RULES, ...(rules || {}) };
}

export function dayName(day) {
  return DAY_NAMES[Number(day)] || `周${day}`;
}

export function isTeacherQualified(teacher, activityId) {
  if (!teacher) return false;
  if (!Array.isArray(teacher.activityIds) || teacher.activityIds.length === 0) return true;
  return teacher.activityIds.includes(activityId);
}

export function activityVenueTypes(activity) {
  if (!activity) return [];
  if (Array.isArray(activity.venueTypes) && activity.venueTypes.length > 0) return activity.venueTypes;
  if (activity.venueType) return [activity.venueType];
  return [];
}

export function buildIndex(data) {
  return {
    grades: new Map((data.grades || []).map((g) => [g.id, g])),
    classes: new Map((data.classes || []).map((c) => [c.id, c])),
    teachers: new Map((data.teachers || []).map((t) => [t.id, t])),
    activities: new Map((data.activities || []).map((a) => [a.id, a])),
    venues: new Map((data.venues || []).map((v) => [v.id, v])),
    equipment: new Map((data.equipment || []).map((e) => [e.id, e])),
  };
}

/** 班级每周课时：班级自定义优先，否则继承年级 */
export function getRequiredHours(cls, grade) {
  if (cls && cls.weeklyHoursOverride !== null && cls.weeklyHoursOverride !== undefined && cls.weeklyHoursOverride !== '') {
    return Number(cls.weeklyHoursOverride);
  }
  return Number(grade?.weeklyHours ?? 0);
}

export function toInt(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

export function round(n, digits = 1) {
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}

/** 确定性伪随机数（mulberry32），用于可复现的自动排课测试 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(list, rng = Math.random) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** 校验单个年级的上限字段；null / '' 视为不限 */
export function parseLimit(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}
