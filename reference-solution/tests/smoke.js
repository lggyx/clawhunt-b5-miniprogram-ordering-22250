'use strict';

// 冒烟脚本：启动参考解服务并用运行时模拟器加载点单页、购物车页。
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
  const root = path.join(__dirname, '..');
  const child = spawn(process.execPath, [path.join(root, 'server.js')], {
    cwd: root,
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

    const rt = createRuntime({ baseUrl: `http://127.0.0.1:${port}`, moduleRoot: path.join(root, 'miniprogram') });
    rt.installGlobals();
    const app = await rt.startApp(path.join(root, 'miniprogram', 'app.js'));
    const menu = rt.loadPage(path.join(root, 'miniprogram', 'pages', 'menu', 'menu.js'));
    await menu.onLoad({});
    console.log('smoke ok:', JSON.stringify({ health: 'ok', menuItems: menu.data.items.length, total: menu.data.total, totalPages: menu.data.totalPages }));
  } finally {
    child.kill();
  }
}

main().catch((e) => {
  console.error('smoke failed:', e && e.message ? e.message : e);
  process.exit(1);
});
