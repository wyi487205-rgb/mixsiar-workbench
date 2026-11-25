import { headers } from '../shared/model.mjs';

export function createDraftScheduler({ delayMs = 350, saveFn, onStatus } = {}) {
  let timer = 0;
  let inFlight = null;
  let queued = false;
  let tablesDirty = false;
  let configDirty = false;
  let waiters = [];
  const stats = {
    configMarks: 0,
    tableMarks: 0,
    scheduledSaves: 0,
    completedSaves: 0,
    failedSaves: 0,
  };

  function resolveWaiters(err) {
    const pending = waiters;
    waiters = [];
    for (const w of pending) {
      if (err) w.reject(err);
      else w.resolve();
    }
  }

  async function runSave() {
    if (inFlight) {
      queued = true;
      return inFlight;
    }
    inFlight = (async () => {
      let lastError = null;
      do {
        queued = false;
        const snapshot = { tablesDirty, configDirty };
        tablesDirty = false;
        configDirty = false;
        if (!snapshot.tablesDirty && !snapshot.configDirty) continue;
        stats.scheduledSaves += 1;
        onStatus?.('saving');
        try {
          await saveFn?.(snapshot);
          stats.completedSaves += 1;
          onStatus?.('saved');
          lastError = null;
        } catch (err) {
          stats.failedSaves += 1;
          lastError = err;
          onStatus?.('error', err);
        }
      } while (queued || tablesDirty || configDirty);
      resolveWaiters(lastError);
    })();
    try {
      await inFlight;
    } finally {
      inFlight = null;
    }
  }

  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = 0;
      void runSave();
    }, delayMs);
  }

  return {
    markConfigDirty() {
      stats.configMarks += 1;
      configDirty = true;
      schedule();
    },
    markTablesDirty() {
      stats.tableMarks += 1;
      tablesDirty = true;
      schedule();
    },
    async flush() {
      if (timer) {
        clearTimeout(timer);
        timer = 0;
      }
      if (!tablesDirty && !configDirty && !inFlight) return;
      return new Promise((resolve, reject) => {
        waiters.push({ resolve, reject });
        void runSave();
      });
    },
    isTablesDirty() {
      return tablesDirty;
    },
    getStats() {
      return {
        ...stats,
        tablesDirty,
        configDirty,
        inFlight: Boolean(inFlight),
      };
    },
  };
}

export function filterJobs(jobs = [], filter = 'all') {
  if (!Array.isArray(jobs)) return [];
  if (filter === 'active') return jobs.filter((j) => j.status === 'queued' || j.status === 'running');
  if (filter === 'succeeded') return jobs.filter((j) => j.status === 'succeeded');
  if (filter === 'failed') return jobs.filter((j) => j.status === 'failed');
  return jobs;
}

export function syncTableHeaders(tables, isotopes) {
  const expected = headers(isotopes);
  const out = {};
  for (const sheet of ['mixture', 'sources', 'discrimination']) {
    const srcRows = Array.isArray(tables?.[sheet]) ? tables[sheet] : [];
    const expectedHeader = [...expected[sheet]];
    const oldHeader = Array.isArray(srcRows[0]) ? srcRows[0] : [];
    const dataRows = srcRows.slice(1).map((row) => (Array.isArray(row) ? [...row] : []));

    if (sheet === 'sources' && oldHeader[oldHeader.length - 1] === 'n' && oldHeader.length !== expectedHeader.length) {
      const oldNIndex = oldHeader.length - 1;
      const newNIndex = expectedHeader.length - 1;
      out[sheet] = [
        expectedHeader,
        ...dataRows.map((row) => {
          const nVal = row[oldNIndex] ?? null;
          const nextRow = Array.from({ length: expectedHeader.length }, (_, idx) => {
            if (idx === newNIndex) return nVal;
            return idx < oldNIndex ? (row[idx] ?? null) : null;
          });
          return nextRow;
        }),
      ];
    } else {
      out[sheet] = [expectedHeader, ...dataRows];
    }
  }
  return out;
}

export function readSheetRows(cellData = {}, expectedMinCols = 1) {
  let maxRow = 0;
  let maxCol = Math.max(0, expectedMinCols - 1);
  for (const [r, rowObj] of Object.entries(cellData)) {
    if (!rowObj || typeof rowObj !== 'object') continue;
    for (const [c, cell] of Object.entries(rowObj)) {
      if (cell && (cell.f || cell.p || (cell.v !== null && cell.v !== undefined && cell.v !== ''))) {
        maxRow = Math.max(maxRow, Number(r));
        maxCol = Math.max(maxCol, Number(c));
      }
    }
  }
  const rows = Array.from({ length: maxRow + 1 }, (_, r) =>
    Array.from({ length: maxCol + 1 }, (__, c) => {
      const cell = cellData[r]?.[c];
      if (cell?.f) return String(cell.f);
      if (cell?.p) return cell.p.body?.dataStream?.replace(/\r?\n$/, '') ?? '';
      return cell?.v ?? null;
    }),
  );
  const headerLen = Math.max(1, ...rows[0].map((v, idx) => (v === null || v === '' ? 0 : idx + 1)));
  rows[0] = rows[0].slice(0, headerLen);
  return rows;
}

export function nextTabId(ids, currentId, key) {
  if (!Array.isArray(ids) || ids.length === 0) return currentId;
  if (key === 'Home') return ids[0];
  if (key === 'End') return ids[ids.length - 1];
  const idx = ids.indexOf(currentId);
  if (key === 'ArrowLeft') {
    return idx === -1 ? ids[ids.length - 1] : ids[(idx - 1 + ids.length) % ids.length];
  }
  if (key === 'ArrowRight') {
    return idx === -1 ? ids[0] : ids[(idx + 1) % ids.length];
  }
  return currentId;
}

export function fallbackComputeMcmcSummary(config = {}) {
  const parseIntField = (val) => {
    if (typeof val === 'number') return Number.isInteger(val) ? val : NaN;
    if (typeof val === 'string' && /^-?\d+$/.test(val.trim())) return Number(val.trim());
    return NaN;
  };
  const iterations = parseIntField(config.iterations);
  const burn = parseIntField(config.burn);
  const thin = parseIntField(config.thin);
  const chains = parseIntField(config.chains);
  const seed = parseIntField(config.seed);

  const effectiveBurn =
    Number.isInteger(iterations) && Number.isInteger(burn)
      ? Math.max(burn, Math.ceil(iterations / 2))
      : null;

  const invalid = (reason) => ({
    valid: false,
    retainedPerChain: null,
    totalRetained: null,
    effectiveBurn,
    shortChain: false,
    reason,
  });

  const bounds = [
    ['iterations', iterations, 100, 300000],
    ['burn', burn, 0, 299999],
    ['thin', thin, 1, 1000],
    ['chains', chains, 2, 4],
    ['seed', seed, 1, 2147483647],
  ];
  for (const [name, val, min, max] of bounds) {
    if (!Number.isInteger(val) || val < min || val > max) {
      return invalid(`${name} 必须是 ${min}–${max} 的整数。`);
    }
  }
  if (burn >= iterations) {
    return invalid('迭代数必须大于预热数。');
  }
  const retainedPerChain = Math.floor((iterations - burn) / thin);
  if (retainedPerChain < 10) {
    return invalid('每链至少保留 10 次抽样。');
  }
  if (burn < Math.ceil(iterations / 2)) {
    return invalid('burn 至少为 iterations 的一半，以符合 R2jags 的实际预热行为。');
  }
  return {
    valid: true,
    retainedPerChain,
    totalRetained: retainedPerChain * chains,
    effectiveBurn,
    shortChain: retainedPerChain < 1000,
    reason: null,
  };
}
