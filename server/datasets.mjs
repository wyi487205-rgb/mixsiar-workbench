import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { defaultConfig, example, sheetNames } from '../shared/model.mjs';
import { longgangFieldNotes, longgangNitrateNotes, nitrateDemo } from '../shared/builtins.mjs';
import { validId, writeJson } from './jobs.mjs';

export const validSourceTypes = new Set(['builtin-carbon', 'builtin-nitrate', 'builtin-field', 'imported', 'custom']);
const configKeys = Object.keys(defaultConfig);
const sheetKeys = Object.keys(sheetNames);

const legacyKeyMap = {
  carbon: { sourceType: 'builtin-carbon', name: '碳氮双同位素 · 教学示例', notes: '' },
  nitrate: { sourceType: 'builtin-nitrate', name: '硝酸盐双同位素 · 教学示例', notes: longgangNitrateNotes },
  field: { sourceType: 'builtin-field', name: '硝酸盐双同位素 · 实测填写', notes: longgangFieldNotes },
  imported: { sourceType: 'imported', name: '导入数据', notes: '' },
};

const builtinSeeds = [
  { sourceType: 'builtin-carbon', name: '碳氮双同位素 · 教学示例', notes: '', payload: example },
  { sourceType: 'builtin-nitrate', name: '硝酸盐双同位素 · 教学示例', notes: longgangNitrateNotes, payload: nitrateDemo },
];

function validationError(message) {
  return Object.assign(new Error(message), { status: 422 });
}

function normalizeName(name, fallback) {
  if (name === undefined) {
    if (fallback !== undefined) return fallback;
    throw validationError('数据集名称不能为空。');
  }
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 200) {
    throw validationError('数据集名称须为 1–200 个字符。');
  }
  return name.trim();
}

function normalizeIsotopes(value) {
  if (Array.isArray(value)) {
    if (!value.every((v) => typeof v === 'string')) throw validationError('同位素字段必须是字符串数组。');
    return value.map((v) => v.trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value.split(/[,，]/).map((v) => v.trim()).filter(Boolean);
  }
  throw validationError('同位素字段格式无效。');
}

function normalizeConfig(value, allowPartial = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw validationError('采样参数配置无效。');
  const out = {};
  for (const key of configKeys) {
    const raw = Object.hasOwn(value, key) ? value[key] : allowPartial ? defaultConfig[key] : undefined;
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw)) throw validationError(`配置项 ${key} 数值无效。`);
      out[key] = raw;
    } else if (typeof raw === 'string') {
      const trimmed = raw.trim();
      out[key] = /^-?\d+$/.test(trimmed) ? Number(trimmed) : raw;
    } else {
      throw validationError(`配置项 ${key} 必须是数字或字符串。`);
    }
  }
  return out;
}

function normalizeTables(tables) {
  if (!tables || typeof tables !== 'object' || Array.isArray(tables)) throw validationError('三表数据结构无效。');
  const out = {};
  for (const sheet of sheetKeys) {
    const rows = tables[sheet];
    if (!Array.isArray(rows) || !rows.every((row) =>
      Array.isArray(row) && row.every((cell) => cell === null || typeof cell === 'string' || Number.isFinite(cell)))) {
      throw validationError(`工作表 ${sheetNames[sheet]} 结构无效。`);
    }
    out[sheet] = rows.map((row) => [...row]);
  }
  return out;
}

function normalizeNotes(notes) {
  if (notes === undefined || notes === null) return '';
  if (typeof notes !== 'string') throw validationError('数据说明资料必须是文本字符串。');
  if (Buffer.byteLength(notes, 'utf8') > 512 * 1024) throw validationError('数据说明资料不能超过 512 KB。');
  return notes;
}

function toSummary(record) {
  return {
    id: record.id,
    name: record.name,
    sourceType: record.sourceType,
    isotopes: [...record.isotopes],
    revision: record.revision,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    hasNotes: Boolean(record.notes && record.notes.trim().length > 0),
  };
}

export class Datasets {
  #queue = Promise.resolve();
  #onChange;

  constructor(dataDir, { onChange } = {}) {
    this.dataDir = dataDir;
    this.directory = join(dataDir, 'datasets');
    this.indexPath = join(this.directory, 'index.json');
    this.legacyDraftPath = join(dataDir, 'workbench-draft.json');
    this.#onChange = onChange;
    this.index = {
      version: 1,
      selectedId: null,
      migratedFromDraft: false,
      initialized: false,
      datasetsSeq: 0,
      items: [],
    };
  }

  #serialize(fn) {
    const run = this.#queue.then(fn);
    this.#queue = run.catch(() => {});
    return run;
  }

  #datasetPath(id) {
    return join(this.directory, `${id}.json`);
  }

  async #readDatasetFile(id) {
    if (!validId(id)) return null;
    try {
      return JSON.parse(await readFile(this.#datasetPath(id), 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async #writeIndex({ bumpSeq = true } = {}) {
    if (bumpSeq) this.index.datasetsSeq += 1;
    await writeJson(this.indexPath, this.index);
    if (bumpSeq) this.#onChange?.();
  }

  async #createRecord({ name, sourceType, isotopes, tables, config, notes, createdAt, updatedAt }) {
    const now = createdAt ?? new Date().toISOString();
    const record = {
      id: randomUUID(),
      name,
      sourceType,
      isotopes,
      tables,
      config,
      notes,
      revision: 1,
      createdAt: now,
      updatedAt: updatedAt ?? now,
    };
    await writeJson(this.#datasetPath(record.id), record);
    this.index.items.unshift(toSummary(record));
    return record;
  }

  async init() {
    await mkdir(this.directory, { recursive: true });
    let loadedIndex = null;
    try {
      loadedIndex = JSON.parse(await readFile(this.indexPath, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('无法读取数据集索引，将重建：', error);
    }

    const validItems = [];
    for (const entry of await readdir(this.directory, { withFileTypes: true })) {
      const id = entry.name.slice(0, -5);
      if (!entry.isFile() || !entry.name.endsWith('.json') || !validId(id)) continue;
      try {
        const full = await this.#readDatasetFile(id);
        if (!full || full.id !== id || !validSourceTypes.has(full.sourceType) ||
          !Number.isSafeInteger(full.revision) || full.revision < 1 ||
          ![full.createdAt, full.updatedAt].every(date => typeof date === 'string' && Number.isFinite(Date.parse(date)))) {
          throw validationError('数据集记录元数据无效。');
        }
        normalizeName(full.name);
        if (!Array.isArray(full.isotopes)) throw validationError('同位素字段格式无效。');
        normalizeIsotopes(full.isotopes);
        normalizeTables(full.tables);
        normalizeConfig(full.config);
        normalizeNotes(full.notes);
        validItems.push(toSummary(full));
      } catch (error) {
        if (error.code && error.code !== 'ENOENT') throw error;
        console.warn(`无法读取数据集 ${id}，已跳过：`, error.message);
      }
    }

    const hasIndex = loadedIndex?.version === 1 && Array.isArray(loadedIndex.items);
    if (hasIndex || validItems.length) {
      const order = new Map((hasIndex ? loadedIndex.items : []).map((item, index) => [item?.id, index]));
      validItems.sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity) ||
        b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
      this.index = {
        version: 1,
        selectedId: validItems.some((i) => i.id === loadedIndex?.selectedId) ? loadedIndex.selectedId : (validItems[0]?.id ?? null),
        migratedFromDraft: Boolean(loadedIndex?.migratedFromDraft),
        initialized: validItems.length > 0 || loadedIndex.initialized !== false,
        datasetsSeq: hasIndex && Number.isSafeInteger(loadedIndex.datasetsSeq) ? loadedIndex.datasetsSeq : 0,
        items: validItems,
      };
      if (this.index.initialized) {
        if (JSON.stringify(this.index) !== JSON.stringify(loadedIndex)) await this.#writeIndex({ bumpSeq: false });
        return;
      }
    }

    // One-time atomic migration from legacy workbench-draft.json (if present), keeping backup intact.
    let legacy = null;
    try {
      legacy = JSON.parse(await readFile(this.legacyDraftPath, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('无法读取旧草稿文件，跳过迁移：', error);
    }

    const createdBySource = new Map();
    let migratedSelectedId = null;

    if (legacy && typeof legacy === 'object' && legacy.drafts && typeof legacy.drafts === 'object') {
      const legacyUpdatedIso = Number.isSafeInteger(legacy.updatedAt) && legacy.updatedAt > 0
        ? new Date(legacy.updatedAt).toISOString()
        : new Date().toISOString();

      for (const [legacyKey, meta] of Object.entries(legacyKeyMap)) {
        const draft = legacy.drafts[legacyKey];
        if (!draft || typeof draft !== 'object') continue;
        try {
          const record = await this.#createRecord({
            name: normalizeName(draft.name, meta.name),
            sourceType: meta.sourceType,
            isotopes: normalizeIsotopes(draft.isotopes ?? ''),
            tables: normalizeTables(draft.tables),
            config: normalizeConfig(draft.config ?? defaultConfig, true),
            notes: meta.notes,
            createdAt: legacyUpdatedIso,
            updatedAt: legacyUpdatedIso,
          });
          createdBySource.set(meta.sourceType, record);
          if (legacy.selected === legacyKey) migratedSelectedId = record.id;
        } catch (error) {
          console.warn(`迁移旧草稿 ${legacyKey} 失败：`, error);
        }
      }
      this.index.migratedFromDraft = true;
    }

    // Seed any missing teaching examples (carbon / nitrate) on initial setup or migration.
    for (const seed of builtinSeeds) {
      if (createdBySource.has(seed.sourceType)) continue;
      const record = await this.#createRecord({
        name: seed.name,
        sourceType: seed.sourceType,
        isotopes: [...seed.payload.isotopes],
        tables: structuredClone(seed.payload.tables),
        config: { ...seed.payload.config },
        notes: seed.notes,
      });
      createdBySource.set(seed.sourceType, record);
    }

    this.index.initialized = true;
    this.index.selectedId = migratedSelectedId ?? createdBySource.get('builtin-carbon')?.id ?? this.index.items[0]?.id ?? null;
    await this.#writeIndex({ bumpSeq: false });
  }

  list() {
    return {
      selectedId: this.index.selectedId,
      datasetsSeq: this.index.datasetsSeq,
      items: this.index.items.map((item) => ({ ...item, isotopes: [...item.isotopes] })),
    };
  }

  async get(id) {
    const record = await this.#readDatasetFile(id);
    if (!record) return null;
    return record;
  }

  async create(input, { select = false } = {}) {
    return this.#serialize(async () => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw validationError('请求内容必须是 JSON 对象。');
      const sourceType = input.sourceType ?? 'custom';
      if (!validSourceTypes.has(sourceType)) throw validationError('无效的 sourceType。');
      const name = normalizeName(input.name);
      const isotopes = normalizeIsotopes(input.isotopes ?? ['d13C', 'd15N']);
      const tables = normalizeTables(input.tables);
      const config = normalizeConfig(input.config ?? defaultConfig, true);
      const notes = normalizeNotes(input.notes);
      const record = await this.#createRecord({ name, sourceType, isotopes, tables, config, notes });
      if (select || this.index.selectedId === null) this.index.selectedId = record.id;
      await this.#writeIndex();
      return record;
    });
  }

  async update(id, input) {
    return this.#serialize(async () => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw validationError('请求内容必须是 JSON 对象。');
      if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
        throw validationError('缺少有效的 expectedRevision 版本号。');
      }
      const existing = await this.#readDatasetFile(id);
      if (!existing) throw Object.assign(new Error('未找到该数据集。'), { status: 404 });
      if (existing.revision !== input.expectedRevision) {
        throw Object.assign(new Error(`数据集版本冲突（当前版本 ${existing.revision}，提交基准 ${input.expectedRevision}）。`), {
          status: 409,
          currentRevision: existing.revision,
          dataset: existing,
        });
      }
      const updated = {
        ...existing,
        name: input.name !== undefined ? normalizeName(input.name) : existing.name,
        isotopes: input.isotopes !== undefined ? normalizeIsotopes(input.isotopes) : existing.isotopes,
        tables: input.tables !== undefined ? normalizeTables(input.tables) : existing.tables,
        config: input.config !== undefined ? normalizeConfig(input.config, false) : existing.config,
        notes: input.notes !== undefined ? normalizeNotes(input.notes) : existing.notes,
        revision: existing.revision + 1,
        updatedAt: new Date().toISOString(),
      };
      await writeJson(this.#datasetPath(id), updated);
      const idx = this.index.items.findIndex((item) => item.id === id);
      const summary = toSummary(updated);
      if (idx >= 0) this.index.items[idx] = summary;
      else this.index.items.unshift(summary);
      await this.#writeIndex();
      return updated;
    });
  }

  async duplicate(id, { name, select = false } = {}) {
    return this.#serialize(async () => {
      const existing = await this.#readDatasetFile(id);
      if (!existing) throw Object.assign(new Error('未找到该数据集。'), { status: 404 });
      const defaultCopyName = `${existing.name} (副本)`.slice(0, 200);
      const copyName = name !== undefined ? normalizeName(name) : defaultCopyName;
      const record = await this.#createRecord({
        name: copyName,
        sourceType: 'custom',
        isotopes: [...existing.isotopes],
        tables: structuredClone(existing.tables),
        config: { ...existing.config },
        notes: existing.notes ?? '',
      });
      if (select || this.index.selectedId === null) this.index.selectedId = record.id;
      await this.#writeIndex();
      return record;
    });
  }

  async delete(id) {
    return this.#serialize(async () => {
      const existing = await this.#readDatasetFile(id);
      if (!existing) throw Object.assign(new Error('未找到该数据集。'), { status: 404 });
      this.index.items = this.index.items.filter((item) => item.id !== id);
      if (this.index.selectedId === id) {
        const sorted = [...this.index.items].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
        this.index.selectedId = sorted[0]?.id ?? null;
      }
      await rm(this.#datasetPath(id), { force: true });
      await this.#writeIndex();
      return { deleted: true, id, selectedId: this.index.selectedId };
    });
  }

  async restoreBuiltins() {
    return this.#serialize(async () => {
      const present = new Set(this.index.items.map((item) => item.sourceType));
      const restored = [];
      for (const seed of builtinSeeds) {
        if (present.has(seed.sourceType)) continue;
        const record = await this.#createRecord({
          name: seed.name,
          sourceType: seed.sourceType,
          isotopes: [...seed.payload.isotopes],
          tables: structuredClone(seed.payload.tables),
          config: { ...seed.payload.config },
          notes: seed.notes,
        });
        restored.push(record.id);
      }
      if (!this.index.selectedId && this.index.items.length > 0) {
        this.index.selectedId = restored[0] ?? this.index.items[0].id;
      }
      if (restored.length > 0) await this.#writeIndex();
      return { restored, ...this.list() };
    });
  }

  async select(id) {
    return this.#serialize(async () => {
      if (id === null) {
        if (this.index.items.length > 0) throw validationError('仍有数据集时不能将选中项设为空。');
        this.index.selectedId = null;
        await this.#writeIndex();
        return { selectedId: null };
      }
      if (!validId(id) || !this.index.items.some((item) => item.id === id)) {
        throw Object.assign(new Error('未找到要选中的数据集。'), { status: 404 });
      }
      if (this.index.selectedId !== id) {
        this.index.selectedId = id;
        await this.#writeIndex();
      }
      return { selectedId: id };
    });
  }
}
