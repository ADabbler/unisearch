import { assertValid, fieldAt } from './config/fields.js';
import { inspectClassifier } from './config/classifier.js';
import { resolveField } from './config/resolve.js';
import { AppError } from './errors.js';
import type { Language } from './i18n/messages.js';
import { prepareParameters } from './routing-parameters.js';
import type { ParameterPlan } from './routing-parameters.js';
import type { SourcePlan } from './search.js';

type Candidate = Exclude<SourcePlan, { provider: 'parallel' }>;
export type SearchProvider = Candidate['provider'];
export interface RoutingPlan {
  query: string;
  candidates: { id: SearchProvider; description: string }[];
  maxSources: number;
  baseUrl: string;
  apiKey: string;
  model: string;
  retries: number;
  parameters: ParameterPlan[];
}

function describe(
  source: Candidate,
  parameters: ParameterPlan | undefined,
  values: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
): string {
  switch (source.provider) {
    case 'model': {
      const types = source.request.tools.map(({ type }) => type as string);
      const targets: string[] = [];
      if (types.some((type) => type.includes('web_search') || type === 'google_search'))
        targets.push('the web');
      if (types.includes('x_search')) targets.push('X posts and threads');
      const synthesis =
        'Investigates questions, compares findings and synthesizes evidence across sources. Returns a written answer with available references.';
      return targets.length ? `Searches ${targets.join(' and ')}. ${synthesis}` : synthesis;
    }
    case 'exa':
      return 'Finds web pages and technical documentation by meaning even when the wording differs. Returns ranked links and relevant excerpts. Can focus on scholarly publications, companies, people, personal sites, news or financial reports. Offers quick lookups and deeper research.';
    case 'keenable':
      return 'Finds web pages using natural language or exact phrases in quotes. Supports site: and -site: in the query. Returns ranked links with snippets and publication dates when available.';
    case 'tavily':
      return 'Looks up facts across the web or focuses on news or finance. Returns links with relevant snippets or summaries. Search depth can favor speed or precision.';
    case 'firecrawl':
      return 'Finds web pages, research sites and PDFs. Specialized indexes cover repository issues, merged pull requests and documentation, or US government publications including laws and court opinions. Returns links with passages or summaries. Defaults to US search.';
    case 'jina':
      return 'Finds images, web pages or news articles. Returns links and descriptions. Image results can include direct image URLs and dimensions.';
    case 'zhipu': {
      if (source.request.platform === 'zai')
        return 'Searches the web with Z.AI Search Prime. Returns links and summaries with source names and publication dates when available.';
      const engines = parameters
        ? Object.keys(parameters.questions.engine.criteria)
        : [source.request.body.search_engine as string];
      const descriptions: Record<string, string> = {
        search_std: 'search_std handles everyday lookups.',
        search_pro: 'search_pro combines multiple search engines.',
        search_pro_sogou: 'search_pro_sogou covers Tencent News, Penguin accounts and Zhihu.',
        search_pro_quark: 'search_pro_quark searches the web through Quark.',
      };
      return `BigModel web search returns links and summaries with source names and publication dates when available. ${engines.map((engine) => descriptions[engine]).join(' ')}`;
    }
    case 'zhipu-mcp': {
      const platform =
        resolveField(values, env, fieldAt('providers.zhipu-mcp.platform')).value === 'zai'
          ? 'Z.AI'
          : 'BigModel';
      return `Finds current web information through ${platform} Coding Plan's webSearchPrime tool. Returns links and summaries when available.`;
    }
    case 'anysearch':
      return 'Combines results from multiple sources and reranks them by query intent. Returns links with snippets or cleaned text when available.';
    case 'tinyfish':
      return 'Searches web pages, news and academic papers. Returns links with titles and snippets. News results can include publishers and dates. Structured paper records can include authors, venue, year, citation count and PDF links. Defaults to US English and honors site: in the query.';
    case 'deepseek':
      return 'Finds web pages across languages and returns links with detailed summaries focused on the query. Results can include authority and rerank scores. Supports site:, -site:, lang:, after: and before: in the query.';
  }
}

export function prepareRouting(
  query: string,
  plans: SourcePlan[],
  maxSources: number,
  values: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
  language: Language,
): RoutingPlan | undefined {
  const sources = plans.filter((source) => source.provider !== 'parallel');
  const parameters = sources.flatMap((source) => {
    const plan = prepareParameters(query, source, values, env, language);
    return plan ? [plan] : [];
  });
  if (sources.length === 1 && !parameters.length) return undefined;
  const { resolved, problems, missing } = inspectClassifier(values, env);
  assertValid(problems, language);
  if (missing.length)
    throw new AppError('MISSING_CONFIG', missing[0].message, { field: missing[0].field! });
  const get = (name: string) =>
    resolved.find((setting) => setting.field.path === `search.routing.classifier.${name}`)!.value;
  return {
    query,
    candidates: sources.map((source) => ({
      id: source.provider,
      description: describe(
        source,
        parameters.find((plan) => plan.provider === source.provider),
        values,
        env,
      ),
    })),
    maxSources,
    baseUrl: get('base_url') as string,
    apiKey: get('api_key') as string,
    model: get('model') as string,
    retries: sources[0].request.retries,
    parameters,
  };
}
