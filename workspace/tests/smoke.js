'use strict';

// 冒烟脚本：确认旧版服务可启动、runtime 可加载页面模块（不代表契约已实现）。
// 用法：node tests/smoke.js

const { spawn } = require('node:child_process');
const path = require('node:path');
const net = require('node:net');
const { createRuntime } = require('../miniprogram/runtime.js');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function main() {
  const port = await getFreePort();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(port) },
    stdio: 'ignore',
  });
  try {
    let up = false;
    for (let i = 0; i < 50; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (res.status === 200) {
          up = true;
          break;
        }
      } catch (e) {}
      await new Promise((r) => setTimeout(r, 100));
    }
    if (!up) throw new Error('server 未能在 5 秒内启动');

    const rt = createRuntime({
      baseUrl: `http://127.0.0.1:${port}`,
      moduleRoot: path.join(__dirname, '..', 'miniprogram'),
    });
    rt.installGlobals();
    const app = await rt.startApp(path.join(__dirname, '..', 'miniprogram', 'app.js'));
    const page = rt.loadPage(path.join(__dirname, '..', 'miniprogram', 'pages', 'menu', 'menu.js'));
    await page.onLoad({});
    console.log('smoke ok:', JSON.stringify({ health: 'ok', user: app.globalData.user, menuItems: page.data.items.length }));
  } finally {
    child.kill();
  }
}

main().catch((e) => {
  console.error('smoke failed:', e && e.message ? e.message : e);
  process.exit(1);
});
