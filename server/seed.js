import { ACTIVITY_COLORS, DEFAULT_RULES, createDefaultPeriods } from '../shared/constants.js';
import { autoSchedule } from '../shared/scheduler.js';
import { deepClone, uid } from '../shared/utils.js';

function grade(id, name, stage, level, weeklyHours, highWeek, highDay, maxLoad) {
  return {
    id, name, stage, level,
    weeklyHours,
    maxHighIntensityPerWeek: highWeek,
    maxHighIntensityPerDay: highDay,
    maxWeeklyLoad: maxLoad,
  };
}

/** 构建一套贴近真实中小学的示例基础数据（课时由自动排课引擎生成） */
export function createSeedData() {
  const grades = [
    grade('g1', '一年级', '小学', 1, 4, 0, 0, 6),
    grade('g2', '二年级', '小学', 2, 4, 0, 0, 6),
    grade('g3', '三年级', '小学', 3, 3, 1, 1, 7),
    grade('g4', '四年级', '小学', 4, 3, 1, 1, 7),
    grade('g5', '五年级', '小学', 5, 3, 1, 1, 7),
    grade('g6', '六年级', '小学', 6, 3, 1, 1, 7),
    grade('g7', '初一', '初中', 7, 3, 2, 1, 8),
    grade('g8', '初二', '初中', 8, 3, 2, 1, 8),
    grade('g9', '初三', '初中', 9, 3, 2, 1, 8),
    grade('g10', '高一', '高中', 10, 2, 1, 1, 6),
    grade('g11', '高二', '高中', 11, 2, 1, 1, 6),
    grade('g12', '高三', '高中', 12, 2, 1, 1, 6),
  ];

  const equipment = [
    { id: 'e1', name: '篮球', quantity: 40, unit: '个', note: '标准 7 号/5 号球' },
    { id: 'e2', name: '足球', quantity: 30, unit: '个', note: '4 号/5 号球' },
    { id: 'e3', name: '排球', quantity: 24, unit: '个', note: '软式排球为主' },
    { id: 'e4', name: '乒乓球拍', quantity: 30, unit: '副', note: '' },
    { id: 'e5', name: '乒乓球', quantity: 60, unit: '个', note: '' },
    { id: 'e6', name: '羽毛球拍', quantity: 30, unit: '副', note: '' },
    { id: 'e7', name: '羽毛球', quantity: 20, unit: '筒', note: '每筒 12 只' },
    { id: 'e8', name: '跳绳', quantity: 50, unit: '根', note: '短绳，可调节长度' },
    { id: 'e9', name: '体操垫', quantity: 30, unit: '块', note: '折叠式' },
    { id: 'e10', name: '标志桶', quantity: 30, unit: '个', note: '' },
    { id: 'e11', name: '敏捷梯', quantity: 6, unit: '条', note: '' },
    { id: 'e12', name: '音响', quantity: 3, unit: '台', note: '便携蓝牙音箱' },
    { id: 'e13', name: '武术棍', quantity: 30, unit: '根', note: 'PVC 安全棍' },
    { id: 'e14', name: '毽子', quantity: 40, unit: '个', note: '' },
  ];

  const venues = [
    { id: 'v1', name: '田径场', type: '田径场', capacity: 120, indoor: false, unavailableSlots: [], enabled: true, note: '含 200 米环形跑道与直道' },
    { id: 'v2', name: '篮球场A', type: '篮球场', capacity: 60, indoor: false, unavailableSlots: [], enabled: true, note: '室外塑胶全场' },
    { id: 'v3', name: '篮球场B', type: '篮球场', capacity: 60, indoor: false, unavailableSlots: [], enabled: true, note: '室外塑胶全场' },
    { id: 'v4', name: '足球场', type: '足球场', capacity: 80, indoor: false, unavailableSlots: [], enabled: true, note: '五人制/七人制人工草皮' },
    { id: 'v5', name: '排球场', type: '排球场', capacity: 60, indoor: false, unavailableSlots: [], enabled: true, note: '室外灯光球场' },
    { id: 'v6', name: '乒乓球室', type: '乒乓球室', capacity: 50, indoor: true, unavailableSlots: [], enabled: true, note: '8 张球台' },
    { id: 'v7', name: '羽毛球馆', type: '羽毛球馆', capacity: 50, indoor: true, unavailableSlots: [], enabled: true, note: '6 片标准场地' },
    { id: 'v8', name: '体操房', type: '体操房', capacity: 50, indoor: true, unavailableSlots: [], enabled: true, note: '配镜面墙、把杆与体操垫' },
    { id: 'v9', name: '综合体育馆', type: '体育馆', capacity: 120, indoor: true, unavailableSlots: [], enabled: true, note: '可开展体操、武术、健美操及小球类活动' },
  ];

  const activities = [
    {
      id: 'a1', name: '快乐田径', category: '田径', intensity: 1, minGrade: 1, maxGrade: 12,
      venueTypes: ['田径场'], equipment: [{ equipmentId: 'e10', quantity: 6 }],
      color: ACTIVITY_COLORS[1], enabled: true, description: '跑、跳、投基础动作体验，以游戏化方式发展速度与协调性。',
    },
    {
      id: 'a2', name: '传统体育游戏', category: '民族传统', intensity: 1, minGrade: 1, maxGrade: 6,
      venueTypes: ['田径场', '体育馆'], equipment: [{ equipmentId: 'e14', quantity: 25 }, { equipmentId: 'e10', quantity: 4 }],
      color: ACTIVITY_COLORS[2], enabled: true, description: '踢毽子、丢沙包、老鹰捉小鸡等民间体育游戏，适合小学低中年级。',
    },
    {
      id: 'a3', name: '体能闯关', category: '体能', intensity: 2, minGrade: 1, maxGrade: 12,
      venueTypes: ['田径场', '体育馆'], equipment: [{ equipmentId: 'e10', quantity: 8 }, { equipmentId: 'e11', quantity: 2 }],
      color: ACTIVITY_COLORS[8], enabled: true, description: '以循环闯关形式发展灵敏、力量与耐力，运动负荷中等。',
    },
    {
      id: 'a4', name: '花样跳绳', category: '跳绳', intensity: 2, minGrade: 1, maxGrade: 12,
      venueTypes: ['田径场', '体育馆'], equipment: [{ equipmentId: 'e8', quantity: 25 }],
      color: ACTIVITY_COLORS[9], enabled: true, description: '单人花样、双人合作与长绳跳，提升心肺耐力与节奏感。',
    },
    {
      id: 'a5', name: '快乐体操', category: '体操', intensity: 2, minGrade: 1, maxGrade: 9,
      venueTypes: ['体操房', '体育馆'], equipment: [{ equipmentId: 'e9', quantity: 20 }],
      color: ACTIVITY_COLORS[4], enabled: true, description: '垫上滚翻、平衡与支撑练习，发展身体控制能力。',
    },
    {
      id: 'a6', name: '活力健美操', category: '健美操', intensity: 2, minGrade: 3, maxGrade: 12,
      venueTypes: ['体操房', '体育馆'], equipment: [{ equipmentId: 'e9', quantity: 15 }, { equipmentId: 'e12', quantity: 1 }],
      color: ACTIVITY_COLORS[5], enabled: true, description: '节奏鲜明的成套动作创编与展示，培养韵律感与表现力。',
    },
    {
      id: 'a7', name: '中华武术', category: '武术', intensity: 2, minGrade: 1, maxGrade: 12,
      venueTypes: ['体操房', '体育馆'], equipment: [{ equipmentId: 'e13', quantity: 25 }],
      color: ACTIVITY_COLORS[10], enabled: true, description: '武术基本功、五步拳与少年拳，传承传统文化、增强协调性。',
    },
    {
      id: 'a8', name: '乒乓球', category: '球类', intensity: 1, minGrade: 3, maxGrade: 12,
      venueTypes: ['乒乓球室', '体育馆'], equipment: [{ equipmentId: 'e4', quantity: 20 }, { equipmentId: 'e5', quantity: 20 }],
      color: ACTIVITY_COLORS[3], enabled: true, description: '握拍、发球与推挡对练，锻炼反应速度与手眼协调。',
    },
    {
      id: 'a9', name: '羽毛球', category: '球类', intensity: 2, minGrade: 4, maxGrade: 12,
      venueTypes: ['羽毛球馆', '体育馆'], equipment: [{ equipmentId: 'e6', quantity: 20 }, { equipmentId: 'e7', quantity: 10 }],
      color: ACTIVITY_COLORS[6], enabled: true, description: '高远球、发球与简单对抗，提升灵敏与判断能力。',
    },
    {
      id: 'a10', name: '排球入门', category: '球类', intensity: 2, minGrade: 5, maxGrade: 12,
      venueTypes: ['排球场'], equipment: [{ equipmentId: 'e3', quantity: 16 }],
      color: ACTIVITY_COLORS[0], enabled: true, description: '垫球、传球与发球入门，培养团队协作意识。',
    },
    {
      id: 'a11', name: '篮球乐园', category: '球类', intensity: 3, minGrade: 3, maxGrade: 12,
      venueTypes: ['篮球场'], equipment: [{ equipmentId: 'e1', quantity: 25 }],
      color: ACTIVITY_COLORS[7], enabled: true, description: '运球、传接球与分组对抗，运动强度较高，注意控制负荷。',
    },
    {
      id: 'a12', name: '小足球', category: '球类', intensity: 3, minGrade: 3, maxGrade: 12,
      venueTypes: ['足球场'], equipment: [{ equipmentId: 'e2', quantity: 20 }],
      color: ACTIVITY_COLORS[11], enabled: true, description: '脚内侧传接球、运球与小型比赛，发展速度耐力与协作能力。',
    },
  ];

  const teachers = [
    {
      id: 't1', name: '王强', title: '一级教师', phone: '138****1021',
      activityIds: ['a1', 'a2', 'a3', 'a12'], maxWeeklyPeriods: 16, maxDailyPeriods: 4,
      unavailableSlots: ['5-6', '5-7'], enabled: true, note: '田径与足球专项，周五下午参加教研活动',
    },
    {
      id: 't2', name: '李娜', title: '高级教师', phone: '139****2046',
      activityIds: ['a2', 'a4', 'a5', 'a6', 'a7'], maxWeeklyPeriods: 16, maxDailyPeriods: 4,
      unavailableSlots: ['1-1'], enabled: true, note: '体操、健美操与武术专项，体育教研组长',
    },
    {
      id: 't3', name: '张伟', title: '一级教师', phone: '137****3308',
      activityIds: ['a8', 'a9', 'a10', 'a11'], maxWeeklyPeriods: 16, maxDailyPeriods: 4,
      unavailableSlots: [], enabled: true, note: '三大球与小球专项',
    },
    {
      id: 't4', name: '刘洋', title: '二级教师', phone: '136****5512',
      activityIds: ['a4', 'a8', 'a9', 'a10', 'a12'], maxWeeklyPeriods: 16, maxDailyPeriods: 4,
      unavailableSlots: ['3-7'], enabled: true, note: '羽毛球、乒乓球专项，周三下午带队训练',
    },
    {
      id: 't5', name: '陈静', title: '一级教师', phone: '135****7783',
      activityIds: ['a2', 'a4', 'a5', 'a6', 'a7'], maxWeeklyPeriods: 16, maxDailyPeriods: 4,
      unavailableSlots: [], enabled: true, note: '健美操与武术专项',
    },
    {
      id: 't6', name: '赵磊', title: '一级教师', phone: '133****9015',
      activityIds: ['a1', 'a3', 'a10', 'a11', 'a12'], maxWeeklyPeriods: 16, maxDailyPeriods: 4,
      unavailableSlots: [], enabled: true, note: '篮球与田径专项，校篮球队教练',
    },
    {
      id: 't7', name: '周敏', title: '二级教师', phone: '132****6620',
      activityIds: ['a1', 'a2', 'a3', 'a4', 'a8'], maxWeeklyPeriods: 14, maxDailyPeriods: 4,
      unavailableSlots: ['2-6', '2-7'], enabled: true, note: '跳绳与体能专项，周二下午负责社团活动',
    },
  ];

  const classes = [
    { id: 'c11', name: '一年级(1)班', gradeId: 'g1', studentCount: 40, weeklyHoursOverride: null, enabled: true, note: '' },
    { id: 'c12', name: '一年级(2)班', gradeId: 'g1', studentCount: 41, weeklyHoursOverride: null, enabled: true, note: '' },
    { id: 'c31', name: '三年级(1)班', gradeId: 'g3', studentCount: 44, weeklyHoursOverride: null, enabled: true, note: '' },
    { id: 'c32', name: '三年级(2)班', gradeId: 'g3', studentCount: 43, weeklyHoursOverride: null, enabled: true, note: '' },
    { id: 'c51', name: '五年级(1)班', gradeId: 'g5', studentCount: 46, weeklyHoursOverride: null, enabled: true, note: '' },
    { id: 'c52', name: '五年级(2)班', gradeId: 'g5', studentCount: 47, weeklyHoursOverride: null, enabled: true, note: '' },
    { id: 'c71', name: '初一(1)班', gradeId: 'g7', studentCount: 48, weeklyHoursOverride: null, enabled: true, note: '' },
    { id: 'c72', name: '初一(2)班', gradeId: 'g7', studentCount: 47, weeklyHoursOverride: null, enabled: true, note: '' },
    { id: 'c81', name: '初二(1)班', gradeId: 'g8', studentCount: 48, weeklyHoursOverride: null, enabled: true, note: '' },
    { id: 'c101', name: '高一(1)班', gradeId: 'g10', studentCount: 45, weeklyHoursOverride: null, enabled: true, note: '' },
    { id: 'c102', name: '高一(2)班', gradeId: 'g10', studentCount: 44, weeklyHoursOverride: null, enabled: true, note: '' },
  ];

  const semester = {
    id: 'sem1',
    name: '2026—2027学年 第一学期',
    startDate: '2026-09-01',
    endDate: '2027-01-22',
    daysPerWeek: 5,
    periods: createDefaultPeriods(),
    rules: deepClone(DEFAULT_RULES),
    isActive: true,
    createdAt: new Date().toISOString(),
  };

  const data = {
    meta: {
      version: 1,
      schoolName: '明德实验学校',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    semesters: [semester],
    grades,
    classes,
    teachers,
    activities,
    venues,
    equipment,
    lessons: [],
    revisions: [],
    logs: [],
  };

  const result = autoSchedule(data, semester, [], { mode: 'replace', seed: 20260901 });
  if (result.success) {
    data.lessons = result.lessons.map((l) => ({ ...l, semesterId: semester.id }));
    data.logs.unshift({
      id: uid('log'),
      at: new Date().toISOString(),
      semesterId: semester.id,
      type: 'auto',
      title: '初始化示例课表',
      detail: `系统预置示例数据并自动排入 ${data.lessons.length} 节课时，覆盖 ${classes.length} 个班级，冲突检测通过。`,
    });
  } else {
    // 理论上不会发生；保留空课表并记录原因，便于排查
    data.logs.unshift({
      id: uid('log'),
      at: new Date().toISOString(),
      semesterId: semester.id,
      type: 'system',
      title: '示例课表生成失败',
      detail: result.message || '未知原因',
    });
  }

  return data;
}
