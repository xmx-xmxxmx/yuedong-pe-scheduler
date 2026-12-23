import {
  api, confirmDialog, currentLessons, dayName, emptyState, esc, fmtFullDateTime, getActivity, getClass,
  getEquipment, getSemester, getSemesterById, getTeacher, getVenue, icon, logTypeMeta, openModal,
  refreshAll, relativeTime, renderView, showApiError, state, toast,
} from '../core.js';
import { openSnapshotModal } from '../lesson-dialogs.js';

// ---------------------------------------------------------------------------
// 常量与工具
// ---------------------------------------------------------------------------
const TABS = [
  { key: 'revisions', label: '课表存档', iconName: 'archive' },
  { key: 'logs', label: '操作记录', iconName: 'history' },
];

const LOG_GROUPS = [
  { key: 'all', label: '全部类型', types: null },
  { key: 'auto', label: '自动排课', types: ['auto'] },
  { key: 'lesson', label: '课时调整', types: ['create', 'update', 'delete', 'swap', 'substitute', 'revert', 'clear'] },
  { key: 'rules', label: '规则变更', types: ['rules'] },
  { key: 'revision', label: '存档操作', types: ['revision_create', 'revision_restore', 'revision_delete'] },
  { key: 'other', label: '其他', types: ['system'] },
];

const TONE_BADGE = {
  brand: 'badge-brand', blue: 'badge-info', amber: 'badge-warn', red: 'badge-danger', violet: 'badge-violet', gray: 'badge-neutral',
};

// 记录页的筛选条件（跨渲染保留）
const filters = { logGroup: 'all', logScope: 'current' };

function metaOfLesson(l) {
  const act = getActivity(l.activityId);
  return {
    className: getClass(l.classId)?.name || '（班级已删除）',
    activityName: act?.name || '（项目已删除）',
    teacherName: getTeacher(l.teacherId)?.name || '（教师已删除）',
    venueName: getVenue(l.venueId)?.name || '（场地已删除）',
    equipmentNames: (l.equipmentIds || []).map((id) => getEquipment(id)?.name).filter(Boolean),
  };
}

function lessonSignature(l) {
  return [
    l.classId, Number(l.day), Number(l.period), l.activityId, l.teacherId, l.venueId,
    [...(l.equipmentIds || [])].sort().join('+'),
    l.substitution?.originalTeacherId || '',
  ].join('|');
}

function revisionSignature(rev) {
  return (rev.lessons || [])
    .map((l) => ({ ...l, semesterId: rev.semesterId }))
    .map(lessonSignature)
    .sort()
    .join('||');
}

function currentSignature(semesterId) {
  return currentLessons(semesterId).map(lessonSignature).sort().join('||');
}

function revTotal(rev) {
  return rev.lessons?.length || 0;
}

// ---------------------------------------------------------------------------
// 存档卡片
// ---------------------------------------------------------------------------
function revisionCardHtml(rev, sem) {
  const stats = rev.stats || {};
  const total = revTotal(rev);
  const conflicts = Number(stats.conflictCount) || 0;
  const same = revisionSignature(rev) === currentSignature(sem.id);
  const req = Number(stats.totalRequired) || 0;
  const scheduled = Number(stats.totalScheduled) || total;
  const gap = Math.max(0, req - scheduled);
  const semName = getSemesterById(rev.semesterId)?.name || '未知学期';
  return `<article class="rev-card" data-rev-id="${esc(rev.id)}">
    <div class="rev-head">
      <div class="rev-icon">${icon('archive', 18)}</div>
      <div class="rev-head-main">
        <div class="rev-name">${esc(rev.name)}</div>
        <div class="rev-time">${icon('clock', 12)} ${esc(fmtFullDateTime(rev.createdAt))} · ${esc(relativeTime(rev.createdAt))} · ${esc(semName)}</div>
      </div>
      ${same ? `<span class="badge badge-brand" title="存档内容与当前课表完全一致">${icon('check', 12)} 与当前课表一致</span>` : ''}
    </div>
    ${rev.note ? `<div class="rev-note">${icon('edit', 12)} ${esc(rev.note)}</div>` : ''}
    <div class="rev-stats">
      <span class="badge badge-neutral">${icon('calendar', 12)} 共 ${total} 节课时</span>
      ${conflicts > 0
        ? `<span class="badge badge-danger">${icon('alert', 12)} 含 ${conflicts} 项冲突</span>`
        : `<span class="badge badge-ok">${icon('shield', 12)} 无冲突</span>`}
      <span class="badge ${gap > 0 ? 'badge-warn' : 'badge-neutral'}">应排 ${req} 节 · 已排 ${scheduled} 节${gap > 0 ? `（缺 ${gap} 节）` : ''}</span>
    </div>
    <div class="rev-actions">
      <button class="btn btn-ghost btn-sm" type="button" data-rev-view="${esc(rev.id)}">${icon('eye', 14)} 查看课表</button>
      <button class="btn btn-soft btn-sm" type="button" data-rev-restore="${esc(rev.id)}" ${same ? 'disabled title="存档与当前课表一致，无需恢复"' : ''}>${icon('history', 14)} 恢复此存档</button>
      <button class="btn btn-danger-soft btn-sm" type="button" data-rev-delete="${esc(rev.id)}">${icon('trash', 14)} 删除</button>
    </div>
  </article>`;
}

function revisionsHtml(sem) {
  const revs = (state.data.revisions || []).filter((r) => r.semesterId === sem.id);
  if (revs.length === 0) {
    return `<div class="card card-pad">${emptyState(
      'archive',
      '还没有课表存档',
      '为当前课表保存一份快照，之后可以随时对照查看或一键恢复。建议在自动排课完成、教务处审核通过或大范围调整前各存一份。',
      `<button class="btn btn-primary btn-sm" type="button" id="rec-empty-snapshot">${icon('save', 15)} 保存当前课表为存档</button>`,
    )}</div>`;
  }
  const latest = revs[0];
  return `
    <div class="banner banner-info" style="margin-bottom:14px">
      <span class="banner-icon">${icon('info', 16)}</span>
      <div class="banner-main">
        <div class="banner-title">「${esc(sem.name)}」共 ${revs.length} 份课表存档</div>
        <div class="banner-desc">最近一次保存于 ${esc(fmtFullDateTime(latest.createdAt))}（${esc(relativeTime(latest.createdAt))}）。恢复存档会用快照替换当前学期的全部课时；若存档在当前规则下存在冲突，系统会拒绝恢复并列出原因。</div>
      </div>
    </div>
    <div class="rev-grid">${revs.map((r) => revisionCardHtml(r, sem)).join('')}</div>`;
}

// ---------------------------------------------------------------------------
// 操作记录
// ---------------------------------------------------------------------------
function filteredLogs(sem) {
  const group = LOG_GROUPS.find((g) => g.key === filters.logGroup) || LOG_GROUPS[0];
  return (state.data.logs || []).filter((log) => {
    if (group.types && !group.types.includes(log.type)) return false;
    if (filters.logScope === 'current') {
      // 当前学期记录 + 不属于任何学期的通用记录
      return log.semesterId === sem.id || !log.semesterId;
    }
    return true;
  });
}

const LOG_RENDER_LIMIT = 150;

function logRowHtml(log) {
  const meta = logTypeMeta(log.type);
  const semName = log.semesterId ? getSemesterById(log.semesterId)?.name : '';
  return `<div class="log-row">
    <div class="log-row-icon tone-${esc(meta.tone)}">${icon(meta.iconName, 16)}</div>
    <div class="log-row-main">
      <div class="log-row-head">
        <span class="log-row-title">${esc(log.title)}</span>
        <span class="badge ${TONE_BADGE[meta.tone] || 'badge-neutral'}">${esc(meta.label)}</span>
        ${filters.logScope === 'all' && semName ? `<span class="badge badge-outline">${esc(semName)}</span>` : ''}
      </div>
      <div class="log-row-detail">${esc(log.detail || '')}</div>
    </div>
    <div class="log-row-time" title="${esc(fmtFullDateTime(log.at))}">${esc(relativeTime(log.at))}</div>
  </div>`;
}

function logsHtml(sem) {
  const logs = filteredLogs(sem);
  const shown = logs.slice(0, LOG_RENDER_LIMIT);
  const groupOptions = LOG_GROUPS.map((g) => `<option value="${g.key}" ${g.key === filters.logGroup ? 'selected' : ''}>${g.label}</option>`).join('');
  const toolbar = `<div class="log-toolbar">
    <div class="log-toolbar-main">
      <div class="section-title" style="font-size:13.5px">${icon('history', 16)} 操作记录 <span class="muted" style="font-weight:500">（${logs.length} 条）</span></div>
      <div class="log-toolbar-sub">记录自动排课、课时调整、规则变更与存档操作的完整轨迹，便于追溯与交接。</div>
    </div>
    <div class="log-filter">
      <select class="select select-sm" id="log-group" aria-label="按操作类型筛选">${groupOptions}</select>
      <select class="select select-sm" id="log-scope" aria-label="按学期范围筛选">
        <option value="current" ${filters.logScope === 'current' ? 'selected' : ''}>当前学期</option>
        <option value="all" ${filters.logScope === 'all' ? 'selected' : ''}>全部学期</option>
      </select>
      <button class="btn btn-ghost btn-sm" type="button" id="log-export" ${logs.length ? '' : 'disabled'}>${icon('download', 14)} 导出 CSV</button>
    </div>
  </div>`;
  if (logs.length === 0) {
    return `${toolbar}<div class="card card-pad">${emptyState('history', '暂无符合条件的操作记录', '调整筛选条件试试；执行自动排课、编辑课时或修改规则后，这里会自动留下记录。')}</div>`;
  }
  return `${toolbar}
    <div class="card log-card"><div class="log-list">${shown.map(logRowHtml).join('')}</div></div>
    ${logs.length > shown.length ? `<div class="log-more">仅显示最近 ${LOG_RENDER_LIMIT} 条，共 ${logs.length} 条；可导出 CSV 查看完整记录。</div>` : ''}`;
}

// ---------------------------------------------------------------------------
// 存档明细弹窗
// ---------------------------------------------------------------------------
function openRevisionDetail(rev) {
  const lessons = [...(rev.lessons || [])].sort((a, b) => Number(a.day) - Number(b.day) || Number(a.period) - Number(b.period) || String(a.classId).localeCompare(String(b.classId)));
  const rows = lessons.map((l) => {
    const m = metaOfLesson(l);
    const p = l.substitution ? `<span class="badge badge-warn" title="原教师：${esc(getTeacher(l.substitution.originalTeacherId)?.name || '未知')}">代课</span>` : '';
    return `<tr>
      <td><b>${esc(dayName(l.day))}</b> 第 ${Number(l.period)} 节</td>
      <td>${esc(m.className)}</td>
      <td>${esc(m.activityName)}</td>
      <td>${esc(m.teacherName)} ${p}</td>
      <td>${esc(m.venueName)}</td>
      <td>${m.equipmentNames.length ? esc(m.equipmentNames.join('、')) : '<span class="muted">—</span>'}</td>
    </tr>`;
  }).join('');
  const stats = rev.stats || {};
  openModal({
    title: rev.name,
    subtitle: `保存于 ${fmtFullDateTime(rev.createdAt)}${rev.note ? ` · 备注：${rev.note}` : ''}`,
    iconName: 'archive',
    size: 'lg',
    body: `
      <div class="snapshot-summary">
        <div class="snapshot-stat"><div class="snapshot-stat-num">${lessons.length}</div><div class="snapshot-stat-label">课时总数</div></div>
        <div class="snapshot-stat"><div class="snapshot-stat-num ${Number(stats.conflictCount) ? 'bad' : 'ok'}">${Number(stats.conflictCount) || 0}</div><div class="snapshot-stat-label">保存时冲突</div></div>
        <div class="snapshot-stat"><div class="snapshot-stat-num">${Number(stats.totalRequired) || 0}</div><div class="snapshot-stat-label">应排课时</div></div>
      </div>
      ${lessons.length ? `<div class="table-wrap rev-table-wrap"><table class="table rev-table">
        <thead><tr><th>时间</th><th>班级</th><th>体育项目</th><th>教师</th><th>场地</th><th>器材</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>` : `<div class="muted" style="padding:18px 0">该存档保存时课表为空。</div>`}`,
    footer: `<span class="foot-note">课表名称、项目与教师按当前基础数据解析，已删除的条目会特别标注</span><button class="btn btn-ghost" type="button" data-modal-close>关闭</button>`,
  });
}

// ---------------------------------------------------------------------------
// 动作
// ---------------------------------------------------------------------------
async function restoreRevision(rev) {
  const sem = getSemesterById(rev.semesterId);
  if (!sem) {
    toast('该存档所属学期已不存在，无法恢复', 'error');
    return;
  }
  if (rev.semesterId !== state.semesterId) {
    toast(`该存档属于「${sem.name}」，请先在右上角切换到该学期后再恢复。`, 'warning');
    return;
  }
  const ok = await confirmDialog({
    title: '恢复此课表存档？',
    message: `将用存档「${rev.name}」的 ${revTotal(rev)} 节课时替换「${sem.name}」当前的全部课时。`,
    detail: '当前课表若尚未存档将无法找回，建议先取消并保存一份存档。若该存档在当前规则与数据下存在冲突，系统会拒绝恢复并列出冲突原因。',
    confirmText: '确认恢复',
    cancelText: '再想想',
    tone: 'primary',
    iconName: 'history',
  });
  if (!ok) return;
  try {
    const res = await api('POST', `/api/revisions/${rev.id}/restore`, {});
    await refreshAll();
    toast(res.message || '课表已恢复', 'success', { title: '已恢复课表存档', duration: 6500 });
  } catch (err) {
    showApiError(err, '恢复存档失败');
  }
}

async function deleteRevision(rev) {
  const ok = await confirmDialog({
    title: '删除课表存档？',
    message: `确定删除存档「${rev.name}」吗？删除后无法找回。`,
    detail: '仅删除这份快照，不会影响当前学期的课表。',
    confirmText: '删除存档',
    cancelText: '取消',
    tone: 'danger',
    iconName: 'trash',
  });
  if (!ok) return;
  try {
    const res = await api('DELETE', `/api/revisions/${rev.id}`);
    await refreshAll();
    toast(res.message || '存档已删除', 'success');
  } catch (err) {
    showApiError(err, '删除存档失败');
  }
}

function csvCell(value) {
  return `"${String(value ?? '').replaceAll('"', '""')}"`;
}

function exportLogsCsv(logs) {
  const header = ['时间', '所属学期', '操作类型', '标题', '详情'];
  const rows = logs.map((log) => [
    fmtFullDateTime(log.at),
    log.semesterId ? getSemesterById(log.semesterId)?.name || '未知学期' : '通用',
    logTypeMeta(log.type).label,
    log.title,
    log.detail || '',
  ]);
  const csv = [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  const blob = new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const a = document.createElement('a');
  a.href = url;
  a.download = `操作记录-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  toast(`已导出 ${logs.length} 条操作记录`, 'success');
}

// ---------------------------------------------------------------------------
// 视图入口
// ---------------------------------------------------------------------------
export function renderRecords(root) {
  const sem = getSemester();
  if (!sem) {
    root.innerHTML = `<div class="card card-pad">${emptyState('calendar', '尚未设置学期', '请先到「基础数据 → 学期」创建一个学期。')}</div>`;
    return;
  }
  const tab = state.recordsTab === 'logs' ? 'logs' : 'revisions';
  state.recordsTab = tab;
  const revCount = (state.data.revisions || []).filter((r) => r.semesterId === sem.id).length;
  const logCount = (state.data.logs || []).length;

  root.innerHTML = `
    <div class="view-enter records-view">
      <div class="records-top">
        <div class="seg records-tabs" role="tablist" aria-label="存档与记录分类">
          ${TABS.map((t) => `<button class="seg-btn ${t.key === tab ? 'active' : ''}" type="button" role="tab" aria-selected="${t.key === tab}" data-records-tab="${t.key}">${icon(t.iconName, 15)} ${t.label}<span class="count">${t.key === 'revisions' ? revCount : logCount}</span></button>`).join('')}
        </div>
        <div class="records-actions">
          ${tab === 'revisions' ? '' : `<button class="btn btn-ghost btn-sm" type="button" id="rec-refresh">${icon('refresh', 14)} 刷新记录</button>`}
          <button class="btn btn-primary btn-sm" type="button" id="rec-snapshot">${icon('save', 15)} 保存当前课表为存档</button>
        </div>
      </div>
      <div id="records-slot">${tab === 'revisions' ? revisionsHtml(sem) : logsHtml(sem)}</div>
    </div>`;

  root.querySelectorAll('[data-records-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.recordsTab === state.recordsTab) return;
      state.recordsTab = btn.dataset.recordsTab;
      renderView();
    });
  });

  root.querySelector('#rec-snapshot').addEventListener('click', () => openSnapshotModal());
  const emptySnap = root.querySelector('#rec-empty-snapshot');
  if (emptySnap) emptySnap.addEventListener('click', () => openSnapshotModal());

  if (tab === 'revisions') {
    const revs = state.data.revisions || [];
    const findRev = (id) => revs.find((r) => r.id === id);
    root.querySelectorAll('[data-rev-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rev = findRev(btn.dataset.revView);
        if (rev) openRevisionDetail(rev);
      });
    });
    root.querySelectorAll('[data-rev-restore]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rev = findRev(btn.dataset.revRestore);
        if (rev) restoreRevision(rev);
      });
    });
    root.querySelectorAll('[data-rev-delete]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rev = findRev(btn.dataset.revDelete);
        if (rev) deleteRevision(rev);
      });
    });
  } else {
    const slot = root.querySelector('#records-slot');
    const repaint = () => { slot.innerHTML = logsHtml(sem); bindLogEvents(); };
    const bindLogEvents = () => {
      const g = slot.querySelector('#log-group');
      const s = slot.querySelector('#log-scope');
      const exp = slot.querySelector('#log-export');
      if (g) g.addEventListener('change', () => { filters.logGroup = g.value; repaint(); });
      if (s) s.addEventListener('change', () => { filters.logScope = s.value; repaint(); });
      if (exp) exp.addEventListener('click', () => exportLogsCsv(filteredLogs(sem)));
    };
    bindLogEvents();
    const refreshBtn = root.querySelector('#rec-refresh');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', async () => {
        try {
          await refreshAll();
          toast('操作记录已刷新', 'info', { duration: 2200 });
        } catch (err) {
          showApiError(err, '刷新失败');
        }
      });
    }
  }
}
