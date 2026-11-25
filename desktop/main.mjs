const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = await import('electron');
const { randomBytes } = await import('node:crypto');
const { appendFile, mkdir, readFile, rm, writeFile } = await import('node:fs/promises');
const { join, dirname, delimiter, isAbsolute } = await import('node:path');
const { fileURLToPath } = await import('node:url');
const { createApplication } = await import('../server/index.mjs');
const { writeJson } = await import('../server/jobs.mjs');
const { doctor, findRscript, rEnvironment, projectRoot } = await import('../server/runtime.mjs');
const { prepareRuntime } = await import('./setup-runtime.mjs');
const { example, normalize } = await import('../shared/model.mjs');
const { readSettings, saveSettings, validateSettings, defaultSettings } = await import('./settings.mjs');

app.setName('MixSIAR Workbench');
app.setAppUserModelId('org.mixsiar.workbench');
if (process.env.MIXSIAR_USER_DATA) {
  if (!isAbsolute(process.env.MIXSIAR_USER_DATA)) throw new Error('MIXSIAR_USER_DATA 必须是绝对路径。');
  app.setPath('userData', process.env.MIXSIAR_USER_DATA);
}
const ownDirectory = dirname(fileURLToPath(import.meta.url));
const userData = app.getPath('userData');
const paths = { userData, library: join(userData, 'r-library'), jobs: join(userData, 'jobs'), log: join(userData, 'desktop.log'), aiBridge: join(userData, 'ai-bridge.json') };
const runtimeDirectory = app.isPackaged ? join(process.resourcesPath, 'r') : join(projectRoot, 'r');
let mainWindow, settingsWindow, service, origin, settings, installChild;
let setupStatus = { running: false, stage: '尚未开始', message: '', events: [] };
let shuttingDown = false, quitPending = false, restartRequested = false;
const token = randomBytes(32).toString('hex');
const log = (message) => appendFile(paths.log, `${new Date().toISOString()} ${message}\n`).catch(() => {});
const runtimeOptions = (values) => ({
  executable: values.rscript || findRscript(), runtimeDirectory,
  environment: rEnvironment({ runtimeDirectory, library: /[\\/]r-library[\\/]4\.[56]$/.test(values.rLibrary) ? values.rLibrary : [values.rLibrary, paths.library].filter(Boolean).join(delimiter), isolated: /[\\/]r-library[\\/]4\.[56]$/.test(values.rLibrary) }),
});

async function syncAiBridgeFile({ enabled, enabledAt }) {
  if (!enabled) {
    await rm(paths.aiBridge, { force: true }).catch(() => {});
    return;
  }
  if (!origin) return;
  await writeJson(paths.aiBridge, { origin, pid: process.pid, enabledAt: enabledAt ?? new Date().toISOString() });
}

function constrainWindow(window, allowed) {
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => { if (!allowed(url)) event.preventDefault(); });
  window.webContents.session.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === 'clipboard-sanitized-write'));
}

async function openSettings() {
  if (settingsWindow) { settingsWindow.show(); return; }
  settingsWindow = new BrowserWindow({ width: 760, height: 790, minWidth: 600, minHeight: 650, title: 'MixSIAR · 运行环境设置', parent: mainWindow,
    backgroundColor: '#f6f7f9',
    webPreferences: { preload: join(ownDirectory, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true, partition: 'settings' },
  });
  settingsWindow.setMenu(null);
  constrainWindow(settingsWindow, (url) => url === new URL('./settings.html', import.meta.url).href);
  settingsWindow.on('closed', () => { settingsWindow = null; });
  await settingsWindow.loadFile(join(ownDirectory, 'settings.html'));
}

function registerSettings() {
  const handle = (channel, callback) => ipcMain.handle(channel, async (event, ...args) => {
    if (!settingsWindow || event.sender !== settingsWindow.webContents || event.senderFrame !== settingsWindow.webContents.mainFrame) throw new Error('拒绝来自其他窗口的设置请求。');
    return callback(...args);
  });
  handle('settings:load', async () => ({
    settings: await readSettings(userData).catch(() => ({ ...defaultSettings })), paths,
    runtime: await service.getRuntimeStatus().catch(() => null),
  }));
  handle('settings:pick', async (kind) => {
    if (!['rscript', 'rLibrary'].includes(kind)) throw new Error('未知路径类型。');
    const result = await dialog.showOpenDialog(settingsWindow, { title: kind === 'rscript' ? '选择 Rscript.exe' : '选择 R 包库文件夹',
      properties: kind === 'rscript' ? ['openFile'] : ['openDirectory'], ...(kind === 'rscript' ? { filters: [{ name: 'Rscript', extensions: ['exe'] }] } : {}),
    });
    return result.canceled ? null : result.filePaths[0];
  });
  handle('settings:test', async (value) => doctor(runtimeOptions(await validateSettings(value))));
  handle('settings:save', async (value) => {
    if (setupStatus.running) throw new Error('请等待安装向导完成后再保存路径。');
    await saveSettings(userData, value); await log('运行环境设置已保存，下次启动生效。');
    return { ok: true, restartRequired: true };
  });
  handle('settings:progress', async () => setupStatus);
  handle('settings:install', async (value) => {
    if (setupStatus.running || installChild || service.jobs.active || service.jobs.queue.length) throw new Error('请等待当前安装或模型任务完成。');
    setupStatus = { running: true, stage: '准备', message: '正在准备安装向导。', events: [] };
    service.setAcceptingJobs(false);
    const logPath = join(userData, 'install-r.log');
    let writes = Promise.resolve();
    const capture = chunk => { writes = writes.then(() => appendFile(logPath, chunk)); };
    const report = (stage, message) => {
      setupStatus.stage = stage; setupStatus.message = message;
      setupStatus.events.push({ time: new Date().toISOString(), stage, message });
      setupStatus.events = setupStatus.events.slice(-100);
      capture(`[${stage}] ${message}\n`);
    };
    try {
      await writeFile(logPath, 'MixSIAR unified setup\n');
      await service.setAcceptingJobs(false);
      if (service.jobs.active || service.jobs.queue.length) throw new Error('先前提交的模型仍在执行，请等待完成后再安装。');
      let values;
      try { values = await validateSettings(value); } catch {
        values = { ...defaultSettings }; report('路径修复', '高级路径无效，已改用自动查找兼容组件。');
      }
      const prepared = await prepareRuntime({ directory: userData, runtimeDirectory, values, report,
        output: capture, onChild: child => { installChild = child; } });
      await service.setRuntime(prepared);
      report('示例验证', '环境检查通过，正在执行自带教学三表的真实 MixSIAR 模型；短链仅用于安装验证。');
      const { job } = await service.jobs.submit(normalize(example), `setup-${Date.now()}`);
      while (['queued', 'running'].includes(job.status)) await new Promise(done => setTimeout(done, 300));
      if (job.status !== 'succeeded') throw new Error(`示例运行失败：${job.error}。请查看任务目录中的run.log。`);
      const result = await service.jobs.view(job, true);
      if (result.result.summary.length !== example.tables.sources.length - 1) throw new Error('示例输出来源数异常，请查看日志。');
      await saveSettings(userData, prepared.settings); settings = prepared.settings;
      mainWindow?.webContents.send('setup:complete', job.id);
      report('验证成功', 'R、JAGS、所需R包及真实MixSIAR示例均通过。路径已保存并立即生效，无需重启；默认短链仍需检查收敛。');
      return { ok: true, logPath, jobId: job.id, settings, runtime: prepared.health, resultDirectory: join(paths.jobs, job.id) };
    } catch (error) {
      const message = `安装未完成：${error.message}\n请检查网络和系统授权后重试；如路径被移动，可留空使用自动检测。日志：${logPath}`;
      report('失败', message); return { ok: false, error: message, logPath };
    } finally {
      setupStatus.running = false; installChild = null; service.setAcceptingJobs(true); await writes.catch(() => {});
    }
  });
}

async function start() {
  await mkdir(userData, { recursive: true });
  settings = await readSettings(userData).catch(async (error) => { await log(error.message); dialog.showErrorBox('设置文件需要修复', error.message); return { ...defaultSettings }; });
  service = await createApplication({
    dataDir: paths.jobs,
    staticDirectory: join(projectRoot, 'dist'),
    ...runtimeOptions(settings),
    secretToken: token,
    onAiStateChange: syncAiBridgeFile,
  });
  await new Promise((resolve, reject) => { service.server.once('error', reject); service.server.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${service.server.address().port}`;
  if (service.ai.enabled) await syncAiBridgeFile({ enabled: true, enabledAt: service.ai.enabledAt });
  await log(`启动 ${app.getVersion()}，Electron ${process.versions.electron} / Node ${process.versions.node}，后端 ${origin}`);
  mainWindow = new BrowserWindow({ width: 1500, height: 980, minWidth: 1000, minHeight: 720, title: 'MixSIAR Workbench', backgroundColor: '#f6f7f9',
    webPreferences: { preload: join(ownDirectory, 'main-preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  constrainWindow(mainWindow, (url) => { try { return new URL(url).origin === origin; } catch { return false; } });
  mainWindow.webContents.session.webRequest.onBeforeSendHeaders({ urls: [`${origin}/api/*`] }, (details, callback) => {
    if (details.webContentsId === mainWindow?.webContents.id) details.requestHeaders['X-Desktop-Token'] = token;
    callback({ requestHeaders: details.requestHeaders });
  });
  mainWindow.webContents.session.webRequest.onHeadersReceived({ urls: [`${origin}/*`] }, (details, callback) => callback({ responseHeaders: { ...details.responseHeaders,
    'Content-Security-Policy': ["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self'; object-src 'none'"],
  } }));
  mainWindow.webContents.session.on('will-download', (_event, item) => item.setSaveDialogOptions({ title: '保存模型文件', defaultPath: join(app.getPath('downloads'), item.getFilename()) }));
  mainWindow.on('close', (event) => { if (!shuttingDown) { event.preventDefault(); app.quit(); } });
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.webContents.on('render-process-gone', (_event, details) => { void log(`界面进程退出：${details.reason}`); });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: '软件', submenu: [
      { label: '安装向导与环境设置…', accelerator: 'CmdOrCtrl+,', click: () => void openSettings() },
      { label: '打开任务目录', click: () => void shell.openPath(paths.jobs) },
      { label: '打开桌面日志', click: () => void shell.openPath(paths.log) },
      { type: 'separator' }, { label: '重新启动', click: () => { restartRequested = true; app.quit(); } },
      { label: '退出', accelerator: 'Alt+F4', click: () => app.quit() },
    ] },
    { label: '编辑', submenu: [{ role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' }, { type: 'separator' }, { role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' }] },
    { label: '视图', submenu: [{ role: 'reload', label: '刷新界面' }, { role: 'resetZoom', label: '实际大小' }, { role: 'zoomIn', label: '放大' }, { role: 'zoomOut', label: '缩小' }, { role: 'togglefullscreen', label: '全屏' }] },
    { label: '帮助', submenu: [
      { label: '打开中文入门', click: () => void shell.openPath(app.isPackaged ? join(process.resourcesPath, '入门说明.txt') : join(projectRoot, 'docs', 'getting-started.md')) },
      { label: '打开 README 使用说明', click: () => void shell.openPath(app.isPackaged ? join(process.resourcesPath, 'README.txt') : join(projectRoot, 'README.md')) },
      { label: '关于', click: () => void dialog.showMessageBox(mainWindow, { type: 'info', message: `MixSIAR Workbench ${app.getVersion()}`, detail: `Windows x64\nUniver 1.5.0 / MixSIAR 3.1.12\nElectron ${process.versions.electron} / Node ${process.versions.node}\nR/JAGS 为本机独立依赖。` }) },
    ] },
  ]));
  ipcMain.handle('app:setup', async event => {
    if (event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('拒绝来自其他窗口的请求。');
    await openSettings();
  });
  ipcMain.handle('app:ai-info', async event => {
    if (event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('拒绝来自其他窗口的请求。');
    const source = join(projectRoot, 'server', 'mcp-bridge.mjs');
    // External Node cannot load scripts from Electron's ASAR archive.
    const mcpBridgePath = app.isPackaged ? join(userData, 'mcp-bridge.mjs') : source;
    if (app.isPackaged) await writeFile(mcpBridgePath, await readFile(source));
    return {
      mcpBridgePath,
      origin,
      bridgeFile: paths.aiBridge,
    };
  });
  registerSettings();
  await mainWindow.loadURL(origin);
  mainWindow.show();
  const health = await (await fetch(`${origin}/api/health`, { headers: { 'X-Desktop-Token': token } })).json();
  await log(`运行环境：${JSON.stringify(health.runtime)}`);
  if (!health.runtime.ok && !shuttingDown) await openSettings();
}

app.on('before-quit', (event) => {
  if (shuttingDown) return;
  event.preventDefault();
  if (quitPending) return;
  quitPending = true;
  void (async () => {
    if (setupStatus.running) {
      await dialog.showMessageBox(mainWindow, { type: 'info', message: '安装向导正在运行，请等待完成后再退出。', detail: '如 Windows 显示第三方安装授权窗口，请完成授权或取消授权后等待向导返回。' });
      quitPending = false; restartRequested = false; return;
    }
    if (service?.jobs.active || service?.jobs.queue.length || installChild) {
      const message = { type: 'question', buttons: ['继续运行', '退出并终止'], defaultId: 0, cancelId: 0,
        message: '仍有任务或安装在执行。', detail: '退出将终止计算或安装。已完成的结果会保留，未完成模型将标记为失败。',
      };
      const answer = mainWindow ? await dialog.showMessageBox(mainWindow, message) : await dialog.showMessageBox(message);
      if (answer.response !== 1) { quitPending = false; restartRequested = false; return; }
    }
    shuttingDown = true;
    if (installChild) service.jobs.stopChild(installChild);
    await rm(paths.aiBridge, { force: true }).catch(() => {});
    await service?.close(); await log('桌面服务已关闭。');
    if (restartRequested) app.relaunch();
    app.quit();
  })().catch(async (error) => { await log(`关闭失败：${error.stack}`); app.exit(1); });
});
app.on('window-all-closed', () => app.quit());
if (!app.requestSingleInstanceLock()) app.exit(0);
else {
  app.on('second-instance', () => { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); } });
  app.whenReady().then(start).catch(async (error) => { await log(error.stack || error.message); dialog.showErrorBox('MixSIAR 启动失败', `${error.message}\n日志：${paths.log}`); await rm(paths.aiBridge, { force: true }).catch(() => {}); await service?.close(); app.exit(1); });
}
