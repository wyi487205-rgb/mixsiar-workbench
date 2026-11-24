const api = window.desktopSettings;
const byId = (id) => document.getElementById(id);
const fields = byId('environment-fields');
const status = byId('status');
const detail = byId('runtime-detail');
const actionButtons = [...document.querySelectorAll('.actions button')];

function values() {
  return { rscript: byId('rscript').value.trim(), rLibrary: byId('r-library').value.trim() };
}

function setBusy(busy) {
  fields.disabled = busy;
  for (const button of actionButtons) button.disabled = busy;
  byId('settings-form').setAttribute('aria-busy', String(busy));
}

function message(text, state = 'success') {
  status.textContent = text;
  status.dataset.state = state;
}

function describeRuntime(result) {
  const runtime = result.runtime?.runtime ?? result.runtime ?? {};
  const lines = Object.entries(runtime).filter(([, value]) => typeof value === 'string').map(([name, value]) => `${name}: ${value}`);
  if (result.executable) lines.unshift(`Rscript: ${result.executable}`);
  if (result.error) lines.push(String(result.error));
  detail.textContent = lines.join('\n') || JSON.stringify(result, null, 2);
  detail.hidden = false;
}

async function action(label, callback) {
  setBusy(true);
  message(label, 'busy');
  try { await callback(); }
  catch (error) { message(error.message || String(error), 'error'); }
  finally { setBusy(false); }
}

byId('pick-rscript').addEventListener('click', () => action('正在选择 Rscript 文件…', async () => {
  const path = await api.pick('rscript');
  if (path !== null) byId('rscript').value = path;
  message(path === null ? '已取消选择。' : '已选择 Rscript 文件。请检查环境并保存设置。');
}));

byId('pick-library').addEventListener('click', () => action('正在选择 R 包库目录…', async () => {
  const path = await api.pick('rLibrary');
  if (path !== null) byId('r-library').value = path;
  message(path === null ? '已取消选择。' : '已选择额外 R 包库。请检查环境并保存设置。');
}));

byId('test-environment').addEventListener('click', () => action('正在使用当前填写的路径检查 R、MixSIAR 和 JAGS，并执行微型采样…', async () => {
  const result = await api.test(values());
  describeRuntime(result);
  message(result.ok ? '环境检查通过。若修改过路径，请保存设置并重新启动软件。' : `环境检查未通过：${result.error || '请查看下方详情，确认已安装 R、JAGS 和所需 R 包。'}`, result.ok ? 'success' : 'error');
}));

byId('install-packages').addEventListener('click', () => action('开始统一安装向导，请保持联网，并留意 Windows 授权窗口。', async () => {
  const timer = setInterval(async () => {
    try {
      const progress = await api.progress();
      message(`${progress.stage}：${progress.message}`, progress.running ? 'busy' : progress.stage === '失败' ? 'error' : 'success');
      detail.textContent = progress.events.map(e => `${e.time} [${e.stage}] ${e.message}`).join('\n'); detail.hidden = false;
    } catch {}
  }, 1000);
  try {
    const result = await api.install(values());
    if (result.settings) { byId('rscript').value = result.settings.rscript; byId('r-library').value = result.settings.rLibrary; }
    message(result.ok ? `验证成功：R、JAGS、R包和真实 MixSIAR 示例已通过。配置已立即生效，无需重启。\n示例结果：${result.resultDirectory}\n请回到主窗口查看结果（教学短链仍需复核收敛）。` : result.error, result.ok ? 'success' : 'error');
  } finally { clearInterval(timer); }
}));

byId('settings-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void action('正在保存设置…', async () => {
    await api.save(values());
    message('设置已保存，将在下次启动时生效。请先等待正在运行的模型完成，再关闭并重新启动软件。');
  });
});

void action('正在读取设置…', async () => {
  if (!api) throw new Error('桌面设置接口不可用。请从 MixSIAR 桌面软件的设置菜单打开此窗口。');
  const data = await api.load();
  byId('rscript').value = data.settings.rscript;
  byId('r-library').value = data.settings.rLibrary;
  for (const [key, id] of [['userData', 'path-user-data'], ['library', 'path-library'], ['jobs', 'path-jobs'], ['log', 'path-log']]) byId(id).textContent = data.paths[key] || '未提供';
  if (data.runtime) describeRuntime(data.runtime);
  message('一键安装会自动保存路径并立即生效。高级路径通常留空；仅手动点击“保存设置”时需要重启。');
});
