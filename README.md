# kankan · 影视导航

本地 Node 网站，浅色影视导航界面（海报卡片、日夜主题），数据来自 TMDB。

## 启动

首次使用把 TMDB 密钥写入 `data/tmdbkey.txt`（一行纯文本，`data/` 不入库），然后：

```bash
npm install
npm start                   # 等价于 node server.js，或双击 start.bat
```

端口写死在 `server.js` 顶部（当前 9004），启动后访问 **http://127.0.0.1:9004**。

## Cloudflare 部署

仓库内置两种接入方式，任选其一：

- **Workers（新版面板 Connect to Git 的默认流程）**：`wrangler.jsonc` 已配好静态目录（`public/`）与路由，`worker.js` 把 `/api/*` 接到 `functions/` 的处理函数；Build command 留空，Deploy command 用 `npx wrangler deploy`
- **Pages**：构建输出目录填 `public`，`functions/` 目录会被自动识别

两种方式都需要在环境变量里加 `TMDB_API_KEY`（Secret）。SPA 深链回退**不要**用 `_redirects` 兜底：Workers 里 `/* → /` 会把 css/js 等静态资源一起重写成首页（页面丢样式），深链交给 `wrangler.jsonc` 的 `not_found_handling: single-page-application` 即可。若改用经典 Pages 流程，才需要自行添加 `/* /index.html 200`（Pages 对静态资源有优先匹配，不受此影响）。

CF 版与本地版的差异：无磁盘，详情/海报本地缓存与日志文件不可用（改用内存缓存和 CF 日志）；`/api/settings` 仅保存在当前 isolate，回收后恢复默认；`start.bat`、`server.js` 仅供本地使用。

## 页面

单页应用，入口统一为 `public/index.html`，前端 History 路由切换视图。

| 路由 | 说明 |
| --- | --- |
| `/` | 首页：大海报轮播 + 今日热门 + 本周趋势 |
| `/wall` | 全球影剧：最新 / 即将上映 / 动画 |
| `/hua` | 华语片库：按平台看最新首播 |
| `/favorites` | 收藏（电影 / 电视 / 动画） |
| `/pan` | 网盘搜索：默认玩偶资源浏览墙，搜索后切换盘搜/觅搜结果 |
| `/search?q=关键词&page=1` | 片名搜索 + 分页 |
| `/movie/:id`、`/tv/:id` | 详情：海报 + 信息 + 演职员 + 剧照 |

## 接口

统一返回 `{ code, msg, data }`，`code === 0` 为成功。**所有 `/api/*` 一律 HTTP 200**，成败只看 `code`。

| 路径 | 说明 |
| --- | --- |
| `GET /api/home/hot`、`/api/home/week` | 今日热门 / 本周趋势 |
| `GET /api/latest`、`/api/upcoming`、`/api/anime` | 最新 / 即将上映 / 动画 |
| `GET /api/platform/tv?network=&page=` | 平台剧集 |
| `GET /api/movie/:id`、`/api/detail/:type/:id` | 影片详情 |
| `GET /api/search?q=&page=` | 搜索 |
| `GET /api/pan/search?q=` | 网盘搜索（`engine=mipan` 默认 / `pan`） |
| `GET /api/wogg/list?site=&cat=&page=` | 资源站分类页 HTML（站点白名单 + 多域名故障切换，前端解析出海报浏览墙） |
| `GET /api/wogg/detail?site=&path=` | 资源站详情页 HTML（站内相对路径白名单，前端解析出网盘链接列表） |
| `GET/POST /api/settings` | 网盘搜索源配置（存 `data/settings.json`） |
| `GET /api/img?url=` | 图片代理（仅 `image.tmdb.org`） |

错误码：`1001` 上游失败 / 超时，`1002` 上游结构异常，`1003` 缺少密钥，`1004` 资源不存在，`1005` 参数不合法，`1099` 内部错误。

## 关键说明

- 上游超时 10 秒、失败重试 1 次；首页数据走内存缓存（10 分钟），并发同 key 只打一次上游。
- 自动探测系统代理（`HTTPS_PROXY` 环境变量优先，Windows 读注册表），需要代理的网络里也能访问 TMDB。
- 剧照接口不传 `language`，否则中文条目基本查不到；未上映影片评分为空属正常。
- 开发期策略：HTML `no-cache`，css/js `max-age=0` 强制校验，改完刷新即生效。
- `data/`、`log/` 均不入库（TMDB 密钥在 `data/tmdbkey.txt`）。
- 本产品使用 TMDB API，但未经 TMDB 认可或认证。

## 目录

```
server.js           入口：静态服务 + 图片代理 + listen
start.bat           GBK 编码启动脚本
worker.js           Cloudflare Workers 入口（Pages 部署不需要）
wrangler.jsonc      Workers 部署配置（静态目录 / SPA 回退）
functions/
  api/[[path]].js   Cloudflare Pages Functions：接管 /api/*（无 Node 依赖）
lib/
  config.js         全局配置（读取 data/tmdbkey.txt）
  api.js            路由
  tmdb.js           TMDB 数据层与字段规范化
  pan.js            网盘搜索
  posters.js        高清海报本地缓存（data/posters）
  settings.js       网盘搜索源设置
  http.js           undici 请求封装
  cache.js          TTL + 单飞缓存
  response.js       统一响应体
  log.js            按天日志
public/
  index.html        唯一入口
  css/base.css      设计变量与基类
  css/style.css     业务样式
  js/api.js         请求封装、DOM 工具、收藏
  js/render.js      海报卡 / 空状态
  js/app.js         History 路由
  js/detail.js      详情视图
  js/views/         各页面视图模块
  assets/icons.svg  图标集
```
