import { isDeepStrictEqual } from 'node:util';
import {
  assertValid,
  fieldAt,
  providers,
  searchProviders,
  putValue,
  redact,
  validate,
  valueAt,
} from './config/fields.js';
import type { Field, Provider } from './config/fields.js';
import { inspectClassifier } from './config/classifier.js';
import { prepareMutation, checkCancellation, validateConfigChanges } from './config/manage.js';
import type { Mutation } from './config/manage.js';
import type { ConfigDocument } from './config/read.js';
import type { ConfigContext } from './config/path.js';
import { parentProblems, resolveField } from './config/resolve.js';
import { localStatus } from './config/status.js';
import type { State } from './config/status.js';
import { updateConfig } from './config/write.js';
import { AppError, failure, publicError } from './errors.js';
import { resolveLanguage } from './i18n/index.js';
import { colon, text } from './i18n/messages.js';
import type { Language, MessageKey } from './i18n/messages.js';
import { providerName } from './i18n/providers.js';
import type { Choice, ChoiceStatus, Prompts } from './cli/prompts.js';
import { PromptBack, selectSkillTargets } from './cli/prompts.js';
import { skillCheckStatus } from './output/skills.js';
import { operations } from './providers/operations.js';
import { skillTargets, targetPaths } from './skills/targets.js';
import type { SkillTarget, TargetPath } from './skills/targets.js';
import { manageSkills } from './skills/manage.js';
import { success } from './result.js';
import type { ErrorDetails, JsonObject, JsonValue, Outcome } from './result.js';

export const setupFields: Record<Provider, string[]> = {
  model: ['base_url', 'protocol', 'api_key', 'model.id', 'model.effort'],
  exa: ['base_url', 'api_key'],
  keenable: ['base_url', 'api_key'],
  ctx7: ['base_url', 'api_key'],
  sciverse: ['base_url', 'api_key'],
  anysearch: ['base_url', 'api_key'],
  tavily: ['base_url', 'api_key'],
  firecrawl: ['base_url', 'api_key'],
  jina: ['search_url', 'reader_url', 'api_key'],
  zhipu: ['platform', 'base_url', 'api_key'],
  'zhipu-mcp': ['platform', 'base_url', 'api_key'],
  tinyfish: ['search_url', 'fetch_url', 'api_key'],
  deepseek: ['base_url', 'api_key'],
};
export type SetupData = JsonObject & { config: JsonObject };

const choiceLabels: Record<string, string> = {
  responses: 'Responses',
  'chat-completions': 'Chat Completions',
  bigmodel: 'BigModel',
  zai: 'Z.AI',
};
const languageLabels: Record<Language, string> = { zh: '中文', en: 'English' };
type StatusLabel = readonly [symbol: string, label: MessageKey, color?: ChoiceStatus['color']];
const serviceStatusLabels: Record<State | 'partial', StatusLabel> = {
  ready: ['✓', 'ready', 'green'],
  partial: ['◐', 'setupServicePartial', 'yellow'],
  missing: ['–', 'setupServiceMissing'],
  disabled: ['×', 'disabled'],
  invalid: ['!', 'setupServiceInvalid', 'red'],
};
const serviceDescriptions: Record<Provider, MessageKey> = {
  model: 'modelSetupDescription',
  exa: 'exaSetupDescription',
  keenable: 'keenableSetupDescription',
  tavily: 'tavilySetupDescription',
  firecrawl: 'firecrawlSetupDescription',
  ctx7: 'ctx7SetupDescription',
  jina: 'jinaSetupDescription',
  zhipu: 'zhipuSetupDescription',
  'zhipu-mcp': 'zhipuMcpSetupDescription',
  anysearch: 'anysearchSetupDescription',
  tinyfish: 'tinyfishSetupDescription',
  deepseek: 'deepseekSetupDescription',
  sciverse: 'sciverseSetupDescription',
};
const xaiBaseUrl = 'https://api.x.ai/v1';
const xaiTools = ['web_search', 'x_search'];
type SetupEdit = { key: string; value: JsonValue };

function choiceStatus([symbol, label, color]: StatusLabel, language: Language): ChoiceStatus {
  return { label: `${symbol} ${text(language, label)}`, color };
}

function serviceName(provider: Provider, language: Language): string {
  if (provider === 'model') return text(language, 'modelCommand');
  return providerName(provider, language);
}

function fieldName(suffix: string, language: Language): string {
  const zh = language === 'zh';
  switch (suffix) {
    case 'api_key':
      return 'API Key';
    case 'base_url':
      return zh ? 'API 地址' : 'API URL';
    case 'reader_url':
      return zh ? '网页读取地址' : 'Reader URL';
    case 'search_url':
      return zh ? '搜索地址' : 'Search URL';
    case 'fetch_url':
      return zh ? '网页读取地址' : 'Fetch URL';
    case 'model.id':
      return zh ? '模型 ID' : 'model ID';
    case 'model.effort':
      return zh ? '思考等级' : 'reasoning effort';
    case 'protocol':
      return zh ? '协议' : 'protocol';
    case 'platform':
      return zh ? '平台' : 'platform';
    default:
      throw new Error(`Unknown setup field: ${suffix}`);
  }
}

function previewValue(field: Field, value: JsonValue | undefined): string {
  if (value === undefined) return '';
  const shown = String(value);
  if (field.kind === 'credential') {
    if (shown.length <= 8) return '••••••••';
    const visible = shown.length > 12 ? 4 : 2;
    return `${shown.slice(0, visible)}•••${shown.slice(-visible)}`;
  }
  return field.kind === 'protocol' || field.choices ? (choiceLabels[shown] ?? shown) : shown;
}

export class SetupDraft {
  private edits = new Set<string>();
  conflict?: ConfigDocument;
  selections = new Map<string, string>();
  selected: Provider[] = [];
  skills: SkillTarget[] = [];
  values: Record<string, unknown>;
  constructor(
    public document: ConfigDocument,
    readonly context: ConfigContext,
    public language: Language,
  ) {
    this.values = structuredClone(document.values);
  }
  set(key: string, value: string): void {
    this.values = prepareMutation(
      { ...this.document, values: this.values },
      this.context.env,
      this.language,
      key,
      value,
    ).values;
    this.edits.add(key);
  }
  selectServices(selected: Provider[]): void {
    for (const entries of [this.edits, this.selections])
      for (const key of entries.keys())
        if (key.startsWith('providers.') && !selected.includes(key.split('.')[1] as Provider))
          entries.delete(key);
    const values = structuredClone(this.document.values) as JsonObject;
    for (const key of this.edits) putValue(values, key, valueAt(this.values, key) as JsonValue);
    this.values = values;
    this.selected = selected;
    for (const provider of selected)
      if (valueAt(this.values, `providers.${provider}.enabled`) === false)
        this.set(`providers.${provider}.enabled`, 'true');
  }
  changes(): JsonObject[] {
    return redactedChanges(this.editedValues());
  }
  editedValues(current?: ConfigDocument): SetupEdit[] {
    const edits: SetupEdit[] = [];
    for (const key of this.edits) {
      const value = valueAt(this.values, key) as JsonValue;
      if (isDeepStrictEqual(valueAt(this.document.values, key), value)) continue;
      if (current && isDeepStrictEqual(valueAt(current.values, key), value)) continue;
      edits.push({ key, value });
    }
    return edits;
  }
  overrides(): JsonObject {
    return Object.fromEntries(
      [...this.edits].flatMap((key) => {
        const environment = fieldAt(key).environment;
        return environment && this.context.env[environment] !== undefined
          ? [[key, environment]]
          : [];
      }),
    );
  }
  targets(): TargetPath[] {
    return targetPaths(this.skills, this.context);
  }
  pending(): SetupData {
    return {
      config: { path: this.document.path, state: 'not_saved' },
      ...(this.skills.length
        ? { skills: this.targets().map((target) => ({ ...target, state: 'not_started' })) }
        : {}),
    };
  }
  mutation(current: ConfigDocument): Mutation {
    const edits = this.editedValues(current);
    if (edits.some(({ key }) => overlappingEdit(this, current, key))) {
      this.conflict = current;
      throw new AppError('INVALID_CONFIG', 'setupConfigConflict', { reason: 'config_conflict' });
    }
    const values = mergeEdits(current, edits);
    validateConfigChanges(
      current.values,
      values,
      edits.map(({ key }) => key),
    );
    return {
      values,
      changed: edits.length > 0,
      data: {
        changed: false,
        changes: redactedChanges(edits),
      },
    };
  }
  rebase(current: ConfigDocument, edits: SetupEdit[]): void {
    const values = mergeEdits(current, edits);
    const editedKeys = new Set(edits.map(({ key }) => key));
    validateConfigChanges(current.values, values, [...editedKeys]);
    const previousEdits = this.editedValues();
    const languageChanged = previousEdits.some(
      ({ key, value }) => key === 'language' && value !== values.language,
    );
    if (languageChanged) this.language = resolveLanguage(this.context, values);
    for (const { key } of previousEdits) if (!editedKeys.has(key)) this.selections.delete(key);
    this.document = { ...current, path: this.document.path };
    this.values = values;
    this.edits = editedKeys;
    this.conflict = undefined;
  }
  current(key: string) {
    const field = fieldAt(key);
    const env =
      field.environment && this.edits.has(key)
        ? { ...this.context.env, [field.environment]: undefined }
        : this.context.env;
    return resolveField(this.values, env, field);
  }
  preview(key: string): string {
    const field = fieldAt(key),
      item = this.current(key);
    const zh = this.language === 'zh';
    if (item.problems.length) return zh ? '配置非法' : 'invalid configuration';
    if (item.value === undefined) return '';
    const value = previewValue(field, item.value);
    let origin = item.source;
    if (item.source === 'config' && this.edits.has(key)) origin = zh ? '待保存' : 'pending';
    else if (item.source === 'config') origin = zh ? '已配置' : 'configured';
    else if (item.source === 'default') origin = zh ? '默认' : 'default';
    return `${origin}${colon(this.language)}${value}`;
  }
}

function redactedChanges(edits: SetupEdit[]): JsonObject[] {
  return edits.map(({ key, value }) => ({ key, value: redact(fieldAt(key), value) }));
}

function mergeEdits(current: ConfigDocument, edits: SetupEdit[]): JsonObject {
  const values = structuredClone(current.values) as JsonObject;
  for (const { key, value } of edits) putValue(values, key, value);
  return values;
}

function overlappingEdit(draft: SetupDraft, current: ConfigDocument, key: string): boolean {
  return (
    parentProblems(current.values, key).length > 0 ||
    !isDeepStrictEqual(valueAt(draft.document.values, key), valueAt(current.values, key))
  );
}

function displayConflictValue(field: Field, value: unknown, language: Language): string {
  if (value === undefined) return text(language, 'setupConflictUnset');
  if (validate(field, value)) return text(language, 'invalid');
  return typeof value === 'string' ? value : JSON.stringify(value);
}

async function reviewSetupConflicts(draft: SetupDraft, prompts: Prompts, nextPage: () => void) {
  const current = draft.conflict!;
  const language = draft.language;
  const back = { value: 'back', label: text(language, 'setupConflictBack'), action: true };
  const disk = { value: 'disk', label: text(language, 'setupConflictKeepDisk') };
  const keep = { value: 'draft', label: text(language, 'setupConflictKeepDraft') };
  const edits = draft.editedValues(current);
  const retained: SetupEdit[] = [];
  async function choose(details: string[], choices: Choice[]) {
    nextPage();
    const decision = await prompts.select(
      text(language, 'setupReview'),
      [...choices, back],
      'back',
      language,
      {
        menu: { details, separateBefore: 'back' },
      },
    );
    if (decision === 'back') throw new PromptBack();
    return decision;
  }
  for (const edit of edits) {
    const { key, value } = edit;
    if (!overlappingEdit(draft, current, key)) {
      retained.push(edit);
      continue;
    }
    const parent = parentProblems(current.values, key)[0];
    const field = fieldAt(key);
    const credential = field.kind === 'credential';
    const diskValue = valueAt(current.values, key);
    const heading =
      credential && !parent && diskValue === undefined
        ? 'setupConflictCredentialRemoved'
        : 'setupConflictField';
    const details = [text(language, heading).replace('{field}', parent?.field ?? key)];
    if (parent) details.push(text(language, parent.message));
    if (!credential) {
      const label = (message: MessageKey, value: unknown) =>
        text(language, message) + colon(language) + displayConflictValue(field, value, language);
      if (!parent) details.push(label('setupConflictDiskValue', diskValue));
      details.push(label('setupConflictDraftValue', value));
    }
    const decision = await choose(details, parent ? [disk] : [disk, keep]);
    if (decision === 'draft') retained.push(edit);
  }
  try {
    draft.rebase(current, retained);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    const { message, details } = error.public(language);
    await choose(details?.field ? [String(details.field), message] : [message], []);
  }
}

function settingProblem(draft: SetupDraft, key: string, input: string): string | undefined {
  try {
    prepareMutation(
      { ...draft.document, values: draft.values },
      draft.context.env,
      draft.language,
      key,
      input,
    );
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    const { message, details } = error.public(draft.language);
    const field = details?.field;
    return field && field !== key ? `${field}${colon(draft.language)}${message}` : message;
  }
}

function promptSetting(draft: SetupDraft, prompts: Prompts, key: string, message: string) {
  const field = fieldAt(key);
  return prompts.input(
    message,
    field.kind === 'credential',
    (input) => (input === '' ? undefined : settingProblem(draft, key, input)),
    draft.language,
    previewValue(field, draft.current(key).value),
  );
}

async function promptServices(draft: SetupDraft, prompts: Prompts): Promise<void> {
  const { language } = draft;
  const zh = language === 'zh';
  const { services } = localStatus(draft.values, draft.context.env, language, operations);
  const selected = await prompts.multi(
    text(language, 'setupSelectServices'),
    providers.map((provider) => {
      const service = services.find((item) => item.provider === provider)!;
      const state = service.state === 'ready' && service.operations ? 'partial' : service.state;
      return {
        value: provider,
        label: serviceName(provider, language),
        status: choiceStatus(serviceStatusLabels[state], language),
        description: text(language, serviceDescriptions[provider]),
      };
    }),
    draft.selected,
    language,
  );
  draft.selectServices(providers.filter((provider) => selected.includes(provider)));
  for (const provider of draft.selected) {
    const providerOperations = operations.filter((operation) => operation.provider === provider);
    const name = serviceName(provider, language);
    const actionName = zh && /^[A-Za-z0-9]/.test(name) ? ` ${name}` : name;
    let askModelTools = false;
    let modelUsesXai = false;
    for (const suffix of setupFields[provider]) {
      if (provider === 'model' && suffix === 'protocol' && modelUsesXai) continue;
      const key = `providers.${provider}.${suffix}`,
        field = fieldAt(key);
      const fieldLabel = fieldName(suffix, language);
      const label = `${name} ${fieldLabel}`;
      const optional =
        providerOperations.some((operation) => operation.optional?.includes(key)) &&
        !providerOperations.some((operation) => operation.required.includes(key));
      const detail = draft.preview(key) || (optional ? text(language, 'setupOptional') : '');
      let preview = '';
      if (detail) preview = zh ? `（${detail}）` : ` (${detail})`;
      const isChoice = suffix === 'protocol' || suffix === 'platform';
      const selectionLabel = isChoice ? `${name}${fieldLabel}` : `${actionName} ${fieldLabel}`;
      const selectionTitle = zh ? `请选择${selectionLabel}${preview}` : `Select ${label}${preview}`;
      let input: string;
      if (isChoice) {
        const choices =
          suffix === 'protocol' ? ['responses', 'chat-completions'] : field.choices!.map(String);
        const resolved = draft.current(key);
        input = await prompts.select(
          selectionTitle,
          choices.map((value) => ({
            value,
            label: choiceLabels[value],
          })),
          resolved.value === undefined ? '' : String(resolved.value),
          language,
          {
            validate: (value) =>
              value === undefined || value === resolved.value
                ? undefined
                : settingProblem(draft, key, value),
          },
        );
        if (input === resolved.value) continue;
      } else {
        if (field.kind === 'url') {
          const resolved = draft.current(key);
          const choices: Choice[] = [];
          let currentLabel = zh ? '当前地址' : 'Current URL';
          if (provider === 'model') {
            if (resolved.value !== undefined)
              choices.push({ value: 'current', label: currentLabel });
            choices.push({ value: 'xai', label: text(language, 'setupXaiPreset') });
          } else {
            if (resolved.source === 'default') currentLabel = zh ? '默认' : 'Default';
            choices.push({ value: 'current', label: currentLabel });
          }
          choices.push({ value: 'custom', label: zh ? '自定义' : 'Custom' });
          const mode = await prompts.select(
            selectionTitle,
            choices,
            draft.selections.get(key) ?? choices[0].value,
            language,
          );
          draft.selections.set(key, mode);
          if (mode === 'current') continue;
          if (provider === 'model' && mode === 'xai') {
            modelUsesXai = true;
            draft.set(key, xaiBaseUrl);
            const protocolKey = 'providers.model.protocol';
            const effective = draft.current(protocolKey);
            const withoutEnv = resolveField(draft.values, {}, effective.field);
            if (effective.value !== 'responses' || withoutEnv.value !== 'responses')
              draft.set(protocolKey, 'responses');
            draft.set('providers.model.tools', JSON.stringify(xaiTools));
            continue;
          }
          if (provider === 'model') askModelTools = true;
        }
        let inputTitle = zh ? `配置${actionName} ${fieldLabel}` : `Configure ${label}`;
        if (zh && (suffix === 'model.id' || suffix === 'model.effort'))
          inputTitle = `配置${name}的${fieldLabel}`;
        const titlePreview = field.kind === 'url' ? '' : preview;
        input = await promptSetting(draft, prompts, key, `${inputTitle}${titlePreview}`);
      }
      if (input !== '') draft.set(key, input);
    }
    if (provider === 'model' && askModelTools) {
      const key = 'providers.model.tools';
      const hasCurrentTools = valueAt(draft.values, key) !== undefined;
      const choices: Choice[] = [];
      if (hasCurrentTools)
        choices.push({ value: 'keep', label: zh ? '保持当前工具配置' : 'Keep current tools' });
      choices.push(
        { value: 'xai', label: zh ? '启用 xAI 搜索工具' : 'Enable xAI search tools' },
        { value: 'none', label: zh ? '不使用工具' : 'Use no tools' },
      );
      const tools = await prompts.select(
        zh ? '模型搜索工具' : 'Model search tools',
        choices,
        hasCurrentTools ? 'keep' : 'xai',
        language,
      );
      if (tools !== 'keep') draft.set(key, JSON.stringify(tools === 'xai' ? xaiTools : []));
    }
  }
}

async function promptSearchSources(draft: SetupDraft, prompts: Prompts): Promise<void> {
  const { language } = draft;
  const current = draft.current('search.providers');
  assertValid(current.problems, language);
  const sources = await prompts.multi(
    text(language, 'setupSelectSearchSources'),
    searchProviders.map((provider) => ({
      value: provider,
      label:
        provider === 'parallel'
          ? text(language, 'parallelSource')
          : serviceName(provider, language),
    })),
    current.value as string[],
    language,
    (selected) => (selected?.length ? undefined : text(language, 'setupSearchSourcesRequired')),
  );
  if (!isDeepStrictEqual(sources, current.value))
    draft.set('search.providers', JSON.stringify(sources));
}

const classifierFields = [
  ['base_url', 'setupClassifierUrl'],
  ['api_key', 'setupClassifierKey'],
  ['model', 'setupClassifierModel'],
] as const;

async function promptClassifier(draft: SetupDraft, prompts: Prompts): Promise<void> {
  const { language } = draft;
  for (const [suffix, label] of classifierFields) {
    const key = `search.routing.classifier.${suffix}`;
    const current =
      suffix === 'base_url' && !draft.current(key).problems.length ? '' : draft.preview(key);
    const hint = current ? (language === 'zh' ? `（${current}）` : ` (${current})`) : '';
    const value = await promptSetting(draft, prompts, key, text(language, label) + hint);
    if (value !== '') draft.set(key, value);
  }
}

const routingEnabled = 'search.routing.enabled';

function routingProblem(draft: SetupDraft): string | undefined {
  const {
    values,
    context: { env },
    language,
  } = draft;
  const classifier = inspectClassifier(values, env);
  const limit = resolveField(values, env, fieldAt('search.routing.max_sources'));
  const problem = classifier.problems[0] ?? limit.problems[0];
  if (problem) {
    const field = problem.environment ?? problem.field ?? text(language, 'classifierLabel');
    return field + colon(language) + text(language, problem.message);
  }
  if (classifier.missing.length) return text(language, 'setupRoutingNeedsClassifier');
}

async function promptRouting(draft: SetupDraft, prompts: Prompts): Promise<void> {
  const { language } = draft;
  const current = draft.current(routingEnabled).value;
  const choose = (value: string, label: MessageKey) => ({ value, label: text(language, label) });
  const selected = await prompts.select(
    text(language, 'setupRouting'),
    [choose('true', 'setupRoutingEnable'), choose('false', 'setupRoutingDisable')],
    current === true ? 'true' : 'false',
    language,
    {
      menu: { titleGap: false },
      validate: (value) => (value === 'true' ? routingProblem(draft) : undefined),
    },
  );
  if (selected !== String(current)) draft.set(routingEnabled, selected);
}

async function promptSearch(
  draft: SetupDraft,
  prompts: Prompts,
  nextPage: () => void,
): Promise<void> {
  const { language } = draft;
  let section = 'sources';
  while (true) {
    section = await prompts.select(
      text(language, 'setupSearch'),
      [
        { value: 'sources', label: text(language, 'setupSearchSources') },
        { value: 'classifier', label: text(language, 'classifierLabel') },
        { value: 'routing', label: text(language, 'setupRouting') },
      ],
      section,
      language,
      { menu: {} },
    );
    nextPage();
    try {
      if (section === 'sources') await promptSearchSources(draft, prompts);
      if (section === 'classifier') await promptClassifier(draft, prompts);
      if (section === 'routing') await promptRouting(draft, prompts);
    } catch (error) {
      if (!(error instanceof PromptBack)) throw error;
    }
    nextPage();
  }
}

async function promptSkills(draft: SetupDraft, prompts: Prompts, signal?: AbortSignal) {
  const { language } = draft;
  const targets = targetPaths(
    skillTargets.map(([target]) => target),
    draft.context,
  );
  const { result } = await manageSkills('status', targets, language, signal);
  checkCancellation(signal);
  if (result.error?.code === 'INTERNAL_ERROR')
    throw new AppError('INTERNAL_ERROR', 'internal', result.error.details);
  const statuses = new Map(
    result.data!.targets.map(({ target, state }) => [
      target,
      skillCheckStatus(state, language, 'skillTargetInstalled'),
    ]),
  );
  draft.skills = await selectSkillTargets(prompts, language, 'install', draft.skills, statuses);
}

export async function promptSetup(
  draft: SetupDraft,
  prompts: Prompts,
  preview: (draft: SetupDraft) => string[] | Promise<string[]>,
  setLanguage: (language: Language) => void,
  nextPage: () => void,
  { save, signal }: { save?: () => Promise<boolean>; signal?: AbortSignal } = {},
): Promise<void> {
  let section = 'services';
  while (true) {
    const { language } = draft;
    const choose = (value: string, label: MessageKey) => ({ value, label: text(language, label) });
    section = await prompts.select(
      text(language, 'setupTitle'),
      [
        choose('services', 'setupServices'),
        choose('search', 'setupSearch'),
        choose('language', 'setupLanguage'),
        choose('skills', 'setupSkills'),
        { value: 'review', label: text(language, 'setupReview'), action: true },
        { value: 'cancel', label: text(language, 'setupCancel'), action: true },
      ],
      section,
      language,
      { menu: { separateBefore: 'review' }, cancelOnEscape: true },
    );
    if (section === 'cancel') throw new AppError('CANCELLED', 'cancelled');
    nextPage();
    try {
      if (section === 'services') await promptServices(draft, prompts);
      if (section === 'search') await promptSearch(draft, prompts, nextPage);
      if (section === 'language') {
        draft.language = (await prompts.select(
          text(language, 'setupLanguageTitle').replace('{language}', languageLabels[language]),
          Object.entries(languageLabels).map(([value, label]) => ({ value, label })),
          language,
          language,
        )) as Language;
        draft.set('language', draft.language);
        setLanguage(draft.language);
      }
      if (section === 'skills') await promptSkills(draft, prompts, signal);
      if (section === 'review') {
        for (;;) {
          const ui = draft.language;
          const details = await preview(draft);
          const decision = await prompts.select(
            text(ui, 'setupReview'),
            [
              { value: 'save', label: text(ui, 'setupSave'), action: true },
              { value: 'back', label: text(ui, 'setupBack'), action: true },
            ],
            'save',
            ui,
            { menu: { details } },
          );
          if (decision === 'back') break;
          if (!save || (await save())) return;
          await reviewSetupConflicts(draft, prompts, nextPage);
          if (draft.language !== ui) setLanguage(draft.language);
          nextPage();
        }
      }
    } catch (error) {
      if (!(error instanceof PromptBack)) throw error;
    }
    nextPage();
  }
}

export async function applySetup(
  draft: SetupDraft,
  path: string,
  signal: AbortSignal,
  source?: string,
): Promise<Outcome<SetupData>> {
  const data = draft.pending();
  try {
    checkCancellation(signal);
    draft.conflict = undefined;
    const saved: Outcome<JsonObject> = draft.editedValues().length
      ? await updateConfig(
          { path, source: draft.document.source },
          true,
          draft.language,
          (current) => draft.mutation(current),
          signal,
        )
      : success({ changed: false });
    const changed = saved.result.data?.changed === true;
    if (changed || saved.exitCode === 0) {
      data.config.state = changed ? 'saved' : 'unchanged';
      if (changed) data.config.changes = saved.result.data!.changes!;
      const overrides = draft.overrides();
      if (Object.keys(overrides).length) data.config.overrides = overrides;
    }
    if (saved.result.status !== 'success')
      return { ...saved, result: { ...saved.result, data } } as Outcome<SetupData>;
    checkCancellation(signal);
    if (!draft.skills.length) return success(data);

    let failureDetails: ErrorDetails | undefined;
    try {
      const installed = await manageSkills(
        'install',
        draft.targets(),
        draft.language,
        signal,
        source,
      );
      data.skills = installed.result.data?.targets ?? data.skills;
      if (installed.result.status === 'success') return success(data);
      if (installed.exitCode === 130 || installed.result.error.code === 'INTERNAL_ERROR')
        return { ...installed, result: { ...installed.result, data } } as Outcome<SetupData>;
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'FILE_IO_ERROR') throw error;
      failureDetails = { causes: [error.public(draft.language)] };
    }
    return {
      result: {
        status: 'partial',
        data,
        error: publicError('PARTIAL_FAILURE', 'setupSkillsFailed', draft.language, failureDetails),
      },
      exitCode: 6,
    };
  } catch (error) {
    return failure(error, draft.language, success(data));
  }
}
