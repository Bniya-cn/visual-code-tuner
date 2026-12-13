# Visual Code Tuner · 点选页面，让 Agent 帮你改样式

在 React / Vue 示例里点选真实元素，用自然语言描述想要的变化，切换不同方案，然后决定是否写回本机源码。也可以直接改样式、编辑静态文本、检查复用范围和撤销最近一次写入。

![Vue 页面点选与 Agent 配色建议](docs/preview.png)

## 先试一次，不需要安装浏览器扩展

使用 Node.js 22.12+ 和 pnpm。建议先在示例或可回退的本地分支中操作。需要 AI 建议时，请先安装并登录支持所选模型的 Codex CLI，在当前终端确认 `codex --version` 可用。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
VCT_AGENT=codex pnpm dev:react --host 127.0.0.1
# 或 VCT_AGENT=codex pnpm dev:vue --host 127.0.0.1
```

1. 打开终端打印的本机地址。点右下角「点选调优」，再点页面主标题。
2. 输入「让标题更醒目，分别给我 36px 和 42px 两种字号」，点击「请 Agent 优化」。选择一个方案会在原页面预览；也能重置或切换目标。
3. 在面板下方查看改动范围和差异，点击「写入源码并核验」才写入磁盘。核对热更新结果，试试「撤回源码修改」。只保留当前会话的撤回记录，若文件另有变更会拒绝覆盖。
4. 关闭面板后恢复页面正常点击。省略 `VCT_AGENT=codex` 即可使用手动模式。

## Agent 接入和可选图片

- 默认示例只在显式启用时从本机以只读模式调用 Codex CLI（`gpt-6.3-astra`，high）。更换服务可向 `vctPlugin({agent})` 传入自定义 [DesignAgent](packages/vite-plugin/src/agent.ts)。私有工作区包需在这个 monorepo 内先构建，不是已发布的 npm 包。
- 开发页面通过同源请求和每次启动的令牌接收进度与结果。请求包含你的描述、标签名、六项样式和生图开关，不包含整页 HTML、页面文字、源码、图片或项目路径。只在可信的本地开发页面启用；该页面的脚本也可调用开发服务。模型调用可能消耗额度。
- 可调建议限于文字颜色、背景色、字号、字重、上内边距和圆角，每个方案一次预览一个属性。切换元素或关闭面板会中止当前请求。现有源码回写器只处理能够确定定位的修改。
- 需要生图时，可让自己的 Agent 提供 `image(request,signal)`，返回 PNG data URL。示例另提供 [OpenAI Images 接法](fixtures/provider.ts)：在启动 Vite 的服务端进程中提供 `OPENAI_API_KEY` 并显式设置 `VCT_IMAGE_MODEL` 为账号支持的图片模型。仅勾选「生图预览」才调用，可能单独计费。图片依照描述和所选样式生成，是概念图，不能代替原页预览。未配置或生成失败时仍可使用 CSS 方案。
- React 和 Vue 的演示入口只在开发态载入。生产构建不注入工具栏和本地写回接口。

## 扩展与手动验证

### 1. 构建全工作区与 Chrome 扩展
```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pnpm typecheck
pnpm test
pnpm build:fixtures
```

### 2. 在 Chrome 中加载扩展（零配置试用任意页面）
1. 打开 `chrome://extensions`，开启右上角 **开发者模式**；
2. 点击 **加载已解压的扩展程序**，选择目录：`packages/extension/dist`；
3. 在任意页面点击扩展图标即可开启/关闭 `<vct-root>` 隔离画布，先试用微调并查看同页组件复用范围。

### 3. 启动内置双框架验收夹具（验证源码直写与真生效核验）
```bash
# 终端 1：React 18 + Router + Vite 夹具 (http://localhost:5173)
pnpm dev:react

# 终端 2：Vue 3 + Router + Vite 夹具 (http://localhost:5174)
pnpm dev:vue
```
在能解析工作区包的 Vite 项目中，注册开发态插件后，使用扩展或参考 [示例启动器](fixtures/launch.ts) 挂载面板：
```ts
import { vctPlugin } from '@vct/vite-plugin';

export default defineConfig({
  plugins: [vctPlugin(), /* react() or vue() */]
});
```
