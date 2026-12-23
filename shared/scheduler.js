import { INTENSITY, DAY_NAMES } from './constants.js';
import { analyzeSchedule } from './conflicts.js';
import {
  activityVenueTypes,
  buildIndex,
  getRequiredHours,
  isTeacherQualified,
  mulberry32,
  normalizeRules,
  parseLimit,
  shuffle,
  slotKey,
  uid,
} from './utils.js';

const DEFAULT_SEED = 20260901;
const MAX_RESTARTS = 10;
const MAX_NODES_PER_RESTART = 4500;
const MAX_CANDIDATES = 12;

function bump(map, key, delta) {
  const next = (map.get(key) || 0) + delta;
  if (next <= 0) map.delete(key);
  else map.set(key, next);
}

function createState() {
  return {
    classBusy: new Set(),
    teacherBusy: new Set(),
    venueBusy: new Set(),
    equipUsed: new Map(),
    teacherWeekly: new Map(),
    teacherDaily: new Map(),
    classDaily: new Map(),
    classActivityWeek: new Map(),
    classActivityDay: new Map(),
    classHighWeek: new Map(),
    classHighDay: new Map(),
    classLoadWeek: new Map(),
  };
}

function intensityLoad(activity) {
  return INTENSITY[Number(activity?.intensity) || 1]?.load ?? 1;
}

function applyLesson(state, lesson, ctx) {
  const activity = ctx.idx.activities.get(lesson.activityId);
  if (!activity) return;
  const clsId = lesson.classId;
  const teacherId = lesson.teacherId;
  const venueId = lesson.venueId;
  const day = Number(lesson.day);
  const slot = slotKey(day, lesson.period);
  const load = intensityLoad(activity);
  const isHigh = (Number(activity.intensity) || 1) >= 3;

  state.classBusy.add(`${clsId}|${slot}`);
  state.teacherBusy.add(`${teacherId}|${slot}`);
  state.venueBusy.add(`${venueId}|${slot}`);
  bump(state.teacherWeekly, teacherId, 1);
  bump(state.teacherDaily, `${teacherId}|${day}`, 1);
  bump(state.classDaily, `${clsId}|${day}`, 1);
  bump(state.classActivityWeek, `${clsId}|${activity.id}`, 1);
  bump(state.classActivityDay, `${clsId}|${day}|${activity.id}`, 1);
  bump(state.classLoadWeek, clsId, load);
  if (isHigh) {
    bump(state.classHighWeek, clsId, 1);
    bump(state.classHighDay, `${clsId}|${day}`, 1);
  }
  for (const req of activity.equipment || []) {
    const qty = Number(req.quantity) || 0;
    if (qty > 0) bump(state.equipUsed, `${req.equipmentId}|${slot}`, qty);
  }
}

function undoLesson(state, lesson, ctx) {
  const activity = ctx.idx.activities.get(lesson.activityId);
  if (!activity) return;
  const clsId = lesson.classId;
  const teacherId = lesson.teacherId;
  const venueId = lesson.venueId;
  const day = Number(lesson.day);
  const slot = slotKey(day, lesson.period);
  const load = intensityLoad(activity);
  const isHigh = (Number(activity.intensity) || 1) >= 3;

  state.classBusy.delete(`${clsId}|${slot}`);
  state.teacherBusy.delete(`${teacherId}|${slot}`);
  state.venueBusy.delete(`${venueId}|${slot}`);
  bump(state.teacherWeekly, teacherId, -1);
  bump(state.teacherDaily, `${teacherId}|${day}`, -1);
  bump(state.classDaily, `${clsId}|${day}`, -1);
  bump(state.classActivityWeek, `${clsId}|${activity.id}`, -1);
  bump(state.classActivityDay, `${clsId}|${day}|${activity.id}`, -1);
  bump(state.classLoadWeek, clsId, -load);
  if (isHigh) {
    bump(state.classHighWeek, clsId, -1);
    bump(state.classHighDay, `${clsId}|${day}`, -1);
  }
  for (const req of activity.equipment || []) {
    const qty = Number(req.quantity) || 0;
    if (qty > 0) bump(state.equipUsed, `${req.equipmentId}|${slot}`, -qty);
  }
}

function fail(message, extra = {}) {
  return {
    success: false,
    complete: false,
    message,
    unscheduled: [],
    diagnostics: [],
    ...extra,
  };
}

/**
 * 活动配比规划：为某班待排的 N 节课选择项目组合，
 * 保证满足年级适配、强度上限与项目周频次上限。
 */
function planActivities(classInfo, need, fixedCounts, eligible, ctx) {
  const { rules, grade } = { rules: ctx.rules, grade: classInfo.grade };
  const weekCapRaw = Number(rules.maxSameActivityPerWeek ?? 0);
  const perActCap = weekCapRaw > 0 ? weekCapRaw : Infinity;
  const highCap = rules.enforceIntensity ? parseLimit(grade.maxHighIntensityPerWeek) : null;
  const highDayLimit = rules.enforceIntensity ? parseLimit(grade.maxHighIntensityPerDay) : null;
  const loadCap = rules.enforceIntensity ? parseLimit(grade.maxWeeklyLoad) : null;

  const fixedHigh = classInfo.fixedHigh;
  const fixedLoad = classInfo.fixedLoad;
  const highRem = highCap === null ? Infinity : highCap - fixedHigh;
  const loadRem = loadCap === null ? Infinity : loadCap - fixedLoad;

  const describeLimits = () =>
    `每周 ${need + classInfo.fixedTotal} 节（待排 ${need} 节）无法同时满足现有规则：` +
    `${rules.maxSameActivityPerWeek > 0 ? `同一项目每周最多 ${rules.maxSameActivityPerWeek} 节、` : ''}` +
    `${rules.enforceIntensity ? `高强度每周最多 ${highCap === null ? '不限' : highCap} 节、单日最多 ${highDayLimit === null ? '不限' : highDayLimit} 节、周负荷上限 ${loadCap === null ? '不限' : loadCap} 分（低=1/中=2/高=3，已用 ${fixedLoad} 分）` : '未启用强度限制'}。` +
    `可排项目：${eligible.map((e) => e.activity.name).join('、') || '无'}。请减少每周课时、放宽项目频次/强度上限，或增加适配项目。`;

  if (highRem < 0 || loadRem < 0) {
    return { ok: false, reason: describeLimits() };
  }
  if (need === 0) return { ok: true, picks: [] };

  // 按剩余容量与师资场地充裕度排序，加入随机扰动以便多次重启得到不同方案
  const entries = eligible.map((e) => ({
    ...e,
    weight: intensityLoad(e.activity),
    capLeft: perActCap === Infinity ? Infinity : Math.max(0, perActCap - (fixedCounts.get(e.activity.id) || 0)),
    order: ctx.rng() + Math.min(0.4, (e.teachers.length * e.venues.length) * 0.05),
  }));
  entries.sort((a, b) => b.order - a.order);

  // 快速可行性判断：总容量、最低负荷
  const totalCap = entries.reduce((sum, e) => sum + (e.capLeft === Infinity ? need : e.capLeft), 0);
  if (totalCap < need) return { ok: false, reason: describeLimits() };
  if (loadRem !== Infinity && loadRem < need) return { ok: false, reason: describeLimits() };
  if (rules.enforceIntensity && highCap !== null && highDayLimit !== null && highDayLimit === 0) {
    // 单日高强度上限为 0 等价于不允许高强度
  }
  const allowedHighWeekly = highCap === null ? Infinity : highCap;

  const added = new Map();
  const picks = [];
  let nodes = 0;
  const NODE_LIMIT = 6000;

  const capRemaining = (entry) => (entry.capLeft === Infinity ? Infinity : entry.capLeft - (added.get(entry.activity.id) || 0));

  function dfs(pos, highUsed, loadUsed) {
    nodes += 1;
    if (nodes > NODE_LIMIT) return false;
    if (pos === need) return true;
    const remainAfter = need - pos - 1;
    if (loadRem !== Infinity && loadUsed + 1 * (remainAfter + 1) > loadRem) return false;

    let capSum = 0;
    let highPossible = false;
    for (const e of entries) {
      const left = capRemaining(e);
      if (left > 0) {
        capSum += left === Infinity ? (need - pos) : left;
        if (e.weight < 3 || highUsed < allowedHighWeekly) highPossible = true;
      }
    }
    if (capSum < need - pos) return false;

    // 先尝试尚未选过的项目，鼓励项目多样性；都选过之后再考虑重复
    const ordered = entries.slice().sort((a, b) => {
      const ua = added.get(a.activity.id) || 0;
      const ub = added.get(b.activity.id) || 0;
      if (ua !== ub) return ua - ub;
      return b.order - a.order;
    });

    for (const e of ordered) {
      const left = capRemaining(e);
      if (left <= 0) continue;
      const nextHigh = highUsed + (e.weight >= 3 ? 1 : 0);
      if (nextHigh > highRem) continue;
      if (highDayLimit === 0 && e.weight >= 3) continue;
      const nextLoad = loadUsed + e.weight;
      if (loadRem !== Infinity && nextLoad > loadRem) continue;
      if (remainAfter > 0 && loadRem !== Infinity && nextLoad + remainAfter > loadRem) continue;

      added.set(e.activity.id, (added.get(e.activity.id) || 0) + 1);
      picks.push(e);
      if (dfs(pos + 1, nextHigh, nextLoad)) return true;
      picks.pop();
      added.set(e.activity.id, (added.get(e.activity.id) || 0) - 1);
    }
    return false;
  }

  if (!dfs(0, 0, 0)) return { ok: false, reason: describeLimits() };
  return { ok: true, picks };
}

function buildContext(data, semester, rules, rng, fixedLessons, seed) {
  const idx = buildIndex(data);
  const periods = Array.isArray(semester.periods) && semester.periods.length > 0
    ? semester.periods
    : Array.from({ length: 7 }, (_, i) => ({ label: `第${i + 1}节`, start: '', end: '' }));
  return {
    idx,
    rules,
    rng,
    seed,
    days: Math.max(1, Number(semester.daysPerWeek) || 5),
    periodCount: periods.length,
    dayList: Array.from({ length: Math.max(1, Number(semester.daysPerWeek) || 5) }, (_, i) => i + 1),
    periodList: periods.map((_, i) => i + 1),
    maxDaily: Math.max(1, Number(rules.maxDailyPePerClass) || 1),
    fixedLessons,
  };
}

function getClassInfos(data, semester, ctx) {
  const { idx, rules } = ctx;
  const issues = [];
  const classes = (data.classes || []).filter((c) => c.enabled !== false);
  if (classes.length === 0) {
    return { classInfos: [], issues: ['暂无启用的班级，请先在「基础数据 → 班级」中添加班级。'] };
  }
  const activeTeachers = (data.teachers || []).filter((t) => t.enabled !== false);
  if (activeTeachers.length === 0) {
    return { classInfos: [], issues: ['暂无启用的体育教师，请先在「基础数据 → 教师」中添加教师。'] };
  }
  const activeActivities = (data.activities || []).filter((a) => (a.enabled === undefined ? true : a.enabled !== false));
  if (activeActivities.length === 0) {
    return { classInfos: [], issues: ['暂无启用的体育项目，请先在「基础数据 → 体育项目」中配置项目。'] };
  }
  const activeVenues = (data.venues || []).filter((v) => v.enabled !== false && Number(v.capacity) > 0);

  const classInfos = [];
  for (const cls of classes) {
    const grade = idx.grades.get(cls.gradeId);
    if (!grade) {
      issues.push(`班级「${cls.name}」未关联有效年级，无法排课。`);
      continue;
    }
    const required = getRequiredHours(cls, grade);
    if (!Number.isFinite(required) || required < 0) {
      issues.push(`班级「${cls.name}」的每周课时设置无效。`);
      continue;
    }
    const maxByDays = ctx.days * ctx.maxDaily;
    if (required > maxByDays) {
      issues.push(
        `班级「${cls.name}」每周需排 ${required} 节，但按每周 ${ctx.days} 天、每天最多 ${ctx.maxDaily} 节计算，最多只能排 ${maxByDays} 节。请降低周课时或提高每日上限。`,
      );
      continue;
    }

    const level = Number(grade.level);
    const gradeFitActivities = activeActivities.filter((a) => level >= Number(a.minGrade ?? 1) && level <= Number(a.maxGrade ?? 12));
    if (gradeFitActivities.length === 0) {
      issues.push(`班级「${cls.name}」（${grade.name}）没有适用年级范围包含 ${level} 年级的启用项目，请调整项目的适用年级。`);
      continue;
    }

    const eligible = [];
    const rejected = [];
    for (const activity of gradeFitActivities) {
      const teachers = activeTeachers.filter((t) => {
        if (rules.requireSpecialty && !isTeacherQualified(t, activity.id)) return false;
        const limit = parseLimit(t.maxWeeklyPeriods);
        return limit === null || limit > 0;
      });
      const types = activityVenueTypes(activity);
      const venues = activeVenues
        .filter((v) => types.includes(v.type) && Number(v.capacity) >= Number(cls.studentCount || 0))
        .sort((a, b) => (types.indexOf(a.type) - types.indexOf(b.type)) || (Number(a.capacity) - Number(b.capacity)));
      const equipMissing = (activity.equipment || []).filter((req) => !idx.equipment.has(req.equipmentId));
      if (teachers.length === 0) {
        rejected.push(`《${activity.name}》缺少${rules.requireSpecialty ? '登记了该专长的' : '可用的'}教师`);
      } else if (venues.length === 0) {
        rejected.push(`《${activity.name}》缺少可容纳 ${cls.studentCount} 人且类型匹配的场地`);
      } else if (equipMissing.length > 0) {
        rejected.push(`《${activity.name}》引用了不存在的器材`);
      } else {
        eligible.push({ activity, teachers, venues });
      }
    }
    if (eligible.length === 0) {
      issues.push(
        `班级「${cls.name}」（${grade.name}）没有可排项目：${rejected.join('；') || '无适配项目'}。请检查教师专长、场地类型/容量或器材配置。`,
      );
      continue;
    }

    // 统计固定课时
    const fixedForClass = ctx.fixedLessons.filter((l) => l.classId === cls.id);
    const fixedCounts = new Map();
    let fixedHigh = 0;
    let fixedLoad = 0;
    for (const l of fixedForClass) {
      fixedCounts.set(l.activityId, (fixedCounts.get(l.activityId) || 0) + 1);
      const act = idx.activities.get(l.activityId);
      if (act) {
        const load = intensityLoad(act);
        fixedLoad += load;
        if (load >= 3) fixedHigh += 1;
      }
    }
    classInfos.push({
      cls,
      grade,
      required,
      fixedTotal: fixedForClass.length,
      fixedCounts,
      fixedHigh,
      fixedLoad,
      eligible,
      need: Math.max(0, required - fixedForClass.length),
    });
  }
  return { classInfos, issues };
}

function getCandidates(state, unit, ctx) {
  const { cls, grade } = unit.classInfo;
  const { activity, teachers, venues } = unit.entry;
  const { rules, idx } = ctx;
  const weight = intensityLoad(activity);
  const isHigh = weight >= 3;
  const weekCap = Number(rules.maxSameActivityPerWeek ?? 0);
  const highWeekLimit = rules.enforceIntensity ? parseLimit(grade.maxHighIntensityPerWeek) : null;
  const highDayLimit = rules.enforceIntensity ? parseLimit(grade.maxHighIntensityPerDay) : null;
  const loadLimit = rules.enforceIntensity ? parseLimit(grade.maxWeeklyLoad) : null;

  // 整班维度的周上限先行校验
  if (weekCap > 0 && (state.classActivityWeek.get(`${cls.id}|${activity.id}`) || 0) + 1 > weekCap) return [];
  if (rules.enforceIntensity) {
    if (isHigh && highWeekLimit !== null && (state.classHighWeek.get(cls.id) || 0) + 1 > highWeekLimit) return [];
    if (loadLimit !== null && (state.classLoadWeek.get(cls.id) || 0) + weight > loadLimit) return [];
  }

  const out = [];
  const equipment = activity.equipment || [];

  for (const day of ctx.dayList) {
    const classDayCount = state.classDaily.get(`${cls.id}|${day}`) || 0;
    if (classDayCount >= ctx.maxDaily) continue;
    if (rules.noSameActivitySameDay && (state.classActivityDay.get(`${cls.id}|${day}|${activity.id}`) || 0) >= 1) continue;
    if (rules.enforceIntensity && isHigh && highDayLimit !== null) {
      if ((state.classHighDay.get(`${cls.id}|${day}`) || 0) + 1 > highDayLimit) continue;
    }

    for (const period of ctx.periodList) {
      const slotKeyStr = `${day}-${period}`;
      if (state.classBusy.has(`${cls.id}|${slotKeyStr}`)) continue;

      for (const teacher of teachers) {
        if (state.teacherBusy.has(`${teacher.id}|${slotKeyStr}`)) continue;
        if (Array.isArray(teacher.unavailableSlots) && teacher.unavailableSlots.includes(slotKeyStr)) continue;
        const twLimit = parseLimit(teacher.maxWeeklyPeriods);
        const tw = state.teacherWeekly.get(teacher.id) || 0;
        if (twLimit !== null && tw + 1 > twLimit) continue;
        const tdLimit = parseLimit(teacher.maxDailyPeriods);
        const td = state.teacherDaily.get(`${teacher.id}|${day}`) || 0;
        if (tdLimit !== null && td + 1 > tdLimit) continue;

        for (const venue of venues) {
          if (state.venueBusy.has(`${venue.id}|${slotKeyStr}`)) continue;
          if (Array.isArray(venue.unavailableSlots) && venue.unavailableSlots.includes(slotKeyStr)) continue;

          let equipOk = true;
          for (const req of equipment) {
            const qty = Number(req.quantity) || 0;
            if (qty <= 0) continue;
            const stock = Number(idx.equipment.get(req.equipmentId)?.quantity) || 0;
            const used = state.equipUsed.get(`${req.equipmentId}|${slotKeyStr}`) || 0;
            if (used + qty > stock) {
              equipOk = false;
              break;
            }
          }
          if (!equipOk) continue;

          // 软偏好评分：均衡日期 > 避开第 1 节 > 教师专长匹配 > 教师负荷均衡 > 场地偏好
          let score = 0;
          if (classDayCount === 0) score += rules.balanceDays ? 70 : 8;
          if (rules.avoidFirstPeriod && period === 1) score -= 42;
          const qualified = isTeacherQualified(teacher, activity.id);
          score += qualified ? 20 : 3;
          score -= Math.min(18, (twLimit ? (tw / twLimit) : tw / 20) * 12);
          if (tdLimit) score -= (td / tdLimit) * 6;
          const typeIdx = activityVenueTypes(activity).indexOf(venue.type);
          score += typeIdx <= 0 ? 6 : 2;
          score -= Math.min(4, Math.max(0, Number(venue.capacity) - Number(cls.studentCount || 0)) / 30);
          // 让班级课时在节次上略作分散：同一节次已有课则轻微降权（按天均衡由日期分主导）
          score += ctx.rng() * 9;

          out.push({ day, period, teacherId: teacher.id, venueId: venue.id, score });
        }
      }
    }
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, MAX_CANDIDATES);
}

function buildDiagnostics(data, ctx, classInfos, units) {
  const diagnostics = [];
  const { idx } = ctx;

  const totalNew = units.length;
  const teacherCap = (data.teachers || [])
    .filter((t) => t.enabled !== false)
    .reduce((sum, t) => {
      const lim = parseLimit(t.maxWeeklyPeriods);
      const used = ctx.fixedLessons.filter((l) => l.teacherId === t.id).length;
      return sum + (lim === null ? 0 : Math.max(0, lim - used));
    }, 0);
  const hasUnlimitedTeacher = (data.teachers || []).some((t) => t.enabled !== false && parseLimit(t.maxWeeklyPeriods) === null);
  if (!hasUnlimitedTeacher && teacherCap < totalNew) {
    diagnostics.push(`教师周课时余量合计约 ${teacherCap} 节，少于待排的 ${totalNew} 节；可提高教师周课时上限或增加体育教师。`);
  }

  const activeVenues = (data.venues || []).filter((v) => v.enabled !== false);
  const venueSlotCap = activeVenues.length * ctx.days * ctx.periodCount;
  const usedVenueSlots = ctx.fixedLessons.length;
  if (venueSlotCap - usedVenueSlots < totalNew) {
    diagnostics.push(`启用场地共 ${activeVenues.length} 块，全周剩余可占用时段约 ${Math.max(0, venueSlotCap - usedVenueSlots)} 个，少于待排的 ${totalNew} 节；可增加场地或延长每天节次。`);
  }

  const demandByActivity = new Map();
  for (const u of units) {
    demandByActivity.set(u.entry.activity.id, (demandByActivity.get(u.entry.activity.id) || 0) + 1);
  }
  for (const [actId, demand] of demandByActivity) {
    const entry = units.find((u) => u.entry.activity.id === actId)?.entry;
    if (!entry) continue;
    const cap = entry.venues.length * ctx.days * ctx.periodCount;
    if (demand > cap) {
      diagnostics.push(`《${entry.activity.name}》待排 ${demand} 节，但其可用场地全周仅能提供 ${cap} 个时段，请增加匹配场地或减少该项目的排课需求。`);
    }
  }

  const blockedTeachers = (data.teachers || []).filter((t) => (t.unavailableSlots || []).length > 0);
  if (blockedTeachers.length > 0) {
    diagnostics.push(`有 ${blockedTeachers.length} 位教师设置了不可用时段；若资源紧张，可在教师资料中核对不可用时段是否过多。`);
  }
  diagnostics.push('也可以尝试：降低「每班每日体育课上限」以外的频次限制、减少个别班级的每周课时，或将排课规则中的「同一项目每周上限」调高。');
  return diagnostics;
}

/**
 * 自动排课主入口。
 * @param {object} data 基础数据
 * @param {object} semester 目标学期（含 rules、daysPerWeek、periods）
 * @param {Array} existingLessons 当前学期已有课时（fill 模式作为固定课时）
 * @param {object} options { mode: 'replace'|'fill', seed?: number }
 */
export function autoSchedule(data, semester, existingLessons = [], options = {}) {
  const startedAt = Date.now();
  const mode = options.mode === 'fill' ? 'fill' : 'replace';
  const seed = Number.isFinite(Number(options.seed)) ? Number(options.seed) >>> 0 : DEFAULT_SEED;
  const rules = normalizeRules(semester?.rules);
  const fixedLessons = mode === 'fill' ? (existingLessons || []).filter((l) => !l.semesterId || l.semesterId === semester.id) : [];

  if (!semester) return fail('未找到目标学期，请先选择或创建学期。');

  // 补排模式：已有课表必须先无冲突，否则补排无意义
  if (mode === 'fill' && fixedLessons.length > 0) {
    const existingAnalysis = analyzeSchedule(data, semester, fixedLessons);
    if (!existingAnalysis.ok) {
      return fail(`当前课表存在 ${existingAnalysis.conflictCount} 项冲突，无法在冲突课表上补排。请先解决冲突，或选择“重新排全部”。`, {
        stage: 'existing',
        existingAnalysis,
        elapsedMs: Date.now() - startedAt,
      });
    }
  }

  let rng = mulberry32(seed);
  const ctx = buildContext(data, semester, rules, rng, fixedLessons, seed);
  const { classInfos, issues } = getClassInfos(data, semester, ctx);
  if (issues.length > 0) {
    return fail(issues[0], {
      stage: 'readiness',
      issues,
      diagnostics: issues.slice(1),
      elapsedMs: Date.now() - startedAt,
      seed,
    });
  }

  const emptyClasses = classInfos.filter((c) => c.required === 0);
  const workClasses = classInfos.filter((c) => c.required > 0);
  const totalFixed = fixedLessons.length;
  const totalRequired = classInfos.reduce((s, c) => s + c.required, 0);
  const totalNewNeeded = workClasses.reduce((s, c) => s + c.need, 0);

  if (totalNewNeeded === 0) {
    const analysis = analyzeSchedule(data, semester, fixedLessons);
    if (!analysis.ok || !analysis.coverage.complete) {
      return fail('当前课表已无空位可补，但仍未通过规则校验，请检查规则或手动调整。', {
        stage: 'validate', analysis, elapsedMs: Date.now() - startedAt,
      });
    }
    return {
      success: true,
      complete: true,
      mode,
      lessons: fixedLessons,
      addedCount: 0,
      fixedCount: totalFixed,
      message: '所有班级都已排满每周课时，无需补排。',
      stats: buildStats(classInfos, [], fixedLessons, 0, 0, 0, seed, Date.now() - startedAt),
      analysis,
    };
  }

  // 若某班没有新课时需求（required 已由固定课时满足），跳过
  const needsWork = workClasses.filter((c) => c.need > 0);
  let lastBest = { placedCount: -1, attempts: 0, nodes: 0 };
  let planFailure = null;

  for (let attempt = 1; attempt <= MAX_RESTARTS; attempt += 1) {
    ctx.rng = mulberry32((seed + attempt * 7919) >>> 0);
    ctx.rng = ctx.rng;
    // 每次重启重新打乱、规划项目组合，提升找到可行解的概率
    const attemptRng = ctx.rng;
    const plans = new Map();
    planFailure = null;
    for (const ci of needsWork) {
      const plan = planActivities(ci, ci.need, ci.fixedCounts, ci.eligible, { ...ctx, rng: attemptRng });
      if (!plan.ok) {
        planFailure = { classInfo: ci, reason: plan.reason };
        break;
      }
      plans.set(ci.cls.id, plan);
    }
    if (planFailure) break;

    // 组织待排单元：课时多的班级优先，稀缺项目（师资/场地组合少）优先
    const units = [];
    const orderedClasses = [...needsWork].sort((a, b) => (b.need - a.need) || (a.eligible.length - b.eligible.length));
    for (const ci of orderedClasses) {
      const plan = plans.get(ci.cls.id);
      const picks = plan.picks.map((entry) => ({
        classInfo: ci,
        entry,
        scarcity: entry.teachers.length * entry.venues.length,
        load: intensityLoad(entry.activity),
      }));
      picks.sort((a, b) => (b.load - a.load) || (a.scarcity - b.scarcity));
      for (const p of picks) {
        units.push({
          classInfo: ci,
          entry: p.entry,
          id: uid('l'),
        });
      }
    }

    const state = createState();
    for (const l of fixedLessons) applyLesson(state, l, ctx);

    const placed = [];
    let nodes = 0;
    let hitLimit = false;

    const dfs = (index) => {
      if (index === units.length) return true;
      nodes += 1;
      if (nodes > MAX_NODES_PER_RESTART) {
        hitLimit = true;
        return false;
      }
      const unit = units[index];
      const candidates = getCandidates(state, unit, ctx);
      for (const cand of candidates) {
        const lesson = {
          id: unit.id,
          semesterId: semester.id,
          classId: unit.classInfo.cls.id,
          activityId: unit.entry.activity.id,
          teacherId: cand.teacherId,
          venueId: cand.venueId,
          day: cand.day,
          period: cand.period,
          note: '',
        };
        applyLesson(state, lesson, ctx);
        placed.push(lesson);
        if (dfs(index + 1)) return true;
        placed.pop();
        undoLesson(state, lesson, ctx);
        if (hitLimit) return false;
      }
      return false;
    };

    const ok = dfs(0);
    lastBest = { placedCount: Math.max(lastBest.placedCount, placed.length), attempts: attempt, nodes };

    if (ok) {
      const lessons = mergeAndSort(fixedLessons, placed);
      const analysis = analyzeSchedule(data, semester, lessons);
      if (analysis.ok && analysis.coverage.complete) {
        const result = {
          success: true,
          complete: true,
          mode,
          lessons,
          addedCount: placed.length,
          fixedCount: totalFixed,
          message: mode === 'fill'
            ? `补排完成：新增 ${placed.length} 节课时，${emptyClasses.length ? `另有 ${emptyClasses.length} 个班级每周课时为 0；` : ''}全部班级达到每周课时，冲突检测通过。`
            : `自动排课完成：共 ${lessons.length} 节课时，全部 ${classInfos.length} 个班级达到每周课时，冲突检测通过。`,
          stats: buildStats(classInfos, placed, fixedLessons, attempt, nodes, Date.now() - startedAt, seed, Date.now() - startedAt),
          analysis,
        };
        return result;
      }
      // 理论上不会发生；若校验不通过则记录并继续下一次重启
      lastBest.lastValidation = analysis;
    }
  }

  const elapsedMs = Date.now() - startedAt;
  if (planFailure) {
    const { classInfo, reason } = planFailure;
    return fail(`项目配比无法满足规则：${classInfo.cls.name}（${classInfo.grade.name}）${reason}`, {
      stage: 'plan',
      unscheduled: [{
        classId: classInfo.cls.id,
        className: classInfo.cls.name,
        gradeName: classInfo.grade.name,
        count: classInfo.need,
        reason,
      }],
      summary: { totalRequired, totalFixed, totalNewNeeded, attempts: 1, elapsedMs, seed },
      diagnostics: [reason],
      elapsedMs,
      seed,
    });
  }

  // 搜索失败：给出按班级汇总的未排清单与诊断
  const unitsAll = [];
  for (const ci of needsWork) {
    // 重新按需估算每个班的待排节数（无活动细分，仅数量）
    unitsAll.push(ci);
  }
  const diagnostics = buildDiagnostics(data, ctx, classInfos, unitsAll.map((ci) => ({
    entry: { activity: { id: ci.eligible[0].activity.id, name: ci.eligible[0].activity.name }, venues: ci.eligible[0].venues },
    classInfo: ci,
  })));
  const unscheduled = needsWork.map((ci) => ({
    classId: ci.cls.id,
    className: ci.cls.name,
    gradeName: ci.grade.name,
    count: ci.need,
    reason: '教师、场地、器材与时段等资源受限，在回溯搜索步数内未能找到合法安排',
  }));
  return fail(
    `未能生成完整课表：${needsWork.length} 个班级共 ${totalNewNeeded} 节课时受资源与规则限制无法全部排入。当前课表未被修改。`,
    {
      stage: 'search',
      unscheduled,
      diagnostics,
      summary: { totalRequired, totalFixed, totalNewNeeded, attempts: MAX_RESTARTS, bestPlaced: Math.max(0, lastBest.placedCount), elapsedMs, seed },
      elapsedMs,
      seed,
    },
  );
}

function mergeAndSort(fixedLessons, placed) {
  const all = [...fixedLessons, ...placed].map((l) => ({ ...l }));
  all.sort((a, b) => (Number(a.day) - Number(b.day)) || (Number(a.period) - Number(b.period)) || String(a.classId).localeCompare(String(b.classId)));
  return all;
}

function buildStats(classInfos, placed, fixedLessons, attempts, nodes, elapsedMs, seed, _elapsed) {
  const newByClass = new Map();
  for (const l of placed) newByClass.set(l.classId, (newByClass.get(l.classId) || 0) + 1);
  const totalByClass = new Map();
  for (const l of [...fixedLessons, ...placed]) totalByClass.set(l.classId, (totalByClass.get(l.classId) || 0) + 1);
  const firstPeriodCount = placed.filter((l) => Number(l.period) === 1).length;
  const byClass = classInfos.map((ci) => ({
    classId: ci.cls.id,
    className: ci.cls.name,
    gradeName: ci.grade.name,
    required: ci.required,
    fixed: ci.fixedTotal,
    newlyPlaced: newByClass.get(ci.cls.id) || 0,
    scheduled: totalByClass.get(ci.cls.id) || 0,
    daySpread: (() => {
      const daysUsed = new Set([...fixedLessons, ...placed].filter((l) => l.classId === ci.cls.id).map((l) => Number(l.day)));
      return daysUsed.size;
    })(),
  }));
  return {
    totalClasses: classInfos.length,
    totalRequired: classInfos.reduce((s, c) => s + c.required, 0),
    totalNewNeeded: classInfos.reduce((s, c) => s + c.need, 0),
    newlyPlaced: placed.length,
    fixedCount: fixedLessons.length,
    firstPeriodCount,
    attempts,
    nodes,
    elapsedMs,
    seed,
    byClass,
  };
}
