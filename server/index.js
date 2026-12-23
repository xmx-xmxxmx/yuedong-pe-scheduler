import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const dataFile = process.env.DATA_FILE || path.join(ROOT, 'data', 'db.json');

const { server, store } = createApp({ dataFile, rootDir: ROOT });

server.listen(PORT, HOST, () => {
  const lessonCount = store.db.lessons.length;
  console.log('┌──────────────────────────────────────────────────────────┐');
  console.log('│  跃动排课 · 校园体育活动编排系统                         │');
  console.log('├──────────────────────────────────────────────────────────┤');
  console.log(`│  访问地址：http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}${' '.repeat(Math.max(1, 27 - String(PORT).length))}│`);
  console.log(`│  数据文件：${path.relative(ROOT, dataFile).padEnd(43)}│`);
  console.log(`│  当前数据：${String(lessonCount).padEnd(3)} 节课时 / ${store.db.classes.length} 个班级 / ${store.db.semesters.length} 个学期${' '.repeat(Math.max(0, 18 - String(lessonCount).length))}│`);
  console.log('└──────────────────────────────────────────────────────────┘');
});
