export type AgentToolName = 'watchlist' | 'portfolio' | 'quote' | 'news' | 'sectors' | 'board' | 'changes' | 'history' | 'learning' | 'stocknews' | 'announcements' | 'events' | 'financials' | 'reports' | 'lockups';
export interface AgentSkill { slash: string; name: string; description: string; instruction: string; tools: AgentToolName[]; source: string; prefetch?: boolean }
export interface AgentSkillEntry extends AgentSkill { id: string; enabled: boolean; builtin: boolean; directory?: string; removable: boolean; effective?: boolean }
export interface AgentSkillInstallResult { installed: string[]; skipped: string[] }
export interface AgentModel { id: string; name: string; source: 'ide' | 'byok' }
export interface AgentTrace { id: string; tool: string; input: object; content: string; at: string; error?: boolean }
export interface AgentContextWindow { availableTurns: number; includedReplyIds: string[]; usedReplyIds: string[]; omittedTurns: number }
export interface AgentMessage { id: string; role: 'user' | 'assistant'; text: string; at: string; status?: 'running' | 'completed' | 'cancelled' | 'failed' | 'interrupted'; model?: string; stage?: string; traces?: AgentTrace[]; error?: string; contextWindow?: AgentContextWindow }
export interface AgentSession { id: string; title: string; updatedAt: string; messages: AgentMessage[] }
export interface AgentState { sessions: { id: string; title: string; updatedAt: string }[]; selected?: AgentSession; skills: AgentSkill[]; skillCatalog?: AgentSkillEntry[]; skillErrors?: string[]; skillBusy?: boolean; models: AgentModel[]; error?: string }
export const AGENT_TOOLS: AgentToolName[] = ['watchlist', 'portfolio', 'quote', 'news', 'sectors', 'board', 'changes', 'history', 'learning', 'stocknews', 'announcements', 'events', 'financials', 'reports', 'lockups'];
export const STOCK_AGENT_TOOLS: AgentToolName[] = ['quote', 'history', 'board', 'stocknews', 'announcements', 'events', 'financials', 'reports', 'lockups'];
export class AgentUserError extends Error {}
export const BUILTIN_SKILLS: AgentSkill[] = [
  { slash: 'learn', name: '方法学习', description: '检索方法原文与适用条件', tools: ['learning'], prefetch: false, instruction: '先用 learning 工具查询用户的方法关键词；引用工具证据编号、资料链接和原文行号。仅据展示的原文解释适用条件、失效情形与待验证问题，区分作者经验与当前市场事实。目录匹配不是读到正文，没有可用摘录时明确说明。', source: '内置' },
  { slash: 'summary', name: '资讯摘要', description: '按来源时间整理近期快讯', tools: ['news'], instruction: '按主题整理近期快讯，引用证据编号，标明样本范围和发布时间；没有日期时不能称为今日资讯。', source: '内置' },
  { slash: 'brief', name: '三条简报', description: '三条要点与待核实事项', tools: ['news'], instruction: '输出三条快讯要点，每条注明证据、来源时间和待核实事项。资料不足时不强行凑满三条。', source: '内置' },
  { slash: 'portfolio', name: '持仓巡检', description: '分币种检查持仓与数据缺口', tools: ['portfolio', 'watchlist'], instruction: '列出各币种已知市值、报价缺口和集中度，区分自选与真实持仓，不混加币种，不将股票持仓占比当作全账户仓位。输出观察清单。', source: '内置' },
  { slash: 'explain', name: '个股解读', description: '输入股票代码，核对行情、新闻和公告', tools: ['quote', 'history', 'news', 'stocknews', 'announcements', 'events', 'financials', 'reports', 'lockups'], instruction: '先确定用户指定的唯一个股，按问题选择必要工具，不必取齐全部资料。结合行情、个股新闻、公告、事件、财报和研报整理事实、支持与反对依据、观察条件及缺口。公告索引未读正文，研报评级与EPS属于机构观点和预测；不能把预告、回购计划或标题当成已完成事实。质押为周度存量统计，统计日不是披露日或新增质押日，不能证明历史当时已知；质押不等于违约，不据比例推断平仓线。解禁日期为计划日期，解禁不等于减持或卖出，不据日期已过推定已实施。财报区分报告期和披露日、累计值和期末余额；披露日未知不能作为历史当时已知事实。指数、基金不调用公司资料工具。未核实关联的新闻不推定影响。', source: '内置' },
  { slash: 'scan', name: '板块扫描', description: '板块宽度、收盘持续性、自选及资讯', tools: ['sectors', 'watchlist', 'news'], instruction: '按行业和概念分别列出涨跌、资金流向与上涨宽度，区分当前行情时间和收盘历史截至日期。连续上涨仅据本机相邻交易日快照，incompleteStreak为真时用至少N天；缺失历史不得写成0天。结合自选与快讯列出待跟踪事项；未取得成分映射不得声称自选属于某概念。成分重叠不累加为全市场总量。', source: '内置' },
  { slash: 'board', name: '题材解读', description: '输入唯一 BK 代码，核对板块与成分样本', tools: ['board', 'quote', 'history', 'sectors', 'news'], instruction: '先核对用户指定的唯一BK板块代码；没有唯一代码时先澄清，不替用户挑选其他板块。以board工具的报价和成分样本为主要证据，结合sectors同代码资料与news中可核实关联的新闻，若用户指定唯一个股，核对该股独立报价和日线；页面选择只是研究线索，须在本轮成分证据中确认归属，未找到不等于不属于该板块。分别列出个股自身证据与板块背景，不把板块涨幅或资金流归因到个股，不据单次快照声称联动相关性、领涨地位或超额表现。分别输出板块事实、支持依据、反对依据、确认条件、失效条件和资料缺口。保留来源时间、缓存和部分失败状态。成分样本来自按涨幅排列的第一页，且可能因预算仅展示部分完整记录，不是随机样本，不得外推全板块上涨占比、集中度或全部成分表现。全板块宽度仅使用报价提供的rising/falling口径；历史持续性仅据明确收盘截至日期。净流入和上涨同时出现只是观察条件，不证明主线或后续收益；概念重叠不相加为全市场总量。新闻相关性须逐条核对，不以关键词或板块名称推定催化已确认。缺少指数历史、公告和财报时不补造技术位或经营结论。引用本轮证据编号并给出后续核验清单。', source: '内置' },
];
export function parseAgentPrompt(text: string, skills: AgentSkill[]) {
  const match = /^\/(\w[\w-]*)\b\s*/.exec(text);
  const aliases: Record<string, string> = { s: 'summary', p: 'portfolio', e: 'explain' };
  const slash = match ? aliases[match[1]] || match[1] : undefined;
  const skill = skills.find(item => item.slash === slash);
  if (slash && !skill) throw new Error('Skill 不存在或未启用，请在 Skills 管理中检查');
  return { skill, prompt: match ? text.slice(match[0].length).trim() : text };
}
/** Deliberately small metadata grammar: no executable YAML or arbitrary tool names. */
export function parseAgentSkill(text: string, source: string): AgentSkill {
  if (text.length > 24000) throw new Error('Skill 超过 24,000 字符');
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]+)$/.exec(text);
  if (!match) throw new Error('需要 YAML 头和正文');
  const metadata: Record<string, string> = {}; const tools: string[] = []; let inTools = false;
  for (const line of match[1].split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const item = /^\s+-\s+([a-z]+)\s*$/.exec(line);
    if (item && inTools) { tools.push(item[1]); continue; }
    const field = /^(name|description|slash|tools):\s*(.*?)\s*$/.exec(line);
    if (!field) throw new Error('不支持的 Skill 元数据');
    inTools = field[1] === 'tools'; metadata[field[1]] = field[2].replace(/^['"]|['"]$/g, '');
    if (inTools && field[2]) throw new Error('tools 请使用逐行列表');
  }
  if (!/^[a-z][a-z0-9-]{0,30}$/.test(metadata.slash || '') || ['s', 'p', 'e'].includes(metadata.slash) || !metadata.name || metadata.name.length > 80 || !metadata.description || metadata.description.length > 300 || !match[2].trim()) throw new Error('Skill 名称、描述、slash 或正文不正确');
  if (tools.length > AGENT_TOOLS.length || tools.some(tool => !AGENT_TOOLS.includes(tool as AgentToolName))) throw new Error('Skill 只能使用内置只读工具');
  return { name: metadata.name, description: metadata.description, slash: metadata.slash, instruction: match[2].trim(), tools: Array.from(new Set(tools)) as AgentToolName[], source };
}
