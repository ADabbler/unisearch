import { styleText } from 'node:util';
import stringWidth from 'fast-string-width';
import type { ChoiceStatus } from '../cli/prompts.js';
import { colon, text } from '../i18n/messages.js';
import type { Language, MessageKey } from '../i18n/messages.js';
import type { JsonObject, PublicError } from '../result.js';
import type { SkillsData, TargetResult } from '../skills/manage.js';
import { skillTargets } from '../skills/targets.js';
import { errorText } from './render.js';
import { wrapText } from './text.js';

const labels = {
  absent: 'skillTargetAbsent',
  current: 'skillTargetCurrent',
  different: 'skillTargetDifferent',
  installed: 'skillTargetInstalled',
  updated: 'skillTargetUpdated',
  unchanged: 'skillTargetUnchanged',
  removed: 'skillTargetRemoved',
  failed: 'skillTargetFailed',
  not_started: 'skillTargetNotStarted',
} satisfies Record<TargetResult['state'], MessageKey>;

const checkLabels: Partial<
  Record<
    TargetResult['state'],
    readonly [symbol: string, label: MessageKey, color?: ChoiceStatus['color']]
  >
> = {
  current: ['✓', labels.current, 'green'],
  absent: ['–', labels.absent],
  different: ['≠', labels.different, 'yellow'],
  failed: ['!', 'checkFailed', 'red'],
  not_started: ['–', labels.not_started],
};

export function skillCheckStatus(
  state: TargetResult['state'],
  language: Language,
  currentLabel: 'skillTargetCurrent' | 'skillTargetInstalled' = labels.current,
): ChoiceStatus {
  const [symbol, label, color] = checkLabels[state]!;
  return {
    label: `${symbol} ${text(language, state === 'current' ? currentLabel : label)}`,
    color,
  };
}

export function renderSkills(
  data: SkillsData,
  language: Language,
  { showPaths = true, statusColumn = false }: { showPaths?: boolean; statusColumn?: boolean } = {},
): string {
  const zh = language === 'zh';
  if (!data.targets.length) return zh ? '未选择 Skill 目标' : 'No Skill targets selected';
  const statuses = statusColumn
    ? data.targets.map(({ state }) => skillCheckStatus(state, language))
    : [];
  const statusWidth = Math.max(0, ...statuses.map(({ label }) => stringWidth(label)));
  return data.targets
    .map((item, index) => {
      const name = skillTargets.find((target) => target[0] === item.target)![1];
      const status = statuses[index];
      const lines = !status && showPaths ? [`  ${item.path}`] : [];
      if (item.differences)
        for (const [kind, paths] of Object.entries(item.differences as JsonObject))
          lines.push(
            `  ${zh ? ({ missing: '缺失', modified: '变更', extra: '额外文件' } as Record<string, string>)[kind] : kind}${colon(language)}${(paths as string[]).join(', ')}`,
          );
      if (item.error) {
        lines.push(
          ...errorText(item.error as PublicError, language)
            .split('\n')
            .map((line) => `  ${line}`),
        );
      }
      if (status) {
        const tag = `[${status.label}]`;
        const badge = status.color ? styleText(status.color, tag) : tag;
        const padding = ' '.repeat(statusWidth - stringWidth(status.label) + 1);
        return [
          `${badge}${padding}${name}: ${item.path}`,
          ...lines.map((line) => wrapText(line)),
        ].join('\n');
      }
      let changed = '';
      if (item.changed === false) changed = zh ? '，未改动目标' : ', target unchanged';
      else if (item.changed === true) changed = zh ? '，目标已改动' : ', target changed';
      else if (item.changed !== undefined)
        changed = zh ? '，可能已部分改动' : ', target may be partially changed';
      return wrapText(
        [`${name}${colon(language)}${text(language, labels[item.state])}${changed}`, ...lines].join(
          '\n',
        ),
      );
    })
    .join('\n');
}
