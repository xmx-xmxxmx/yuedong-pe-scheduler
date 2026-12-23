import test from 'node:test';
import assert from 'node:assert/strict';

import { createSeedData } from '../server/seed.js';
import { analyzeSchedule, buildHealthSummary, conflictsForLesson } from '../shared/conflicts.js';
import { autoSchedule } from '../shared/scheduler.js';
import { DEFAULT_RULES, createDefaultPeriods } from '../shared/constants.js';
import { deepClone, normalizeRules } from '../shared/utils.js';

// ---------------------------------------------------------------------------
// 测试夹具：一套最小但完整的学校数据，便于逐类构造冲突
// ---------------------------------------------------------------------------
function mini() {
  const semester = {
    id: 's1',
    name: '测试学期',
    daysPerWeek: 5,
    periods: createDefaultPeriods(),
    rules: deepClone(DEFAULT_RULES),
    isActive: true,
  };
  const data = {
    meta: { schoolName: '测试学校' },
    semesters: [semester],
    grades: [
      { id: 'g1', name: '一年级', stage: '小学', level: 1, weeklyHours: 2, maxHighIntensityPerWeek: 0, maxHighIntensityPerDay: 0, maxWeeklyLoad: 6 },
      { id: 'g3', name: '三年级', stage: '小学', level: 3, weeklyHours: 2, maxHighIntensityPerWeek: 1, maxHighIntensityPerDay: 1, maxWeeklyLoad: 7 },
    ],
    classes: [
      { id: 'c1', name: '一(1)班', gradeId: 'g1', studentCount: 40, weeklyHoursOverride: null, enabled: true },
      { id: 'c2', name: '一(2)班', gradeId: 'g1', studentCount: 40, weeklyHoursOverride: null, enabled: true },
      { id: 'c3', name: '三(1)班', gradeId: 'g3', studentCount: 40, weeklyHoursOverride: null, enabled: true },
    ],
    teachers: [
      { id: 't1', name: '甲老师', activityIds: ['low', 'mid'], maxWeeklyPeriods: 10, maxDailyPeriods: 2, unavailableSlots: [], enabled: true },
      { id: 't2', name: '乙老师', activityIds: ['high'], maxWeeklyPeriods: 10, maxDailyPeriods: 2, unavailableSlots: [], enabled: true },
    ],
    activities: [
      { id: 'low', name: '低强度项目', intensity: 1, minGrade: 1, maxGrade: 6, venueTypes: ['田径场'], equipment: [{ equipmentId: 'e1', quantity: 10 }], enabled: true },
      { id: 'mid', name: '中强度项目', intensity: 2, minGrade: 1, maxGrade: 6, venueTypes: ['田径场'], equipment: [{ equipmentId: 'e1', quantity: 10 }], enabled: true },
      { id: 'high', name: '高强度项目', intensity: 3, minGrade: 3, maxGrade: 6, venueTypes: ['篮球场'], equipment: [{ equipmentId: 'e1', quantity: 10 }], enabled: true },
    ],
    venues: [
      { id: 'v1', name: '田径场', type: '田径场', capacity: 100, unavailableSlots: [], enabled: true },
      { id: 'v2', name: '篮球场', type: '篮球场', capacity: 100, unavailableSlots: [], enabled: true },
      { id: 'v3', name: '田径场二', type: '田径场', capacity: 100, unavailableSlots: [], enabled: true },
    ],
    equipment: [{ id: 'e1', name: '标志桶', quantity: 60, unit: '个' }],
    lessons: [],
    revisions: [],
    logs: [],
  };
  return { data, semester };
}

let seq = 0;
function L(classId, activityId, teacherId, venueId, day, period, extra = {}) {
  seq += 1;
  return { id: `tl${seq}`, semesterId: 's1', classId, activityId, teacherId, venueId, day, period, equipmentIds: [], note: '', ...extra };
}

function typesOf(data, semester, lessons) {
  const analysis = analyzeSchedule(data, semester, lessons);
  return { analysis, types: new Set(analysis.conflicts.map((c) => c.type)) };
}

function cleanLessons() {
  // c1 与 c2 由同一位教师任教：分别排在每天的第 1 节与第 2 节，互不冲突
  return [
    L('c1', 'low', 't1', 'v1', 1, 1),
    L('c1', 'mid', 't1', 'v1', 2, 1),
    L('c2', 'low', 't1', 'v3', 1, 2),
    L('c2', 'mid', 't1', 'v3', 2, 2),
  ];
}

// ---------------------------------------------------------------------------
// 冲突检测：逐类验证
// ---------------------------------------------------------------------------
test('冲突检测：基线课表（小型）无冲突，覆盖率统计正确', () => {
  const { data, semester } = mini();
  const { analysis } = typesOf(data, semester, cleanLessons());
  assert.equal(analysis.ok, true);
  assert.equal(analysis.conflictCount, 0);
  assert.equal(analysis.coverage.totalRequired, 6); // g1 两班各 2 节 + g3 一班 2 节
  assert.equal(analysis.coverage.totalScheduled, 4);
  assert.equal(analysis.coverage.complete, false);
  assert.equal(analysis.coverage.incompleteClasses, 1); // 三(1)班未排
  const c3 = analysis.coverage.classes.find((c) => c.classId === 'c3');
  assert.equal(c3.missing, 2);
  // 强度统计
  const c1 = analysis.intensity.byClass.find((r) => r.classId === 'c1');
  assert.equal(c1.load, 3); // 低 1 + 中 2
  assert.equal(c1.highCount, 0);
  assert.equal(c1.ok, true);
});

test('冲突检测：教师时间冲突（同一教师同一时段两节课）', () => {
  const { data, semester } = mini();
  const lessons = [L('c1', 'low', 't1', 'v1', 1, 1), L('c2', 'mid', 't1', 'v3', 1, 1)];
  const { analysis, types } = typesOf(data, semester, lessons);
  assert.ok(types.has('teacher_conflict'));
  assert.equal(types.has('class_conflict'), false);
  assert.equal(types.has('venue_conflict'), false);
  const c = analysis.conflicts.find((x) => x.type === 'teacher_conflict');
  assert.equal(c.dimension, 'teacher');
  assert.equal(c.day, 1);
  assert.equal(c.period, 1);
  assert.equal(c.lessonIds.length, 2);
  assert.match(c.message, /甲老师/);
});

test('冲突检测：班级时间冲突（同一班级同一时段两节课）', () => {
  const { data, semester } = mini();
  data.teachers.push({ id: 't3', name: '丙老师', activityIds: [], maxWeeklyPeriods: 10, maxDailyPeriods: 4, unavailableSlots: [], enabled: true });
  const lessons = [L('c1', 'low', 't1', 'v1', 1, 1), L('c1', 'mid', 't3', 'v3', 1, 1)];
  const { types } = typesOf(data, semester, lessons);
  assert.ok(types.has('class_conflict'));
  assert.equal(types.has('teacher_conflict'), false);
  assert.equal(types.has('venue_conflict'), false);
});

test('冲突检测：场地时间冲突（同一场地同一时段两节课）', () => {
  const { data, semester } = mini();
  data.teachers.push({ id: 't3', name: '丙老师', activityIds: [], maxWeeklyPeriods: 10, maxDailyPeriods: 4, unavailableSlots: [], enabled: true });
  const lessons = [L('c1', 'low', 't1', 'v1', 1, 1), L('c2', 'mid', 't3', 'v1', 1, 1)];
  const { types } = typesOf(data, semester, lessons);
  assert.ok(types.has('venue_conflict'));
  assert.equal(types.has('teacher_conflict'), false);
  assert.equal(types.has('class_conflict'), false);
});

test('冲突检测：器材数量冲突（同时段需求超过库存）', () => {
  const { data, semester } = mini();
  data.teachers.push({ id: 't3', name: '丙老师', activityIds: [], maxWeeklyPeriods: 10, maxDailyPeriods: 4, unavailableSlots: [], enabled: true });
  data.equipment[0].quantity = 15; // 两节课各需 10 个 → 20 > 15
  const lessons = [L('c1', 'low', 't1', 'v1', 1, 1), L('c2', 'mid', 't3', 'v3', 1, 1)];
  const { analysis, types } = typesOf(data, semester, lessons);
  assert.ok(types.has('equipment_conflict'));
  const c = analysis.conflicts.find((x) => x.type === 'equipment_conflict');
  assert.equal(c.dimension, 'equipment');
  assert.equal(c.shortage, 5);
  assert.equal(c.resourceId, 'e1');
  // 库存充足时无此冲突
  data.equipment[0].quantity = 20;
  assert.equal(typesOf(data, semester, lessons).types.has('equipment_conflict'), false);
});

test('冲突检测：器材数据缺失', () => {
  const { data, semester } = mini();
  data.equipment = [];
  const { types } = typesOf(data, semester, [L('c1', 'low', 't1', 'v1', 1, 1)]);
  assert.ok(types.has('equipment_missing'));
});

test('冲突检测：年级适配（项目不面向该年级）', () => {
  const { data, semester } = mini();
  const { analysis, types } = typesOf(data, semester, [L('c1', 'high', 't2', 'v2', 1, 1)]);
  assert.ok(types.has('grade_fit'));
  const c = analysis.conflicts.find((x) => x.type === 'grade_fit');
  assert.equal(c.dimension, 'intensity');
  assert.match(c.message, /仅面向 3–6 年级/);
});

test('冲突检测：场地容量不足与场地/教师不可用时段', () => {
  const { data, semester } = mini();
  data.venues.find((v) => v.id === 'v1').capacity = 30; // 一(1)班 40 人
  let r = typesOf(data, semester, [L('c1', 'low', 't1', 'v1', 1, 1)]);
  assert.ok(r.types.has('venue_capacity'));

  const b = mini();
  b.data.venues.find((v) => v.id === 'v1').unavailableSlots = ['1-1'];
  r = typesOf(b.data, b.semester, [L('c1', 'low', 't1', 'v1', 1, 1)]);
  assert.ok(r.types.has('venue_unavailable'));

  const c = mini();
  c.data.teachers.find((t) => t.id === 't1').unavailableSlots = ['1-1'];
  r = typesOf(c.data, c.semester, [L('c1', 'low', 't1', 'v1', 1, 1)]);
  assert.ok(r.types.has('teacher_unavailable'));
  // 教师不可用属于教师维度，不应误报为场地或班级问题
  assert.equal(r.types.has('venue_unavailable'), false);
  assert.equal(r.types.has('class_daily_limit'), false);
});

test('冲突检测：教师周/日课时上限与专长硬约束', () => {
  const a = mini();
  a.data.teachers[0].maxWeeklyPeriods = 1;
  let r = typesOf(a.data, a.semester, [L('c1', 'low', 't1', 'v1', 1, 1), L('c2', 'mid', 't1', 'v3', 2, 1)]);
  assert.ok(r.types.has('teacher_weekly_limit'));

  const b = mini();
  b.data.teachers[0].maxDailyPeriods = 1;
  r = typesOf(b.data, b.semester, [L('c1', 'low', 't1', 'v1', 1, 1), L('c2', 'mid', 't1', 'v3', 1, 2)]);
  assert.ok(r.types.has('teacher_daily_limit'));

  const c = mini();
  c.data.teachers[1].activityIds = ['high']; // 乙老师只擅长 high
  r = typesOf(c.data, c.semester, [L('c1', 'low', 't2', 'v1', 1, 1)]);
  assert.equal(r.types.has('teacher_specialty'), false); // 默认软偏好，不阻断
  c.semester.rules = normalizeRules({ requireSpecialty: true });
  r = typesOf(c.data, c.semester, [L('c1', 'low', 't2', 'v1', 1, 1)]);
  assert.ok(r.types.has('teacher_specialty'));
});

test('冲突检测：班级每日上限、每周超额与项目频次', () => {
  // 每日上限：默认每班每日 1 节
  let m = mini();
  let r = typesOf(m.data, m.semester, [L('c1', 'low', 't1', 'v1', 1, 1), L('c1', 'mid', 't1', 'v1', 1, 2)]);
  assert.ok(r.types.has('class_daily_limit'));
  const daily = r.analysis.conflicts.find((c) => c.type === 'class_daily_limit');
  assert.equal(daily.day, 1);
  assert.equal(daily.period, undefined); // 天级冲突没有具体节次，前端需按“全天”展示

  // 每日上限放宽到 2，并用不同项目 → 无每日冲突
  m = mini();
  m.semester.rules = normalizeRules({ maxDailyPePerClass: 2 });
  r = typesOf(m.data, m.semester, [L('c1', 'low', 't1', 'v1', 1, 1), L('c1', 'mid', 't1', 'v1', 1, 2)]);
  assert.equal(r.types.has('class_daily_limit'), false);
  assert.equal(r.analysis.ok, true);

  // 同日重复同一项目（每日上限已放宽）
  r = typesOf(m.data, m.semester, [L('c1', 'low', 't1', 'v1', 1, 1), L('c1', 'low', 't1', 'v1', 1, 2)]);
  assert.ok(r.types.has('activity_same_day'));

  // 同一项目每周最多 1 节
  m = mini();
  m.semester.rules = normalizeRules({ maxSameActivityPerWeek: 1 });
  r = typesOf(m.data, m.semester, [L('c1', 'low', 't1', 'v1', 1, 1), L('c1', 'low', 't1', 'v1', 2, 1)]);
  assert.ok(r.types.has('activity_week_limit'));

  // 超出每周课时（g1 每周 2 节，这里给一(1)班排了 3 节不同项目）
  m = mini();
  m.semester.rules = normalizeRules({ maxDailyPePerClass: 1, maxSameActivityPerWeek: 3 });
  m.data.teachers.push({ id: 't3', name: '丙老师', activityIds: [], maxWeeklyPeriods: 10, maxDailyPeriods: 4, unavailableSlots: [], enabled: true });
  r = typesOf(m.data, m.semester, [
    L('c1', 'low', 't1', 'v1', 1, 1),
    L('c1', 'mid', 't1', 'v3', 2, 1),
    L('c1', 'low', 't3', 'v1', 3, 1),
  ]);
  assert.ok(r.types.has('class_weekly_excess'));
  const cov = r.analysis.coverage.classes.find((c) => c.classId === 'c1');
  assert.equal(cov.excess, 1);
  assert.equal(cov.missing, 0);
  assert.equal(r.analysis.coverage.complete, false);
  assert.equal(r.analysis.coverage.incompleteClasses, 3); // c1 超额，c2 / c3 缺课时
});

test('冲突检测：高强度周上限、单日上限与周活动负荷', () => {
  // 三年级（g3）高强度周上限 1、单日上限 1、周负荷上限 7
  const twoHigh = [L('c3', 'high', 't2', 'v2', 1, 1), L('c3', 'high', 't2', 'v2', 2, 1)];

  let m = mini();
  let r = typesOf(m.data, m.semester, twoHigh);
  assert.ok(r.types.has('intensity_weekly_high'));
  assert.equal(r.types.has('intensity_daily_high'), false); // 分在两天，单日不超
  assert.equal(r.types.has('intensity_weekly_load'), false); // 负荷 6 ≤ 7

  // 单日两节高强度（把周上限放宽到 2）
  m = mini();
  m.data.grades[1].maxHighIntensityPerWeek = 2;
  r = typesOf(m.data, m.semester, [L('c3', 'high', 't2', 'v2', 1, 1), L('c3', 'high', 't2', 'v2', 1, 2)]);
  assert.ok(r.types.has('intensity_daily_high'));
  const dayConf = r.analysis.conflicts.find((c) => c.type === 'intensity_daily_high');
  assert.equal(dayConf.day, 1);
  assert.equal(dayConf.period, undefined);
  assert.equal(r.types.has('intensity_weekly_high'), false);

  // 周负荷超限
  m = mini();
  m.data.grades[1].maxWeeklyLoad = 2;
  r = typesOf(m.data, m.semester, [L('c3', 'high', 't2', 'v2', 1, 1)]);
  assert.ok(r.types.has('intensity_weekly_load'));

  // 关闭强度控制后不再报强度类冲突
  m = mini();
  m.semester.rules = normalizeRules({ enforceIntensity: false });
  r = typesOf(m.data, m.semester, twoHigh);
  assert.equal(r.types.has('intensity_weekly_high'), false);
});

test('冲突检测：时段无效与关联数据缺失', () => {
  const m = mini();
  let r = typesOf(m.data, m.semester, [L('c1', 'low', 't1', 'v1', 6, 1)]);
  assert.ok(r.types.has('slot_invalid'));
  r = typesOf(m.data, m.semester, [L('c1', 'low', 't1', 'v1', 1, 9)]);
  assert.ok(r.types.has('slot_invalid'));

  r = typesOf(m.data, m.semester, [L('ghost', 'low', 't1', 'v1', 1, 1)]);
  assert.ok(r.types.has('ref_missing'));
  r = typesOf(m.data, m.semester, [L('c1', 'low', 'ghost', 'v1', 1, 1)]);
  assert.ok(r.types.has('ref_missing'));
  // 时段无效的课时不参与后续资源冲突统计
  const r2 = typesOf(m.data, m.semester, [L('c1', 'low', 't1', 'v1', 6, 1), L('c2', 'low', 't1', 'v1', 6, 1)]);
  assert.equal(r2.types.has('teacher_conflict'), false);
});

test('冲突检测：软偏好（避开第 1 节、均衡日期）不会阻断保存', () => {
  const m = mini();
  // 手工把两节课都放在第 1 节，属于软偏好未满足，不应产生任何冲突
  const lessons = [L('c1', 'low', 't1', 'v1', 1, 1), L('c1', 'mid', 't1', 'v1', 2, 1)];
  const { analysis } = typesOf(m.data, m.semester, lessons);
  assert.equal(analysis.ok, true);
  assert.equal(analysis.conflictCount, 0);
});

test('健康汇总：六大维度与受影响课时', () => {
  const m = mini();
  const lessons = cleanLessons();
  let analysis = analyzeSchedule(m.data, m.semester, lessons);
  let health = buildHealthSummary(analysis);
  assert.deepEqual(health.map((h) => h.key), ['teacher', 'class', 'venue', 'equipment', 'intensity', 'hours']);
  assert.ok(health.filter((h) => h.key !== 'hours').every((h) => h.ok && h.count === 0));
  const hours = health.find((h) => h.key === 'hours');
  assert.equal(hours.ok, false); // c3 缺 2 节
  assert.equal(hours.gaps.length, 1);

  // 制造一个教师冲突：教师维度应变为不通过，受影响课时包含两节课
  const bad = [...lessons, L('c2', 'mid', 't1', 'v3', 1, 1)];
  analysis = analyzeSchedule(m.data, m.semester, bad);
  health = buildHealthSummary(analysis);
  const teacher = health.find((h) => h.key === 'teacher');
  assert.ok(teacher.count >= 1);
  assert.equal(teacher.ok, false);
  const conflict = analysis.conflicts.find((c) => c.type === 'teacher_conflict');
  assert.ok(conflictsForLesson(analysis, conflict.lessonIds[0]).length >= 1);
  assert.ok(analysis.affectedLessonIds.includes(conflict.lessonIds[0]));
});

// ---------------------------------------------------------------------------
// 自动排课引擎（基于内置示例学校）
// ---------------------------------------------------------------------------
function sig(lessons) {
  return lessons
    .map((l) => [l.classId, l.activityId, l.teacherId, l.venueId, Number(l.day), Number(l.period), [...(l.equipmentIds || [])].sort().join('+')].join('|'))
    .sort();
}

test('自动排课：示例学校 33 节课时、零冲突、全覆盖', () => {
  const data = createSeedData();
  const semester = data.semesters[0];
  assert.equal(data.lessons.length, 33);
  const analysis = analyzeSchedule(data, semester, data.lessons);
  assert.equal(analysis.ok, true);
  assert.equal(analysis.conflictCount, 0);
  assert.equal(analysis.coverage.complete, true);
  assert.equal(analysis.coverage.totalRequired, 33);
  assert.equal(analysis.coverage.totalScheduled, 33);
  // 年级适配：每节课的项目都落在年级范围内
  const idx = new Map(data.activities.map((a) => [a.id, a]));
  const gradeById = new Map(data.grades.map((g) => [g.id, g]));
  const classById = new Map(data.classes.map((c) => [c.id, c]));
  for (const l of data.lessons) {
    const cls = classById.get(l.classId);
    const grade = gradeById.get(cls.gradeId);
    const act = idx.get(l.activityId);
    assert.ok(grade.level >= act.minGrade && grade.level <= act.maxGrade, `年级适配失败：${cls.name} - ${act.name}`);
  }
});

test('自动排课：相同种子结果完全可复现，且与种子课表一致', () => {
  const data = createSeedData();
  const semester = data.semesters[0];
  const r1 = autoSchedule(data, semester, [], { mode: 'replace', seed: 20260901 });
  const r2 = autoSchedule(data, semester, [], { mode: 'replace', seed: 20260901 });
  assert.equal(r1.success, true);
  assert.equal(r2.success, true);
  assert.equal(r1.lessons.length, 33);
  assert.equal(r1.addedCount, 33);
  assert.equal(r1.mode, 'replace');
  assert.equal(r1.complete, true);
  assert.equal(r1.stats.seed, 20260901);
  assert.equal(r1.stats.firstPeriodCount, 0); // 软偏好：避开第 1 节
  assert.ok(r1.stats.attempts >= 1);
  assert.deepEqual(sig(r1.lessons), sig(r2.lessons));
  assert.deepEqual(sig(r1.lessons), sig(data.lessons));
  // 引擎内部复核与冲突检测引擎一致
  assert.equal(r1.analysis.ok, true);
  assert.equal(r1.analysis.coverage.complete, true);
  // 输入数据不被引擎修改
  assert.equal(data.lessons.length, 33);
});

test('自动排课：换种子仍可排出无冲突课表，且同班项目保持多样', () => {
  const data = createSeedData();
  const semester = data.semesters[0];
  const r = autoSchedule(data, semester, [], { mode: 'replace', seed: 12345 });
  assert.equal(r.success, true);
  assert.equal(r.lessons.length, 33);
  const analysis = analyzeSchedule(data, semester, r.lessons);
  assert.equal(analysis.ok, true);
  assert.equal(analysis.coverage.complete, true);
  // 每班同一项目一周内不超过 2 节（规则上限）
  const count = new Map();
  for (const l of r.lessons) {
    const k = `${l.classId}|${l.activityId}`;
    count.set(k, (count.get(k) || 0) + 1);
  }
  assert.ok([...count.values()].every((n) => n <= 2));
  // 每个班至少使用 2 种不同项目（3 节课的班级）或 2 种（2 节课的班级）
  const byClass = new Map();
  for (const l of r.lessons) {
    if (!byClass.has(l.classId)) byClass.set(l.classId, new Set());
    byClass.get(l.classId).add(l.activityId);
  }
  for (const [cid, set] of byClass) {
    const n = r.lessons.filter((l) => l.classId === cid).length;
    assert.ok(set.size >= Math.min(2, n), `班级 ${cid} 项目过于单一`);
  }
});

test('自动排课：replace 模式忽略并替换已有课表', () => {
  const data = createSeedData();
  const semester = data.semesters[0];
  const existing = data.lessons.filter((l) => l.classId === 'c11');
  const r = autoSchedule(data, semester, existing, { mode: 'replace', seed: 20260901 });
  assert.equal(r.success, true);
  assert.equal(r.fixedCount, 0);
  assert.equal(r.lessons.length, 33);
  assert.equal(r.addedCount, 33);
  // 旧课时的 id 不会被保留
  const oldIds = new Set(existing.map((l) => l.id));
  assert.ok(r.lessons.every((l) => !oldIds.has(l.id)));
});

test('自动排课：fill 模式只补未满课时并保留原有安排', () => {
  const data = createSeedData();
  const semester = data.semesters[0];
  const removed = data.lessons.filter((l) => l.classId === 'c11').slice(0, 2);
  const remaining = data.lessons.filter((l) => !removed.some((x) => x.id === l.id));
  assert.equal(remaining.length, 31);
  const r = autoSchedule(data, semester, remaining, { mode: 'fill', seed: 20260901 });
  assert.equal(r.success, true);
  assert.equal(r.mode, 'fill');
  assert.equal(r.fixedCount, 31);
  assert.equal(r.addedCount, 2);
  assert.equal(r.lessons.length, 33);
  // 原有课时原样保留（含 id）
  const resultIds = new Set(r.lessons.map((l) => l.id));
  for (const l of remaining) assert.ok(resultIds.has(l.id));
  const analysis = analyzeSchedule(data, semester, r.lessons);
  assert.equal(analysis.ok, true);
  assert.equal(analysis.coverage.complete, true);

  // 再次补排：已排满时应直接返回“无需补排”，不新增课时
  const again = autoSchedule(data, semester, r.lessons, { mode: 'fill', seed: 20260901 });
  assert.equal(again.success, true);
  assert.equal(again.addedCount, 0);
  assert.equal(again.lessons.length, 33);
  assert.match(again.message, /无需补排/);
});

test('自动排课：fill 模式遇到冲突课表时拒绝执行且不返回半成品', () => {
  const data = createSeedData();
  const semester = data.semesters[0];
  const removed = data.lessons.filter((l) => l.classId === 'c11').slice(0, 1);
  const partial = data.lessons.filter((l) => l.id !== removed[0].id);
  // 人为把另一节课复制到已有时段，制造冲突
  const dup = { ...partial[0], id: 'dup_lesson', classId: 'c12' };
  const r = autoSchedule(data, semester, [...partial, dup], { mode: 'fill', seed: 20260901 });
  assert.equal(r.success, false);
  assert.equal(r.complete, false);
  assert.equal(r.lessons, undefined);
  assert.match(r.message, /存在 \d+ 项冲突/);
  assert.equal(r.stage, 'existing');
  assert.ok(r.existingAnalysis.conflictCount >= 1);
});

test('自动排课：无法排满时给出失败结果与原因，且不返回课表', () => {
  // 场景一：教师周课时容量不足
  const a = createSeedData();
  const semA = a.semesters[0];
  a.teachers = a.teachers.map((t) => ({ ...t, maxWeeklyPeriods: 1 }));
  const snapshot = JSON.stringify(a.lessons);
  const ra = autoSchedule(a, semA, [], { mode: 'replace', seed: 20260901 });
  assert.equal(ra.success, false);
  assert.equal(ra.complete, false);
  assert.equal(ra.lessons, undefined);
  assert.ok(typeof ra.message === 'string' && ra.message.length > 0);
  assert.ok(Array.isArray(ra.unscheduled));
  assert.ok(Array.isArray(ra.diagnostics));
  assert.equal(JSON.stringify(a.lessons), snapshot); // 失败不影响原数据

  // 场景二：没有任何可用场地 → 在可排性检查阶段即失败，并指出问题
  const b = createSeedData();
  const semB = b.semesters[0];
  b.venues = b.venues.map((v) => ({ ...v, enabled: false }));
  const rb = autoSchedule(b, semB, [], { mode: 'replace', seed: 20260901 });
  assert.equal(rb.success, false);
  assert.equal(rb.stage, 'readiness');
  assert.ok(Array.isArray(rb.issues) && rb.issues.length > 0);
  assert.equal(rb.lessons, undefined);

  // 场景三：没有班级 → 明确提示
  const c = createSeedData();
  const semC = c.semesters[0];
  c.classes = [];
  const rc = autoSchedule(c, semC, [], { mode: 'replace', seed: 20260901 });
  assert.equal(rc.success, false);
  assert.match(rc.message, /班级/);
});

test('自动排课：尊重教师不可用时段、周课时上限与专长硬约束', () => {
  const data = createSeedData();
  const semester = data.semesters[0];
  data.semesters[0].rules = normalizeRules({ ...semester.rules, requireSpecialty: true });
  const r = autoSchedule(data, data.semesters[0], [], { mode: 'replace', seed: 20260901 });
  assert.equal(r.success, true);
  const teachers = new Map(data.teachers.map((t) => [t.id, t]));
  const acts = new Map(data.activities.map((a) => [a.id, a]));
  const perTeacher = new Map();
  for (const l of r.lessons) {
    const t = teachers.get(l.teacherId);
    assert.ok(t, '排出的课时必须使用存在的教师');
    assert.ok(!(t.unavailableSlots || []).includes(`${l.day}-${l.period}`), `${t.name} 被排入不可用时段 ${l.day}-${l.period}`);
    perTeacher.set(t.id, (perTeacher.get(t.id) || 0) + 1);
    const act = acts.get(l.activityId);
    const qualified = !t.activityIds || t.activityIds.length === 0 || t.activityIds.includes(act.id);
    assert.ok(qualified, `${t.name} 不具备 ${act.name} 任教专长`);
  }
  for (const [tid, n] of perTeacher) {
    const lim = Number(teachers.get(tid).maxWeeklyPeriods);
    assert.ok(n <= lim, `${teachers.get(tid).name} 周课时 ${n} 超过上限 ${lim}`);
  }
  assert.equal(r.analysis.ok, true);
  assert.equal(r.analysis.coverage.complete, true);
});
