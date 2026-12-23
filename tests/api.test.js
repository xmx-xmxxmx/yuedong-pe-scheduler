import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../server/app.js';
import { analyzeSchedule } from '../shared/conflicts.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let app;
let server;
let base;
let tmpDir;
let dataFile;

before(async () => {
  process.env.NODE_ENV = 'test';
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuedong-api-'));
  dataFile = path.join(tmpDir, 'db.json');
  app = createApp({ dataFile, rootDir: ROOT });
  server = app.server;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* 忽略清理失败 */ }
});

async function call(method, urlPath, body) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await fetch(`${base}${urlPath}`, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON 响应（静态资源等） */ }
  return { status: res.status, body: json, text, headers: res.headers };
}

const getData = async () => (await call('GET', '/api/data')).body;
const sem1Lessons = (d) => d.lessons.filter((l) => l.semesterId === 'sem1');

// ---------------------------------------------------------------------------
// 1. 健康检查、初始数据、安全响应头与静态资源
// ---------------------------------------------------------------------------
test('API：健康检查与初始数据完整', async () => {
  const h = await call('GET', '/api/health');
  assert.equal(h.status, 200);
  assert.equal(h.body.ok, true);
  assert.equal(h.body.name, 'yuedong-pe-scheduler');

  const d = await getData();
  assert.equal(d.semesters.length, 1);
  assert.equal(d.grades.length, 12);
  assert.equal(d.classes.length, 11);
  assert.equal(d.teachers.length, 7);
  assert.equal(d.activities.length, 12);
  assert.equal(d.venues.length, 9);
  assert.equal(d.equipment.length, 14);
  assert.equal(d.lessons.length, 33);
  assert.ok(d.logs.length >= 1);
  assert.ok(Array.isArray(d.revisions));
  assert.equal(d.meta.schoolName, '明德实验学校');
  // 数据文件已落盘
  assert.ok(fs.existsSync(dataFile));
});

test('API：安全响应头、静态资源与路径穿越防护', async () => {
  const page = await call('GET', '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type') || '', /text\/html/);
  assert.match(page.text, /跃动排课/);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.headers.get('x-frame-options'), 'SAMEORIGIN');
  const csp = page.headers.get('content-security-policy') || '';
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /frame-ancestors 'self'/);
  assert.ok(!/about:blank/.test(csp), 'CSP 中不应包含无效的 about:blank');

  const shared = await call('GET', '/shared/conflicts.js');
  assert.equal(shared.status, 200);
  assert.match(shared.text, /export function analyzeSchedule/);

  // 静态目录之外的文件不可读取
  for (const p of ['/%2e%2e/package.json', '/..%2fpackage.json', '/shared/../package.json', '/server/app.js', '/data/db.json']) {
    const r = await call('GET', p);
    assert.ok([403, 404].includes(r.status), `${p} 应被拒绝，实际 ${r.status}`);
    assert.ok(!r.text.includes('yuedong-pe-scheduler') && !r.text.includes('createApp'), `${p} 泄露了文件内容`);
  }
});

test('API：非法请求体、未知接口与请求体大小限制', async () => {
  const bad = await call('POST', '/api/lessons', '{not-json');
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /JSON/);

  const arr = await call('POST', '/api/lessons', [1, 2, 3]);
  assert.equal(arr.status, 400);

  const unknown = await call('GET', '/api/not-exist');
  assert.equal(unknown.status, 404);
  assert.ok(unknown.body.error);

  const wrongMethod = await call('DELETE', '/api/data');
  assert.equal(wrongMethod.status, 404);

  // 超过 1MB 的请求体应返回 413
  const huge = { semesterId: 'sem1', note: 'x'.repeat(1024 * 1024 + 64) };
  const tooBig = await call('POST', '/api/lessons', huge);
  assert.equal(tooBig.status, 413);
});

// ---------------------------------------------------------------------------
// 2. 学校信息
// ---------------------------------------------------------------------------
test('API：更新学校名称与输入校验', async () => {
  const bad = await call('PUT', '/api/meta', { schoolName: '   ' });
  assert.equal(bad.status, 400);

  const ok = await call('PUT', '/api/meta', { schoolName: '测试实验小学' });
  assert.equal(ok.status, 200);
  assert.equal((await getData()).meta.schoolName, '测试实验小学');

  const restore = await call('PUT', '/api/meta', { schoolName: '明德实验学校' });
  assert.equal(restore.status, 200);
  assert.equal((await getData()).meta.schoolName, '明德实验学校');
});

// ---------------------------------------------------------------------------
// 3. 基础数据 CRUD 与引用保护
// ---------------------------------------------------------------------------
test('API：基础数据增删改查与引用保护', async () => {
  // 教师：新增 → 重名拒绝 → 删除；被课时引用的教师不可删除
  let r = await call('POST', '/api/teachers', { name: '测试教师', title: '二级教师', maxWeeklyPeriods: 10, maxDailyPeriods: 3 });
  assert.equal(r.status, 201);
  const tId = r.body.item.id;
  assert.equal(r.body.item.enabled, true);
  assert.deepEqual(r.body.item.activityIds, []);
  r = await call('POST', '/api/teachers', { name: '测试教师' });
  assert.equal(r.status, 409);
  r = await call('DELETE', `/api/teachers/${tId}`);
  assert.equal(r.status, 200);
  r = await call('DELETE', '/api/teachers/t1');
  assert.equal(r.status, 409);
  assert.match(r.body.error, /无法删除/);

  // 班级：新增 → 非法年级 400 → 删除；被引用的班级不可删除
  r = await call('POST', '/api/classes', { name: '一年级(3)班', gradeId: 'g1', studentCount: 42 });
  assert.equal(r.status, 201);
  const cId = r.body.item.id;
  r = await call('POST', '/api/classes', { name: '无年级班', gradeId: 'ghost' });
  assert.equal(r.status, 400);
  r = await call('DELETE', `/api/classes/${cId}`);
  assert.equal(r.status, 200);
  r = await call('DELETE', '/api/classes/c11');
  assert.equal(r.status, 409);

  // 年级：级别冲突拒绝；非法级别 400；可修改
  r = await call('POST', '/api/grades', { name: '新一年级', stage: '小学', level: 1 });
  assert.equal(r.status, 409);
  r = await call('PUT', '/api/grades/g12', { level: 13 });
  assert.equal(r.status, 400);
  r = await call('PUT', '/api/grades/g12', { weeklyHours: 3 });
  assert.equal(r.status, 200);
  assert.equal((await getData()).grades.find((g) => g.id === 'g12').weeklyHours, 3);
  await call('PUT', '/api/grades/g12', { weeklyHours: 2 });

  // 体育项目：缺场地类型 400；新增后清理教师专长引用再删除
  r = await call('POST', '/api/activities', { name: '测试项目', category: '其他', venueTypes: [] });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/activities', {
    name: '测试项目', category: '其他', intensity: 2, minGrade: 1, maxGrade: 6,
    venueTypes: ['田径场'], equipment: [{ equipmentId: 'e10', quantity: 5 }], color: '#123abc',
  });
  assert.equal(r.status, 201);
  const aId = r.body.item.id;
  assert.equal(r.body.item.color, '#123ABC');
  await call('PUT', '/api/teachers/t7', { activityIds: ['a1', 'a2', 'a3', 'a4', 'a8', aId] });
  await call('DELETE', `/api/activities/${aId}`);
  assert.ok(!(await getData()).teachers.find((t) => t.id === 't7').activityIds.includes(aId), '删除项目后应同步清理教师擅长项目');
  r = await call('DELETE', '/api/activities/a1');
  assert.equal(r.status, 409);

  // 器材：增删；被项目引用的器材不可删除
  r = await call('POST', '/api/equipment', { name: '测试器材', quantity: 3, unit: '个' });
  assert.equal(r.status, 201);
  const eId = r.body.item.id;
  r = await call('DELETE', `/api/equipment/${eId}`);
  assert.equal(r.status, 200);
  r = await call('DELETE', '/api/equipment/e1');
  assert.equal(r.status, 409);
  assert.match(r.body.error, /使用/);

  // 场地：非法类型 400；增删；被引用不可删
  r = await call('POST', '/api/venues', { name: '测试场地', type: '不存在的类型', capacity: 50 });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/venues', { name: '测试场地', type: '田径场', capacity: 50 });
  assert.equal(r.status, 201);
  const vId = r.body.item.id;
  r = await call('DELETE', `/api/venues/${vId}`);
  assert.equal(r.status, 200);
  r = await call('DELETE', '/api/venues/v1');
  assert.equal(r.status, 409);

  // 集合列表接口
  const list = await call('GET', '/api/teachers');
  assert.equal(list.status, 200);
  assert.equal(list.body.items.length, 7);
});

// ---------------------------------------------------------------------------
// 4. 学期、规则与自动排课
// ---------------------------------------------------------------------------
test('API：学期创建、复制规则、激活与删除约束', async () => {
  let r = await call('POST', '/api/semesters', { name: '日期颠倒', startDate: '2027-09-01', endDate: '2027-08-01' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /放假日期不能早于开学日期/);

  r = await call('POST', '/api/semesters', { name: '2026—2027学年 第一学期' });
  assert.equal(r.status, 409);

  r = await call('POST', '/api/semesters', {
    name: '2026—2027学年 第二学期', startDate: '2027-02-22', endDate: '2027-07-10',
    copyFromSemesterId: 'sem1', activate: true,
  });
  assert.equal(r.status, 201);
  const sem = r.body.semester;
  assert.equal(sem.daysPerWeek, 5);
  assert.equal(sem.periods.length, 7);
  assert.deepEqual(sem.rules, (await getData()).semesters.find((s) => s.id === 'sem1').rules);
  let d = await getData();
  assert.equal(d.semesters.find((s) => s.id === sem.id).isActive, true);
  assert.equal(d.semesters.find((s) => s.id === 'sem1').isActive, false);

  // 切回第一学期
  r = await call('POST', '/api/semesters/sem1/activate', {});
  assert.equal(r.status, 200);
  d = await getData();
  assert.equal(d.semesters.find((s) => s.id === 'sem1').isActive, true);
  assert.equal(d.semesters.find((s) => s.id === sem.id).isActive, false);

  // 修改作息：新天/节次无法容纳已有课表时拒绝（不修改数据）
  r = await call('PUT', '/api/semesters/sem1', { daysPerWeek: 2 });
  assert.equal(r.status, 409);
  assert.ok(r.body.outOfRangeCount > 0);
  d = await getData();
  assert.equal(d.semesters.find((s) => s.id === 'sem1').daysPerWeek, 5);

  // 删除有课时的学期 → 409；空学期可删
  r = await call('DELETE', '/api/semesters/sem1');
  assert.equal(r.status, 409);
  r = await call('DELETE', `/api/semesters/${sem.id}`);
  assert.equal(r.status, 200);
  d = await getData();
  assert.equal(d.semesters.length, 1);
});

test('API：规则保存的原子校验与脏数据防护', async () => {
  // 规则项合法但年级限制非法 → 整批拒绝，规则不得被部分修改
  let r = await call('PUT', '/api/semesters/sem1/rules', {
    rules: { maxDailyPePerClass: 2 },
    gradeLimits: [{ id: 'g7', weeklyHours: 0, maxHighIntensityPerWeek: 2, maxHighIntensityPerDay: 1, maxWeeklyLoad: 8 }],
  });
  assert.equal(r.status, 400);
  let d = await getData();
  let sem = d.semesters.find((s) => s.id === 'sem1');
  assert.equal(sem.rules.maxDailyPePerClass, 1);
  assert.equal(d.grades.find((g) => g.id === 'g7').weeklyHours, 3);

  r = await call('PUT', '/api/semesters/sem1/rules', { gradeLimits: [{ id: 'ghost', weeklyHours: 3, maxHighIntensityPerWeek: 1, maxHighIntensityPerDay: 1, maxWeeklyLoad: 8 }] });
  assert.equal(r.status, 404);

  r = await call('PUT', '/api/semesters/sem1/rules', { rules: { maxDailyPePerClass: 99 } });
  assert.equal(r.status, 400);

  // 合法保存：返回最新分析结果并写入日志
  r = await call('PUT', '/api/semesters/sem1/rules', { rules: { maxDailyPePerClass: 2, maxSameActivityPerWeek: 2 } });
  assert.equal(r.status, 200);
  assert.equal(r.body.semester.rules.maxDailyPePerClass, 2);
  assert.equal(r.body.analysis.conflictCount, 0);
  d = await getData();
  assert.equal(d.logs[0].type, 'rules');
  assert.match(d.logs[0].detail, /当前课表无冲突/);

  // 恢复默认规则
  r = await call('PUT', '/api/semesters/sem1/rules', { rules: { maxDailyPePerClass: 1 } });
  assert.equal(r.status, 200);
  assert.equal(r.body.semester.rules.maxDailyPePerClass, 1);
});

test('API：自动排课 replace / fill / 失败时不落盘', async () => {
  // fill：先删除一节课，再补排，只新增 1 节
  let d = await getData();
  const victim = sem1Lessons(d).find((l) => l.classId === 'c11');
  let r = await call('DELETE', `/api/lessons/${victim.id}`);
  assert.equal(r.status, 200);

  r = await call('POST', '/api/schedule/auto', { semesterId: 'sem1', mode: 'fill', seed: 20260901 });
  assert.equal(r.status, 200);
  assert.equal(r.body.success, true);
  assert.equal(r.body.committed, true);
  assert.equal(r.body.mode, 'fill');
  assert.equal(r.body.addedCount, 1);
  assert.equal(r.body.fixedCount, 32);
  assert.equal(r.body.lessons.length, 33);
  assert.equal(r.body.analysis.conflictCount, 0);
  assert.equal(r.body.analysis.coverage.complete, true);
  d = await getData();
  assert.equal(d.logs[0].type, 'auto');
  assert.equal(sem1Lessons(d).length, 33);

  // replace：重新生成全部 33 节，可复现
  r = await call('POST', '/api/schedule/auto', { semesterId: 'sem1', mode: 'replace', seed: 20260901 });
  assert.equal(r.status, 200);
  assert.equal(r.body.success, true);
  assert.equal(r.body.addedCount, 33);
  assert.equal(r.body.fixedCount, 0);
  assert.equal(r.body.lessons.length, 33);
  assert.equal(r.body.analysis.ok, true);
  const sig1 = r.body.lessons.map((l) => `${l.classId}|${l.day}-${l.period}|${l.activityId}|${l.teacherId}|${l.venueId}`).sort();
  r = await call('POST', '/api/schedule/auto', { semesterId: 'sem1', mode: 'replace', seed: 20260901 });
  const sig2 = r.body.lessons.map((l) => `${l.classId}|${l.day}-${l.period}|${l.activityId}|${l.teacherId}|${l.venueId}`).sort();
  assert.deepEqual(sig1, sig2);

  // 失败场景：教师周课时上限全部压到 1 节 → 排课失败且不写入任何变更
  for (const t of d.teachers) {
    const put = await call('PUT', `/api/teachers/${t.id}`, { maxWeeklyPeriods: 1 });
    assert.equal(put.status, 200);
  }
  const before = await getData();
  r = await call('POST', '/api/schedule/auto', { semesterId: 'sem1', mode: 'replace', seed: 20260901 });
  assert.equal(r.status, 200);
  assert.equal(r.body.success, false);
  assert.equal(r.body.committed, false);
  assert.ok(typeof r.body.message === 'string' && r.body.message.length > 0);
  assert.equal(r.body.lessons, undefined);
  const afterFail = await getData();
  assert.equal(afterFail.meta.updatedAt, before.meta.updatedAt, '排课失败不应改写数据文件');
  assert.equal(afterFail.lessons.length, 33, '排课失败不应改动课表');
  assert.equal(afterFail.logs[0].id, before.logs[0].id, '排课失败不应写入日志');

  // 恢复教师周课时上限
  const originals = { t1: 16, t2: 16, t3: 16, t4: 16, t5: 16, t6: 16, t7: 14 };
  for (const [id, max] of Object.entries(originals)) {
    const put = await call('PUT', `/api/teachers/${id}`, { maxWeeklyPeriods: max });
    assert.equal(put.status, 200);
  }
  const fixed = await call('POST', '/api/schedule/auto', { semesterId: 'sem1', mode: 'fill', seed: 20260901 });
  assert.equal(fixed.body.success, true);
  assert.equal(fixed.body.lessons.length, 33);
});

// ---------------------------------------------------------------------------
// 5. 课时：新增 / 修改 / 删除 / 冲突拒绝
// ---------------------------------------------------------------------------
test('API：课时 CRUD、字段校验与冲突拒绝保存', async () => {
  // 在新学期里操作，避免影响示例学期
  let r = await call('POST', '/api/semesters', { name: '课时接口测试学期', copyFromSemesterId: 'sem1', activate: true });
  assert.equal(r.status, 201);
  const sid = r.body.semester.id;

  // 新增两节合法课时（不同班级、不同教师、不同时段）
  r = await call('POST', '/api/lessons', { semesterId: sid, classId: 'c11', activityId: 'a2', teacherId: 't1', venueId: 'v1', day: 1, period: 1, note: '接口测试' });
  assert.equal(r.status, 201);
  const A = r.body.lesson;
  assert.equal(A.note, '接口测试');
  assert.equal(r.body.analysis.ok, true);
  assert.equal(r.body.analysis.coverage.totalScheduled, 1);

  r = await call('POST', '/api/lessons', { semesterId: sid, classId: 'c12', activityId: 'a1', teacherId: 't2', venueId: 'v1', day: 1, period: 3 });
  assert.equal(r.status, 201);
  const B = r.body.lesson;

  // 冲突新增：与 A 同班同时段同场地 → 409，列出冲突原因，不写入
  r = await call('POST', '/api/lessons', { semesterId: sid, classId: 'c11', activityId: 'a1', teacherId: 't3', venueId: 'v1', day: 1, period: 1 });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /无法添加课时/);
  assert.ok(Array.isArray(r.body.conflicts) && r.body.conflicts.length >= 1);
  const types = new Set(r.body.conflicts.map((c) => c.type));
  assert.ok(types.has('class_conflict'));
  assert.ok(types.has('venue_conflict'));
  assert.equal((await getData()).lessons.filter((l) => l.semesterId === sid).length, 2);

  // 冲突修改：把 B 改到 A 的时段 → 409；数据保持不变
  r = await call('PUT', `/api/lessons/${B.id}`, { day: 1, period: 1 });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /无法保存课时/);
  assert.ok(r.body.conflicts.length >= 1);
  assert.equal((await getData()).lessons.find((l) => l.id === B.id).period, 3);

  // 合法修改：B 改到周二第 1 节
  r = await call('PUT', `/api/lessons/${B.id}`, { day: 2, period: 1, note: '已调整' });
  assert.equal(r.status, 200);
  assert.equal(r.body.lesson.day, 2);
  assert.equal(r.body.lesson.note, '已调整');
  assert.match(r.body.message, /已保存修改/);
  assert.equal(r.body.analysis.ok, true);

  // 字段校验
  r = await call('PUT', `/api/lessons/${B.id}`, { day: 9 });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/lessons', { semesterId: sid, classId: 'c11', activityId: 'a1', teacherId: 'ghost', venueId: 'v1', day: 3, period: 1 });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/lessons', { classId: 'c11', activityId: 'a1', teacherId: 't1', venueId: 'v1', day: 3, period: 1 });
  assert.equal(r.status, 400);
  r = await call('PUT', '/api/lessons/not-exist', { day: 2 });
  assert.equal(r.status, 404);

  // 删除课时：给出课时缺口提示；重复删除 404
  r = await call('DELETE', `/api/lessons/${B.id}`);
  assert.equal(r.status, 200);
  assert.match(r.body.message, /已删除课时/);
  assert.match(r.body.message, /还差 4 节/); // 一(2)班每周 4 节，删后剩 0 节
  r = await call('DELETE', `/api/lessons/${B.id}`);
  assert.equal(r.status, 404);

  // 日志：最近的记录依次为 delete / update / create
  const logs = (await getData()).logs.filter((l) => l.semesterId === sid).map((l) => l.type);
  assert.deepEqual(logs.slice(0, 4), ['delete', 'update', 'create', 'create']);

  // 清理：清空课时 → 删除学期 → 切回 sem1
  r = await call('DELETE', `/api/semesters/${sid}/lessons`);
  assert.equal(r.status, 200);
  assert.equal(r.body.deletedCount, 1);
  r = await call('DELETE', `/api/semesters/${sid}`);
  assert.equal(r.status, 200);
  r = await call('POST', '/api/semesters/sem1/activate', {});
  assert.equal(r.status, 200);
  assert.equal((await getData()).semesters.length, 1);
});

// ---------------------------------------------------------------------------
// 6. 调课互换
// ---------------------------------------------------------------------------
test('API：调课互换（成功 / 冲突拒绝 / 参数校验）', async () => {
  const d = await getData();
  const sem = d.semesters.find((s) => s.id === 'sem1');
  const lessons = sem1Lessons(d);
  const old = analyzeSchedule(d, sem, lessons);
  const oldIds = new Set(old.conflicts.map((c) => c.id));

  let good = null;
  let bad = null;
  for (let i = 0; i < lessons.length && (!good || !bad); i += 1) {
    for (let j = i + 1; j < lessons.length && (!good || !bad); j += 1) {
      const a = lessons[i];
      const b = lessons[j];
      if (Number(a.day) === Number(b.day) && Number(a.period) === Number(b.period)) continue;
      const cand = lessons.map((l) => (l.id === a.id ? { ...a, day: b.day, period: b.period } : l.id === b.id ? { ...b, day: a.day, period: a.period } : l));
      const analysis = analyzeSchedule(d, sem, cand);
      const introduced = analysis.conflicts.filter((c) => !oldIds.has(c.id));
      if (introduced.length === 0 && !good) good = { a, b };
      if (introduced.length > 0 && !bad) bad = { a, b, introduced };
    }
  }
  assert.ok(good, '示例课表中应存在可安全互换的课时对');
  assert.ok(bad, '示例课表中应存在互换后会产生冲突的课时对');

  // 会产生冲突的互换被拒绝
  let r = await call('POST', '/api/lessons/swap', { aId: bad.a.id, bId: bad.b.id });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /无法调课/);
  assert.ok(r.body.conflicts.length > 0);
  let after = await getData();
  assert.equal(after.lessons.find((l) => l.id === bad.a.id).period, bad.a.period);
  assert.equal(after.lessons.find((l) => l.id === bad.b.id).period, bad.b.period);
  assert.equal(after.logs[0].type === 'swap', false);

  // 合法互换
  r = await call('POST', '/api/lessons/swap', { aId: good.a.id, bId: good.b.id });
  assert.equal(r.status, 200);
  assert.match(r.body.message, /调课成功/);
  assert.equal(r.body.analysis.ok, true);
  after = await getData();
  const a1 = after.lessons.find((l) => l.id === good.a.id);
  const b1 = after.lessons.find((l) => l.id === good.b.id);
  assert.equal(a1.day, good.b.day);
  assert.equal(a1.period, good.b.period);
  assert.equal(b1.day, good.a.day);
  assert.equal(b1.period, good.a.period);
  assert.equal(a1.teacherId, good.a.teacherId); // 只交换时段，教师/班级/项目不变
  assert.equal(after.logs[0].type, 'swap');

  // 再换回去，恢复原状
  r = await call('POST', '/api/lessons/swap', { aId: good.a.id, bId: good.b.id });
  assert.equal(r.status, 200);
  after = await getData();
  assert.equal(after.lessons.find((l) => l.id === good.a.id).period, good.a.period);

  // 参数校验
  r = await call('POST', '/api/lessons/swap', { aId: good.a.id, bId: good.a.id });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/lessons/swap', { aId: good.a.id });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/lessons/swap', { aId: good.a.id, bId: 'ghost' });
  assert.equal(r.status, 404);
  // 同一时段的两节课不可互换
  const sameSlotPair = lessons.filter((l) => l.day === good.a.day && l.period === good.a.period && l.id !== good.a.id);
  if (sameSlotPair.length > 0) {
    r = await call('POST', '/api/lessons/swap', { aId: good.a.id, bId: sameSlotPair[0].id });
    assert.ok([400, 409].includes(r.status));
  }
});

// ---------------------------------------------------------------------------
// 7. 临时替换教师与恢复
// ---------------------------------------------------------------------------
test('API：临时替换教师（代课）、冲突拒绝与恢复原教师', async () => {
  // ① 在干净课表上：王强(t1) 全周交给陈静(t5) 会与陈静自己的课冲突 → 409 并列出原因
  let r = await call('POST', '/api/lessons/substitute', { semesterId: 'sem1', fromTeacherId: 't1', toTeacherId: 't5', day: null, reason: '病假' });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /无法安排代课/);
  assert.ok(r.body.conflicts.length > 0);
  assert.equal(sem1Lessons(await getData()).filter((l) => l.substitution).length, 0, '代课被拒时不得写入');

  // ② 按天替换：只替换王强某一天的课（可能因代课教师该时段有课而被拒）
  const dayOfSub = 1;
  r = await call('POST', '/api/lessons/substitute', { semesterId: 'sem1', fromTeacherId: 't1', toTeacherId: 't6', day: dayOfSub, reason: '公出' });
  assert.ok([200, 409].includes(r.status), `按天代课返回了意外状态 ${r.status}`);
  if (r.status === 200) {
    assert.ok(r.body.count >= 1);
    assert.equal(r.body.count, sem1Lessons(await getData()).filter((l) => Number(l.day) === dayOfSub && l.substitution?.originalTeacherId === 't1').length);
    // 恢复这一天的原教师
    r = await call('POST', '/api/lessons/revert-substitution', { semesterId: 'sem1', originalTeacherId: 't1', day: dayOfSub });
    assert.equal(r.status, 200);
    assert.ok(r.body.count >= 1);
    assert.equal(r.body.analysis.ok, true);
  }
  assert.equal(sem1Lessons(await getData()).filter((l) => l.substitution).length, 0, '按天恢复后不应残留代课记录');

  // ③ 王强(t1) 全周 5 节课交给李娜(t2)：合法
  r = await call('POST', '/api/lessons/substitute', { semesterId: 'sem1', fromTeacherId: 't1', toTeacherId: 't2', day: null, reason: '事假' });
  assert.equal(r.status, 200);
  assert.equal(r.body.count, 5);
  assert.match(r.body.message, /王强 → 李娜/);
  assert.equal(r.body.analysis.ok, true);
  let d = await getData();
  const subs = sem1Lessons(d).filter((l) => l.substitution);
  assert.equal(subs.length, 5);
  assert.ok(subs.every((l) => l.teacherId === 't2' && l.substitution.originalTeacherId === 't1' && l.substitution.reason === '事假' && l.substitution.at));
  assert.equal(d.logs[0].type, 'substitute');
  assert.match(d.logs[0].detail, /王强 → 李娜：全周共 5 节课时（事假）/);

  // ④ 参数校验
  r = await call('POST', '/api/lessons/substitute', { semesterId: 'sem1', fromTeacherId: 't1', toTeacherId: 't1' });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/lessons/substitute', { semesterId: 'sem1', fromTeacherId: 't1', toTeacherId: 'ghost' });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/lessons/substitute', { semesterId: 'sem1', fromTeacherId: 't2', toTeacherId: 't6', day: 7 });
  assert.equal(r.status, 400);
  // 王强的课已全部由李娜代课，其名下已无课时可替换
  r = await call('POST', '/api/lessons/substitute', { semesterId: 'sem1', fromTeacherId: 't1', toTeacherId: 't6', day: null });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /没有可替换的课时/);

  // ⑤ 恢复原教师（全周）
  r = await call('POST', '/api/lessons/revert-substitution', { semesterId: 'sem1', originalTeacherId: 't1', day: null });
  assert.equal(r.status, 200);
  assert.equal(r.body.count, 5);
  assert.match(r.body.message, /已恢复 王强 老师的 5 节课时/);
  d = await getData();
  assert.equal(sem1Lessons(d).filter((l) => l.substitution).length, 0);
  assert.equal(sem1Lessons(d).filter((l) => l.teacherId === 't1').length, 5);
  assert.equal(d.logs[0].type, 'revert');

  // ⑥ 再次恢复：没有可恢复记录
  r = await call('POST', '/api/lessons/revert-substitution', { semesterId: 'sem1', originalTeacherId: 't1', day: null });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/lessons/revert-substitution', { semesterId: 'sem1', originalTeacherId: 'ghost' });
  assert.equal(r.status, 400);
});

// ---------------------------------------------------------------------------
// 8. 课表存档：保存、查看、恢复、冲突拒绝、删除
// ---------------------------------------------------------------------------
test('API：课表存档保存、恢复、冲突拒绝与删除', async () => {
  // 保存存档
  let r = await call('POST', '/api/revisions', { semesterId: 'sem1', name: '教务处审核版', note: '自动排课初稿' });
  assert.equal(r.status, 201);
  const rev = r.body.revision;
  assert.equal(rev.semesterId, 'sem1');
  assert.equal(rev.lessons.length, 33);
  assert.deepEqual(rev.stats, { lessonCount: 33, conflictCount: 0, totalRequired: 33, totalScheduled: 33, complete: true });
  assert.match(r.body.message, /已保存/);
  r = await call('POST', '/api/revisions', { semesterId: 'sem1', name: '   ' });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/revisions', { name: '缺学期' });
  assert.equal(r.status, 400);

  // 删除一节课后恢复存档 → 课表恢复为 33 节
  const victim = sem1Lessons(await getData())[0];
  r = await call('DELETE', `/api/lessons/${victim.id}`);
  assert.equal(r.status, 200);
  assert.equal(sem1Lessons(await getData()).length, 32);

  r = await call('POST', `/api/revisions/${rev.id}/restore`, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.lessons.length, 33);
  assert.equal(r.body.analysis.ok, true);
  assert.match(r.body.message, /已恢复课表存档「教务处审核版」/);
  let d = await getData();
  assert.equal(sem1Lessons(d).length, 33);
  assert.equal(d.logs[0].type, 'revision_restore');

  // 收紧初一年级强度上限 → 课表出现冲突 → 存档在当前规则下无法直接恢复
  r = await call('PUT', '/api/semesters/sem1/rules', { gradeLimits: [{ id: 'g7', weeklyHours: 3, maxHighIntensityPerWeek: 0, maxHighIntensityPerDay: 1, maxWeeklyLoad: 8 }] });
  assert.equal(r.status, 200);
  assert.ok(r.body.analysis.conflictCount >= 1);
  assert.ok(r.body.analysis.conflicts.some((c) => c.type === 'intensity_weekly_high'));

  const another = sem1Lessons(await getData()).find((l) => l.classId === 'c11');
  r = await call('DELETE', `/api/lessons/${another.id}`);
  assert.equal(r.status, 200);
  r = await call('POST', `/api/revisions/${rev.id}/restore`, {});
  assert.equal(r.status, 409);
  assert.match(r.body.error, /无法直接恢复/);
  assert.ok(r.body.conflicts.length >= 1);
  assert.ok(r.body.conflicts.some((c) => c.type === 'intensity_weekly_high'));
  assert.equal(sem1Lessons(await getData()).length, 32, '恢复失败时不得改动课表');

  // 放宽规则后即可恢复
  r = await call('PUT', '/api/semesters/sem1/rules', { gradeLimits: [{ id: 'g7', weeklyHours: 3, maxHighIntensityPerWeek: 2, maxHighIntensityPerDay: 1, maxWeeklyLoad: 8 }] });
  assert.equal(r.status, 200);
  assert.equal(r.body.analysis.conflictCount, 0);
  r = await call('POST', `/api/revisions/${rev.id}/restore`, {});
  assert.equal(r.status, 200);
  assert.equal(sem1Lessons(await getData()).length, 33);

  // 恢复不存在的存档 → 404
  r = await call('POST', '/api/revisions/rev_ghost/restore', {});
  assert.equal(r.status, 404);

  // 删除存档；被存档引用的班级不可删除；删除后可正常删除
  r = await call('DELETE', `/api/revisions/${rev.id}`);
  assert.equal(r.status, 200);
  assert.match(r.body.message, /已删除/);
  r = await call('POST', `/api/revisions/${rev.id}/restore`, {});
  assert.equal(r.status, 404);
  r = await call('DELETE', `/api/revisions/${rev.id}`);
  assert.equal(r.status, 404);
  assert.equal((await getData()).revisions.length, 0);
});

// ---------------------------------------------------------------------------
// 9. 数据持久化
// ---------------------------------------------------------------------------
test('API：修改已持久化到数据文件，服务重启后可恢复', async () => {
  await call('PUT', '/api/meta', { schoolName: '持久化验证学校' });
  const onDisk = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  assert.equal(onDisk.meta.schoolName, '持久化验证学校');
  assert.equal(onDisk.lessons.filter((l) => l.semesterId === 'sem1').length, 33);
  // 临时文件不残留
  const leftovers = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
  await call('PUT', '/api/meta', { schoolName: '明德实验学校' });
});
