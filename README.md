# Model Aggregation

一个本地运行的多模型聚合网页客户端。目标是在不依赖官方网页版的情况下，在自己的电脑上获得接近 ChatGPT 网页端的对话、项目、文件、图片和搜索体验。

## 功能

- 多模型对话：支持 OpenAI 兼容接口，可在同一对话内切换不同模型并保持上下文连贯。
- 思考等级：对 GPT-5 / o 系列模型发送 `reasoning_effort`，支持 `none`、`minimal`、`low`、`medium`、`high`、`xhigh`。
- 模型检测：点击右上角“更新模型”可读取当前 API 下的模型，并逐个测试最小对话能力。
- 项目空间：可创建项目，项目内对话共享压缩后的项目上下文，减少 token 消耗。
- 对话压缩缓存：长对话会保留压缩记忆 + 最近消息，降低跨模型续聊成本。
- 图片生成：生成结果保存到本地 `public/generated-images`，聊天记录只引用本地路径。
- 文件上传：支持图片、文本、代码和 zip 文件，保存到本地 `public/uploads`。
- 近期文件：可复用近期上传文件和生成图片，只引用本地链接，避免重复上传。
- 网页/论文搜索：搜索模式会抓取网页结果；论文类查询会优先聚合 Semantic Scholar、arXiv 和网页结果，再交给当前模型综合解读。
- 数学公式渲染：支持 `$...$`、`$$...$$`、`\(...\)`、`\[...\]` 和 LaTeX 代码块渲染。
- 本地设置：API 地址、API Key、默认模型、图片参数、系统提示词等可在设置里修改。

## 技术栈

- Next.js 16
- React
- TypeScript
- Prisma 7
- SQLite
- OpenAI compatible API

## 快速开始

安装依赖：

```bash
npm install
```

创建本地环境文件：

```bash
copy .env.example .env.local
```

编辑 `.env.local`：

```env
DATABASE_URL="file:./dev.db"
OPENAI_API_KEY="sk-your-key-here"
OPENAI_BASE_URL="https://api.openai.com/v1"
DEFAULT_MODEL="gpt-5.5"
```

初始化数据库：

```bash
npx prisma migrate dev
```

启动开发服务：

```bash
npm run dev
```

打开：

```text
http://127.0.0.1:3000
```

## 配置

配置可以写在 `.env.local`，也可以在网页右上角“设置”中修改。网页设置会保存到本地 SQLite，并优先于 `.env.local` 生效。

支持的环境变量：

```env
DATABASE_URL="file:./dev.db"
OPENAI_API_KEY="sk-your-key-here"
OPENAI_BASE_URL="https://api.openai.com/v1"
DEFAULT_MODEL="gpt-5.5"
```

API Key 不会从设置接口明文返回到前端。设置里 API Key 输入框留空保存时，不会覆盖已有 Key。

## 搜索能力

输入框工具栏切换到“搜索”后可以发起网页搜索。后端会：

1. 判断是否为论文/学术查询。
2. 论文类查询优先检索 Semantic Scholar 和 arXiv。
3. 同时补充 DuckDuckGo 网页结果。
4. 抓取可读网页摘要。
5. 将搜索材料、当前项目上下文和当前对话压缩上下文交给当前模型分析。
6. 输出中文综合结果，包括结论、关键论文/资料解读、相关性判断、后续阅读建议和来源列表。

该功能不需要额外的搜索 API Key。

## 数据位置

- SQLite 数据库：`dev.db`
- Prisma schema：`prisma/schema.prisma`
- 上传文件：`public/uploads`
- 生成图片：`public/generated-images`
- 主页面：`src/app/page.tsx`
- 聊天接口：`src/app/api/chat/stream/route.ts`
- 搜索接口：`src/app/api/search/route.ts`
- 图片接口：`src/app/api/images/generate/route.ts`
- 文件上传接口：`src/app/api/files/upload/route.ts`
- 近期文件接口：`src/app/api/files/recent/route.ts`
- 模型检测接口：`src/app/api/models/route.ts`
- 项目接口：`src/app/api/projects/route.ts`
- 对话缓存：`src/lib/conversation-cache.ts`
- 项目缓存：`src/lib/project-cache.ts`

## 本地文件和隐私

以下内容默认不提交到 Git：

- `.env`
- `.env.local`
- `dev.db`
- `node_modules`
- `.next`
- `public/uploads/*`
- `public/generated-images/*`
- 日志文件
- Prisma 生成客户端 `generated/prisma`

上传到 GitHub 前，请确认没有把真实 API Key 写入 README、源码或 `.env.example`。

## 常用命令

```bash
npm run lint
npm run build
npm run dev
npm run prisma:migrate
npm run prisma:studio
```

## 生产构建

```bash
npm run build
npm run start
```

默认仍然是本地运行方式。如果需要部署到服务器，需要额外处理数据库、文件存储和 API Key 管理。
