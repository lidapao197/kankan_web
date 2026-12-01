// Cloudflare Workers 入口：/api/* 交给 functions 里的处理函数，其余请求走静态资源
// （Pages 流程不需要本文件，functions/ 目录会被自动识别；本文件是为了 Workers 部署）
import { onRequest } from './functions/api/[[path]].js';

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return onRequest({ request, env, params: {}, next: () => env.ASSETS.fetch(request) });
    }
    return env.ASSETS.fetch(request);
  },
};
