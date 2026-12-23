import { CONFLICT_TYPES, DAY_NAMES, HEALTH_DIMENSIONS, INTENSITY } from './constants.js';
import {
  activityVenueTypes,
  buildIndex,
  getRequiredHours,
  isTeacherQualified,
  normalizeRules,
  parseLimit,
  slotKey,
} from './utils.js';

function sortedIds(lessons) {
  return [...new Set(lessons.map((l) => l.id))].sort();
}

function lessonTag(lesson, idx) {
  const cls = idx.classes.get(lesson.classId);
  const act = idx.activities.get(lesson.activityId);
  return `${cls?.name || '未知班级'}·${act?.name || '未知项目'}`;
}

/**
 * 全量冲突检测：纯函数，前后端共用。
 * @param {object} data 基础数据 {grades, classes, teachers, activities, venues, equipment}
 * @param {object} semester 学期（含 daysPerWeek、periods、rules）
 * @param {Array} lessonsInput 该学期课时列表
 */
export function analyzeSchedule(data, semester, lessonsInput) {
  const lessons = Array.isArray(lessonsInput) ? lessonsInput : [];
  const idx = buildIndex(data || {});
  const rules = normalizeRules(semester?.rules);
  const days = Math.max(1, Number(semester?.daysPerWeek) || 5);
  const periodCount = Math.max(1, Array.isArray(semester?.periods) ? semester.periods.length : 7);

  const conflicts = new Map();
  const add = (key, type, lessonIds, message, extra = {}) => {
    if (conflicts.has(key)) return;
    const meta = CONFLICT_TYPES[type] || { label: type, short: type };
    conflicts.set(key, {
      id: key,
      type,
      label: meta.label,
      dimension: meta.dimension || 'hours',
      severity: 'error',
      lessonIds: [...new Set(lessonIds)].filter(Boolean),
      message,
      ...extra,
    });
  };

  const validLessons = [];

  // ---------- 1. 逐课检查：时段、引用、年级适配、容量、不可用、专业匹配 ----------
  for (const lesson of lessons) {
    const day = Number(lesson.day);
    const period = Number(lesson.period);
    if (!Number.isInteger(day) || !Number.isInteger(period) || day < 1 || day > days || period < 1 || period > periodCount) {
      add(
        `slot_invalid:${lesson.id}`,
        'slot_invalid',
        [lesson.id],
        `课时时段无效（${DAY_NAMES[day] || `第${day}天`} 第${period}节），超出本学期每周 ${days} 天、每天 ${periodCount} 节的范围`,
        { day: null, period: null },
      );
      continue;
    }

    validLessons.push(lesson);
    const cls = idx.classes.get(lesson.classId);
    const grade = cls ? idx.grades.get(cls.gradeId) : null;
    const teacher = idx.teachers.get(lesson.teacherId);
    const activity = idx.activities.get(lesson.activityId);
    const venue = idx.venues.get(lesson.venueId);
    const slot = slotKey(day, period);
    const where = `${DAY_NAMES[day]}第${period}节`;

    const missing = [];
    if (!cls) missing.push('班级');
    if (!teacher) missing.push('教师');
    if (!activity) missing.push('体育项目');
    if (!venue) missing.push('场地');
    if (missing.length > 0) {
      add(
        `ref_missing:${lesson.id}`,
        'ref_missing',
        [lesson.id],
        `${where}的课时关联数据缺失：${missing.join('、')}（可能已被删除）`,
        { day, period },
      );
    }
    if (cls && !grade) {
      add(
        `ref_missing:grade:${lesson.id}`,
        'ref_missing',
        [lesson.id],
        `${where}的班级「${cls.name}」未关联有效年级，无法校验年级适配与强度`,
        { day, period },
      );
    }

    // 年级适配（硬约束）
    if (activity && grade) {
      const level = Number(grade.level);
      const min = Number(activity.minGrade ?? 1);
      const max = Number(activity.maxGrade ?? 12);
      if (!(level >= min && level <= max)) {
        add(
          `grade_fit:${lesson.id}`,
          'grade_fit',
          [lesson.id],
          `${where}：${cls.name}（${grade.name}）不适配项目《${activity.name}》，该项目仅面向 ${min}–${max} 年级`,
          { day, period },
        );
      }
    }

    // 场地容量（硬约束）
    if (venue && cls) {
      const cap = Number(venue.capacity ?? 0);
      const size = Number(cls.studentCount ?? 0);
      if (cap < size) {
        add(
          `venue_capacity:${lesson.id}`,
          'venue_capacity',
          [lesson.id],
          `${where}：场地「${venue.name}」容量 ${cap} 人，小于 ${cls.name} 的 ${size} 人`,
          { day, period },
        );
      }
    }

    // 教师不可用时段
    if (teacher && Array.isArray(teacher.unavailableSlots) && teacher.unavailableSlots.includes(slot)) {
      add(
        `teacher_unavailable:${lesson.id}`,
        'teacher_unavailable',
        [lesson.id],
        `${where}：${teacher.name} 老师在该时段不可用（已在教师资料中标记）`,
        { day, period },
      );
    }

    // 场地不可用时段
    if (venue && Array.isArray(venue.unavailableSlots) && venue.unavailableSlots.includes(slot)) {
      add(
        `venue_unavailable:${lesson.id}`,
        'venue_unavailable',
        [lesson.id],
        `${where}：场地「${venue.name}」在该时段不可用`,
        { day, period },
      );
    }

    // 教师专业匹配（可选硬约束）
    if (rules.requireSpecialty && teacher && activity && !isTeacherQualified(teacher, activity.id)) {
      add(
        `teacher_specialty:${lesson.id}`,
        'teacher_specialty',
        [lesson.id],
        `${where}：${teacher.name} 老师未登记《${activity.name}》的任教专长（规则要求教师须任教擅长项目）`,
        { day, period },
      );
    }
  }

  // ---------- 2. 同时段资源冲突：教师 / 班级 / 场地 / 器材 ----------
  const bySlot = new Map();
  for (const lesson of validLessons) {
    const key = slotKey(lesson.day, lesson.period);
    if (!bySlot.has(key)) bySlot.set(key, []);
    bySlot.get(key).push(lesson);
  }

  for (const [slot, slotLessons] of bySlot) {
    const day = Number(slot.split('-')[0]);
    const period = Number(slot.split('-')[1]);
    const where = `${DAY_NAMES[day]}第${period}节`;

    const checkSingleResource = (field, type, getName) => {
      const groups = new Map();
      for (const lesson of slotLessons) {
        const rid = lesson[field];
        if (rid === null || rid === undefined) continue;
        if (!getName(rid)) continue;
        if (!groups.has(rid)) groups.set(rid, []);
        groups.get(rid).push(lesson);
      }
      for (const [rid, group] of groups) {
        if (group.length < 2) continue;
        const name = getName(rid);
        let message;
        if (type === 'teacher_conflict') {
          message = `${where}：${name} 老师同时有 ${group.length} 节课（${group.map((l) => lessonTag(l, idx)).join('、')}）`;
        } else if (type === 'class_conflict') {
          message = `${where}：${name} 同时排了 ${group.length} 节体育课（${group.map((l) => idx.activities.get(l.activityId)?.name || '未知项目').join('、')}）`;
        } else {
          message = `${where}：场地「${name}」同时被 ${group.length} 节课占用（${group.map((l) => lessonTag(l, idx)).join('、')}）`;
        }
        add(`${type}:${rid}:${slot}`, type, sortedIds(group), message, { day, period, resourceId: rid });
      }
    };

    checkSingleResource('teacherId', 'teacher_conflict', (id) => idx.teachers.get(id)?.name);
    checkSingleResource('classId', 'class_conflict', (id) => idx.classes.get(id)?.name);
    checkSingleResource('venueId', 'venue_conflict', (id) => idx.venues.get(id)?.name);

    // 器材聚合
    const equipUsage = new Map();
    for (const lesson of slotLessons) {
      const activity = idx.activities.get(lesson.activityId);
      if (!activity || !Array.isArray(activity.equipment)) continue;
      for (const req of activity.equipment) {
        const eqId = req.equipmentId;
        const qty = Number(req.quantity) || 0;
        if (qty <= 0) continue;
        const equip = idx.equipment.get(eqId);
        if (!equip) {
          add(
            `equipment_missing:${lesson.id}:${eqId}`,
            'equipment_missing',
            [lesson.id],
            `${where}：《${activity.name}》所需器材（${eqId}）已不存在`,
            { day, period },
          );
          continue;
        }
        if (!equipUsage.has(eqId)) equipUsage.set(eqId, []);
        equipUsage.get(eqId).push({ lessonId: lesson.id, qty });
      }
    }
    for (const [eqId, uses] of equipUsage) {
      const equip = idx.equipment.get(eqId);
      const total = uses.reduce((sum, u) => sum + u.qty, 0);
      const stock = Number(equip.quantity) || 0;
      if (total > stock) {
        const lessonIds = sortedIds(uses.map((u) => ({ id: u.lessonId })));
        add(
          `equipment_conflict:${eqId}:${slot}`,
          'equipment_conflict',
          lessonIds,
          `${where}：「${equip.name}」同时段需求 ${total}${equip.unit || ''}，库存 ${stock}${equip.unit || ''}，超出 ${total - stock}${equip.unit || ''}`,
          { day, period, resourceId: eqId, shortage: total - stock },
        );
      }
    }
  }

  // ---------- 3. 负荷、频次、强度（按周 / 按日） ----------
  // 3.1 教师周/日课时
  const teacherWeekly = new Map();
  const teacherDaily = new Map();
  for (const lesson of validLessons) {
    const teacher = idx.teachers.get(lesson.teacherId);
    if (!teacher) continue;
    if (!teacherWeekly.has(lesson.teacherId)) teacherWeekly.set(lesson.teacherId, []);
    teacherWeekly.get(lesson.teacherId).push(lesson);
    const dk = `${lesson.teacherId}|${lesson.day}`;
    if (!teacherDaily.has(dk)) teacherDaily.set(dk, []);
    teacherDaily.get(dk).push(lesson);
  }
  for (const [teacherId, group] of teacherWeekly) {
    const teacher = idx.teachers.get(teacherId);
    const limit = parseLimit(teacher.maxWeeklyPeriods);
    if (limit !== null && group.length > limit) {
      add(
        `teacher_weekly_limit:${teacherId}`,
        'teacher_weekly_limit',
        sortedIds(group),
        `${teacher.name} 老师本周已排 ${group.length} 节，超过周课时上限 ${limit} 节`,
        { resourceId: teacherId },
      );
    }
  }
  for (const [dk, group] of teacherDaily) {
    const [teacherId, day] = dk.split('|');
    const teacher = idx.teachers.get(teacherId);
    const limit = parseLimit(teacher.maxDailyPeriods);
    if (limit !== null && group.length > limit) {
      add(
        `teacher_daily_limit:${teacherId}:${day}`,
        'teacher_daily_limit',
        sortedIds(group),
        `${teacher.name} 老师在${DAY_NAMES[day]}已排 ${group.length} 节，超过日课时上限 ${limit} 节`,
        { day: Number(day), resourceId: teacherId },
      );
    }
  }

  // 3.2 班级维度聚合
  const classDay = new Map();
  const classWeekly = new Map();
  const classActivityDay = new Map();
  const classActivityWeek = new Map();
  for (const lesson of validLessons) {
    if (!idx.classes.has(lesson.classId)) continue;
    const dk = `${lesson.classId}|${lesson.day}`;
    if (!classDay.has(dk)) classDay.set(dk, []);
    classDay.get(dk).push(lesson);
    if (!classWeekly.has(lesson.classId)) classWeekly.set(lesson.classId, []);
    classWeekly.get(lesson.classId).push(lesson);
    const adk = `${lesson.classId}|${lesson.day}|${lesson.activityId}`;
    if (!classActivityDay.has(adk)) classActivityDay.set(adk, []);
    classActivityDay.get(adk).push(lesson);
    const awk = `${lesson.classId}|${lesson.activityId}`;
    if (!classActivityWeek.has(awk)) classActivityWeek.set(awk, []);
    classActivityWeek.get(awk).push(lesson);
  }

  // 班级每日上限
  const maxDaily = Number(rules.maxDailyPePerClass ?? 1);
  if (Number.isFinite(maxDaily) && maxDaily > 0) {
    for (const [dk, group] of classDay) {
      if (group.length <= maxDaily) continue;
      const [classId, day] = dk.split('|');
      const cls = idx.classes.get(classId);
      add(
        `class_daily_limit:${classId}:${day}`,
        'class_daily_limit',
        sortedIds(group),
        `${cls.name} 在${DAY_NAMES[day]}已排 ${group.length} 节体育课，超过每班每日上限 ${maxDaily} 节`,
        { day: Number(day), resourceId: classId },
      );
    }
  }

  // 班级每周课时超额
  for (const [classId, group] of classWeekly) {
    const cls = idx.classes.get(classId);
    const grade = idx.grades.get(cls.gradeId);
    if (!grade) continue;
    const required = getRequiredHours(cls, grade);
    if (group.length > required) {
      add(
        `class_weekly_excess:${classId}`,
        'class_weekly_excess',
        sortedIds(group),
        `${cls.name} 本周已排 ${group.length} 节，超出每周课时 ${required} 节`,
        { resourceId: classId },
      );
    }
  }

  // 项目频次限制
  if (rules.noSameActivitySameDay) {
    for (const [adk, group] of classActivityDay) {
      if (group.length < 2) continue;
      const [classId, day, activityId] = adk.split('|');
      const cls = idx.classes.get(classId);
      const act = idx.activities.get(activityId);
      add(
        `activity_same_day:${classId}:${day}:${activityId}`,
        'activity_same_day',
        sortedIds(group),
        `${cls.name} 在${DAY_NAMES[day]}重复安排了 ${group.length} 节《${act?.name || '未知项目'}》，同一天不宜重复同一项目`,
        { day: Number(day), resourceId: classId },
      );
    }
  }
  const weekCap = Number(rules.maxSameActivityPerWeek ?? 0);
  if (Number.isFinite(weekCap) && weekCap > 0) {
    for (const [awk, group] of classActivityWeek) {
      if (group.length <= weekCap) continue;
      const [classId, activityId] = awk.split('|');
      const cls = idx.classes.get(classId);
      const act = idx.activities.get(activityId);
      add(
        `activity_week_limit:${classId}:${activityId}`,
        'activity_week_limit',
        sortedIds(group),
        `${cls.name} 本周安排了 ${group.length} 节《${act?.name || '未知项目'}》，超过同一项目每周上限 ${weekCap} 节`,
        { resourceId: classId },
      );
    }
  }

  // 年级适配与强度控制
  const intensityByClass = [];
  for (const cls of (data.classes || []).filter((c) => c.enabled !== false)) {
    const grade = idx.grades.get(cls.gradeId);
    const group = classWeekly.get(cls.id) || [];
    let load = 0;
    let highWeek = 0;
    let highDay = 0;
    const highLessons = [];
    if (grade) {
      const limitHigh = rules.enforceIntensity ? parseLimit(grade.maxHighIntensityPerWeek) : null;
      const limitHighDay = rules.enforceIntensity ? parseLimit(grade.maxHighIntensityPerDay) : null;
      const limitLoad = rules.enforceIntensity ? parseLimit(grade.maxWeeklyLoad) : null;
      const highDayMap = new Map();
      for (const lesson of group) {
        const act = idx.activities.get(lesson.activityId);
        const intensity = Number(act?.intensity) || 1;
        load += INTENSITY[intensity]?.load ?? 1;
        if (intensity >= 3) {
          highWeek += 1;
          highLessons.push(lesson);
          highDayMap.set(lesson.day, (highDayMap.get(lesson.day) || 0) + 1);
        }
      }
      highDay = Math.max(0, ...highDayMap.values());

      if (limitHigh !== null && highWeek > limitHigh) {
        add(
          `intensity_weekly_high:${cls.id}`,
          'intensity_weekly_high',
          sortedIds(highLessons),
          `${cls.name}（${grade.name}）本周安排 ${highWeek} 节高强度活动，超过年级上限 ${limitHigh} 节`,
          { resourceId: cls.id },
        );
      }
      if (limitHighDay !== null) {
        for (const [day, count] of highDayMap) {
          if (count <= limitHighDay) continue;
          const dayLessons = highLessons.filter((l) => Number(l.day) === Number(day));
          add(
            `intensity_daily_high:${cls.id}:${day}`,
            'intensity_daily_high',
            sortedIds(dayLessons),
            `${cls.name} 在${DAY_NAMES[day]}安排了 ${count} 节高强度活动，超过单日上限 ${limitHighDay} 节`,
            { day: Number(day), resourceId: cls.id },
          );
        }
      }
      if (limitLoad !== null && load > limitLoad) {
        add(
          `intensity_weekly_load:${cls.id}`,
          'intensity_weekly_load',
          sortedIds(group),
          `${cls.name}（${grade.name}）本周活动负荷累计 ${load} 分，超过年级上限 ${limitLoad} 分（低=1、中=2、高=3）`,
          { resourceId: cls.id },
        );
      }
      intensityByClass.push({
        classId: cls.id,
        className: cls.name,
        gradeName: grade.name,
        load,
        loadLimit: rules.enforceIntensity ? parseLimit(grade.maxWeeklyLoad) : null,
        highCount: highWeek,
        highLimit: rules.enforceIntensity ? parseLimit(grade.maxHighIntensityPerWeek) : null,
        highDayMax: highDay,
        highDayLimit: rules.enforceIntensity ? parseLimit(grade.maxHighIntensityPerDay) : null,
        ok: ![...conflicts.values()].some(
          (c) => c.resourceId === cls.id && c.dimension === 'intensity' && c.type !== 'grade_fit',
        ),
      });
    } else {
      intensityByClass.push({
        classId: cls.id, className: cls.name, gradeName: '未设置', load: 0, loadLimit: null,
        highCount: 0, highLimit: null, highDayMax: 0, highDayLimit: null, ok: false,
      });
    }
  }

  // ---------- 4. 每周课时覆盖情况（缺课时不计入冲突，进入覆盖率与警告） ----------
  const coverageRows = [];
  let totalRequired = 0;
  let totalScheduled = 0;
  for (const cls of (data.classes || []).filter((c) => c.enabled !== false)) {
    const grade = idx.grades.get(cls.gradeId);
    const required = grade ? Math.max(0, getRequiredHours(cls, grade)) : 0;
    const scheduled = (classWeekly.get(cls.id) || []).length;
    const missing = Math.max(0, required - scheduled);
    const excess = Math.max(0, scheduled - required);
    totalRequired += required;
    totalScheduled += scheduled;
    coverageRows.push({
      classId: cls.id,
      className: cls.name,
      gradeId: grade?.id || null,
      gradeName: grade?.name || '未设置年级',
      required,
      scheduled,
      missing,
      excess,
      gradeMissing: !grade,
    });
  }
  const coverage = {
    complete: coverageRows.every((r) => r.missing === 0 && r.excess === 0 && !r.gradeMissing),
    totalRequired,
    totalScheduled,
    incompleteClasses: coverageRows.filter((r) => r.missing > 0 || r.excess > 0 || r.gradeMissing).length,
    classes: coverageRows,
  };

  const conflictList = [...conflicts.values()];
  const byType = {};
  for (const c of conflictList) byType[c.type] = (byType[c.type] || 0) + 1;
  const affectedLessonIds = [...new Set(conflictList.flatMap((c) => c.lessonIds))];

  return {
    ok: conflictList.length === 0,
    conflictCount: conflictList.length,
    conflicts: conflictList,
    byType,
    coverage,
    intensity: { byClass: intensityByClass },
    affectedLessonIds,
  };
}

/** 六大健康维度汇总，用于工作台、冲突中心、自动排课检查 */
export function buildHealthSummary(analysis) {
  const { conflicts = [], coverage } = analysis || {};
  return HEALTH_DIMENSIONS.map((dim) => {
    const related = conflicts.filter((c) => (c.dimension || CONFLICT_TYPES[c.type]?.dimension) === dim.key);
    if (dim.key === 'hours') {
      const gaps = (coverage?.classes || []).filter((c) => c.missing > 0 || c.excess > 0 || c.gradeMissing);
      const total = related.length + gaps.length;
      return {
        ...dim,
        ok: total === 0,
        count: total,
        detail: total === 0
          ? `全部班级已排满每周课时（共 ${coverage?.totalScheduled ?? 0} 节）`
          : [
              related.length ? `${related.length} 项课时超额/数据问题` : '',
              gaps.length ? `${gaps.length} 个班级未排满` : '',
            ].filter(Boolean).join('，'),
        conflicts: related,
        gaps,
      };
    }
    return {
      ...dim,
      ok: related.length === 0,
      count: related.length,
      detail: related.length === 0 ? '检查通过' : related.map((c) => c.message).slice(0, 2).join('；'),
      conflicts: related,
    };
  });
}

/** 取某节课当前涉及的冲突（用于课表卡片标记与编辑预览） */
export function conflictsForLesson(analysis, lessonId) {
  return (analysis?.conflicts || []).filter((c) => c.lessonIds.includes(lessonId));
}

export function describeLesson(lesson, idx) {
  const cls = idx.classes.get(lesson.classId);
  const act = idx.activities.get(lesson.activityId);
  const teacher = idx.teachers.get(lesson.teacherId);
  const venue = idx.venues.get(lesson.venueId);
  return {
    className: cls?.name || '未知班级',
    activityName: act?.name || '未知项目',
    teacherName: teacher?.name || '未知教师',
    venueName: venue?.name || '未知场地',
    venueType: activityVenueTypes(act)[0] || '',
  };
}
