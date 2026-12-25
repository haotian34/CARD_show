# 球星卡show · 掌上 3D 卡册（mobile/）

手机浏览器直接打开的 H5 / PWA 版本，位于主仓库 `mobile/` 子目录，与桌面版共用根目录的 `cards/`。

- 支持 iPhone / Android 浏览器（Safari、Chrome、微信内置浏览器可打开）
- 内置当前全部 22 张球星卡，一次性导入，无需账号、服务器或数据库
- 免费裸卡 / PSA 评级壳 / Panini One-Touch 卡砖均沿用桌面版 Three.js 3D 展示器
- 打开即展示高清全卡列表（支持搜索、球员/类型筛选、排序、网格/列表切换），点击任意卡片才按需加载 Three.js 与高清 3D 卡面
- 可"添加到主屏幕"、支持 Service Worker 离线缓存

## 本地预览

需要 Node.js（构建另需 Windows 自带的 PowerShell 5.1）。以下命令在 `mobile/` 目录下执行：

```powershell
cd mobile
npm run build   # 生成 dist/（压缩卡片图片、生成缩略图、PWA 图标和卡片清单）
npm start       # 启动本地静态服务器，默认 http://localhost:4173
```

`npm start` 会同时打印局域网地址（如 `http://192.168.1.20:4173`），同一 Wi-Fi 下的手机可直接访问。
注意：局域网 HTTP 仅供预览，Service Worker / 安装到桌面等 PWA 能力只在 HTTPS 下生效。

## 目录结构

```text
card-pet/
├── cards/                 # 桌面版与手机版共用的卡片资源（card.json + 图片）
└── mobile/
├── web/                   # 移动端网页源码
│   ├── index.html         # 页面壳
│   ├── styles.css         # 全部样式（含 3D 展厅、卡册抽屉）
│   ├── app.js             # 首页 / 卡册 / 分享 / PWA 交互
│   ├── viewer3d.js        # Three.js 3D 展示器（由桌面版 viewer.js 移植）
│   ├── sw.js              # Service Worker 离线缓存
│   ├── manifest.webmanifest
│   ├── assets/            # 图标源文件
│   └── vendor/three.module.js
├── scripts/
│   ├── build-mobile.ps1   # 构建：压缩图片、生成缩略图 / 图标 / manifest.json
│   └── serve.js           # 本地静态服务器（支持局域网访问）
└── dist/                  # 构建产物，可直接整目录部署为静态站点
```

## 在线地址（GitHub Pages）

手机随时随地打开：**https://haotian34.github.io/CARD_show/**

加了新卡或改了代码后，在 `mobile/` 目录执行：

```powershell
npm run deploy   # 构建并强制推送 dist/ 到 gh-pages 分支，约 1 分钟后生效
```

## 移动端适配说明

- 3D 展厅根据屏幕宽高比和卡片尺寸自动计算相机距离（竖屏手机上的横版卡砖、PSA 壳、裸卡都不会被裁切）
- 触控拖动旋转、松手惯性、双击翻面，支持"上一张 / 翻面 / 回正 / 下一张"控制与系统返回手势关闭
- 按需加载：首页仅加载 640px 清晰缩略图（约 40–60 KB/张），不预加载 Three.js；点击某张卡才动态加载 3D 模块与该卡高清正反面/遮罩，切换时自动释放旧纹理避免手机内存占用过高
- 更新已发布版本时，请同步修改 `web/sw.js` 里的 `CACHE_VERSION`，避免用户继续命中旧缓存

## 在线更新卡册（不依赖电脑在线）

手机打开的是托管在 HTTPS 上的静态站点，电脑关机、断网都不影响查看；离线时读取手机上已缓存的版本。

- **手机端在线拉取**：页面右上角刷新按钮会重新请求 `cards/manifest.json`；若 `version` 变化，会立即替换卡册数据并给图片地址自动加上 `?v=版本号`，绕过旧缓存；在 3D 展厅里更新也会同步刷新当前卡片。应用壳（HTML/JS/CSS）同样是在线优先、离线回退缓存，重新打开页面即可拿到新版壳。
- **发布新版本**：把新增或修改的卡片放进仓库根目录的 `cards/`，执行 `npm run build` 再重新发布 `dist/` 即可，不需要改动代码。
- **版本号**：构建脚本按 `card.json` 与源文件大小/修改时间自动计算内容哈希写入 `manifest.json`（结构为 `{ version, generatedAt, cards }`），卡片没变时版本号不变。
- 若修改了应用壳并想强制所有缓存一起更新，请同步增大 `web/sw.js` 中的 `CACHE_VERSION`。

## 重新导入卡片

把新卡片目录放进仓库根目录的 `cards/`（桌面版同时生效），重新执行 `npm run build` 并发布即可。手机端下次联网打开会自动拿到新清单，也可以手动点更新按钮拉取。
