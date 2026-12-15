# 球星卡show (CARD_show)

基于 **Electron + Three.js** 打造的 Windows 3D 球星卡桌面展示桌宠，首个示例卡片为 **2021-22 Panini Prizm #320 Scottie Barnes RC 正银折 (Silver Prizm) · PSA MINT 9**。

## 当前功能

- **桌面悬浮桌宠**：无边框透明展示完整 PSA 评级壳正面，支持鼠标拖拽自由摆放（自动记忆位置）、悬停微倾与流光动效；右键菜单支持切换带壳/裸卡、始终置顶、图标大小、重置位置与退出；任务栏托盘常驻快捷控制。
- **屏幕正中 3D PSA 评级砖展示**：
  - 按真实 PSA 评级砖比例与轻薄亚克力壳厚建模，包含上下独立内嵌卡槽、外框台阶棱线、超声波封边微磨砂质感与卡槽定位凸点。
  - 前后独立透明亚克力玻璃反射层，旋转时呈现真实 3D 纵深视差。
  - **正银折光学 Shader**：壳内卡片保持真实球星卡 90° 直角，正面结合银折遮罩实现随角度变化的丝滑彩虹折射（人物清晰自然、边框与几何通道强折射），背面还原真实半哑光纸卡质感。
  - **真实 PSA 正反认证标签**：含正面红框认证信息与背面防伪二维码/条形码，中央银色 PSA 防伪标带细微金属闪光。
- **丝滑拖动旋转**：鼠标按住卡牌自由 360° 拖动旋转（帧率无关阻尼惯性），点击空白处、`ESC` 或再次点击桌宠即可收起（收起后自动停止渲染，零 GPU 占用）。

## 快速启动

1. 安装依赖（国内网络建议配置 Electron 镜像）：

```powershell
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
npm install
```

2. 运行桌宠：

```powershell
npm start
```

或直接双击项目根目录的 `启动桌宠.bat`。

## 目录结构

```text
card-pet/
├── assets/
│   └── app-icon.ico         # 桌面快捷方式图标
├── cards/
│   └── scottie-barnes-prizm-silver/
│       ├── card.json        # 卡片信息、评级壳尺寸与折射材质参数
│       ├── front.png        # 高清正面卡图
│       ├── back.png         # 高清背面卡图
│       ├── foil_mask.png    # 银折折射遮罩图
│       ├── label_front.png  # PSA 正面评级标签
│       ├── label_back.png   # PSA 背面防伪标签
│       ├── slab_front.png   # 完整 PSA 评级壳正面图
│       └── psa-raw/         # 原始 PSA 扫描图备份
├── src/
│   ├── main/                # Electron 主进程、自定义协议与托盘管理
│   └── renderer/
│       ├── pet/             # 桌面悬浮桌宠窗口
│       └── viewer/          # 屏幕居中 Three.js 3D 展示窗口
├── package.json
└── 启动桌宠.bat
```

## 后续规划

- 支持导入多张球星卡，并通过弹窗快速切换当前展示卡片
- 更多平行折射特效（碎冰折 Cracked Ice、金折 Gold、爆裂折 Hyper/Mojo 等）
- 更多保护壳形态（磁吸卡砖 One-Touch、BGS 评级砖等）
