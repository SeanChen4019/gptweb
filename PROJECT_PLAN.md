# GPT Web 项目方案

## 1. 项目目标

开发一个只在本地电脑运行的自用 GPT 网页版客户端，把 CLI 对话体验升级为接近 ChatGPT 网页版的完整交互体验：左侧会话列表，中间聊天区，底部输入框，流式输出，历史记录，多模型选择，文件/图片输入，代码块复制，Markdown 渲染，主题切换和基础设置。

说明：界面和交互会做成“ChatGPT 风格”的高相似体验，但不直接复制 OpenAI 的商标、专有图标、品牌素材或不可授权的 UI 资源。核心目标是复刻使用体验，而不是照搬受保护资产。

## 2. 产品范围

### MVP 版本

- 新建对话、继续对话、删除对话、重命名对话
- 左侧会话历史列表，支持搜索和按时间分组
- 中间聊天主界面，支持用户消息和助手消息
- 底部多行输入框，支持 Enter 发送、Shift+Enter 换行
- OpenAI API 流式输出，实时显示模型回复
- Markdown、代码块、高亮、复制代码
- 停止生成、重新生成、继续生成
- 基础模型选择
- 本地用户设置：API 地址、模型、主题、系统提示词
- 后端保存 API Key，前端不暴露密钥

### 第二阶段

- 文件上传：PDF、TXT、MD、DOCX、代码文件
- 图片输入：支持多模态模型识图
- 对话导出：Markdown、JSON
- 消息编辑后重新生成
- 分支对话：从某条消息 fork 新会话
- 快捷键面板
- 对话 pin、归档、批量删除
- Token/费用估算面板

### 第三阶段

- 联网搜索工具
- 本地知识库和文件检索
- 自定义工具调用
- 本地应用密码锁
- 语音输入/朗读
- PWA 桌面化安装

## 3. 技术选型

推荐栈：

- 前端：Next.js + React + TypeScript
- 样式：Tailwind CSS + Radix UI 或 shadcn/ui
- 后端：Next.js API Routes，和前端一起在本机启动
- 数据库：SQLite，本地文件保存
- ORM：Prisma
- 鉴权：默认不做账号系统，可选本地应用密码锁
- AI 接口：OpenAI Responses API
- 流式协议：Server-Sent Events
- Markdown：react-markdown + remark-gfm + rehype-highlight/shiki
- 文件解析：pdf-parse、mammoth、unstructured 或后续接向量库

理由：

- Next.js 能同时处理前端页面和后端 API，适合快速做出完整产品。
- SQLite 适合个人本地自用，只有一个数据库文件，备份简单。
- Prisma 能让数据库结构清晰，后续如果真要迁移也不费劲。
- Responses API 是 OpenAI 当前推荐的新项目接口，支持多轮、工具、文件、图片和流式能力。

## 4. 系统架构

浏览器只负责 UI 和用户交互，不直接调用 OpenAI。即使项目只在本机运行，也仍然保留一个本地后端代理，因为这样可以避免 API Key 进入浏览器代码和页面存储。

请求链路：

1. 用户在前端输入消息。
2. 前端调用自己的后端 `/api/chat/stream`。
3. 本地后端读取 SQLite 中的历史消息和用户设置。
4. 本地后端用 `.env.local` 中的 `OPENAI_API_KEY` 请求 OpenAI。
5. 后端把 OpenAI 的流式事件转成前端可消费的 SSE。
6. 前端逐字/逐块渲染助手回复。
7. 回复完成后，后端保存完整消息和响应元数据。

密钥规则：

- API Key 只存在本机 `.env.local` 或后续的本地加密配置中。
- 不写入前端代码、不进入浏览器 localStorage、不提交到 Git。
- 不需要公网服务器，不需要域名，不需要云数据库。

## 5. 数据模型

核心表：

- `Conversation`：会话 id、标题、创建时间、更新时间、归档状态、置顶状态
- `Message`：消息 id、会话 id、角色、内容、状态、创建时间、模型、token 使用量
- `Attachment`：附件 id、消息 id、文件名、MIME、路径、解析文本、大小
- `Setting`：默认模型、主题、系统提示词、接口配置
- `ApiRequestLog`：请求 id、模型、耗时、状态、错误、token/费用信息

第一版可以只实现 `Conversation`、`Message`、`Setting`，附件和日志第二阶段补。

## 6. UI 方案

页面结构：

- 左栏：新建对话、搜索、历史列表、设置入口
- 主区顶部：当前会话标题、模型选择、更多操作
- 主区中部：消息流，支持 Markdown、代码块、复制、重新生成
- 主区底部：输入框、附件按钮、发送/停止按钮
- 设置弹窗：模型、系统提示词、主题、API 配置、数据管理

交互目标：

- 回答开始前显示轻量 loading 状态
- 流式输出期间按钮从“发送”变为“停止”
- 用户可以在生成中滚动历史，底部提供回到底部按钮
- 代码块右上角有复制按钮
- 空会话首页直接聚焦输入框，不做营销落地页

视觉方向：

- 采用低干扰、工作台式界面
- 支持浅色/深色主题
- 8px 左右圆角，减少夸张卡片和装饰
- 移动端左栏改为抽屉，输入框固定底部

## 7. 后端接口

第一版接口：

- `POST /api/conversations` 创建会话
- `GET /api/conversations` 获取会话列表
- `GET /api/conversations/:id` 获取会话详情
- `PATCH /api/conversations/:id` 重命名、置顶、归档
- `DELETE /api/conversations/:id` 删除会话
- `POST /api/chat/stream` 发送消息并流式返回
- `POST /api/chat/stop` 停止生成
- `GET /api/settings` 获取设置
- `PATCH /api/settings` 更新设置

`/api/chat/stream` 是核心接口，需要处理：

- 创建用户消息
- 拼接历史上下文
- 调用 OpenAI Responses API
- 转发流式事件
- 处理中断、失败、超时
- 保存最终助手消息

## 8. 开发阶段

### 阶段 1：项目骨架

- 初始化 Next.js、TypeScript、Tailwind
- 配置 ESLint、Prettier
- 接入 Prisma 和 SQLite
- 完成基础布局
- 建立 `.env.example`

### 阶段 2：聊天闭环

- 实现会话 CRUD
- 实现消息列表
- 实现输入框和发送逻辑
- 接入 OpenAI Responses API
- 实现 SSE 流式渲染
- 保存历史消息

### 阶段 3：体验补齐

- Markdown 渲染
- 代码高亮和复制
- 停止生成、重新生成
- 模型选择和系统提示词
- 设置弹窗
- 深色模式

### 阶段 4：高级能力

- 文件上传和解析
- 图片输入
- 对话导出
- 搜索历史
- 本地知识库

## 9. 质量标准

- API Key 不出现在前端 bundle、localStorage 或日志中
- 刷新页面后会话和消息完整恢复
- 流式输出不卡 UI
- 生成失败时保留用户输入并显示可重试错误
- 移动端 390px 宽度可用，桌面端 1440px 宽度布局稳定
- 代码块、表格、列表、引用、数学表达式后续逐步支持
- 每个核心接口有基本错误处理

## 10. 测试方案

- 单元测试：消息格式转换、设置读取、错误处理
- 集成测试：会话 CRUD、聊天流式接口
- UI 测试：新建会话、发送消息、停止生成、重命名、删除
- 浏览器验证：桌面和移动视口截图检查
- 手动验收：用真实 OpenAI API Key 完成一次完整多轮对话

## 11. 本地运行方案

本地自用是唯一目标：

- `npm run dev`
- 浏览器打开 `http://localhost:3000`
- SQLite 数据库放在项目目录的 `prisma/dev.db`，或后续迁到用户数据目录
- `.env.local` 保存 `OPENAI_API_KEY`
- 不配置公网访问
- 不配置 Docker、Nginx、HTTPS、PostgreSQL
- 后续如果想做成桌面应用，可以用 Tauri 或 Electron 包一层

## 12. 风险和取舍

- 完全一比一复制 ChatGPT 网页版可能涉及品牌和版权问题，因此项目应复刻体验而不是复制资产。
- OpenAI API 会产生费用，必须加请求日志、错误提示和可选限额。
- 文件和知识库会显著增加复杂度，建议第二阶段再做。
- 多用户、权限和团队共享不纳入第一版，项目按单用户本地自用设计。
- 浏览器端不能保存 OpenAI API Key，否则有泄露和盗刷风险。

## 13. 第一版验收标准

第一版完成后应满足：

- 打开网页后可以新建会话
- 可以输入问题并获得流式回复
- 刷新页面后历史会话仍在
- 可以切换模型和系统提示词
- 可以停止生成、重新生成
- 可以复制 Markdown 代码块
- API Key 只在服务端使用
- 本地开发环境一条命令启动

## 14. 官方依据

- OpenAI Responses API 文档：`https://platform.openai.com/docs/api-reference/responses`
- OpenAI 流式输出文档：`https://platform.openai.com/docs/guides/streaming-responses`
- OpenAI 迁移到 Responses API 指南：`https://platform.openai.com/docs/guides/migrate-to-responses`
- OpenAI API Key 安全建议：`https://help.openai.com/en/articles/5112595-best-practices-for-api-key-safety`
