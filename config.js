/* ============================================================
 * 城墙之下 — 平衡配置（单一事实来源）
 * 本文件只放数据，不放逻辑。所有数值经 _balance.js 验算。
 * 修订记录：
 *   v3  放弃"拉平 dps/金币"（数学上无效），改为职能门槛
 *       HP 增速 1.09 → 1.06；BOSS 乘数 5 → 2
 *       三道防爆闸恢复；冰霜/电击数值补齐
 *       声望公式 floor(0.35 * w^1.15)
 *   v4  判据②③解耦：转生改由城墙耐久触发，不再共用清波耗时
 *       倍率改随波次爬坡（MULT_RAMP），第 1 波不再白给 3.6
 *       HP_BASE 10→25 填中段空窗；INITIAL_GOLD 80→120
 *       require 改数组，补 ranged(aoe) / slow(control) 两条腿，新增蜂群
 *   v5  耐久成为转生主奖励：wallSegHP = WALL_SEG_HP×(1+WALL_HP_PER_CORE×core)，线性不封顶
 *       段破（该段失效）与总破（本局结束）拆成两个信号，③ 测段破、终结测深度
 *       巨兽改 bossOnly + 撞墙只扣耐久：否则 boss_cross 是 DPS 闸，城墙池被架空
 *       HP 增速改分段：≤45 波 1.18 填中段并压出首段破，>45 波 1.01 让转生推得动
 *   v6  接线：waveEnemies/waveComposition 从 _balance.js 挪进本文件（页面与验算器共用一份出怪规则）
 *       新增 window.CFG 命名空间——函数不挂在 CONFIG 上，只挂 CONFIG 页面拿不到任何公式
 *       段耐久定稿 WALL_SEG_HP=1200、巨兽 wallDmg=400（1000 会让首段破钉死在 w10 且末波崩成假超时）
 *   v7  经济上调（应急可玩性）：INITIAL_GOLD 120→180、WAVE_GOLD_BASE 10→22、
 *       WAVE_GOLD_PER 3→5、GOLD_PER_KILL_BASE 2→4、GOLD_PER_KILL_PER 0.5→0.8、
 *       HP_GROWTH 1.18→1.13（压前段血量膨胀，配合收入上调）
 *   v8  新增 WIN_WAVE=50：第 50 波清完即通关，画面定格结算
 * ============================================================ */

const CONFIG = {
  /* ---------- 通关 ---------- */
  WIN_WAVE: 50,              // 打到这波清完算通关（0 或 null = 无限模式）

  /* ---------- 经济 ---------- */
  INITIAL_GOLD: 180,         // v7：120→180，开局够买 3 座机枪塔
  WAVE_GOLD_BASE: 22,        // v7：10→22，波次结算保底
  WAVE_GOLD_PER: 5,          // v7：3→5，每波递增
  GOLD_PER_KILL_BASE: 4,     // v7：2→4，单只掉落基础
  GOLD_PER_KILL_PER: 0.8,    // v7：0.5→0.8，击杀金随波涨
  SKIP_BONUS: 0.10,          // 跳过建造窗口 +10% 本波金币
  BUILD_WINDOW: 15,          // 波间建造窗口（秒）
  // Step3-③ 收口：boss/event 波的清波金币系数，原页面与验算器各写死一份 3 / 1.5
  // 注：与 EVENTS[].goldMul（血月 2.0 / 浓雾 1.0）是两套口径，事件波系统接入时必须二选一（见 ③ 自检报告）
  GOLD_BOSS_MUL: 3,
  GOLD_EVENT_MUL: 1.5,

  /* ---------- 空间约束 ---------- */
  WALL_SEGMENTS: 8,          // 城墙 8 段
  SLOTS_PER_SEGMENT: 2,      // 每段 2 个炮位
  MAX_TURRETS: 16,           // 16 格上限（不放宽，避免一次改两变量）
  // 炮位随波次解锁（转生/推进的"解锁型奖励"载体；测算是为填中段空窗）
  SLOT_RAMP: [
    { upTo:20, slots:6 },
    { upTo:45, slots:10 },
    { upTo:Infinity, slots:16 },
  ],

  /* ---------- 升级曲线（增量核心） ---------- */
  DPS_EXP: 1.6,              // DPS(L) = baseDPS * L^DPS_EXP
  UPGRADE_COST_EXP: 1.28,    // 升级成本 = baseCost * UPGRADE_COST_EXP^L（2f 从 COST_EXP 提名，值未动：实测 1.25 起判据③④同时崩，见自检报告）
  MAX_LEVEL: 10,             // 单塔等级上限。页面升级按钮的 disabled 判断引用此字段（此前缺失 → 等级无限升，金币够就能平推 W50）
  // 注：dps/金币 ∝ baseDPS/baseCost，与 L 无关 → 买断性价比无法制造分化
  //     分化由 TURRET_ROLES 的职能标签强制产生，见下方

  /* ---------- 敌人 HP 曲线 ---------- */
  HP_BASE: 25,               // 10 → 25：填中段空窗（第 1 波 8×25=200 血 / 20 dps = 10s）
  HP_GROWTH: 1.13,           // v7：1.18→1.13，压前段血量膨胀（配合收入上调）
  HP_GROWTH_LATE: 1.01,      // 后段增速：近乎持平，DPS 追得上 → 深度靠真实清波推进，不靠城墙变不烂
  HP_GROWTH_SPLIT: 45,       // 分段点
  COUNT_BASE: 8,
  COUNT_PER_WAVE: 1.6,       // count = 8 + floor(w * 1.6)
  SPEED_BASE: 1.0,
  SPEED_PER_WAVE: 0.008,
  SPEED_CAP: 1.8,

  /* ---------- 倍率爬坡（模组/协同随波次才买得起，不再从第 1 波白给 3.6） ---------- */
  MULT_RAMP: [
    { upTo:15, mult:1.0 },
    { upTo:30, mult:1.6 },
    { upTo:50, mult:2.6 },
    { upTo:Infinity, mult:3.6 },
  ],

  /* ---------- 城墙（判据③的信号源，与清波耗时解耦） ---------- */
  WALL_SEG_HP: 1200,         // 每段基础耐久，共 WALL_SEGMENTS 段 = 总 9600（core=0 时）
                             // 1000 实测会让巨兽一撞即破段（③ 钉死在 w10）且首局末波崩成 9789s 死局
  WALL_HP_PER_CORE: 0.06,    // 每核 +6% 段耐久（线性：1000×(1+0.06×core)，实测 core≈268 → 段 17k）
  LEAK_DMG: 200,             // 漏 1 只普通怪 → 该段 -200
  // A1 标定系数（Step3-①）：验算器的 leakPlan 是「全池血量赛跑」，等价于假定 100% DPS 全程作用；
  // 页面是空间路由（射程圆 + 每塔单目标），实测开火占空比只有 0.20~0.37。
  // 漏怪判定按此系数折算成「有效 DPS」，报表与清波耗时仍用标称 DPS。取中值 0.28。
  LEAK_DPS_CALIBRATION: 0.28,
  WALL_PATH_LEN: 6,          // 出怪口到城墙的格数（实测值：12 时第 10 波巨兽永远走不到墙，判据③失效）
  SPAWN_WINDOW: 10,          // 单波投放时长（秒），怪错峰进场
  SLOT_LOST_ON_SEG_DEAD: true,  // 段破 → 该段 2 个炮位停用（Step 2a 已把这条写进玩法，模型必须跟上）
  PRESTIGE_GOLD_PER_CORE: 0, // 已退役：v5 深度改由耐久买，金币奖励会让 boss 闸失去意义（实测 0.35 直接跳到 w100）
  BOSS_CROSS_LOSES_RUN: false,   // 巨兽撞墙 = 扣 wallDmg 耐久，不再直接判负：判负只由城墙总耐久归零产生，
                                 // 否则 ④ 无杠杆（实测：whp 从 0 扫到 0.15，各局终结波次一字不变）

  /* ---------- 难度乘数：挂总血量，不挂单只 ---------- */
  // 单调凸起，非悬崖。BOSS 2.0 而非 5.0
  MULT_NORMAL: 1.0,
  MULT_ELITE: 1.6,           // w % 5 === 0
  MULT_BOSS: 2.0,            // w % 25 === 0 或 w === 10
  MULT_EVENT: 1.4,           // w % 10 === 0（非 BOSS）

  /* ---------- 波次优先级（先判后判，不可重叠） ---------- */
  // 1) BOSS  : w === 10 (demo) 或 w % 25 === 0
  // 2) 事件  : w % 10 === 0 且非 BOSS  → 消费 EVENTS
  // 3) 精英  : w % 5 === 0 且非 BOSS 且非事件
  // 4) 普通  : 其余
  BOSS_WAVES_DEMO: [10],

  /* ---------- 炮台职能标签（分化来源，非性价比） ---------- */
  // tags 说明：
  //   ground / air   —— 能否命中该路径
  //   splash / chain —— 群体判定（等效倍率见 SPLASH_MIN_HITS）
  //   armor_pen_NN   —— 破甲，无视 NN% 正面减伤
  TURRETS: {
    direct: [
      { id:'mg1', line:'direct', tier:1, name:'机枪塔',   cost:50,  baseDPS:10, range:3,   atkSpd:2.0, tags:['ground','single'] },
      { id:'mg2', line:'direct', tier:2, name:'重机枪',   cost:120, baseDPS:24, range:3.5, atkSpd:2.0, tags:['ground','single','pierce_1'] },
      { id:'mg3', line:'direct', tier:3, name:'加农炮',   cost:280, baseDPS:58, range:4.0, atkSpd:1.0, tags:['ground','splash','armor_pen_50'] },
    ],
    aoe: [
      { id:'fl1', line:'aoe', tier:1, name:'火焰喷射', cost:60,  baseDPS:8,  range:2.0, atkSpd:3.0, tags:['ground','ranged','burn'] },
      { id:'fl2', line:'aoe', tier:2, name:'燃烧弹',   cost:130, baseDPS:18, range:2.5, atkSpd:2.5, tags:['ground','ranged','burn_aoe'] },
      { id:'fl3', line:'aoe', tier:3, name:'榴弹炮',   cost:300, baseDPS:46, range:4.0, atkSpd:0.8, tags:['ground','ranged','splash_2'] },
    ],
    control: [
      { id:'ic1', line:'control', tier:1, name:'冰霜塔', cost:55,  baseDPS:5,  range:3.0, atkSpd:1.5, tags:['ground','air','slow_20'] },
      { id:'ic2', line:'control', tier:2, name:'减速场', cost:140, baseDPS:11, range:3.5, atkSpd:1.2, tags:['ground','air','slow_35'] },
      { id:'ic3', line:'control', tier:3, name:'冰冻炮', cost:320, baseDPS:26, range:4.0, atkSpd:1.0, tags:['ground','air','freeze_15'] },
    ],
    special: [
      { id:'el1', line:'special', tier:1, name:'电击塔',   cost:65,  baseDPS:12, range:3.0, atkSpd:1.5, tags:['ground','air','chain_1'] },
      { id:'el2', line:'special', tier:2, name:'连锁闪电', cost:150, baseDPS:28, range:3.5, atkSpd:1.3, tags:['ground','air','chain_2'] },
      { id:'el3', line:'special', tier:3, name:'特斯拉',   cost:340, baseDPS:60, range:4.0, atkSpd:1.0, tags:['ground','air','chain_3','armor_pen_30'] },
    ],
  },

  /* ---------- 敌人（require 为数组；每一项都必须有对应标签的塔，否则漏怪打穿城墙） ---------- */
  // require 语义 → 塔标签：
  //   air    → tags 含 'air'          （control / special 两条线，重叠保留）
  //   armor_pen → tags 含 'armor_pen_*'（direct 的 mg3 / special 的 el3）
  //   ranged → tags 含 'ranged'        （仅 aoe 线）
  //   slow   → tags 含 'slow_*'/'freeze_*'（仅 control 线）
  ENEMIES: [
    { wave:1,  id:'walker', name:'行尸',   hpMul:1.0, speedMul:1.0, special:'none',            require:[],            wallDmg:200 },
    { wave:2,  id:'runner', name:'疾行者', hpMul:0.7, speedMul:2.5, special:'none',            require:[],            wallDmg:200 },
    { wave:7,  id:'shield', name:'盾卫',   hpMul:2.5, speedMul:0.8, special:'front_reduce_80', require:['armor_pen'], wallDmg:200 },
    { wave:6,  id:'acid',   name:'自爆酸虫', hpMul:0.5, speedMul:1.5, special:'wall_dmg_300',  require:['ranged'],    wallDmg:300 },
    { wave:8,  id:'flyer',  name:'飞行蝠群', hpMul:0.6, speedMul:1.8, special:'air_path',      require:['air'],       wallDmg:200 },
    { wave:9,  id:'swarm',  name:'蜂群',   hpMul:0.4, speedMul:3.0, special:'none',            require:['slow'],      wallDmg:200 },
    // countCap:1 → 巨兽每波只出 1 只。若与其余兵种均分，第 10 波总血量会跳 14 倍（实测），
    // 那是构成模型的假难度，不是设计意图。
    { wave:10, id:'behemoth', name:'巨兽', hpMul:40, speedMul:0.5, special:'boss_cross_wall',  require:['air'], countCap:1, wallDmg:400, bossOnly:true },
    // wallDmg 400 = 段耐久的 1/3：巨兽过墙只撕掉三分之一段，破段仍要靠漏怪累积。
    // 实测 1000/1200 时首段破钉死在 w10（③ 靠 boss 触发，玩家动作无杠杆），400 时首段破 w15。
  ],
  AIR_PATH_MUL: 0.7,         // 飞行单位直线进场，路程打折 → 到达更早，更容易漏

  /* ---------- 群体等效倍率：命中数达标才算（验算器口径，无空间模型） ---------- */
  SPLASH_MIN_HITS: 3, SPLASH_MULT: 2.2,
  CHAIN_MIN_HITS: 2,  CHAIN_MULT: 1.8,

  /* ---------- 页面前端口径：按坐标判定（Step3-③ 从页面 GROUP 收进 config） ---------- */
  SPLASH_RADIUS_CELLS: 1,    // 溅射副目标判定半径（格，页面按 PPM 换算成像素）
  SPLASH_TARGET_MUL: 0.5,    // 溅射副目标伤害 = 主目标 dps × 此比值
  CHAIN_TARGET_MUL: 0.3,     // 连锁弹射每只伤害 = 主目标 dps × 此比值
  SELL_RATE: 0.5,            // 拆除返还 = floor(累计投入 × SELL_RATE)

  /* ---------- 事件（消费 isEvent，消除悬空引用） ---------- */
  EVENTS: [
    { id:'blood_moon', name:'血月', countMul:1.8, goldMul:2.0, rangedHitMul:1.0 },
    { id:'fog',        name:'浓雾', countMul:1.0, goldMul:1.0, rangedHitMul:0.6 },
  ],

  /* ---------- 模组（4 个，独立乘区） ---------- */
  MODULES: {
    ap_round:     { name:'穿甲弹',   mult:1.15, zone:'mod' },
    extended_mag: { name:'扩容弹匣', mult:1.25, zone:'atkspd' },
    stable_mount: { name:'稳定支架', mult:1.20, zone:'range' },
    overload_core:{ name:'过载核心', mult:1.50, zone:'mod', selfDpsPct:0.01 },
  },
  MOD_SLOTS_T1: 2, MOD_SLOTS_T3: 3,

  /* ---------- 协同（2 组） ---------- */
  SYNERGIES: {
    evaporate:  { name:'蒸发',     mult:1.6, need:['slow','burn'], note:'冰+火相邻' },
    resonance:  { name:'电弧共鸣', chainAdd:2, need:['chain','chain'], note:'双电相邻' },
  },

  /* ---------- 天赋（4 系 × 3 节点） ---------- */
  TALENTS: {
    defense: [
      { id:'d1', name:'加固墙体', val:0.20, cost:1, zone:'wall' },
      { id:'d2', name:'快速修复', val:0.50, cost:2, zone:'wall' },
      { id:'d3', name:'铁壁',     val:0.15, cost:3, zone:'wall' },
    ],
    offense: [
      { id:'o1', name:'弹道优化', val:0.15, cost:1, zone:'dmg' },
      { id:'o2', name:'暴击训练', val:0.10, cost:2, zone:'crit' },
      { id:'o3', name:'战争机器', val:0.25, cost:3, zone:'dmg' },
    ],
    economy: [
      { id:'e1', name:'战利品',   val:0.25, cost:1, zone:'gold' },
      { id:'e2', name:'转生红利', val:0.20, cost:2, zone:'core' },
      { id:'e3', name:'资本运作', val:0.50, cost:3, zone:'offline' },
    ],
    exploration: [
      { id:'x1', name:'侦察兵',   val:0.50, cost:1, zone:'sortie' },
      { id:'x2', name:'遗物学者',   val:0.30, cost:2, zone:'rare' },
      { id:'x3', name:'远古知识', val:0.30, cost:3, zone:'tech' },
    ],
  },
  TALENT_TOTAL_COST: 24,     // 单系 6，四系 24

  /* ---------- 声望 ---------- */
  PRESTIGE_A: 0.35,
  PRESTIGE_EXP: 1.15,       // floor(0.35 * w^1.15): 10→4, 25→14, 50→31, 100→69
  // v9 新增：转生历史进度奖励（独立通道，不与 PRESTIGE_GOLD_PER_CORE 混）
  // 仅当本次转生刷新了历史最高波次时给一次：超出 1 波 × 此值，奖励计入下一局起始金币
  BEST_WAVE_BONUS_PER: 3,

  /* ---------- 三道防爆闸（防 1e19 复发） ---------- */
  GUARD: {
    zoneCap: 3.0,            // 单乘区总加成上限 ×3.0
    diminishingK: 0.5,       // 边际递减：1 + x/(1 + x*0.5)
    softCap: {
      atkSpd: 5.0,           // 次/秒
      crit: 0.75,            // 暴击率
      damageReduce: 0.80,    // 减伤
      slow: 0.70,            // 移速减免
    },
    zones: ['mod','atkspd','range','dmg','synergy','talent','prestige','event'],
  },

  /* ---------- 离线 ---------- */
  OFFLINE_RATE: 0.6,
  OFFLINE_CAP_SEC: 28800,   // 8 小时
  GOLD_SMOOTH_WAVES: 3,     // avgGoldPerSec 取最近 3 波滚动

  /* ---------- 存档 ---------- */
  SAVE_KEY: 'castle_defense_v1',
  SAVE_VERSION: 1,
};

/* ---------- 纯函数：数值查询（无副作用，便于验算器复用） ---------- */

function turretDPS(base, level) {
  return base * Math.pow(level, CONFIG.DPS_EXP);
}

function upgradeCost(baseCost, level) {
  return Math.floor(baseCost * Math.pow(CONFIG.UPGRADE_COST_EXP, level));
}

// 边际递减：同乘区内堆叠
function diminish(x, k) {
  if (x <= 0) return 1;
  const K = (k === undefined) ? CONFIG.GUARD.diminishingK : k;
  return 1 + x / (1 + x * K);
}

// 单乘区封顶
function clampZone(mult) {
  return Math.min(mult, CONFIG.GUARD.zoneCap);
}

function prestigeCore(wave) {
  return Math.floor(CONFIG.PRESTIGE_A * Math.pow(wave, CONFIG.PRESTIGE_EXP));
}

function waveType(w) {
  if (w === 10 || w % 25 === 0) return 'boss';
  if (w % 10 === 0) return 'event';
  if (w % 5 === 0) return 'elite';
  return 'normal';
}

function waveMult(w) {
  const t = waveType(w);
  if (t === 'boss')  return CONFIG.MULT_BOSS;
  if (t === 'event') return CONFIG.MULT_EVENT;
  if (t === 'elite') return CONFIG.MULT_ELITE;
  return CONFIG.MULT_NORMAL;
}

// 清波固定金币（不含击杀掉落、不含跳过奖励、不含天赋 goldBonus）。
// Step3-③ 收口：公式原先在页面 waveGold 与验算器 waveGold 各写一份，系数 3 / 1.5 两边都写死。
function waveClearGold(w) {
  const t = waveType(w);
  return (CONFIG.WAVE_GOLD_BASE + w * CONFIG.WAVE_GOLD_PER)
       * (t === 'boss'  ? CONFIG.GOLD_BOSS_MUL  : 1)
       * (t === 'event' ? CONFIG.GOLD_EVENT_MUL : 1);
}

function enemySingleHP(w) {
  // 分段增速：≤SPLIT 波走 HP_GROWTH，之后走 HP_GROWTH_LATE
  const s = CONFIG.HP_GROWTH_SPLIT || Infinity;
  const late = CONFIG.HP_GROWTH_LATE || CONFIG.HP_GROWTH;
  return CONFIG.HP_BASE * Math.pow(CONFIG.HP_GROWTH, Math.min(w, s) - 1) *
                                Math.pow(late, Math.max(0, w - s));
}

function enemyCount(w) {
  return CONFIG.COUNT_BASE + Math.floor(w * CONFIG.COUNT_PER_WAVE);
}

function waveTotalHP(w) {
  return enemySingleHP(w) * enemyCount(w) * waveMult(w);
}

/* ---------- 本波出怪构成（从 _balance.js 挪来，页面与验算器共用一份） ---------- */
function waveEnemies(w) {
  return CONFIG.ENEMIES.filter(e => e.wave <= w);
}
// 本波构成：有 countCap 的兵种按上限出，其余在已解锁兵种间均分
// bossOnly 兵种（巨兽）只在 boss 波出现——否则它从第 10 波起每波都出，
// 而 boss_cross_wall 是 DPS 闸，会让每局都在同一波判负，城墙耐久完全没有发言权（实测）
function waveComposition(w) {
  const boss = waveType(w) === 'boss';
  const es = waveEnemies(w).filter(e => boss || !e.bossOnly);
  let n = enemyCount(w);
  const capped = es.filter(e => e.countCap);
  const rest = es.filter(e => !e.countCap);
  const alloc = {};
  capped.forEach(e => { alloc[e.id] = Math.min(e.countCap, n); n -= alloc[e.id]; });
  const pool = rest.length ? rest : capped;
  const per = Math.floor(n / pool.length);
  let rem = n - per * pool.length;
  pool.forEach(e => {
    const c = per + (rem > 0 ? 1 : 0);
    if (rem > 0) rem--;
    alloc[e.id] = (alloc[e.id] || 0) + c;
  });
  return es.map(e => ({
    e, count: alloc[e.id] || 0,
    hpEach: enemySingleHP(w) * e.hpMul * waveMult(w),
  })).filter(g => g.count > 0);
}

// 倍率爬坡：模组/协同要到对应波次才买得起，第 1 波不享受
function baseMult(w) {
  const row = CONFIG.MULT_RAMP.find(r => w <= r.upTo) || CONFIG.MULT_RAMP[CONFIG.MULT_RAMP.length - 1];
  return row.mult;
}

// 本波标准移速（含每波增速与上限）
function enemySpeed(w) {
  return Math.min(CONFIG.SPEED_BASE + w * CONFIG.SPEED_PER_WAVE, CONFIG.SPEED_CAP);
}

// 转生后的开局金币（金币型奖励；实测前 10 波是金币受限，倍率型奖励推不动墙）
function startGold(core) {
  return Math.floor(CONFIG.INITIAL_GOLD * (1 + (core || 0) * CONFIG.PRESTIGE_GOLD_PER_CORE));
}

// 城墙每段耐久：转生的独立奖励轨。线性不封顶（1+k×core），不用复利——
// 实测复利 1.03^core 在 core=228 时把段耐久推到 105 万，判负条件失效，属于 zoneCap 要防的失控。
// 本轨不吃 GUARD.zoneCap：它不是伤害乘区，是「能扛几次漏怪」的生命条。
function wallSegHP(core) {
  return Math.round(CONFIG.WALL_SEG_HP * (1 + (CONFIG.WALL_HP_PER_CORE || 0) * (core || 0)));
}

// 本波可用炮位数 = 波次解锁位 + 转生核心兑换的额外位
function slotCap(w) {
  let base = CONFIG.MAX_TURRETS;
  if (CONFIG.SLOT_RAMP) {
    const row = CONFIG.SLOT_RAMP.find(r => w <= r.upTo);
    base = row ? row.slots : CONFIG.MAX_TURRETS;
  }
  return Math.min(base, CONFIG.MAX_TURRETS);
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { CONFIG, turretDPS, upgradeCost, diminish, clampZone,
                     prestigeCore, waveType, waveMult, waveClearGold, enemySingleHP, enemyCount,
                     waveTotalHP, baseMult, enemySpeed, slotCap, startGold, wallSegHP,
                     waveEnemies, waveComposition };
}

/* 浏览器侧统一命名空间：函数不在 CONFIG 对象上，只挂 CONFIG 会让页面拿不到任何公式 */
if (typeof window !== 'undefined') {
  window.CFG = { CONFIG, turretDPS, upgradeCost, diminish, clampZone,
    prestigeCore, waveType, waveMult, waveClearGold, enemySingleHP, enemyCount,
    waveTotalHP, baseMult, enemySpeed, slotCap, startGold, wallSegHP,
    waveEnemies, waveComposition };
}