import fs from 'node:fs';
import path from 'node:path';
import { createSeedData } from './seed.js';

export class Store {
  constructor(file, { seed = true } = {}) {
    this.file = file;
    this.seed = seed;
    this.db = null;
    this.load();
  }

  load() {
    const dir = path.dirname(this.file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(this.file)) {
      if (!this.seed) throw new Error(`数据文件不存在：${this.file}`);
      this.db = createSeedData();
      this.persist(this.db);
      return this.db;
    }
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (err) {
      throw new Error(`数据文件 ${this.file} 不是有效的 JSON，已停止加载以避免覆盖数据。请修复或备份后删除该文件重新初始化。原始错误：${err.message}`);
    }
    this.normalize(parsed);
    this.db = parsed;
    return this.db;
  }

  normalize(db) {
    for (const key of ['semesters', 'grades', 'classes', 'teachers', 'activities', 'venues', 'equipment', 'lessons', 'revisions', 'logs']) {
      if (!Array.isArray(db[key])) db[key] = [];
    }
    if (!db.meta || typeof db.meta !== 'object') db.meta = { version: 1, schoolName: '明德实验学校' };
  }

  persist(db) {
    const dir = path.dirname(this.file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  /** 在数据副本上执行修改；成功才落盘，抛错则完全不改动原数据 */
  mutate(fn) {
    const draft = structuredClone(this.db);
    const result = fn(draft);
    draft.meta = draft.meta || {};
    draft.meta.updatedAt = new Date().toISOString();
    this.persist(draft);
    this.db = draft;
    return result;
  }
}
