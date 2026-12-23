import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function listFiles() {
  return [
    ...walk(path.join(ROOT, 'public', 'js')),
    ...fs.readdirSync(path.join(ROOT, 'shared')).filter((f) => f.endsWith('.js')).map((f) => path.join(ROOT, 'shared', f)),
    ...fs.readdirSync(path.join(ROOT, 'server')).filter((f) => f.endsWith('.js')).map((f) => path.join(ROOT, 'server', f)),
    ...fs.readdirSync(path.join(ROOT, 'tests')).filter((f) => f.endsWith('.js')).map((f) => path.join(ROOT, 'tests', f)),
  ];
}

function exportedNames(file) {
  const src = fs.readFileSync(file, 'utf8');
  const set = new Set();
  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)) set.add(m[1]);
  for (const m of src.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const t = part.trim();
      if (!t) continue;
      const alias = t.split(/\s+as\s+/);
      set.add((alias[1] || alias[0]).trim());
    }
  }
  if (/export\s+default\s/.test(src)) set.add('default');
  return set;
}

test('静态校验：全部脚本语法正确（node --check）', () => {
  const files = listFiles();
  assert.ok(files.length >= 20, `脚本数量异常：${files.length}`);
  for (const file of files) {
    try {
      execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
    } catch (err) {
      assert.fail(`语法检查失败：${path.relative(ROOT, file)}\n${err.stderr?.toString() || err.message}`);
    }
  }
});

test('静态校验：前端与共享模块的导入都能在目标模块中找到对应导出', () => {
  const problems = [];
  for (const file of listFiles()) {
    const src = fs.readFileSync(file, 'utf8');
    const re = /import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
    let m;
    while ((m = re.exec(src))) {
      const spec = m[2];
      if (!spec.startsWith('.') && !spec.startsWith('/shared/')) continue;
      const target = spec.startsWith('/shared/') ? path.join(ROOT, spec.slice(1)) : path.resolve(path.dirname(file), spec);
      if (!fs.existsSync(target)) {
        problems.push(`${path.relative(ROOT, file)} → 找不到模块 ${spec}`);
        continue;
      }
      const exported = exportedNames(target);
      const named = m[1].match(/\{([\s\S]*)\}/);
      if (!named) continue;
      for (const part of named[1].split(',')) {
        const t = part.trim();
        if (!t) continue;
        const orig = t.split(/\s+as\s+/)[0].trim();
        if (!exported.has(orig)) problems.push(`${path.relative(ROOT, file)} 导入了 ${spec} 中不存在的导出 ${orig}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test('静态校验：关键文件与页面入口齐全', () => {
  const required = [
    'package.json', 'server/index.js', 'server/app.js', 'server/seed.js', 'server/store.js', 'server/reset.js',
    'shared/constants.js', 'shared/conflicts.js', 'shared/scheduler.js', 'shared/utils.js',
    'public/index.html', 'public/favicon.svg', 'public/styles.css', 'public/styles-views.css', 'public/print.css',
    'public/js/app.js', 'public/js/core.js', 'public/js/icons.js', 'public/js/lesson-dialogs.js',
    'public/js/views/dashboard.js', 'public/js/views/timetable.js', 'public/js/views/scheduler.js',
    'public/js/views/conflicts.js', 'public/js/views/data.js', 'public/js/views/rules.js', 'public/js/views/records.js',
    'README.md', 'LICENSE',
  ];
  for (const rel of required) assert.ok(fs.existsSync(path.join(ROOT, rel)), `缺少文件：${rel}`);

  // index.html 引用的静态资源与脚本必须存在（/shared 映射到仓库根目录的 shared/）
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const refs = [...html.matchAll(/(?:href|src)="(\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(refs.includes('/js/app.js'));
  assert.ok(refs.includes('/styles.css'));
  for (const ref of refs) {
    const clean = ref.split('?')[0];
    const target = clean.startsWith('/shared/') ? path.join(ROOT, clean.slice(1)) : path.join(ROOT, 'public', clean.slice(1));
    assert.ok(fs.existsSync(target), `index.html 引用的资源不存在：${ref}`);
  }

  // app.js 必须为每个视图调用 registerView
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'js', 'app.js'), 'utf8');
  for (const v of ['dashboard', 'timetable', 'scheduler', 'conflicts', 'data', 'rules', 'records']) {
    assert.match(appJs, new RegExp(`registerView\\('${v}'`), `app.js 未注册视图 ${v}`);
  }
  // 前端不引用任何外部 CDN / 远程脚本，保证离线可用
  for (const file of walk(path.join(ROOT, 'public', 'js'))) {
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(!/https?:\/\/(?!127\.0\.0\.1|localhost)[^\s'"]+\.(?:js|css)/.test(src), `${path.relative(ROOT, file)} 引用了外部脚本或样式`);
  }
});
