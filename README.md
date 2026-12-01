# kankan · 影视导航

本地 Node 网站，浅色影视导航界面（海报卡片、日夜主题），数据来自 TMDB。

## 启动

```bash
cp .env.example .env        # Windows: copy .env.example .env
# 编辑 .env，填入 TMDB_API_KEY
npm install
npm start                   # 或双击 start.bat
```

启动后访问 **http://127.0.0.1:9000**（端口在 `.env` 的 `PORT` 中配置）。`npm start` 会通过 `--env-file-if-exists=.env` 加载环境变量；直接 `node server.js` 不会读 `.env`，接口会报 `1003 缺少 TMDB 密钥`。

## Cloudflare Pages 部署（可选）

1. 仓库推到 GitHub，CF 面板 Workers & Pages → Pages → Connect to Git 选仓库
2. 构建配置：Framework 选 None，Build command 留空，输出目录填 `public`（`functions/` 目录会被自动识别）
3. 环境变量加 `TMDB_API_KEY`（Secret），不需要 `PORT`
4. 部署后访问分配的域名即可；`functions/api/[[path]].js` 接管 `/api/*`，`public/_redirects` 负责 SPA 深链回退

CF 版与本地版的差异：无磁盘，详情/海报本地缓存与日志文件不可用（改用内存缓存和 CF 日志）；`/api/settings` 仅保存在当前 isolate，回收后恢复默认；`start.bat`、`server.js` 仅供本地使用，不影响 CF 部署。

## 页面

单页应用，入口统一为 `public/index.html`，前端 History 路由切换视图。

| 路由 | 说明 |
| --- | --- |
| `/` | 首页：大海报轮播 + 今日热门 + 本周趋势 |
| `/wall` | 全球影剧：最新 / 即将上映 / 动画 |
| `/hua` | 华语片库：按平台看最新首播 |
| `/favorites` | 收藏（电影 / 电视 / 动画） |
| `/pan` | 网盘搜索 |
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
| `GET/POST /api/settings` | 网盘搜索源配置（存 `data/settings.json`） |
| `GET /api/img?url=` | 图片代理（仅 `image.tmdb.org`） |

错误码：`1001` 上游失败 / 超时，`1002` 上游结构异常，`1003` 缺少密钥，`1004` 资源不存在，`1005` 参数不合法，`1099` 内部错误。

## 关键说明

- 上游超时 10 秒、失败重试 1 次；首页数据走内存缓存（10 分钟），并发同 key 只打一次上游。
- 自动探测系统代理（`HTTPS_PROXY` 环境变量优先，Windows 读注册表），需要代理的网络里也能访问 TMDB。
- 剧照接口不传 `language`，否则中文条目基本查不到；未上映影片评分为空属正常。
- 开发期策略：HTML `no-cache`，css/js `max-age=0` 强制校验，改完刷新即生效。
- `.env`、`data/`、`log/` 均不入库。
- 本产品使用 TMDB API，但未经 TMDB 认可或认证。

## 目录

```
server.js           入口：静态服务 + 图片代理 + listen
start.bat           GBK 编码启动脚本
functions/
  api/[[path]].js   Cloudflare Pages Functions：接管 /api/*（无 Node 依赖）
lib/
  config.js         环境变量与配置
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
  _redirects        SPA 深链回退（CF Pages 用）
  css/base.css      设计变量与基类
  css/style.css     业务样式
  js/api.js         请求封装、DOM 工具、收藏
  js/render.js      海报卡 / 空状态
  js/app.js         History 路由
  js/detail.js      详情视图
  js/views/         各页面视图模块
  assets/icons.svg  图标集
```
