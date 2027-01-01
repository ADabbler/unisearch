import type { ServiceId } from '../config/fields.js';
import type { Language } from './messages.js';
import { colon, text } from './messages.js';

const names: Record<ServiceId, string> = {
  model: 'Model',
  parallel: 'Parallel',
  exa: 'Exa',
  keenable: 'Keenable',
  ctx7: 'Context7',
  sciverse: 'SciVerse',
  anysearch: 'AnySearch',
  tavily: 'Tavily',
  firecrawl: 'Firecrawl',
  jina: 'Jina',
  zhipu: 'Zhipu',
  'zhipu-mcp': 'Zhipu Coding Plan MCP',
  tinyfish: 'TinyFish',
  deepseek: 'DeepSeek',
};
export function providerName(provider: ServiceId, language: Language): string {
  if (language === 'zh') {
    if (provider === 'model') return '模型';
    if (provider === 'zhipu') return '智谱';
    if (provider === 'zhipu-mcp') return '智谱 Coding Plan MCP';
  }
  return names[provider];
}
export function sourceLabel(provider: ServiceId, language: Language): string {
  return `${text(language, 'sourceLabel')}${colon(language)}${providerName(provider, language)}`;
}

export function operationName(operation: string, language: Language): string {
  if (language === 'en') return operation;
  const names: Record<string, string> = {
    search: '搜索',
    catalog: '字段目录',
    fetch: '网页读取',
    extract: '正文提取',
    scrape: '单页抓取',
    map: '站点结构',
    library: '库定位',
    docs: '文档查询',
    domains: '领域目录',
    tree: '目录结构',
    'read-file': '文件读取',
    auth: '凭证验证',
    usage: '额度查询',
    credit_usage: '额度查询',
    models: '模型列表',
    'tools/list': '工具列表',
  };
  return names[operation] ?? operation;
}
