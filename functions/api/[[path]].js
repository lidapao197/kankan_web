'use strict';

/**
 * Cloudflare Pages Function：接管 /api/*，与本地 Express 版（lib/）行为对齐。
 * 约定不变：一律 HTTP 200 + { code, msg, data }；/api/img 返回图片二进制。
 * 与本地版的差异：无磁盘（详情/海报缓存改为内存 TTL，设置仅存当前 isolate），
 * 日志走 console（CF 面板可见），无需代理探测。
 */

/* ---------------- 常量 ---------------- */

const CODES = {
  OK: 0,
  UPSTREAM: 1001,
  UPSTREAM_PARSE: 1002,
  NO_KEY: 1003,
  NOT_FOUND: 1004,
  BAD_REQUEST: 1005,
  INTERNAL: 1099,
};

const TMDB = {
  baseUrl: 'https://api.themoviedb.org/3',
  imageBase: 'https://image.tmdb.org/t/p',
  language: 'zh-CN',
  userAgent: 'kankan-web/1.0 (+cloudflare)',
};

const IMAGE_SIZES = { poster: 'w500', backdrop: 'w1280', hero: 'original', still: 'w300', profile: 'w185' };
const IMAGE_HOST = /(^|\.)image\.tmdb\.org$/i;

const HTTP_TIMEOUT_MS = 10_000;
const HTTP_RETRIES = 1;
const LIST_TTL_MS = 10 * 60 * 1000;

/* 最新/即将榜单的地区过滤：日韩美 + 华语 + 英国，压掉印度/土耳其等高产地区小片霸屏 */
const ORIGIN_FILTER = 'US|JP|KR|TW|HK|GB';
/* 分类互斥：电影行排除动画/纪录片；剧集行排除动画/纪录片/新闻/真人秀/脱口秀；
   动画行（剧集+电影合并）排除纪录片/新闻/真人秀/脱口秀 */
const MOVIE_EXCLUDE = '16|99';
const TV_EXCLUDE = '16|99|10763|10764|10767';
const ANIME_EXCLUDE = '99|10763|10764|10767';

const PAN = {
  baseUrl: 'https://so.252035.xyz',
  mipanOrigin: 'https://www.mipan.so',
  // 上游拦截非浏览器 UA，必须独立指定
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  cacheTtlMs: 5 * 60 * 1000,
  limit: 60,
  // CF 单请求时长有限，比本地的 30s 略收紧
  timeoutMs: 25_000,
  mipanTimeoutMs: 12_000,
};

const WOGG = {
  timeoutMs: 8_000,
  sites: [
    {
      id: 'wanou', name: '玩偶',
      domains: ['https://www.wogg.net', 'https://woggpan.888484.xyz', 'https://www.wogg.live', 'http://woggpan.333232.xyz'],
      categoryUrl: '/vodshow/{cat}--------{page}---.html',
      cats: ['44', '1', '2', '3', '4', '5', '6', '46'],
    },
    {
      id: 'muou', name: '木偶',
      domains: ['https://666.666291.xyz', 'https://123.666291.xyz'],
      categoryUrl: '/index.php/vod/show/id/{cat}/page/{page}.html',
      cats: ['25', '1', '2', '3', '4', '29', '30'],
    },
    {
      id: 'duoduo', name: '多多',
      domains: ['https://tv.214521.xyz', 'https://tv.yydsys.cc', 'https://pan.yydsys.de', 'https://yydsys.de5.net'],
      categoryUrl: '/index.php/vod/show/id/{cat}/page/{page}.html',
      cats: ['1', '2', '3', '4', '5', '20'],
    },
    {
      id: 'huban', name: '虎斑',
      domains: ['http://xhban.xyz', 'http://38.76.197.172:16969'],
      categoryUrl: '/index.php/vod/show/id/{cat}/page/{page}.html',
      cats: ['6', '1', '2', '3', '4', '5'],
    },
    {
      id: 'shandian', name: '闪电',
      domains: ['http://sd.sduc.site', 'http://shandian.blog'],
      categoryUrl: '/index.php/vod/show/id/{cat}/page/{page}.html',
      cats: ['1', '2', '3', '4', '30'],
    },
  ],
};

/* ---------------- 响应与日志 ---------------- */

let TMDB_KEY = '';

function ok(data, msg = 'ok') {
  return { code: CODES.OK, msg, data: data ?? null };
}

function fail(code, msg, data = null) {
  return { code, msg, data };
}

function json(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' },
  });
}

function safeUrl(url) {
  return String(url).replace(/([?&]api_key=)[^&]*/gi, '$1***');
}

/* ---------------- 上游请求 ---------------- */

async function fetchWithTimeout(url, init = {}, timeoutMs = HTTP_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** 统一 { ok, data } / { ok:false, code, msg }，超时与失败重试收敛在这里 */
async function fetchJson(url, init = {}) {
  const retries = Number.isFinite(Number(init.retries)) ? Number(init.retries) : HTTP_RETRIES;
  const attempts = Math.max(0, retries) + 1;
  const timeoutMs = Number(init.timeoutMs) > 0 ? Number(init.timeoutMs) : HTTP_TIMEOUT_MS;
  let lastMsg = '上游请求失败';

  for (let i = 0; i < attempts; i += 1) {
    try {
      const res = await fetchWithTimeout(url, {
        method: init.method || 'GET',
        headers: {
          'user-agent': TMDB.userAgent,
          accept: 'application/json',
          ...(init.headers || {}),
        },
        body: init.body,
      }, timeoutMs);
      const text = await res.text();
      if (res.status < 200 || res.status >= 300) {
        lastMsg = `上游返回 ${res.status}`;
        console.warn(`upstream status ${res.status} url=${safeUrl(url)}`);
        if (res.status === 404) return { ok: false, code: CODES.NOT_FOUND, msg: '上游没有这个资源' };
        if (res.status === 401 || res.status === 403) {
          return { ok: false, code: CODES.UPSTREAM, msg: '数据源鉴权失败，请检查密钥' };
        }
        continue;
      }
      try {
        return { ok: true, data: JSON.parse(text) };
      } catch {
        console.error(`upstream json parse failed url=${safeUrl(url)}`);
        return { ok: false, code: CODES.UPSTREAM_PARSE, msg: '上游返回的不是有效数据' };
      }
    } catch (err) {
      const aborted = err?.name === 'AbortError' || /abort/i.test(String(err?.message || ''));
      lastMsg = aborted ? '数据源请求超时' : '数据源连接失败';
      console.warn(`upstream ${aborted ? 'timeout' : 'error'} url=${safeUrl(url)} msg=${err?.message || err}`);
    }
  }

  return { ok: false, code: CODES.UPSTREAM, msg: lastMsg };
}

/** 玩偶站分类页：以浏览器身份取 HTML 文本；失败收敛为 { ok:false, code, msg } */
async function fetchHtml(url, headers = {}, timeoutMs = WOGG.timeoutMs) {
  try {
    const res = await fetchWithTimeout(url, {
      headers: {
        'user-agent': PAN.userAgent,
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'zh-CN,zh;q=0.9',
        ...headers,
      },
    }, timeoutMs);
    if (!res.ok) return { ok: false, code: CODES.UPSTREAM, msg: `上游返回 ${res.status}` };
    return { ok: true, data: await res.text() };
  } catch (err) {
    const aborted = err?.name === 'AbortError' || /abort/i.test(String(err?.message || ''));
    return { ok: false, code: CODES.UPSTREAM, msg: aborted ? '数据源请求超时' : '数据源连接失败' };
  }
}

/* ---------------- 内存缓存（TTL + 单飞，isolate 级） ---------------- */const store = new Map();

function cacheGet(key) {
  const hit = store.get(key);
  if (!hit) return null;
  if (hit.expireAt <= Date.now()) {
    store.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value, ttlMs) {
  store.set(key, { value, expireAt: Date.now() + Math.max(1000, ttlMs) });
}

async function cacheWrap(key, ttlMs, loader) {
  const cached = cacheGet(key);
  if (cached) return cached;

  const inflight = store.get(`${key}::inflight`);
  if (inflight) return inflight.value;

  const promise = Promise.resolve()
    .then(loader)
    .finally(() => store.delete(`${key}::inflight`));
  store.set(`${key}::inflight`, { value: promise });

  const value = await promise;
  cacheSet(key, value, ttlMs);
  return value;
}

/* ---------------- TMDB 数据层 ---------------- */

function clampLimit(raw, fallback, min = 1, max = 20) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function imgProxy(url) {
  const u = String(url || '');
  if (!u || u.startsWith('/api/img')) return u;
  return `/api/img?url=${encodeURIComponent(u)}`;
}

function imageUrl(filePath, size = IMAGE_SIZES.poster) {
  if (!filePath) return '';
  return imgProxy(`${TMDB.imageBase}/${size}${filePath}`);
}

const regionNames = (() => {
  try { return new Intl.DisplayNames(['zh-CN'], { type: 'region' }); } catch { return null; }
})();

function regionLabel(code, fallback) {
  const iso = String(code || '').trim();
  if (iso && regionNames) {
    try {
      const label = regionNames.of(iso);
      if (label && label !== iso) return label;
    } catch { /* 非法地区码忽略 */ }
  }
  return String(fallback || iso || '').trim();
}

function buildUrl(pathname, params = {}) {
  const url = new URL(`${TMDB.baseUrl}${pathname}`);
  url.searchParams.set('api_key', TMDB_KEY);
  // language 传 null 表示不限制语言（images 接口用，否则中文条目基本拿不到图）
  if (params.language !== null) {
    url.searchParams.set('language', params.language || TMDB.language);
  }
  for (const [key, value] of Object.entries(params)) {
    if (key === 'language') continue;
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function normalizeMovie(item, mediaType) {
  if (!item || typeof item !== 'object') return null;
  const id = Number(item.id) || 0;
  if (!id) return null;
  const date = String(item.release_date || item.first_air_date || '');
  return {
    id,
    title: item.title || item.name || item.original_title || item.original_name || '未命名',
    originalTitle: item.original_title || item.original_name || '',
    overview: item.overview || '',
    year: date ? date.slice(0, 4) : '',
    releaseDate: date,
    score: Number(item.vote_average || 0),
    votes: Number(item.vote_count || 0),
    popularity: Number(item.popularity || 0),
    language: item.original_language || '',
    adult: Boolean(item.adult),
    poster: imageUrl(item.poster_path, IMAGE_SIZES.poster),
    backdrop: imageUrl(item.backdrop_path, IMAGE_SIZES.backdrop),
    genreIds: Array.isArray(item.genre_ids) ? item.genre_ids : [],
    mediaType: mediaType || item.media_type || (item.name !== undefined ? 'tv' : 'movie'),
  };
}

function normalizeList(payload, limit, mediaType) {
  const results = Array.isArray(payload?.results) ? payload.results : [];
  const list = results.map((x) => normalizeMovie(x, mediaType)).filter(Boolean);
  return typeof limit === 'number' ? list.slice(0, limit) : list;
}

async function call(pathname, params) {
  if (!TMDB_KEY) {
    return { ok: false, code: CODES.NO_KEY, msg: '缺少 TMDB 密钥，请在 Pages 环境变量中设置 TMDB_API_KEY' };
  }
  const res = await fetchJson(buildUrl(pathname, params));
  if (!res.ok) return res;
  return { ok: true, data: res.data };
}

async function getTrendingToday(limit) {
  const res = await call('/trending/movie/day');
  if (!res.ok) return res;
  return { ok: true, data: normalizeList(res.data, limit, 'movie') };
}

async function getTrendingWeek(limit) {
  const res = await call('/trending/movie/week');
  if (!res.ok) return res;
  return { ok: true, data: normalizeList(res.data, limit) };
}

async function getImages(movieId, mediaType = 'movie') {
  const id = Number(movieId);
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, code: CODES.BAD_REQUEST, msg: '影片 id 不合法' };
  }
  const endpoint = mediaType === 'tv' ? 'tv' : 'movie';
  const res = await fetchJson(buildUrl(`/${endpoint}/${id}/images`, { language: null }));
  if (!res.ok) return res;
  const list = Array.isArray(res.data?.backdrops) ? res.data.backdrops : [];
  return { ok: true, data: list };
}

async function getMovieDetail(movieId, mediaType = 'movie') {
  const type = mediaType === 'tv' ? 'tv' : 'movie';
  const id = Number(movieId);
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, code: CODES.BAD_REQUEST, msg: '影片 id 不合法' };
  }

  const res = await call(`/${type}/${id}`, { append_to_response: 'credits,images' });
  if (!res.ok) return res;

  const raw = res.data || {};
  const backdropPath = String(raw?.backdrop_path || '');

  // append 出来的 images 会按 language 过滤，中文条目常常是空的，单独再取一次全语言
  let backdropList = Array.isArray(raw?.images?.backdrops) ? raw.images.backdrops : [];
  if (backdropList.length === 0) {
    const fullImages = await getImages(id, type);
    if (fullImages.ok) backdropList = fullImages.data;
  }

  // 轮换大海报：主图在前，其余只收宽 ≥1920 的高清原图，非高清不参与轮换
  const HD_MIN_WIDTH = 1920;
  const heroImages = [];
  const seenFiles = new Set();
  const widthOf = new Map(backdropList.map((img) => [String(img?.file_path || ''), Number(img?.width || 0)]));
  if (backdropPath) {
    seenFiles.add(backdropPath);
    const mainWidth = widthOf.get(backdropPath) || 0;
    if (!mainWidth || mainWidth >= HD_MIN_WIDTH) heroImages.push(imageUrl(backdropPath, IMAGE_SIZES.hero));
  }
  backdropList.forEach((img) => {
    const fp = String(img?.file_path || '');
    if (!fp || seenFiles.has(fp)) return;
    if (Number(img?.width || 0) < HD_MIN_WIDTH) return;
    seenFiles.add(fp);
    heroImages.push(imageUrl(fp, IMAGE_SIZES.hero));
  });
  heroImages.length = Math.min(heroImages.length, 12);

  const movie = normalizeMovie(raw, type);
  if (!movie) return { ok: false, code: CODES.UPSTREAM_PARSE, msg: '上游返回的影片数据为空' };

  const cast = Array.isArray(raw?.credits?.cast) ? raw.credits.cast.slice(0, 8) : [];
  const crew = Array.isArray(raw?.credits?.crew) ? raw.credits.crew : [];
  const jobs = ['Director', 'Screenplay', 'Writer'];
  const directorList = crew
    .filter((p) => jobs.includes(String(p?.job || '')))
    .slice(0, 3)
    .map((p) => ({ name: p?.name || '', photo: imageUrl(p?.profile_path, IMAGE_SIZES.profile) }))
    .filter((p) => p.name);
  const directors = directorList.map((p) => p.name);

  const genres = Array.isArray(raw?.genres) ? raw.genres.map((g) => g?.name).filter(Boolean) : [];
  const runtime = Number(raw?.runtime || 0);
  const countryList = Array.isArray(raw?.production_countries) ? raw.production_countries : [];
  const originList = Array.isArray(raw?.origin_country) ? raw.origin_country : [];
  const regions = Array.from(new Set([
    ...countryList.map((c) => regionLabel(c?.iso_3166_1, c?.name)),
    ...originList.map((code) => regionLabel(code)),
  ].filter(Boolean))).slice(0, 3);

  const data = {
    ...movie,
    runtime,
    genres,
    regions,
    directors,
    directorList,
    tagline: raw?.tagline || '',
    status: raw?.status || '',
    episodes: type === 'tv' ? Number(raw?.number_of_episodes || 0) : 0,
    seasons: type === 'tv' ? Number(raw?.number_of_seasons || 0) : 0,
    inProduction: type === 'tv' ? Boolean(raw?.in_production) : false,
    homepage: raw?.homepage || '',
    mediaType: type,
    // CF 版无本地海报缓存，前端会回退 backdrop（w1280）
    posterHd: '',
    heroImages,
    cast: cast.map((p) => ({
      id: p?.id || 0,
      name: p?.name || '',
      character: p?.character || '',
      photo: imageUrl(p?.profile_path, IMAGE_SIZES.profile),
    })),
    stills: backdropList.slice(0, 6).map((img) => imageUrl(img?.file_path, IMAGE_SIZES.backdrop)),
  };

  return { ok: true, data };
}

/* ---------- 简繁转换（搜索兜底）：数据源 OpenCC，取首选字；TMDB 标题按字面匹配，简体搜不到繁体标题 ---------- */

const S2T_FROM = '㐷㐹㐽㑇㑈㑔㑩㓥㓰㔉㖊㖞㘎㚯㛀㛣㛤㟆㟥㡎㤘㤽㥪㧏㧐㧑㧟㧰㨫㭎㭏㭤㭴㱩㱮㲿㳔㳕㳠㳡㳽㴋㶉㶶㶽㺍㻅䀥䁖䂵䃅䅉䅟䇲䉤䌶䌷䌸䌹䌺䌻䌼䌽䌾䌿䍀䍁䍠䎬䏝䓓䓕䓖䓨䗖䙌䙓䜣䜤䜧䜩䝙䞍䞐䟢䥺䥽䥾䦂䦃䦅䦆䦶䦷䩄䯄䯅䲝䲟䲠䲡䲢䲣䴓䴔䴕䴖䴗䴘䴙䶮万与丑专业丛东丝丢两严丧个丰临为丽举么义乌乐乔习乡书买乱争于亏云亘亚产亩亲亵亸亿仅仆从仑仓仪们价众优伙会伛伞伟传伡伣伤伥伦伧伪伫体余佣佥侠侣侥侦侧侨侩侪侬侭俣俦俨俩俪俫俭债倾偬偻偾偿傤傥傧储傩儿兑兖党兰关兴兹养兽冁内冈册写军农冯冲决况冻净凄准凉减凑凛几凤凫凭凯凶击凿刍划刘则刚创删别刬刭刹刽刾刿剀剂剐剑剥剧劝办务劢动励劲劳势勋勚匀匦匮区医华协单卖占卢卤卧卫却卺厂厅历厉压厌厍厐厕厘厢厣厦厨厩厮县叁参叆叇双发变叙叠台叶号叹叽吁吃后吓吕吗吨听启吴呐呒呓呕呖呗员呙呛呜咏咙咛咝咤咨咸响哑哒哓哔哕哗哙哜哝哟唇唛唝唠唡唢唤啧啬啭啮啯啰啴啸喷喽喾嗫嗳嘘嘤嘱噜嚣团园囱围囵国图圆圣圹场坏块坚坛坜坝坞坟坠垄垅垆垒垦垩垫垭垯垱垲垴埘埙埚堑堕塆墙壮声壳壶壸处备复够头夸夹夺奁奂奋奖奥妆妇妈妩妪妫姗姹娄娅娆娇娈娱娲娴婳婴婵婶媪媭嫒嫔嫱嬷孙学孪宁宝实宠审宪宫宽宾寝对寻导寿将尔尘尝尧尴尸尽层屃屉届属屡屦屿岁岂岖岗岘岚岛岩岭岳岽岿峃峄峡峣峤峥峦峰崂崃崄崭嵘嵚嵝巅巩巯币帅师帏帐帘帜带帧帮帱帻帼幂干并广庄庆床庐庑库应庙庞废庼廪开异弃弑张弥弪弯弹强归当录彟彦彨彻征径徕忆忏忧忾怀态怂怃怄怅怆怜总怼怿恋恒恳恶恸恹恺恻恼恽悦悫悬悭悮悯惊惧惨惩惫惬惭惮惯愠愤愦愿慑慭懑懒懔戆戋戏戗战戬戯户扑执扩扪扫扬扰抚抛抟抠抡抢护报担拟拢拣拥拦拧拨择挂挚挛挜挝挞挟挠挡挢挣挤挥挦捝捞损捡换捣据掳掴掷掸掺掼揽揾揿搀搁搂搄搅携摄摅摆摇摈摊撄撑撵撷撸撺擜擞攒敌敚敛敩数斋斓斗斩断无旧时旷旸昙昵昼昽显晋晒晓晔晕晖暂暧术朴机杀杂权杠条来杨杩杰极构枞枢枣枥枧枨枪枫枭柜柠柽栀栅标栈栉栊栋栌栎栏树栖样栾桠桡桢档桤桥桦桧桨桩桪梦梼梾梿检棁棂椁椝椟椠椢椤椫椭椮楼榄榅榇榈榉榝槚槛槟槠横樯樱橥橱橹橼檩欢欤欧歼殁殇残殒殓殚殡殴毁毂毕毙毡毵氇气氢氩氲汇汉汤汹沄沟没沣沤沥沦沧沨沩沪泞泪泶泷泸泺泻泼泽泾洁洒洼浃浅浆浇浈浉浊测浍济浏浐浑浒浓浔浕涂涌涚涛涝涞涟涠涡涢涣涤润涧涨涩淀渊渌渍渎渐渑渔渖渗温游湾湿溁溃溅溆溇滗滚滞滟滠满滢滤滥滦滨滩滪潆潇潋潍潜潴澛澜濑濒灏灭灯灵灶灾灿炀炉炖炜炝点炼炽烁烂烃烛烟烦烧烨烩烫烬热焕焖焘煴熏爱爷牍牦牵牺犊状犷犸犹狈狝狞独狭狮狯狰狱狲猃猎猕猡猪猫猬献獭玑玙玚玛玮环现玱玺珐珑珰珲琎琏琐琼瑶瑷瑸璎瓒瓮瓯电画畅畴疖疗疟疠疡疬疭疮疯疱疴痈痉痒痖痨痪痫痴瘅瘆瘗瘘瘪瘫瘾瘿癞癣癫皂皑皱皲盏盐监盖盗盘眍眦眬睁睐睑瞆瞒瞩矫矶矾矿砀码砖砗砚砜砺砻砾础硁硕硖硗硙硚确硵碍碛碜碱礼祃祎祢祯祷祸禀禄禅离秃秆种秘积称秽秾稆税稣稳穑穞穷窃窍窎窑窜窝窥窦窭竖竞笃笋笔笕笺笼笾筑筚筛筜筝筹筼签筿简箓箦箧箨箩箪箫篑篓篮篯篱簖籁籴类籼粜粝粤粪粮粽糁糇糍紧絷緼縆纟纠纡红纣纤纥约级纨纩纪纫纬纭纮纯纰纱纲纳纴纵纶纷纸纹纺纻纼纽纾线绀绁绂练组绅细织终绉绊绋绌绍绎经绐绑绒结绔绕绖绗绘给绚绛络绝绞统绠绡绢绣绤绥绦继绨绩绪绫绬续绮绯绰绱绲绳维绵绶绷绸绹绺绻综绽绾绿缀缁缂缃缄缅缆缇缈缉缊缋缌缍缎缏缐缑缒缓缔缕编缗缘缙缚缛缜缝缞缟缠缡缢缣缤缥缦缧缨缩缪缫缬缭缮缯缰缱缲缳缴缵罂网罗罚罢罴羁羟羡群翘翙翚耢耧耸耻聂聋职聍联聩聪肃肠肤肮肴肾肿胀胁胆胜胧胨胪胫胶脉脍脏脐脑脓脔脚脱脶脸腊腌腘腭腻腼腽腾膑膻臜舆舣舰舱舻艰艳艺节芈芗芜芦苁苇苈苋苌苍苎苏苧苹范茎茏茑茔茕茧荆荐荙荚荛荜荝荞荟荠荡荣荤荥荦荧荨荩荪荫荬荭荮药莅莱莲莳莴莶获莸莹莺莼萚萝萤营萦萧萨葱蒀蒇蒉蒋蒌蒏蓝蓟蓠蓣蓥蓦蔂蔷蔹蔺蔼蕰蕲蕴薮藓藴蘖虏虑虚虫虬虮虱虽虾虿蚀蚁蚂蚃蚕蚝蚬蛊蛎蛏蛮蛰蛱蛲蛳蛴蜕蜗蜡蝇蝈蝉蝎蝼蝾螀螨蟏衅衔补衬衮袄袅袆袜袭袯装裆裈裢裣裤裥褛褴襕见观觃规觅视觇览觉觊觋觌觍觎觏觐觑觞触觯訚詟誉誊讠计订讣认讥讦讧讨让讪讫讬训议讯记讱讲讳讴讵讶讷许讹论讻讼讽设访诀证诂诃评诅识诇诈诉诊诋诌词诎诏诐译诒诓诔试诖诗诘诙诚诛诜话诞诟诠诡询诣诤该详诧诨诩诪诫诬语诮误诰诱诲诳说诵诶请诸诹诺读诼诽课诿谀谁谂调谄谅谆谇谈谉谊谋谌谍谎谏谐谑谒谓谔谕谖谗谘谙谚谛谜谝谞谟谠谡谢谣谤谥谦谧谨谩谪谫谬谭谮谯谰谱谲谳谴谵谶豮贝贞负贠贡财责贤败账货质贩贪贫贬购贮贯贰贱贲贳贴贵贶贷贸费贺贻贼贽贾贿赀赁赂赃资赅赆赇赈赉赊赋赌赍赎赏赐赑赒赓赔赕赖赗赘赙赚赛赜赝赞赟赠赡赢赣赪赵赶趋趱趸跃跄跖跞践跶跷跸跹跻踌踪踬踯蹑蹒蹰蹿躏躜躯輼车轧轨轩轪轫转轭轮软轰轱轲轳轴轵轶轷轸轹轺轻轼载轾轿辀辁辂较辄辅辆辇辈辉辊辋辌辍辎辏辐辑辒输辔辕辖辗辘辙辚辞辟辩辫边辽达迁过迈运还这进远违连迟迩迳迹适选逊递逦逻遗遥邓邝邬邮邹邺邻郁郏郐郑郓郦郧郸酂酝酦酱酽酾酿醖采释里鉴銮錾钅钆钇针钉钊钋钌钍钎钏钐钑钒钓钔钕钖钗钘钙钚钛钜钝钞钟钠钡钢钣钤钥钦钧钨钩钪钫钬钭钮钯钰钱钲钳钴钵钶钷钸钹钺钻钼钽钾钿铀铁铂铃铄铅铆铇铈铉铊铋铌铍铎铏铐铑铒铓铔铕铖铗铘铙铚铛铜铝铞铟铠铡铢铣铤铥铦铧铨铩铪铫铬铭铮铯铰铱铲铳铴铵银铷铸铹铺铻铼铽链铿销锁锂锃锄锅锆锇锈锉锊锋锌锍锎锏锐锑锒锓锔锕锖锗锘错锚锛锜锝锞锟锠锡锢锣锤锥锦锧锨锩锪锫锬锭键锯锰锱锲锳锴锵锶锷锸锹锺锻锼锽锾锿镀镁镂镃镄镅镆镇镈镉镊镋镌镍镎镏镐镑镒镓镔镕镖镗镘镙镚镛镜镝镞镟镠镡镢镣镤镥镦镧镨镩镪镫镬镭镮镯镰镱镲镳镴镵镶长门闩闪闫闬闭问闯闰闱闲闳间闵闶闷闸闹闺闻闼闽闾闿阀阁阂阃阄阅阆阇阈阉阊阋阌阍阎阏阐阑阒阓阔阕阖阗阘阙阚阛队阳阴阵阶际陆陇陈陉陕陦陧陨险随隐隶隽难雇雏雠雳雾霁霉霡霭靓靔静靥鞑鞒鞯鞲韦韧韨韩韪韫韬韵页顶顷顸项顺须顼顽顾顿颀颁颂颃预颅领颇颈颉颊颋颌颍颎颏颐频颒颓颔颕颖颗题颙颚颛颜额颞颟颠颡颢颣颤颥颦颧风飏飐飑飒飓飔飕飖飗飘飙飚飞飨餍饣饤饥饦饧饨饩饪饫饬饭饮饯饰饱饲饳饴饵饶饷饸饹饺饻饼饽饾饿馀馁馂馃馄馅馆馇馈馉馊馋馌馍馎馏馐馑馒馓馔馕马驭驮驯驰驱驲驳驴驵驶驷驸驹驺驻驼驽驾驿骀骁骂骃骄骅骆骇骈骉骊骋验骍骎骏骐骑骒骓骔骕骖骗骘骙骚骛骜骝骞骟骠骡骢骣骤骥骦骧髅髋髌鬓鬶魇魉鱼鱽鱾鱿鲀鲁鲂鲃鲄鲅鲆鲇鲈鲉鲊鲋鲌鲍鲎鲏鲐鲑鲒鲓鲔鲕鲖鲗鲘鲙鲚鲛鲜鲝鲞鲟鲠鲡鲢鲣鲤鲥鲦鲧鲨鲩鲪鲫鲬鲭鲮鲯鲰鲱鲲鲳鲴鲵鲶鲷鲸鲹鲺鲻鲼鲽鲾鲿鳀鳁鳂鳃鳄鳅鳆鳇鳈鳉鳊鳋鳌鳍鳎鳏鳐鳑鳒鳓鳔鳕鳖鳗鳘鳙鳚鳛鳜鳝鳞鳟鳠鳡鳢鳣鳤鸟鸠鸡鸢鸣鸤鸥鸦鸧鸨鸩鸪鸫鸬鸭鸮鸯鸰鸱鸲鸳鸴鸵鸶鸷鸸鸹鸺鸻鸼鸽鸾鸿鹀鹁鹂鹃鹄鹅鹆鹇鹈鹉鹊鹋鹌鹍鹎鹏鹐鹑鹒鹓鹔鹕鹖鹗鹘鹙鹚鹛鹜鹝鹞鹟鹠鹡鹢鹣鹤鹥鹦鹧鹨鹩鹪鹫鹬鹭鹮鹯鹰鹱鹲鹳鹴鹾麦麸麹麺麽黄黉黡黩黪黾鼋鼌鼍鼹齐齑齿龀龁龂龃龄龅龆龇龈龉龊龋龌龙龚龛龟鿎鿏鿒鿔';
const S2T_TO = '傌㑶偑㑳倲㑯儸劏劃劚噚喎㘚㜄媰㜏孋㠏嵾幓㥮懤慺掆㩳撝擓擽㩜棡椲樢樫殰殨瀇濧灡澾濄瀰潚鸂燶煱獱璯䁻瞜碽磾稏穇筴籔䊷紬縳絅䋙䋚綐綵䋻䋹繿繸䍦䎱膞薵薳藭罃螮䙡襬訢鿁䜀讌貙䝼賰躎釾鏺䥱䥇鐯鐥钁䦛䦟靦騧䯀䱽鮣鰆鰌鰧䱷鳾鵁鴷鶄鶪鷉鸊龑萬與醜專業叢東絲丟兩嚴喪個豐臨爲麗舉麼義烏樂喬習鄉書買亂爭於虧雲亙亞產畝親褻嚲億僅僕從侖倉儀們價衆優夥會傴傘偉傳俥俔傷倀倫傖僞佇體餘傭僉俠侶僥偵側僑儈儕儂儘俁儔儼倆儷倈儉債傾傯僂僨償儎儻儐儲儺兒兌兗黨蘭關興茲養獸囅內岡冊寫軍農馮衝決況凍淨悽準涼減湊凜幾鳳鳧憑凱兇擊鑿芻劃劉則剛創刪別剗剄剎劊㓨劌剴劑剮劍剝劇勸辦務勱動勵勁勞勢勳勩勻匭匱區醫華協單賣佔盧滷臥衛卻巹廠廳歷厲壓厭厙龎廁釐廂厴廈廚廄廝縣叄參靉靆雙發變敘疊臺葉號嘆嘰籲喫後嚇呂嗎噸聽啓吳吶嘸囈嘔嚦唄員咼嗆嗚詠嚨嚀噝吒諮鹹響啞噠嘵嗶噦譁噲嚌噥喲脣嘜嗊嘮啢嗩喚嘖嗇囀齧嘓囉嘽嘯噴嘍嚳囁噯噓嚶囑嚕囂團園囪圍圇國圖圓聖壙場壞塊堅壇壢壩塢墳墜壟壠壚壘墾堊墊埡墶壋塏堖塒壎堝塹墮壪牆壯聲殼壺壼處備復夠頭誇夾奪奩奐奮獎奧妝婦媽嫵嫗嬀姍奼婁婭嬈嬌孌娛媧嫺嫿嬰嬋嬸媼嬃嬡嬪嬙嬤孫學孿寧寶實寵審憲宮寬賓寢對尋導壽將爾塵嘗堯尷屍盡層屓屜屆屬屢屨嶼歲豈嶇崗峴嵐島巖嶺嶽崬巋嶨嶧峽嶢嶠崢巒峯嶗崍嶮嶄嶸嶔嶁巔鞏巰幣帥師幃帳簾幟帶幀幫幬幘幗冪幹並廣莊慶牀廬廡庫應廟龐廢廎廩開異棄弒張彌弳彎彈強歸當錄彠彥彲徹徵徑徠憶懺憂愾懷態慫憮慪悵愴憐總懟懌戀恆懇惡慟懨愷惻惱惲悅愨懸慳悞憫驚懼慘懲憊愜慚憚慣慍憤憒願懾憖懣懶懍戇戔戲戧戰戩戱戶撲執擴捫掃揚擾撫拋摶摳掄搶護報擔擬攏揀擁攔擰撥擇掛摯攣掗撾撻挾撓擋撟掙擠揮撏挩撈損撿換搗據擄摑擲撣摻摜攬搵撳攙擱摟揯攪攜攝攄擺搖擯攤攖撐攆擷擼攛㩵擻攢敵敓斂斆數齋斕鬥斬斷無舊時曠暘曇暱晝曨顯晉曬曉曄暈暉暫曖術樸機殺雜權槓條來楊榪傑極構樅樞棗櫪梘棖槍楓梟櫃檸檉梔柵標棧櫛櫳棟櫨櫟欄樹棲樣欒椏橈楨檔榿橋樺檜槳樁樳夢檮棶槤檢梲欞槨槼櫝槧槶欏樿橢槮樓欖榲櫬櫚櫸樧檟檻檳櫧橫檣櫻櫫櫥櫓櫞檁歡歟歐殲歿殤殘殞殮殫殯毆毀轂畢斃氈毿氌氣氫氬氳匯漢湯洶澐溝沒灃漚瀝淪滄渢潙滬濘淚澩瀧瀘濼瀉潑澤涇潔灑窪浹淺漿澆湞溮濁測澮濟瀏滻渾滸濃潯濜塗湧涗濤澇淶漣潿渦溳渙滌潤澗漲澀澱淵淥漬瀆漸澠漁瀋滲溫遊灣溼濚潰濺漵漊潷滾滯灩灄滿瀅濾濫灤濱灘澦瀠瀟瀲濰潛瀦瀂瀾瀨瀕灝滅燈靈竈災燦煬爐燉煒熗點煉熾爍爛烴燭煙煩燒燁燴燙燼熱煥燜燾熅燻愛爺牘犛牽犧犢狀獷獁猶狽獮獰獨狹獅獪猙獄猻獫獵獼玀豬貓蝟獻獺璣璵瑒瑪瑋環現瑲璽琺瓏璫琿璡璉瑣瓊瑤璦璸瓔瓚甕甌電畫暢疇癤療瘧癘瘍癧瘲瘡瘋皰痾癰痙癢瘂癆瘓癇癡癉瘮瘞瘻癟癱癮癭癩癬癲皁皚皺皸盞鹽監蓋盜盤瞘眥矓睜睞瞼瞶瞞矚矯磯礬礦碭碼磚硨硯碸礪礱礫礎硜碩硤磽磑礄確磠礙磧磣鹼禮禡禕禰禎禱禍稟祿禪離禿稈種祕積稱穢穠穭稅穌穩穡穭窮竊竅窵窯竄窩窺竇窶豎競篤筍筆筧箋籠籩築篳篩簹箏籌篔籤篠簡籙簀篋籜籮簞簫簣簍籃籛籬籪籟糴類秈糶糲粵糞糧糉糝餱餈緊縶縕緪糹糾紆紅紂纖紇約級紈纊紀紉緯紜紘純紕紗綱納紝縱綸紛紙紋紡紵紖紐紓線紺紲紱練組紳細織終縐絆紼絀紹繹經紿綁絨結絝繞絰絎繪給絢絳絡絕絞統綆綃絹繡綌綏絛繼綈績緒綾緓續綺緋綽鞝緄繩維綿綬繃綢綯綹綣綜綻綰綠綴緇緙緗緘緬纜緹緲緝縕繢緦綞緞緶線緱縋緩締縷編緡緣縉縛縟縝縫縗縞纏縭縊縑繽縹縵縲纓縮繆繅纈繚繕繒繮繾繰繯繳纘罌網羅罰罷羆羈羥羨羣翹翽翬耮耬聳恥聶聾職聹聯聵聰肅腸膚骯餚腎腫脹脅膽勝朧腖臚脛膠脈膾髒臍腦膿臠腳脫腡臉臘醃膕齶膩靦膃騰臏羶臢輿艤艦艙艫艱豔藝節羋薌蕪蘆蓯葦藶莧萇蒼苧蘇薴蘋範莖蘢蔦塋煢繭荊薦薘莢蕘蓽萴蕎薈薺蕩榮葷滎犖熒蕁藎蓀蔭蕒葒葤藥蒞萊蓮蒔萵薟獲蕕瑩鶯蓴蘀蘿螢營縈蕭薩蔥蒕蕆蕢蔣蔞醟藍薊蘺蕷鎣驀虆薔蘞藺藹薀蘄蘊藪蘚蘊櫱虜慮虛蟲虯蟣蝨雖蝦蠆蝕蟻螞蠁蠶蠔蜆蠱蠣蟶蠻蟄蛺蟯螄蠐蛻蝸蠟蠅蟈蟬蠍螻蠑螿蟎蠨釁銜補襯袞襖嫋褘襪襲襏裝襠褌褳襝褲襉褸襤襴見觀覎規覓視覘覽覺覬覡覿覥覦覯覲覷觴觸觶誾讋譽謄訁計訂訃認譏訐訌討讓訕訖託訓議訊記訒講諱謳詎訝訥許訛論訩訟諷設訪訣證詁訶評詛識詗詐訴診詆謅詞詘詔詖譯詒誆誄試詿詩詰詼誠誅詵話誕詬詮詭詢詣諍該詳詫諢詡譸誡誣語誚誤誥誘誨誑說誦誒請諸諏諾讀諑誹課諉諛誰諗調諂諒諄誶談讅誼謀諶諜謊諫諧謔謁謂諤諭諼讒諮諳諺諦謎諞諝謨讜謖謝謠謗諡謙謐謹謾謫譾謬譚譖譙讕譜譎讞譴譫讖豶貝貞負貟貢財責賢敗賬貨質販貪貧貶購貯貫貳賤賁貰貼貴貺貸貿費賀貽賊贄賈賄貲賃賂贓資賅贐賕賑賚賒賦賭齎贖賞賜贔賙賡賠賧賴賵贅賻賺賽賾贗贊贇贈贍贏贛赬趙趕趨趲躉躍蹌蹠躒踐躂蹺蹕躚躋躊蹤躓躑躡蹣躕躥躪躦軀轀車軋軌軒軑軔轉軛輪軟轟軲軻轤軸軹軼軤軫轢軺輕軾載輊轎輈輇輅較輒輔輛輦輩輝輥輞輬輟輜輳輻輯轀輸轡轅轄輾轆轍轔辭闢辯辮邊遼達遷過邁運還這進遠違連遲邇逕跡適選遜遞邐邏遺遙鄧鄺鄔郵鄒鄴鄰鬱郟鄶鄭鄆酈鄖鄲酇醞醱醬釅釃釀醞採釋裏鑑鑾鏨釒釓釔針釘釗釙釕釷釺釧釤鈒釩釣鍆釹鍚釵鈃鈣鈈鈦鉅鈍鈔鍾鈉鋇鋼鈑鈐鑰欽鈞鎢鉤鈧鈁鈥鈄鈕鈀鈺錢鉦鉗鈷鉢鈳鉕鈽鈸鉞鑽鉬鉭鉀鈿鈾鐵鉑鈴鑠鉛鉚鉋鈰鉉鉈鉍鈮鈹鐸鉶銬銠鉺鋩錏銪鋮鋏鋣鐃銍鐺銅鋁銱銦鎧鍘銖銑鋌銩銛鏵銓鎩鉿銚鉻銘錚銫鉸銥鏟銃鐋銨銀銣鑄鐒鋪鋙錸鋱鏈鏗銷鎖鋰鋥鋤鍋鋯鋨鏽銼鋝鋒鋅鋶鐦鐧銳銻鋃鋟鋦錒錆鍺鍩錯錨錛錡鍀錁錕錩錫錮鑼錘錐錦鑕鍁錈鍃錇錟錠鍵鋸錳錙鍥鍈鍇鏘鍶鍔鍤鍬鍾鍛鎪鍠鍰鎄鍍鎂鏤鎡鐨鎇鏌鎮鎛鎘鑷钂鐫鎳鎿鎦鎬鎊鎰鎵鑌鎔鏢鏜鏝鏍鏰鏞鏡鏑鏃鏇鏐鐔钁鐐鏷鑥鐓鑭鐠鑹鏹鐙鑊鐳鐶鐲鐮鐿鑔鑣鑞鑱鑲長門閂閃閆閈閉問闖閏闈閒閎間閔閌悶閘鬧閨聞闥閩閭闓閥閣閡閫鬮閱閬闍閾閹閶鬩閿閽閻閼闡闌闃闠闊闋闔闐闒闕闞闤隊陽陰陣階際陸隴陳陘陝隯隉隕險隨隱隸雋難僱雛讎靂霧霽黴霢靄靚靝靜靨韃鞽韉韝韋韌韍韓韙韞韜韻頁頂頃頇項順須頊頑顧頓頎頒頌頏預顱領頗頸頡頰頲頜潁熲頦頤頻頮頹頷頴穎顆題顒顎顓顏額顳顢顛顙顥纇顫顬顰顴風颺颭颮颯颶颸颼颻飀飄飆飈飛饗饜飠飣飢飥餳飩餼飪飫飭飯飲餞飾飽飼飿飴餌饒餉餄餎餃餏餅餑餖餓餘餒餕餜餛餡館餷饋餶餿饞饁饃餺餾饈饉饅饊饌饢馬馭馱馴馳驅馹駁驢駔駛駟駙駒騶駐駝駑駕驛駘驍罵駰驕驊駱駭駢驫驪騁驗騂駸駿騏騎騍騅騌驌驂騙騭騤騷騖驁騮騫騸驃騾驄驏驟驥驦驤髏髖髕鬢鬹魘魎魚魛魢魷魨魯魴䰾魺鮁鮃鮎鱸鮋鮓鮒鮊鮑鱟鮍鮐鮭鮚鮳鮪鮞鮦鰂鮜鱠鱭鮫鮮鮺鯗鱘鯁鱺鰱鰹鯉鰣鰷鯀鯊鯇鮶鯽鯒鯖鯪鯕鯫鯡鯤鯧鯝鯢鯰鯛鯨鰺鯴鯔鱝鰈鰏鱨鯷鰮鰃鰓鱷鰍鰒鰉鰁鱂鯿鰠鰲鰭鰨鰥鰩鰟鰜鰳鰾鱈鱉鰻鰵鱅䲁鰼鱖鱔鱗鱒鱯鱤鱧鱣䲘鳥鳩雞鳶鳴鳲鷗鴉鶬鴇鴆鴣鶇鸕鴨鴞鴦鴒鴟鴝鴛鷽鴕鷥鷙鴯鴰鵂鴴鵃鴿鸞鴻鵐鵓鸝鵑鵠鵝鵒鷳鵜鵡鵲鶓鵪鵾鵯鵬鵮鶉鶊鵷鷫鶘鶡鶚鶻鶖鷀鶥鶩鷊鷂鶲鶹鶺鷁鶼鶴鷖鸚鷓鷚鷯鷦鷲鷸鷺䴉鸇鷹鸌鸏鸛鸘鹺麥麩麴麪麼黃黌黶黷黲黽黿鼂鼉鼴齊齏齒齔齕齗齟齡齙齠齜齦齬齪齲齷龍龔龕龜䃮䥑鿓鎶';
const T2S_FROM = '㑯㑳㑶㓨㘚㜄㜏㠏㥮㩜㩳㩵䁻䃮䊷䋙䋚䋹䋻䍦䎱䙡䜀䝼䥇䥑䥱䦛䦟䯀䰾䱷䱽䲁䲘䴉丟並乾亂亙亞佇佈佔併來侖侶侷俁係俔俠俥俬倀倆倈倉個們倖倫倲偉偑側偵偽傌傑傖傘備傢傭傯傳傴債傷傾僂僅僉僑僕僞僥僨僱價儀儁儂億儈儉儎儐儔儕儘償優儲儷儸儺儻儼兇兌兒兗內兩冊冑冪凈凍凜凱別刪剄則剋剎剗剛剝剮剴創剷劃劄劇劉劊劌劍劏劑劚勁動務勛勝勞勢勩勱勳勵勸勻匭匯匱區協卹卻卽厙厠厤厭厲厴參叄叢吒吳吶呂咼員唄唸問啓啞啟啢喎喚喪喫喬單喲嗆嗇嗊嗎嗚嗩嗶嘆嘍嘓嘔嘖嘗嘜嘩嘮嘯嘰嘵嘸嘽噁噓噚噝噠噥噦噯噲噴噸噹嚀嚇嚌嚐嚕嚙嚥嚦嚨嚮嚲嚳嚴嚶囀囁囂囅囈囉囌囑囪圇國圍園圓圖團垻埡埰執堅堊堖堝堯報場塊塋塏塒塗塚塢塤塵塹墊墜墮墰墳墶墻墾壇壋壎壓壘壙壚壜壞壟壠壢壩壪壯壺壼壽夠夢夥夾奐奧奩奪奬奮奼妝姍姦娛婁婦婭媧媯媰媼媽嫋嫗嫵嫺嫻嫿嬀嬃嬈嬋嬌嬙嬡嬤嬪嬰嬸孃孋孌孫學孿宮寀寢實寧審寫寬寵寶將專尋對導尷屆屍屓屜屢層屨屬岡峯峴島峽崍崑崗崙崢崬嵐嵗嵾嶁嶄嶇嶔嶗嶠嶢嶧嶨嶮嶸嶺嶼嶽巋巒巔巖巰巹帥師帳帶幀幃幓幗幘幟幣幫幬幷幹幾庫廁廂廄廈廎廕廚廝廟廠廡廢廣廩廬廳弒弔弳張強彆彈彌彎彔彙彠彥彫彲彿後徑從徠復徵徹恆恥悅悞悵悶悽惡惱惲惻愛愜愨愴愷愾慄態慍慘慚慟慣慤慪慫慮慳慶慺慼慾憂憊憐憑憒憖憚憤憫憮憲憶懇應懌懍懞懟懣懤懨懲懶懷懸懺懼懾戀戇戔戧戩戰戱戲戶扞拋拚挩挱挾捨捫捱捲掃掄掆掗掙掛採揀揚換揮揯損搖搗搧搵搶摑摜摟摯摳摶摺摻撈撏撐撓撝撟撣撥撫撲撳撻撾撿擁擄擇擊擋擓擔據擠擡擣擬擯擰擱擲擴擷擺擻擼擽擾攄攆攏攔攖攙攛攜攝攢攣攤攪攬敎敓敗敘敵數斂斃斆斕斬斷於旂旣昇時晉晝暈暉暘暢暫曄曆曇曉曏曖曠曨曬書會朧朮東枴柵柺査桿梔梘條梟梲棄棊棖棗棟棡棧棲棶椏椲楊楓楨業極榘榦榪榮榲榿構槍槓槤槧槨槮槳槶槼樁樂樅樑樓標樞樢樣樧樫樳樸樹樺樿橈橋機橢橫檁檉檔檜檟檢檣檮檯檳檸檻櫃櫓櫚櫛櫝櫞櫟櫥櫧櫨櫪櫫櫬櫱櫳櫸櫻欄欅權欏欒欖欞欽歎歐歟歡歲歷歸歿殘殞殤殨殫殭殮殯殰殲殺殻殼毀毆毿氂氈氌氣氫氬氳氾汎汙決沒沖況泝洩洶浹涇涗涼淒淚淥淨淩淪淵淶淺渙減渢渦測渾湊湞湧湯溈準溝溫溮溳溼滄滅滌滎滙滬滯滲滷滸滻滾滿漁漊漚漢漣漬漲漵漸漿潁潑潔潙潚潛潤潯潰潷潿澀澆澇澐澗澠澤澦澩澮澱澾濁濃濄濕濘濚濛濜濟濤濧濫濰濱濺濼濾瀂瀅瀆瀇瀉瀋瀏瀕瀘瀝瀟瀠瀦瀧瀨瀰瀲瀾灃灄灑灕灘灝灡灣灤灧灩災為烏烴無煉煒煙煢煥煩煬煱熅熒熗熱熲熾燁燈燉燒燙燜營燦燬燭燴燶燻燼燾爍爐爛爭爲爺爾牀牆牘牴牽犖犛犢犧狀狹狽猙猶猻獁獃獄獅獎獨獪獫獮獰獱獲獵獷獸獺獻獼玀現琱琺琿瑋瑒瑣瑤瑩瑪瑲璉璡璣璦璫璯環璵璸璽璿瓊瓏瓔瓚甌甕產産畝畢畫異畵當疇疊痙痠痾瘂瘋瘍瘓瘞瘡瘧瘮瘲瘺瘻療癆癇癉癒癘癟癡癢癤癥癧癩癬癭癮癰癱癲發皁皚皰皸皺盃盜盞盡監盤盧盪眞眥眾睏睜睞瞘瞜瞞瞶瞼矇矓矚矯硃硜硤硨硯碕碩碭碸確碼碽磑磚磠磣磧磯磽磾礄礎礙礦礪礫礬礱祕祿禍禎禕禡禦禪禮禰禱禿秈稅稈稏稜稟種稱穀穇穌積穎穠穡穢穩穫穭窩窪窮窯窵窶窺竄竅竇竈竊竪競筆筍筧筴箇箋箏箚節範築篋篔篠篤篩篳簀簍簑簞簡簣簫簹簽簾籃籌籔籙籛籜籟籠籤籩籪籬籮籲粵糉糝糞糧糰糲糴糶糹糾紀紂約紅紆紇紈紉紋納紐紓純紕紖紗紘紙級紛紜紝紡紬紮細紱紲紳紵紹紺紼紿絀終絃組絅絆絎結絕絛絝絞絡絢給絨絰統絲絳絶絹綁綃綆綈綉綌綏綐綑經綜綞綠綢綣綫綬維綯綰綱網綳綴綵綸綹綺綻綽綾綿緄緇緊緋緑緒緓緔緗緘緙線緝緞締緡緣緦編緩緬緯緱緲練緶緹緻緼縈縉縊縋縐縑縕縗縛縝縞縟縣縧縫縭縮縱縲縳縴縵縶縷縹總績繃繅繆繒織繕繚繞繡繢繩繪繫繭繮繯繰繳繸繹繼繽繾繿纇纈纊續纍纏纓纔纖纘纜缽罃罈罌罎罰罵罷羅羆羈羋羣羥羨義羶習翫翬翹翽耬耮聖聞聯聰聲聳聵聶職聹聽聾肅脅脈脛脣脩脫脹腎腖腡腦腫腳腸膃膕膚膞膠膩膽膾膿臉臍臏臘臚臟臠臢臥臨臺與興舉舊舖舘艙艤艦艫艱艷芻苧茲荊莊莖莢莧華菴菸萇萊萬萴萵葉葒葤葦葯葷蒐蒓蒔蒕蒞蒼蓀蓆蓋蓮蓯蓴蓽蔔蔘蔞蔣蔥蔦蔭蕁蕆蕎蕒蕓蕕蕘蕢蕩蕪蕭蕷薀薈薊薌薑薔薘薟薦薩薴薵薹薺藍藎藝藥藪藭藴藶藹藺蘀蘄蘆蘇蘊蘋蘚蘞蘢蘭蘺蘿虆處虛虜號虧虯蛺蛻蜆蝕蝟蝦蝨蝸螄螞螢螮螻螿蟄蟈蟎蟣蟬蟯蟲蟶蟻蠁蠅蠆蠍蠐蠑蠔蠟蠣蠨蠱蠶蠻衆衊術衕衚衛衝袞袷裊裏補裝裡製複褌褘褲褳褸褻襇襉襏襖襝襠襤襪襬襯襲襴覈見覎規覓視覘覡覥覦親覬覯覲覷覺覽覿觀觴觶觸訁訂訃計訊訌討訐訒訓訕訖託記訛訝訟訢訣訥訩訪設許訴訶診註証詁詆詎詐詒詔評詖詗詘詛詞詠詡詢詣試詩詫詬詭詮詰話該詳詵詼詿誄誅誆誇誌認誑誒誕誘誚語誠誡誣誤誥誦誨說説誰課誶誹誼誾調諂諄談諉請諍諏諑諒論諗諛諜諝諞諡諢諤諦諧諫諭諮諱諳諶諷諸諺諼諾謀謁謂謄謅謊謎謐謔謖謗謙謚講謝謠謡謨謫謬謭謳謹謾譁證譎譏譖識譙譚譜譟譫譭譯議譴護譸譽譾讀讅變讋讌讎讒讓讕讖讚讜讞谿豈豎豐豔豬豶貍貓貙貝貞貟負財貢貧貨販貪貫責貯貰貲貳貴貶買貸貺費貼貽貿賀賁賂賃賄賅資賈賊賑賒賓賕賙賚賜賞賠賡賢賣賤賦賧質賫賬賭賰賴賵賺賻購賽賾贄贅贇贈贊贋贍贏贐贓贔贖贗贛贜赬趕趙趨趲跡踐踰踴蹌蹕蹟蹠蹣蹤蹺躂躉躊躋躍躎躑躒躓躕躚躡躥躦躪軀車軋軌軍軑軒軔軛軟軤軫軲軸軹軺軻軼軾較輅輇輈載輊輒輓輔輕輛輜輝輞輟輥輦輩輪輬輯輳輸輻輼輾輿轀轂轄轅轆轉轍轎轔轟轡轢轤辦辭辮辯農迴逕這連週進遊運過達違遙遜遞遠遡適遲遶遷選遺遼邁還邇邊邏邐郟郵鄆鄉鄒鄔鄖鄧鄭鄰鄲鄴鄶鄺酇酈醃醖醜醞醟醣醫醬醱釀釁釃釅釋釐釒釓釔釕釗釘釙針釣釤釦釧釩釵釷釹釺釾鈀鈁鈃鈄鈅鈈鈉鈍鈎鈐鈑鈒鈔鈕鈞鈡鈣鈥鈦鈧鈮鈰鈳鈴鈷鈸鈹鈺鈽鈾鈿鉀鉅鉆鉈鉉鉋鉍鉑鉕鉗鉚鉛鉞鉢鉤鉦鉬鉭鉳鉶鉸鉺鉻鉿銀銃銅銍銑銓銖銘銚銛銜銠銣銥銦銨銩銪銫銬銱銳銷銹銻銼鋁鋃鋅鋇鋌鋏鋒鋙鋝鋟鋣鋤鋥鋦鋨鋩鋪鋭鋮鋯鋰鋱鋶鋸鋼錁錄錆錇錈錏錐錒錕錘錙錚錛錟錠錡錢錦錨錩錫錮錯録錳錶錸錼鍀鍁鍃鍅鍆鍇鍈鍊鍋鍍鍔鍘鍚鍛鍠鍤鍥鍩鍬鍰鍵鍶鍺鍼鍾鎂鎄鎇鎊鎌鎔鎖鎘鎚鎛鎡鎢鎣鎦鎧鎩鎪鎬鎭鎮鎰鎲鎳鎵鎶鎸鎿鏃鏇鏈鏌鏍鏐鏑鏗鏘鏜鏝鏞鏟鏡鏢鏤鏨鏰鏵鏷鏹鏺鏽鐃鐋鐐鐒鐓鐔鐘鐙鐝鐠鐥鐦鐧鐨鐫鐮鐯鐲鐳鐵鐶鐸鐺鐿鑄鑊鑌鑑鑒鑔鑕鑞鑠鑣鑥鑭鑰鑱鑲鑷鑹鑼鑽鑾鑿钁钂長門閂閃閆閈閉開閌閎閏閑閒間閔閘閡閣閤閥閨閩閫閬閭閱閲閶閹閻閼閽閾閿闃闆闇闈闊闋闌闍闐闒闓闔闕闖關闞闠闡闢闤闥陘陝陞陣陰陳陸陽隉隊階隕際隨險隯隱隴隸隻雋雖雙雛雜雞離難雲電霑霢霧霽靂靄靆靈靉靚靜靝靦靨鞏鞝鞦鞽韁韃韆韉韋韌韍韓韙韜韝韞韻響頁頂頃項順頇須頊頌頎頏預頑頒頓頗領頜頡頤頦頭頮頰頲頴頷頸頹頻頽顆題額顎顏顒顓顔願顙顛類顢顥顧顫顬顯顰顱顳顴風颭颮颯颱颳颶颸颺颻颼飀飄飆飈飛飠飢飣飥飩飪飫飭飯飱飲飴飼飽飾飿餃餄餅餈餉養餌餎餏餑餒餓餕餖餘餚餛餜餞餡館餬餱餳餵餶餷餺餼餾餿饁饃饅饈饉饊饋饌饑饒饗饜饞饢馬馭馮馱馳馴馹駁駐駑駒駔駕駘駙駛駝駟駡駢駭駰駱駸駿騁騂騅騌騍騎騏騖騙騤騧騫騭騮騰騶騷騸騾驀驁驂驃驄驅驊驌驍驏驕驗驚驛驟驢驤驥驦驪驫骯髏髒體髕髖髮鬆鬍鬚鬢鬥鬧鬨鬩鬮鬱鬹魎魘魚魛魢魨魯魴魷魺鮁鮃鮊鮋鮍鮎鮐鮑鮒鮓鮚鮜鮝鮞鮣鮦鮪鮫鮭鮮鮳鮶鮺鯀鯁鯇鯉鯊鯒鯔鯕鯖鯗鯛鯝鯡鯢鯤鯧鯨鯪鯫鯰鯴鯷鯽鯿鰁鰂鰃鰆鰈鰉鰌鰍鰏鰐鰒鰓鰛鰜鰟鰠鰣鰥鰧鰨鰩鰭鰮鰱鰲鰳鰵鰷鰹鰺鰻鰼鰾鱂鱅鱈鱉鱒鱔鱖鱗鱘鱝鱟鱠鱣鱤鱧鱨鱭鱯鱷鱸鱺鳥鳧鳩鳬鳲鳳鳴鳶鳾鴆鴇鴉鴒鴕鴛鴝鴞鴟鴣鴦鴨鴯鴰鴴鴷鴻鴿鵁鵂鵃鵐鵑鵒鵓鵜鵝鵠鵡鵪鵬鵮鵯鵰鵲鵷鵾鶄鶇鶉鶊鶓鶖鶘鶚鶡鶥鶩鶪鶬鶯鶲鶴鶹鶺鶻鶼鶿鷀鷁鷂鷄鷉鷊鷓鷖鷗鷙鷚鷥鷦鷫鷯鷲鷳鷴鷸鷹鷺鷽鸂鸇鸊鸌鸏鸕鸘鸚鸛鸝鸞鹵鹹鹺鹼鹽麗麥麩麪麫麯麴麵麼麽黃黌點黨黲黴黶黷黽黿鼂鼉鼕鼴齊齋齎齏齒齔齕齗齙齜齟齠齡齣齦齧齪齬齲齶齷龍龎龐龑龔龕龜鿁鿓';
const T2S_TO = '㑔㑇㐹刾㘎㚯㛣㟆㤘㨫㧐擜䀥鿎䌶䌺䌻䌿䌾䍠䎬䙌䜧䞍䦂鿏䥾䦶䦷䯅鲃䲣䲝鳚鳤鹮丢并干乱亘亚伫布占并来仑侣局俣系伣侠伡私伥俩俫仓个们幸伦㑈伟㐽侧侦伪㐷杰伧伞备家佣偬传伛债伤倾偻仅佥侨仆伪侥偾雇价仪俊侬亿侩俭傤傧俦侪尽偿优储俪㑩傩傥俨凶兑儿兖内两册胄幂净冻凛凯别删刭则克刹刬刚剥剐剀创铲划札剧刘刽刿剑㓥剂㔉劲动务勋胜劳势勚劢勋励劝匀匦汇匮区协恤却即厍厕历厌厉厣参叁丛咤吴呐吕呙员呗念问启哑启唡㖞唤丧吃乔单哟呛啬唝吗呜唢哔叹喽啯呕啧尝唛哗唠啸叽哓呒啴恶嘘㖊咝哒哝哕嗳哙喷吨当咛吓哜尝噜啮咽呖咙向亸喾严嘤啭嗫嚣冁呓啰苏嘱囱囵国围园圆图团坝垭采执坚垩垴埚尧报场块茔垲埘涂冢坞埙尘堑垫坠堕坛坟垯墙垦坛垱埙压垒圹垆坛坏垄垅坜坝塆壮壶壸寿够梦伙夹奂奥奁夺奖奋姹妆姗奸娱娄妇娅娲妫㛀媪妈袅妪妩娴娴婳妫媭娆婵娇嫱嫒嬷嫔婴婶娘㛤娈孙学孪宫采寝实宁审写宽宠宝将专寻对导尴届尸屃屉屡层屦属冈峰岘岛峡崃昆岗仑峥岽岚岁㟥嵝崭岖嵚崂峤峣峄峃崄嵘岭屿岳岿峦巅岩巯卺帅师帐带帧帏㡎帼帻帜币帮帱并干几库厕厢厩厦庼荫厨厮庙厂庑废广廪庐厅弑吊弪张强别弹弥弯录汇彟彦雕彨佛后径从徕复征彻恒耻悦悮怅闷凄恶恼恽恻爱惬悫怆恺忾栗态愠惨惭恸惯悫怄怂虑悭庆㥪戚欲忧惫怜凭愦慭惮愤悯怃宪忆恳应怿懔蒙怼懑㤽恹惩懒怀悬忏惧慑恋戆戋戗戬战戯戏户捍抛拼捝挲挟舍扪挨卷扫抡㧏挜挣挂采拣扬换挥搄损摇捣扇揾抢掴掼搂挚抠抟折掺捞挦撑挠㧑挢掸拨抚扑揿挞挝捡拥掳择击挡㧟担据挤抬捣拟摈拧搁掷扩撷摆擞撸㧰扰摅撵拢拦撄搀撺携摄攒挛摊搅揽教敚败叙敌数敛毙敩斓斩断于旗既升时晋昼晕晖旸畅暂晔历昙晓向暧旷昽晒书会胧术东拐栅拐查杆栀枧条枭棁弃棋枨枣栋㭎栈栖梾桠㭏杨枫桢业极矩干杩荣榅桤构枪杠梿椠椁椮桨椢椝桩乐枞梁楼标枢㭤样榝㭴桪朴树桦椫桡桥机椭横檩柽档桧槚检樯梼台槟柠槛柜橹榈栉椟橼栎橱槠栌枥橥榇蘖栊榉樱栏榉权椤栾榄棂钦叹欧欤欢岁历归殁残殒殇㱮殚僵殓殡㱩歼杀壳壳毁殴毵牦毡氇气氢氩氲泛泛污决没冲况溯泄汹浃泾涚凉凄泪渌净凌沦渊涞浅涣减沨涡测浑凑浈涌汤沩准沟温浉涢湿沧灭涤荥汇沪滞渗卤浒浐滚满渔溇沤汉涟渍涨溆渐浆颍泼洁沩㴋潜润浔溃滗涠涩浇涝沄涧渑泽滪泶浍淀㳠浊浓㳡湿泞溁蒙浕济涛㳔滥潍滨溅泺滤澛滢渎㲿泻沈浏濒泸沥潇潆潴泷濑弥潋澜沣滠洒漓滩灏㳕湾滦滟滟灾为乌烃无炼炜烟茕焕烦炀㶽煴荧炝热颎炽烨灯炖烧烫焖营灿毁烛烩㶶熏烬焘烁炉烂争为爷尔床墙牍抵牵荦牦犊牺状狭狈狰犹狲犸呆狱狮奖独狯猃狝狞㺍获猎犷兽獭献猕猡现雕珐珲玮玚琐瑶莹玛玱琏琎玑瑷珰㻅环玙瑸玺璇琼珑璎瓒瓯瓮产产亩毕画异画当畴叠痉酸疴痖疯疡痪瘗疮疟瘆疭瘘瘘疗痨痫瘅愈疠瘪痴痒疖症疬癞癣瘿瘾痈瘫癫发皂皑疱皲皱杯盗盏尽监盘卢荡真眦众困睁睐眍䁖瞒瞆睑蒙眬瞩矫朱硁硖砗砚埼硕砀砜确码䂵硙砖硵碜碛矶硗䃅硚础碍矿砺砾矾砻秘禄祸祯祎祃御禅礼祢祷秃籼税秆䅉棱禀种称谷䅟稣积颖秾穑秽稳获穞窝洼穷窑窎窭窥窜窍窦灶窃竖竞笔笋笕䇲个笺筝札节范筑箧筼筿笃筛筚箦篓蓑箪简篑箫筜签帘篮筹䉤箓篯箨籁笼签笾簖篱箩吁粤粽糁粪粮团粝籴粜纟纠纪纣约红纡纥纨纫纹纳纽纾纯纰纼纱纮纸级纷纭纴纺䌷扎细绂绁绅纻绍绀绋绐绌终弦组䌹绊绗结绝绦绔绞络绚给绒绖统丝绛绝绢绑绡绠绨绣绤绥䌼捆经综缍绿绸绻线绶维绹绾纲网绷缀彩纶绺绮绽绰绫绵绲缁紧绯绿绪绬绱缃缄缂线缉缎缔缗缘缌编缓缅纬缑缈练缏缇致缊萦缙缢缒绉缣缊缞缚缜缟缛县绦缝缡缩纵缧䌸纤缦絷缕缥总绩绷缫缪缯织缮缭绕绣缋绳绘系茧缰缳缲缴䍁绎继缤缱䍀颣缬纩续累缠缨才纤缵缆钵䓨坛罂坛罚骂罢罗罴羁芈群羟羡义膻习玩翚翘翙耧耢圣闻联聪声耸聩聂职聍听聋肃胁脉胫唇修脱胀肾胨脶脑肿脚肠腽腘肤䏝胶腻胆脍脓脸脐膑腊胪脏脔臜卧临台与兴举旧铺馆舱舣舰舻艰艳刍苎兹荆庄茎荚苋华庵烟苌莱万荝莴叶荭荮苇药荤搜莼莳蒀莅苍荪席盖莲苁莼荜卜参蒌蒋葱茑荫荨蒇荞荬芸莸荛蒉荡芜萧蓣蕰荟蓟芗姜蔷荙莶荐萨苧䓓苔荠蓝荩艺药薮䓖蕴苈蔼蔺萚蕲芦苏蕴苹藓蔹茏兰蓠萝蔂处虚虏号亏虬蛱蜕蚬蚀猬虾虱蜗蛳蚂萤䗖蝼螀蛰蝈螨虮蝉蛲虫蛏蚁蚃蝇虿蝎蛴蝾蚝蜡蛎蟏蛊蚕蛮众蔑术同胡卫冲衮夹袅里补装里制复裈袆裤裢褛亵裥裥袯袄裣裆褴袜摆衬袭襕核见觃规觅视觇觋觍觎亲觊觏觐觑觉览觌观觞觯触讠订讣计讯讧讨讦讱训讪讫托记讹讶讼䜣诀讷讻访设许诉诃诊注证诂诋讵诈诒诏评诐诇诎诅词咏诩询诣试诗诧诟诡诠诘话该详诜诙诖诔诛诓夸志认诳诶诞诱诮语诚诫诬误诰诵诲说说谁课谇诽谊訚调谄谆谈诿请诤诹诼谅论谂谀谍谞谝谥诨谔谛谐谏谕咨讳谙谌讽诸谚谖诺谋谒谓誊诌谎谜谧谑谡谤谦谥讲谢谣谣谟谪谬谫讴谨谩哗证谲讥谮识谯谭谱噪谵毁译议谴护诪誉谫读谉变詟䜩雠谗让谰谶赞谠谳溪岂竖丰艳猪豮狸猫䝙贝贞贠负财贡贫货贩贪贯责贮贳赀贰贵贬买贷贶费贴贻贸贺贲赂赁贿赅资贾贼赈赊宾赇赒赉赐赏赔赓贤卖贱赋赕质赍账赌䞐赖赗赚赙购赛赜贽赘赟赠赞赝赡赢赆赃赑赎赝赣赃赪赶赵趋趱迹践逾踊跄跸迹跖蹒踪跷跶趸踌跻跃䟢踯跞踬蹰跹蹑蹿躜躏躯车轧轨军轪轩轫轭软轷轸轱轴轵轺轲轶轼较辂辁辀载轾辄挽辅轻辆辎辉辋辍辊辇辈轮辌辑辏输辐辒辗舆辒毂辖辕辘转辙轿辚轰辔轹轳办辞辫辩农回径这连周进游运过达违遥逊递远溯适迟绕迁选遗辽迈还迩边逻逦郏邮郓乡邹邬郧邓郑邻郸邺郐邝酂郦腌酝丑酝蒏糖医酱酦酿衅酾酽释厘钅钆钇钌钊钉钋针钓钐扣钏钒钗钍钕钎䥺钯钫钘钭钥钚钠钝钩钤钣钑钞钮钧钟钙钬钛钪铌铈钶铃钴钹铍钰钸铀钿钾巨钻铊铉铇铋铂钷钳铆铅钺钵钩钲钼钽锫铏铰铒铬铪银铳铜铚铣铨铢铭铫铦衔铑铷铱铟铵铥铕铯铐铞锐销锈锑锉铝锒锌钡铤铗锋铻锊锓铘锄锃锔锇铓铺锐铖锆锂铽锍锯钢锞录锖锫锩铔锥锕锟锤锱铮锛锬锭锜钱锦锚锠锡锢错录锰表铼镎锝锨锪钫钔锴锳炼锅镀锷铡钖锻锽锸锲锘锹锾键锶锗针钟镁锿镅镑镰镕锁镉锤镈镃钨蓥镏铠铩锼镐镇镇镒镋镍镓鿔镌镎镞旋链镆镙镠镝铿锵镗镘镛铲镜镖镂錾镚铧镤镪䥽锈铙铴镣铹镦镡钟镫镢镨䦅锎锏镄镌镰䦃镯镭铁镮铎铛镱铸镬镔鉴鉴镲锧镴铄镳镥镧钥镵镶镊镩锣钻銮凿镢镋长门闩闪闫闬闭开闶闳闰闲闲间闵闸阂阁合阀闺闽阃阆闾阅阅阊阉阎阏阍阈阌阒板暗闱阔阕阑阇阗阘闿阖阙闯关阚阓阐辟阛闼陉陕升阵阴陈陆阳陧队阶陨际随险陦隐陇隶只隽虽双雏杂鸡离难云电沾霡雾霁雳霭叇灵叆靓静靔腼靥巩绱秋鞒缰鞑千鞯韦韧韨韩韪韬鞲韫韵响页顶顷项顺顸须顼颂颀颃预顽颁顿颇领颌颉颐颏头颒颊颋颕颔颈颓频颓颗题额颚颜颙颛颜愿颡颠类颟颢顾颤颥显颦颅颞颧风飐飑飒台刮飓飔飏飖飕飗飘飙飚飞饣饥饤饦饨饪饫饬饭飧饮饴饲饱饰饳饺饸饼糍饷养饵饹饻饽馁饿馂饾余肴馄馃饯馅馆糊糇饧喂馉馇馎饩馏馊馌馍馒馐馑馓馈馔饥饶飨餍馋馕马驭冯驮驰驯驲驳驻驽驹驵驾骀驸驶驼驷骂骈骇骃骆骎骏骋骍骓骔骒骑骐骛骗骙䯄骞骘骝腾驺骚骟骡蓦骜骖骠骢驱骅骕骁骣骄验惊驿骤驴骧骥骦骊骉肮髅脏体髌髋发松胡须鬓斗闹哄阋阄郁鬶魉魇鱼鱽鱾鲀鲁鲂鱿鲄鲅鲆鲌鲉鲏鲇鲐鲍鲋鲊鲒鲘鲞鲕䲟鲖鲔鲛鲑鲜鲓鲪鲝鲧鲠鲩鲤鲨鲬鲻鲯鲭鲞鲷鲴鲱鲵鲲鲳鲸鲮鲰鲶鲺鳀鲫鳊鳈鲗鳂䲠鲽鳇䲡鳅鲾鳄鳆鳃鳁鳒鳑鳋鲥鳏䲢鳎鳐鳍鳁鲢鳌鳓鳘鲦鲣鲹鳗鳛鳔鳉鳙鳕鳖鳟鳝鳜鳞鲟鲼鲎鲙鳣鳡鳢鲿鲚鳠鳄鲈鲡鸟凫鸠凫鸤凤鸣鸢䴓鸩鸨鸦鸰鸵鸳鸲鸮鸱鸪鸯鸭鸸鸹鸻䴕鸿鸽䴔鸺鸼鹀鹃鹆鹁鹈鹅鹄鹉鹌鹏鹐鹎雕鹊鹓鹍䴖鸫鹑鹒鹋鹙鹕鹗鹖鹛鹜䴗鸧莺鹟鹤鹠鹡鹘鹣鹚鹚鹢鹞鸡䴘鹝鹧鹥鸥鸷鹨鸶鹪鹔鹩鹫鹇鹇鹬鹰鹭鸴㶉鹯䴙鹱鹲鸬鹴鹦鹳鹂鸾卤咸鹾碱盐丽麦麸面面曲曲面么么黄黉点党黪霉黡黩黾鼋鼌鼍冬鼹齐斋赍齑齿龀龁龂龅龇龃龆龄出龈啮龊龉龋腭龌龙厐庞䶮龚龛龟䜤鿒';

function makeMap(fromStr, toStr) {
  const map = new Map();
  for (let i = 0; i < fromStr.length; i += 1) map.set(fromStr[i], toStr[i]);
  return map;
}

const S2T = makeMap(S2T_FROM, S2T_TO);
const T2S = makeMap(T2S_FROM, T2S_TO);

function convert(str, map) {
  let out = '';
  for (const ch of String(str || '')) out += map.get(ch) || ch;
  return out;
}

function toTraditional(str) {
  return convert(str, S2T);
}

function toSimplified(str) {
  return convert(str, T2S);
}

async function searchTitles(query, page = 1) {
  const q = String(query || '').trim();
  if (!q) return { ok: false, code: CODES.BAD_REQUEST, msg: '请输入搜索关键词' };

  const pick = (payload) => (Array.isArray(payload?.results) ? payload.results : [])
    .filter((x) => x && (x.media_type === 'movie' || x.media_type === 'tv'))
    .map((x) => normalizeMovie(x, x.media_type))
    .filter(Boolean)
    .slice(0, 20);

  const res = await call('/search/multi', { query: q, page, include_adult: 'false' });
  if (!res.ok) return res;

  let payload = res.data || {};
  let list = pick(payload);
  // TMDB 按字面匹配标题：简体搜不到繁体标题的条目（反之亦然），无结果时转换再搜
  if (!list.length && /[\u4e00-\u9fff]/.test(q)) {
    const variants = [];
    const trad = toTraditional(q);
    if (trad !== q) variants.push(trad);
    const simp = toSimplified(q);
    if (simp !== q && !variants.includes(simp)) variants.push(simp);
    for (const variant of variants) {
      const alt = await call('/search/multi', { query: variant, page, include_adult: 'false' });
      if (!alt.ok) continue;
      payload = alt.data || {};
      list = pick(payload);
      if (list.length) break;
    }
  }

  return {
    ok: true,
    data: {
      query: q,
      page: Number(payload.page || page),
      totalPages: Number(payload.total_pages || 1),
      totalResults: Number(payload.total_results || 0),
      list,
    },
  };
}

async function platformTv(network, page) {
  const nid = String(network || '2007').trim();
  if (!/^\d+$/.test(nid)) {
    return { ok: false, code: CODES.BAD_REQUEST, msg: '平台参数不合法' };
  }
  const pageNo = Math.min(500, Math.max(1, Number(page) || 1));
  const res = await call('/discover/tv', {
    with_networks: nid,
    sort_by: 'first_air_date.desc', // 最新首播在前
    include_adult: 'false',
    without_genres: '10764,10767', // 只排除综艺/脱口秀；动画暂不排除
    page: pageNo,
  });
  if (!res.ok) return res;
  const payload = res.data || {};
  return {
    ok: true,
    data: {
      list: (payload.results || []).filter((x) => x && (x.name || x.title)).map((x) => normalizeMovie(x, 'tv')),
      page: pageNo,
      totalPages: Number(payload.total_pages) || 1,
      totalResults: Number(payload.total_results) || 0,
    },
  };
}

/** 中国时区日期串（YYYY-MM-DD）；toISOString 是 UTC，凌晨 0–8 点会差一天 */
function cstDate(offsetDays = 0) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' })
    .format(new Date(Date.now() + offsetDays * 86400000));
}

async function releaseMixed(mode, limit = 20, page = 1) {
  const today = cstDate();
  const tomorrow = cstDate(1);
  const maxDate = cstDate(30);

  // 即将上映：严格晚于今天，按热度倒序（未上映内容没有评分人数，无法用评分门槛过滤冷门）
  if (mode === 'upcoming') {
    const [movies, tvs] = await Promise.all([
      call('/discover/movie', { include_adult: 'false', page, sort_by: 'popularity.desc', 'primary_release_date.gte': tomorrow, with_origin_country: ORIGIN_FILTER, without_genres: MOVIE_EXCLUDE }),
      call('/discover/tv', { include_adult: 'false', page, sort_by: 'popularity.desc', 'first_air_date.gte': tomorrow, with_origin_country: ORIGIN_FILTER, without_genres: TV_EXCLUDE }),
    ]);
    const list = [
      ...((movies.ok && movies.data.results) || []).map((x) => normalizeMovie(x, 'movie')),
      ...((tvs.ok && tvs.data.results) || []).map((x) => normalizeMovie(x, 'tv')),
    ];
    list.sort((a, b) => {
      const da = String(a.releaseDate || '');
      const db = String(b.releaseDate || '');
      if (!da && !db) return 0;
      if (!da) return 1; // 无日期沉底
      if (!db) return -1;
      return da.localeCompare(db);
    });
    const trimmed = typeof limit === 'number' ? list.slice(0, limit) : list;
    return { ok: true, data: { list: trimmed, total: list.length } };
  }

  // 动画：动画题材 + 评分人数 ≥10，最近首播在前
  if (mode === 'anime') {
    const tvs = await call('/discover/tv', { include_adult: 'false', 'vote_count.gte': 10, page, with_genres: '16', sort_by: 'first_air_date.desc', 'first_air_date.lte': maxDate });
    const list = ((tvs.ok && tvs.data.results) || []).map((x) => normalizeMovie(x, 'tv'));
    list.sort((a, b) => String(b.releaseDate || '').localeCompare(String(a.releaseDate || '')));
    const trimmed = typeof limit === 'number' ? list.slice(0, limit) : list;
    return { ok: true, data: { list: trimmed, total: list.length } };
  }

  // 最新上映：今天及之前。历史条目评分人数 ≥10 过滤占位；
  // 今天刚上映的还没攒够评分，另外补一池（热度 ≥1 滤垃圾）。
  const todayPool = (endpoint, dateField) => call(`/discover/${endpoint}`, {
    include_adult: 'false',
    page: 1,
    sort_by: 'popularity.desc',
    [`${dateField}.gte`]: today,
    [`${dateField}.lte`]: today,
  }).then((r) => ((r.ok && r.data && r.data.results) || []).filter((x) => Number((x && x.popularity) || 0) >= 1));

  const [movies, tvs, movieToday, tvToday] = await Promise.all([
    call('/discover/movie', { include_adult: 'false', 'vote_count.gte': 10, page, sort_by: 'primary_release_date.desc', 'primary_release_date.lte': today }),
    call('/discover/tv', { include_adult: 'false', 'vote_count.gte': 10, page, sort_by: 'first_air_date.desc', 'first_air_date.lte': today }),
    page === 1 ? todayPool('movie', 'primary_release_date') : [],
    page === 1 ? todayPool('tv', 'first_air_date') : [],
  ]);

  const seen = new Set();
  const list = [];
  const push = (items, mediaType) => {
    (Array.isArray(items) ? items : []).forEach((x) => {
      const m = normalizeMovie(x, mediaType);
      const key = `${m.mediaType}:${m.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      list.push(m);
    });
  };
  push(movieToday, 'movie');
  push(tvToday, 'tv');
  push(movies.ok && movies.data && movies.data.results, 'movie');
  push(tvs.ok && tvs.data && tvs.data.results, 'tv');

  list.sort((a, b) => String(b.releaseDate || '').localeCompare(String(a.releaseDate || '')));
  const trimmed = typeof limit === 'number' ? list.slice(0, limit) : list;
  return { ok: true, data: { list: trimmed, total: list.length } };
}

/** 合并多行（如动画的剧集+电影），按 媒体类型:id 去重，按上映日期排序后截断 */
function mergeRows(lists, limit, dir = 'desc') {
  const seen = new Set();
  const merged = [];
  lists.forEach((list) => (Array.isArray(list) ? list : []).forEach((m) => {
    const key = `${m.mediaType}:${m.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(m);
  }));
  merged.sort((a, b) => {
    const da = String(a.releaseDate || '');
    const db = String(b.releaseDate || '');
    if (!da && !db) return 0;
    if (!da) return 1; // 无日期沉底
    if (!db) return -1;
    return dir === 'asc' ? da.localeCompare(db) : db.localeCompare(da);
  });
  return merged.slice(0, limit);
}

/**
 * 全球影剧·最新上映分行：电影 / 剧集 / 动画（剧集+电影）各一行。
 * 每行规则同 latest 混合流：历史条目评分人数 ≥10 过滤占位；
 * 今天刚上映的还没攒够评分，另外补一池（热度 ≥1 滤垃圾）。
 */
async function latestRows(limit = 18) {
  const today = cstDate();

  async function rowOf(endpoint, dateField, extra = {}) {
    const [history, fresh] = await Promise.all([
      call(`/discover/${endpoint}`, {
        include_adult: 'false',
        'vote_count.gte': 10,
        sort_by: `${dateField}.desc`,
        [`${dateField}.lte`]: today,
        page: 1,
        with_origin_country: ORIGIN_FILTER,
        ...extra,
      }),
      call(`/discover/${endpoint}`, {
        include_adult: 'false',
        sort_by: 'popularity.desc',
        [`${dateField}.gte`]: today,
        [`${dateField}.lte`]: today,
        page: 1,
        with_origin_country: ORIGIN_FILTER,
        ...extra,
      }),
    ]);

    const seen = new Set();
    const list = [];
    const push = (items) => (Array.isArray(items) ? items : []).forEach((x) => {
      const m = normalizeMovie(x, endpoint);
      if (!m || seen.has(m.id)) return;
      seen.add(m.id);
      list.push(m);
    });
    push(((fresh.ok && fresh.data && fresh.data.results) || []).filter((x) => Number((x && x.popularity) || 0) >= 1));
    push(history.ok && history.data && history.data.results);
    list.sort((a, b) => String(b.releaseDate || '').localeCompare(String(a.releaseDate || '')));
    return list.slice(0, limit);
  }

  const [movie, tv, animeTv, animeMovie] = await Promise.all([
    rowOf('movie', 'primary_release_date', { without_genres: MOVIE_EXCLUDE }),
    rowOf('tv', 'first_air_date', { without_genres: TV_EXCLUDE }),
    rowOf('tv', 'first_air_date', { with_genres: '16', without_genres: ANIME_EXCLUDE }),
    rowOf('movie', 'primary_release_date', { with_genres: '16', without_genres: ANIME_EXCLUDE }),
  ]);
  return { ok: true, data: { movie, tv, anime: mergeRows([animeTv, animeMovie], limit) } };
}

/**
 * 全球影剧·即将上映分行：电影 / 剧集 / 动画（剧集+电影）各一行。
 * 严格晚于今天，热度倒序取候选，行内按上映日期从近到远排。
 */
async function upcomingRows(limit = 18) {
  const tomorrow = cstDate(1);

  async function rowOf(endpoint, dateField, extra = {}) {
    const res = await call(`/discover/${endpoint}`, {
      include_adult: 'false',
      page: 1,
      sort_by: 'popularity.desc',
      [`${dateField}.gte`]: tomorrow,
      with_origin_country: ORIGIN_FILTER,
      ...extra,
    });
    const list = ((res.ok && res.data && res.data.results) || [])
      .map((x) => normalizeMovie(x, endpoint));
    list.sort((a, b) => {
      const da = String(a.releaseDate || '');
      const db = String(b.releaseDate || '');
      if (!da && !db) return 0;
      if (!da) return 1; // 无日期沉底
      if (!db) return -1;
      return da.localeCompare(db);
    });
    return list.slice(0, limit);
  }

  const [movie, tv, animeTv, animeMovie] = await Promise.all([
    rowOf('movie', 'primary_release_date', { without_genres: MOVIE_EXCLUDE }),
    rowOf('tv', 'first_air_date', { without_genres: TV_EXCLUDE }),
    rowOf('tv', 'first_air_date', { with_genres: '16', without_genres: ANIME_EXCLUDE }),
    rowOf('movie', 'primary_release_date', { with_genres: '16', without_genres: ANIME_EXCLUDE }),
  ]);
  return { ok: true, data: { movie, tv, anime: mergeRows([animeTv, animeMovie], limit, 'asc') } };
}

/* ---------------- 设置（仅当前 isolate 内存；持久化需另行接 KV） ---------------- */

const SETTINGS_DEFAULTS = { panBaseUrl: PAN.baseUrl, mipanOrigin: PAN.mipanOrigin };
let settingsState = { ...SETTINGS_DEFAULTS };

function normalizeUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    u.search = '';
    u.hash = '';
    return u.toString().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function settingsGet() {
  return { ...settingsState, defaults: { ...SETTINGS_DEFAULTS } };
}

function settingsSave(payload) {
  const panRaw = String((payload && payload.panBaseUrl) || '').trim();
  const miRaw = String((payload && payload.mipanOrigin) || '').trim();
  const panBaseUrl = panRaw ? normalizeUrl(panRaw) : SETTINGS_DEFAULTS.panBaseUrl;
  const mipanOrigin = miRaw ? normalizeUrl(miRaw) : SETTINGS_DEFAULTS.mipanOrigin;

  if (panRaw && !panBaseUrl) return { ok: false, msg: '盘搜地址不是有效的 http(s) 链接' };
  if (miRaw && !mipanOrigin) return { ok: false, msg: '觅搜地址不是有效的 http(s) 链接' };

  settingsState = { panBaseUrl, mipanOrigin };
  mipanToken = { origin: '', value: '', expireAt: 0 };
  return { ok: true, data: settingsGet() };
}

/* ---------------- 网盘搜索 ---------------- */

const TYPE_LABEL = {
  quark: '夸克', aliyun: '阿里', baidu: '百度', uc: 'UC', tianyi: '天翼',
  xunlei: '迅雷', 123: '123', 115: '115', mobile: '移动', guangya: '光鸭',
  magnet: '磁力', ed2k: '电驴', pikpak: 'PikPak', other: '其它',
};

const ALL_TYPES = [
  'quark', 'aliyun', 'baidu', 'uc', 'tianyi', 'xunlei',
  '123', '115', 'mobile', 'guangya', 'magnet', 'ed2k',
];

const QUALITY_KEYWORDS = [
  { k: ['dolby vision', 'dovi', '杜比视界'], s: 100 },
  { k: ['hdr10+'], s: 90 },
  { k: ['hdr10', 'hdr', 'hlg'], s: 80 },
  { k: ['4k', '2160p', 'uhd', '8k'], s: 70 },
  { k: ['remux', '蓝光原盘', '原盘', 'bluray', 'blu-ray'], s: 65 },
  { k: ['高码率', '高码', 'x265', 'h265', 'hevc'], s: 55 },
  { k: ['杜比全景声', 'atmos'], s: 50 },
  { k: ['1080p', '1080i', 'fhd'], s: 40 },
  { k: ['60fps', '60帧'], s: 30 },
  { k: ['720p'], s: 20 },
  { k: ['web-dl', 'bdrip'], s: 15 },
  { k: ['国语', '粤语', '中字', '双语'], s: 5 },
];

function qualityScore(title) {
  const t = String(title || '').toLowerCase();
  return QUALITY_KEYWORDS.reduce((sum, row) => (row.k.some((k) => t.includes(k)) ? sum + row.s : sum), 0);
}

function qualityTagsOf(title) {
  const t = String(title || '').toLowerCase();
  const tags = [];
  if (/dolby.?vision|dovi|杜比视界/.test(t)) tags.push('杜比视界');
  else if (/hdr/.test(t)) tags.push('HDR');
  if (/4k|2160p|uhd|8k/.test(t)) tags.push('4K');
  if (/remux|蓝光原盘|bluray|blu-ray|原盘/.test(t)) tags.push('蓝光');
  if (/高码率|高码|x265|h265|hevc/.test(t)) tags.push('高码');
  if (/1080p|1080i/.test(t)) tags.push('1080P');
  if (/60fps|60帧/.test(t)) tags.push('60帧');
  return tags.slice(0, 3);
}

const cleanText = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const normUrl = (u) => String(u || '').trim().replace(/[?&]+$/, '');

function cleanDate(value) {
  const s = String(value || '').trim();
  if (!s || /^0001-/.test(s)) return '';
  const day = s.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : '';
}

function normalizePan(body, q) {
  const root = body && body.data && typeof body.data === 'object' ? body.data : (body || {});
  const byType = (root && root.merged_by_type) || {};

  const seen = new Set();
  const list = [];
  Object.keys(byType).forEach((type) => {
    (byType[type] || []).forEach((item) => {
      if (!item) return;
      const url = String(item.url || item.share_url || '').trim();
      if (!url) return;
      const key = `${type}|${normUrl(url)}`;
      if (seen.has(key)) return;
      seen.add(key);

      const title = cleanText(item.note || item.title || item.name || q);
      list.push({
        type,
        label: TYPE_LABEL[type] || type,
        title,
        url,
        password: cleanText(item.password || item.pwd),
        date: cleanDate(item.datetime || item.time),
        tags: qualityTagsOf(title),
      });
    });
  });

  list.sort((a, b) => qualityScore(b.title) - qualityScore(a.title));

  return {
    ok: true,
    data: { list: list.slice(0, PAN.limit), total: list.length, query: q },
  };
}

async function searchPan(keyword) {
  const q = cleanText(keyword).slice(0, 60);
  if (!q) return { ok: true, data: { list: [], total: 0, query: '' } };

  const baseUrl = settingsState.panBaseUrl;
  const callPan = () => fetchJson(`${baseUrl}/api/search`, {
    method: 'POST',
    retries: 0,
    timeoutMs: PAN.timeoutMs,
    headers: {
      'content-type': 'application/json',
      'user-agent': PAN.userAgent,
      origin: baseUrl,
      referer: `${baseUrl}/`,
    },
    body: JSON.stringify({ kw: q, res: 'merge', cloud_types: ALL_TYPES, src: 'all' }),
  });

  let res = await callPan();
  // 上游边缘节点偶发 400/502（返回很快），这类失败快速重试一次；超时类失败不重试
  if (!res.ok && /^上游返回/.test(String(res.msg || ''))) res = await callPan();
  if (!res.ok) return res;
  return normalizePan(res.data, q);
}

let mipanToken = { origin: '', value: '', expireAt: 0 };

async function mipanTokenGet(origin) {
  if (mipanToken.origin === origin && mipanToken.value && Date.now() < mipanToken.expireAt) {
    return mipanToken.value;
  }

  const res = await fetchJson(`${origin}/api/token`, {
    retries: 0,
    timeoutMs: PAN.mipanTimeoutMs,
    headers: {
      'user-agent': PAN.userAgent,
      accept: 'application/json',
      referer: `${origin}/`,
    },
  });
  if (!res.ok) return '';
  const token = String((res.data && res.data.token) || '');
  if (!token) return '';
  mipanToken = { origin, value: token, expireAt: Date.now() + 6 * 60 * 60 * 1000 };
  return token;
}

async function searchMipan(keyword) {
  const q = cleanText(keyword).slice(0, 60);
  if (!q) return { ok: true, data: { list: [], total: 0, query: '' } };

  const origin = settingsState.mipanOrigin;
  const callMipan = (token) => fetchJson(`${origin}/api/search`, {
    method: 'POST',
    retries: 0,
    timeoutMs: PAN.mipanTimeoutMs,
    headers: {
      'content-type': 'application/json',
      'user-agent': PAN.userAgent,
      'x-mipan-token': token,
      referer: `${origin}/`,
    },
    body: JSON.stringify({ kw: q }),
  });

  const token = await mipanTokenGet(origin);
  if (!token) return { ok: false, code: CODES.UPSTREAM, msg: '觅搜鉴权失败' };

  let res = await callMipan(token);
  if (!res.ok) {
    // token 可能过期：强制刷新后重试一次
    mipanToken = { origin: '', value: '', expireAt: 0 };
    const fresh = await mipanTokenGet(origin);
    if (fresh) res = await callMipan(fresh);
  }
  if (!res.ok) return res;
  return normalizePan(res.data, q);
}

/* ---------------- 图片代理 ---------------- */

async function imageProxy(url) {
  let target;
  try {
    target = new URL(String(url.searchParams.get('url') || ''));
  } catch {
    return new Response('bad url', { status: 400 });
  }
  if (target.protocol !== 'https:' || !IMAGE_HOST.test(target.hostname)) {
    return new Response('bad host', { status: 400 });
  }
  // 图床偶发连接重置：重试一次（与本地 fetchBuffer 行为一致）
  for (let i = 0; i < 2; i += 1) {
    try {
      const res = await fetchWithTimeout(target.toString(), { headers: { accept: 'image/*' } }, 30_000);
      if (!res.ok || !res.body) continue;
      return new Response(res.body, {
        headers: {
          'content-type': res.headers.get('content-type') || 'image/jpeg',
          'cache-control': 'public, max-age=604800',
        },
      });
    } catch { /* 重试 */ }
  }
  return new Response('upstream error', { status: 502 });
}

/* ---------------- 路由 ---------------- */

const ROUTES = [
  {
    method: 'GET', name: 'home/hot', pattern: /^\/api\/home\/hot$/,
    run: (u) => {
      const limit = clampLimit(u.searchParams.get('limit'), 12);
      return cacheWrap(`hot:${limit}`, LIST_TTL_MS, () => getTrendingToday(limit));
    },
  },
  {
    method: 'GET', name: 'home/week', pattern: /^\/api\/home\/week$/,
    run: (u) => {
      const limit = clampLimit(u.searchParams.get('limit'), 12);
      return cacheWrap(`week:${limit}`, LIST_TTL_MS, () => getTrendingWeek(limit));
    },
  },
  {
    method: 'GET',
    name: (u) => `platform/${u.searchParams.get('network') || '2007'}/p${u.searchParams.get('page') || 1}`,
    pattern: /^\/api\/platform\/tv$/,
    run: (u) => {
      const network = String(u.searchParams.get('network') || '2007').trim();
      const page = clampLimit(u.searchParams.get('page'), 1, 1, 500);
      return cacheWrap(`platform:${network}:p${page}`, LIST_TTL_MS, () => platformTv(network, page));
    },
  },
  {
    method: 'GET', name: 'latest/rows', pattern: /^\/api\/latest\/rows$/,
    run: (u) => {
      const limit = clampLimit(u.searchParams.get('limit'), 18, 1, 40);
      return cacheWrap(`latestRows:${limit}`, LIST_TTL_MS, () => latestRows(limit));
    },
  },
  {
    method: 'GET', name: 'upcoming/rows', pattern: /^\/api\/upcoming\/rows$/,
    run: (u) => {
      const limit = clampLimit(u.searchParams.get('limit'), 18, 1, 40);
      return cacheWrap(`upcomingRows:${limit}`, LIST_TTL_MS, () => upcomingRows(limit));
    },
  },
  {
    method: 'GET', name: 'latest', pattern: /^\/api\/latest$/,
    run: (u) => {
      const limit = clampLimit(u.searchParams.get('limit'), 20, 1, 40);
      const page = clampLimit(u.searchParams.get('page'), 1, 1, 500);
      return cacheWrap(`latest:p${page}:${limit}`, LIST_TTL_MS, () => releaseMixed('latest', limit, page));
    },
  },
  {
    method: 'GET', name: 'upcoming', pattern: /^\/api\/upcoming$/,
    run: (u) => {
      const limit = clampLimit(u.searchParams.get('limit'), 20, 1, 40);
      const page = clampLimit(u.searchParams.get('page'), 1, 1, 500);
      return cacheWrap(`upcoming:p${page}:${limit}`, LIST_TTL_MS, () => releaseMixed('upcoming', limit, page));
    },
  },
  {
    method: 'GET', name: 'anime', pattern: /^\/api\/anime$/,
    run: (u) => {
      const limit = clampLimit(u.searchParams.get('limit'), 20, 1, 40);
      const page = clampLimit(u.searchParams.get('page'), 1, 1, 500);
      return cacheWrap(`anime:p${page}:${limit}`, LIST_TTL_MS, () => releaseMixed('anime', limit, page));
    },
  },
  {
    method: 'GET', name: (u) => `movie/${u.pathname.split('/')[3] || ''}`, pattern: /^\/api\/movie\/([^/]+)$/,
    run: (u, m) => cacheWrap(`movie:${m[1]}`, LIST_TTL_MS, () => getMovieDetail(m[1], 'movie')),
  },
  {
    method: 'GET', name: (u) => `detail/${u.pathname.split('/')[3]}/${u.pathname.split('/')[4]}`, pattern: /^\/api\/detail\/([^/]+)\/([^/]+)$/,
    run: (u, m) => {
      const type = m[1] === 'tv' ? 'tv' : 'movie';
      const id = clampLimit(m[2], 0, 1, 99999999);
      if (!id) return { ok: false, code: CODES.BAD_REQUEST, msg: '影片 id 不合法' };
      return cacheWrap(`detail:${type}:${id}`, LIST_TTL_MS, () => getMovieDetail(id, type));
    },
  },
  {
    method: 'GET', name: 'search', pattern: /^\/api\/search$/,
    run: (u) => {
      const page = clampLimit(u.searchParams.get('page'), 1, 1, 20);
      return searchTitles(u.searchParams.get('q'), page);
    },
  },
  {
    method: 'GET',
    name: (u) => `pan/${u.searchParams.get('engine') === 'pan' ? 'pan' : 'mipan'}`,
    pattern: /^\/api\/pan\/search$/,
    run: async (u) => {
      const q = String(u.searchParams.get('q') || '').trim();
      if (!q) return { ok: true, data: { list: [], total: 0, query: '' } };

      const engine = u.searchParams.get('engine') === 'pan' ? 'pan' : 'mipan';
      const baseUrl = engine === 'pan' ? settingsState.panBaseUrl : settingsState.mipanOrigin;
      const key = `pan:${engine}:${baseUrl}:${q.toLowerCase()}`;
      const hit = cacheGet(key);
      if (hit) return hit;

      // 成功才进缓存，避免把一次上游故障缓存 5 分钟
      const result = engine === 'pan' ? await searchPan(q) : await searchMipan(q);
      if (result.ok) cacheSet(key, result, PAN.cacheTtlMs);
      return result;
    },
  },
  {
    method: 'GET',
    name: (u) => `wogg/${u.searchParams.get('site') || ''}/${u.searchParams.get('cat') || ''}/p${u.searchParams.get('page') || 1}`,
    pattern: /^\/api\/wogg\/list$/,
    run: async (u) => {
      const site = WOGG.sites.find((s) => s.id === String(u.searchParams.get('site') || '')) || WOGG.sites[0];
      const cat = site.cats.includes(String(u.searchParams.get('cat') || '')) ? String(u.searchParams.get('cat')) : site.cats[0];
      const page = clampLimit(u.searchParams.get('page'), 1, 1, 100);
      const key = `wogg:${site.id}:${cat}:p${page}`;
      const hit = cacheGet(key);
      if (hit) return hit;

      const path = site.categoryUrl.replace('{cat}', cat).replace('{page}', page);
      let lastMsg = '';
      for (const domain of site.domains) {
        const res = await fetchHtml(domain + path, { referer: `${domain}/` });
        if (!res.ok) { lastMsg = res.msg; continue; }
        // Cloudflare 盾页等“假 200”也按失败处理，换下一个域名
        if (/just a moment|cf-browser|access denied/i.test(res.data.slice(0, 4000))) {
          lastMsg = '数据源被拦截';
          continue;
        }
        const result = { ok: true, data: { site: site.id, cat, page, base: domain, html: res.data } };
        cacheSet(key, result, LIST_TTL_MS);
        return result;
      }
      return { ok: false, code: CODES.UPSTREAM, msg: lastMsg || '数据源请求失败' };
    },
  },
  {
    method: 'GET',
    name: (u) => `wogg/detail/${u.searchParams.get('site') || ''}/${u.searchParams.get('path') || ''}`,
    pattern: /^\/api\/wogg\/detail$/,
    run: async (u) => {
      const site = WOGG.sites.find((s) => s.id === String(u.searchParams.get('site') || '')) || WOGG.sites[0];
      const path = String(u.searchParams.get('path') || '');
      if (!path.startsWith('/') || path.includes('://')) {
        return { ok: false, code: CODES.BAD_REQUEST, msg: 'path 不合法' };
      }
      const key = `wogg:detail:${site.id}:${path}`;
      const hit = cacheGet(key);
      if (hit) return hit;

      let lastMsg = '';
      for (const domain of site.domains) {
        const res = await fetchHtml(domain + path, { referer: `${domain}/` });
        if (!res.ok) { lastMsg = res.msg; continue; }
        if (/just a moment|cf-browser|access denied/i.test(res.data.slice(0, 4000))) {
          lastMsg = '数据源被拦截';
          continue;
        }
        const result = { ok: true, data: { site: site.id, path, base: domain, html: res.data } };
        cacheSet(key, result, LIST_TTL_MS);
        return result;
      }
      return { ok: false, code: CODES.UPSTREAM, msg: lastMsg || '数据源请求失败' };
    },
  },
  {
    method: 'GET', name: 'settings/get', pattern: /^\/api\/settings$/,
    run: async () => ({ ok: true, data: settingsGet() }),
  },
  {
    method: 'POST', name: 'settings/save', pattern: /^\/api\/settings$/,
    run: async (u, m, request) => {
      let payload = {};
      try { payload = await request.json(); } catch { /* 非法 JSON 按空处理 */ }
      const saved = settingsSave(payload || {});
      if (!saved.ok) return { ok: false, code: CODES.BAD_REQUEST, msg: saved.msg };
      return { ok: true, data: saved.data };
    },
  },
];

/** 统一包装：日志 + 异常收敛成 code，任何失败都不抛给前端 */
async function handleRoute(route, url, match, request) {
  const name = typeof route.name === 'function' ? route.name(url) : route.name;
  try {
    const result = await route.run(url, match, request);
    if (!result.ok) {
      console.warn(`api ${name} upstream code=${result.code} msg=${result.msg}`);
      return json(fail(result.code, result.msg));
    }
    return json(ok(result.data));
  } catch (err) {
    console.error(`api ${name} failed ${err?.message || err}`);
    return json(fail(CODES.INTERNAL, '服务内部错误'));
  }
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);
  const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;

  TMDB_KEY = String(env.TMDB_API_KEY || '').trim();

  if (pathname === '/api/img') {
    if (request.method !== 'GET') return json(fail(CODES.NOT_FOUND, '接口不存在'));
    return imageProxy(url);
  }

  const route = ROUTES.find((r) => r.method === request.method && r.pattern.test(pathname));
  if (!route) return json(fail(CODES.NOT_FOUND, '接口不存在'));

  return handleRoute(route, url, pathname.match(route.pattern), request);
}
