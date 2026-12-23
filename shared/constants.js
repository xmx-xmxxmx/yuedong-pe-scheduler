// 领域常量：前后端共用（浏览器原生 ESM / Node 均可加载）

export const DAY_NAMES = { 1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六', 7: '周日' };

export const STAGES = ['小学', '初中', '高中'];
export const STAGE_LEVELS = {
  小学: [1, 2, 3, 4, 5, 6],
  初中: [7, 8, 9],
  高中: [10, 11, 12],
};

export const INTENSITY = {
  1: { label: '低强度', short: '低', load: 1, color: '#0E9F6E', desc: '以技能体验、柔韧与协调为主，负荷温和' },
  2: { label: '中强度', short: '中', load: 2, color: '#D97706', desc: '有一定心率提升与体能消耗，适合大多数学生' },
  3: { label: '高强度', short: '高', load: 3, color: '#DC2626', desc: '对抗或大负荷运动，需按年级限制频次' },
};

export const CATEGORIES = ['田径', '球类', '体操', '健美操', '武术', '跳绳', '体能', '民族传统', '新兴项目', '其他'];

export const VENUE_TYPES = ['田径场', '足球场', '篮球场', '排球场', '乒乓球室', '羽毛球馆', '体操房', '游泳池', '体育馆', '其他'];

export const ACTIVITY_COLORS = [
  '#2563EB', '#0D9488', '#D97706', '#DC2626', '#7C3AED', '#DB2777',
  '#4F46E5', '#059669', '#EA580C', '#0891B2', '#65A30D', '#9333EA',
];

/** 默认排课规则（学期级） */
export const DEFAULT_RULES = {
  maxDailyPePerClass: 1,        // 硬约束：每班每天最多体育课节数
  maxSameActivityPerWeek: 2,    // 硬约束：同一项目每班每周最多节数，0 表示不限
  noSameActivitySameDay: true,  // 硬约束：同班同一天不重复同一项目
  requireSpecialty: false,      // 硬约束：教师须任教其登记擅长项目（擅长项目为空视为不限）
  enforceIntensity: true,       // 硬约束：执行年级强度上限（高强度周/日上限、周负荷上限）
  avoidFirstPeriod: true,       // 软偏好：尽量避免第 1 节安排体育课
  balanceDays: true,            // 软偏好：优先把课时均衡分布到不同日期
};

export const RULES_META = {
  maxDailyPePerClass: { label: '每班每日体育课上限', kind: 'hard' },
  maxSameActivityPerWeek: { label: '同一项目每周上限', kind: 'hard' },
  noSameActivitySameDay: { label: '同日不重复同一项目', kind: 'hard' },
  requireSpecialty: { label: '教师须任教擅长项目', kind: 'hard' },
  enforceIntensity: { label: '执行年级强度控制', kind: 'hard' },
  avoidFirstPeriod: { label: '避免第 1 节安排体育课', kind: 'soft' },
  balanceDays: { label: '课时均衡分布到不同日期', kind: 'soft' },
};

/** 冲突类型元数据：label 用于界面与日志，dimension 对应健康检查六大维度 */
export const CONFLICT_TYPES = {
  teacher_conflict: { label: '教师时间冲突', short: '教师', dimension: 'teacher' },
  class_conflict: { label: '班级时间冲突', short: '班级', dimension: 'class' },
  venue_conflict: { label: '场地时间冲突', short: '场地', dimension: 'venue' },
  equipment_conflict: { label: '器材数量冲突', short: '器材', dimension: 'equipment' },
  equipment_missing: { label: '器材数据缺失', short: '器材', dimension: 'equipment' },
  teacher_unavailable: { label: '教师不可用时段', short: '教师', dimension: 'teacher' },
  teacher_weekly_limit: { label: '教师周课时超限', short: '教师', dimension: 'teacher' },
  teacher_daily_limit: { label: '教师日课时超限', short: '教师', dimension: 'teacher' },
  teacher_specialty: { label: '教师专业不匹配', short: '教师', dimension: 'teacher' },
  class_conflict_placeholder: { label: '班级冲突', short: '班级', dimension: 'class' },
  class_daily_limit: { label: '班级每日课时超限', short: '班级', dimension: 'class' },
  class_weekly_excess: { label: '超出每周课时', short: '课时', dimension: 'hours' },
  venue_unavailable: { label: '场地不可用时段', short: '场地', dimension: 'venue' },
  venue_capacity: { label: '场地容量不足', short: '场地', dimension: 'venue' },
  grade_fit: { label: '年级不适配', short: '年级', dimension: 'intensity' },
  intensity_weekly_high: { label: '高强度周频次超限', short: '强度', dimension: 'intensity' },
  intensity_daily_high: { label: '单日高强度超限', short: '强度', dimension: 'intensity' },
  intensity_weekly_load: { label: '周活动负荷超限', short: '负荷', dimension: 'intensity' },
  activity_same_day: { label: '同日重复项目', short: '频次', dimension: 'intensity' },
  activity_week_limit: { label: '项目周频次超限', short: '频次', dimension: 'intensity' },
  slot_invalid: { label: '时段无效', short: '时段', dimension: 'hours' },
  ref_missing: { label: '关联数据缺失', short: '数据', dimension: 'hours' },
};

/** 健康检查维度（冲突中心 / 工作台 / 自动排课共用） */
export const HEALTH_DIMENSIONS = [
  { key: 'teacher', label: '教师时间与负荷', icon: 'users', desc: '同一教师同一时段不重复、不排不可用时段、不超周/日上限' },
  { key: 'class', label: '班级时间与日课时', icon: 'school', desc: '同一班级同一时段仅一节课、每天不超过上限' },
  { key: 'venue', label: '场地时间与容量', icon: 'map', desc: '同一场地同一时段不重复、不排不可用时段、容量满足班级人数' },
  { key: 'equipment', label: '器材数量', icon: 'box', desc: '同一时段各项目器材需求总和不超过库存' },
  { key: 'intensity', label: '年级适配与强度', icon: 'activity', desc: '项目适用年级匹配，高强度频次与周负荷不超年级上限' },
  { key: 'hours', label: '每周课时', icon: 'clock', desc: '各班课时数不超过每周课时，且尽量排满' },
];

export function createDefaultPeriods() {
  return [
    { label: '第1节', start: '08:20', end: '09:00' },
    { label: '第2节', start: '09:10', end: '09:50' },
    { label: '第3节', start: '10:10', end: '10:50' },
    { label: '第4节', start: '11:00', end: '11:40' },
    { label: '第5节', start: '14:00', end: '14:40' },
    { label: '第6节', start: '14:50', end: '15:30' },
    { label: '第7节', start: '15:40', end: '16:20' },
  ];
}

export const SECONDARY_PERIODS = [
  { label: '第1节', start: '08:00', end: '08:45' },
  { label: '第2节', start: '08:55', end: '09:40' },
  { label: '第3节', start: '10:00', end: '10:45' },
  { label: '第4节', start: '10:55', end: '11:40' },
  { label: '第5节', start: '14:10', end: '14:55' },
  { label: '第6节', start: '15:05', end: '15:50' },
  { label: '第7节', start: '16:05', end: '16:50' },
  { label: '第8节', start: '17:00', end: '17:45' },
];
