(() => {
  const $ = (id) => document.getElementById(id);
  const bridge = () => {
    if (!window.aicode) throw new Error('页面桥未加载：缺少 /__aicode/aicode.js');
    return window.aicode;
  };
  const pill = $('statePill');
  const saveOut = $('saveOut');
  const runOut = $('runOut');
  const previews = $('previews');

  function setPill(text, ok) {
    pill.textContent = text;
    pill.style.background = ok === true ? 'rgba(34,197,94,.22)' : ok === false ? 'rgba(239,68,68,.22)' : 'rgba(128,128,128,.2)';
  }

  async function load() {
    try {
      const cfg = await bridge().invoke('ui.config.get', {});
      $('base_url').value = (cfg.baseUrl && cfg.baseUrl !== 'http://127.0.0.1:18765') ? cfg.baseUrl : '';
      $('base_url').placeholder = cfg.baseUrl || 'http://127.0.0.1:18765';
      $('token').value = '';
      if (cfg.hasToken) {
        $('token').placeholder = '已保存：' + cfg.tokenMasked + '（留空表示不修改）';
        setPill('已配置令牌', true);
      } else {
        $('token').placeholder = 'avs_xxxx_yyyy（在 Agent-VScreen › 接入 › 新建接入 里生成）';
        setPill('未配置令牌', false);
      }
    } catch (e) {
      setPill('读取失败', false);
      saveOut.hidden = false;
      saveOut.textContent = '读取配置失败：' + (e && e.message ? e.message : e);
    }
  }

  $('save').addEventListener('click', async () => {
    const btn = $('save');
    btn.disabled = true;
    saveOut.hidden = false;
    saveOut.textContent = '正在保存并测试连接…';
    try {
      const tok = $('token').value.trim();
      const url = $('base_url').value.trim();
      const args = {};
      if (tok) args.token = tok;
      if (url) args.base_url = url;
      const cfg = await bridge().invoke('ui.config.save', args);
      $('token').value = '';
      saveOut.textContent = '已请求保存，正在测试连接…';
      const st = await bridge().invoke('ui.status', {});
      saveOut.textContent = (st && st.text) ? st.text : '（无返回）';
      await load();
    } catch (e) {
      saveOut.textContent = '失败：' + (e && e.message ? e.message : e);
      setPill('保存失败', false);
    } finally {
      btn.disabled = false;
    }
  });

  $('clearToken').addEventListener('click', async () => {
    try {
      await bridge().invoke('ui.config.clearToken', {});
      saveOut.hidden = false;
      saveOut.textContent = '令牌已清除。';
      await load();
    } catch (e) {
      saveOut.hidden = false;
      saveOut.textContent = '清除失败：' + (e && e.message ? e.message : e);
    }
  });

  $('run').addEventListener('click', async () => {
    const btn = $('run');
    btn.disabled = true;
    runOut.hidden = false;
    runOut.hidden = false;
    runOut.textContent = '执行中，可能等待数十秒…';
    previews.innerHTML = '';
    try {
      const r = await bridge().invoke('ui.run', { command: $('cmd').value.trim(), session: 'aicode-panel' });
      runOut.textContent = (r && r.text) ? r.text : '（无返回）';
      for (const src of (r && r.previews) || []) {
        const img = document.createElement('img');
        img.src = src;
        previews.appendChild(img);
      }
    } catch (e) {
      runOut.textContent = '执行失败：' + (e && e.message ? e.message : e);
    } finally {
      btn.disabled = false;
    }
  });

  load();
})();
