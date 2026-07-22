// @ts-nocheck
/**
 * SillyTavern 總結助手 (Summary Helper)
 */
import {
  eventSource,
  event_types,
  getRequestHeaders,
  saveSettingsDebounced,
} from '../../../../script.js';

let refreshSwipeButtons = null;
import('../../../../script.js').then(module => {
  if (typeof module.refreshSwipeButtons === 'function') {
    refreshSwipeButtons = module.refreshSwipeButtons;
  }
}).catch(() => {});

import {
  extension_settings,
  getContext,
  renderExtensionTemplateAsync,
} from '../../../extensions.js';
import { eventBus } from './src/infrastructure/events/eventBus.instance.js';
import { tSummary } from './src/ui/i18n/summaryI18n.js';

import { MemoryService } from './src/core/memory/MemoryService.js';
import { MemoryUI } from './src/ui/components/MemoryUI.js';
import {
  cloneValue,
  createDefaultMemorySettings,
  mapLegacyDetailLevelToWordCount,
  mergeDeep,
  normalizeSummaryLanguage,
  normalizeSummaryHistoryDisplayOrder,
  normalizeSummaryWordCount,
  normalizeWorldBookInsertionDepth,
  normalizeWorldBookInsertionPosition,
  normalizeWorldBookInsertionRole,
  sanitizeSummaryFormat,
} from './src/core/memory/memoryDefaults.js';

const CURRENT_EXTENSION_ID = resolveCurrentExtensionId();
const SETTINGS_KEY = 'summarize_enhanced';
const DEFAULT_CODE_BLOCK_EXCLUSION_REGEX = '```[\\s\\S]*?```';
const MESSAGE_EXCLUSION_LIST_PREFIX_REGEX = /^(?:[-*+]\s+|\d+[.)]\s+)/;
let hiddenMessageMutationObserver = null;
let hiddenMessageEventListeners = [];

function resolveCurrentExtensionId() {
  try {
    const pathSegments = new URL(import.meta.url).pathname.split('/').filter(Boolean);
    const extensionFolderName = pathSegments[pathSegments.length - 2];
    const extensionType = pathSegments[pathSegments.length - 3];

    if (extensionType && extensionFolderName) {
      return `${extensionType}/${decodeURIComponent(extensionFolderName)}`;
    }
  } catch {
  }

  return 'third-party/Summarize-enhanced';
}

const DEFAULT_SETTINGS = {
  master_enabled: true,
  selected_content: {
    chat: {
      enabled: false,
      range: { start: 0, end: -1 },
      types: { user: true, assistant: true },
      tag_rules: [],
      include_hidden: false,
      newRanges: null,
    },
    worldInfo: {
      enabled: false,
      bookName: '',
      entryIds: [],
    },
  },
  content_blacklist: [],
  tag_rules_version: 2,
  message_exclusion_rules: [],
  memory: createDefaultMemorySettings(),
};

const settings = normalizeSettings(extension_settings[SETTINGS_KEY]);

function normalizeSettings(savedSettings = {}) {
  const normalized = cloneValue(DEFAULT_SETTINGS);
  mergeDeep(normalized, savedSettings || {});

  if (!normalized.memory || typeof normalized.memory !== 'object' || Array.isArray(normalized.memory)) {
    normalized.memory = createDefaultMemorySettings();
  }

  const legacySource = String(normalized.memory.source || '');
  if (legacySource.startsWith('preset::') && !normalized.memory.stConnectionProfile) {
    normalized.memory.stConnectionProfile = legacySource.slice('preset::'.length);
  }

  if (normalized.memory.source === 'main' || legacySource.startsWith('preset::')) {
    normalized.memory.source = 'st_api';
  }

  if (normalized.memory.source !== 'st_api') {
    normalized.memory.source = 'st_api';
  }

  if (!normalized.selected_content.chat.range) {
    normalized.selected_content.chat.range = { start: 0, end: -1 };
  }

  if (!normalized.selected_content.chat.types) {
    normalized.selected_content.chat.types = { user: true, assistant: true };
  }

  if (normalized.selected_content.chat.include_hidden === undefined) {
    normalized.selected_content.chat.include_hidden = false;
  }

  if (!Array.isArray(normalized.message_exclusion_rules)) {
    normalized.message_exclusion_rules = [];
  }

  normalized.message_exclusion_rules = normalized.message_exclusion_rules
    .flatMap(rule => normalizeMessageExclusionRule(rule))
    .filter(Boolean);

  normalized.memory.summaryWordCount = normalizeSummaryWordCount(
    normalized.memory.summaryWordCount,
    mapLegacyDetailLevelToWordCount(normalized.memory.detailLevel),
  );
  normalized.memory.summaryLanguage = normalizeSummaryLanguage(normalized.memory.summaryLanguage);
  normalized.memory.summaryHistoryDisplayOrder = normalizeSummaryHistoryDisplayOrder(
    normalized.memory.summaryHistoryDisplayOrder,
  );

  if (normalized.memory.includePastSummaries === undefined) {
    normalized.memory.includePastSummaries = true;
  }

  normalized.memory.worldBookInsertionPosition = normalizeWorldBookInsertionPosition(
    normalized.memory.worldBookInsertionPosition,
    1,
  );
  normalized.memory.worldBookInsertionRole = normalizeWorldBookInsertionRole(
    normalized.memory.worldBookInsertionRole,
    0,
  );
  normalized.memory.worldBookInsertionDepth = normalizeWorldBookInsertionDepth(
    normalized.memory.worldBookInsertionDepth,
    4,
  );
  normalized.memory.worldBookExcludeRecursion = !!normalized.memory.worldBookExcludeRecursion;
  normalized.memory.worldBookPreventRecursion = !!normalized.memory.worldBookPreventRecursion;

  normalized.memory.summaryFormat = sanitizeSummaryFormat(normalized.memory.summaryFormat);

  return normalized;
}

function persistSettings() {
  extension_settings[SETTINGS_KEY] = cloneValue(settings);
  saveSettingsDebounced();
}

jQuery(async () => {
  try {
    persistSettings();

    const template = await renderExtensionTemplateAsync(CURRENT_EXTENSION_ID, 'settings-modular');
    $('#extensions_settings2').append(template);

    $('#summarize_enhanced_master_enabled').prop('checked', settings.master_enabled);
    $('#summarize_enhanced_master_enabled').on('change', function () {
      settings.master_enabled = $(this).prop('checked');
      persistSettings();
    });

    initContentSelectionUI();

    const memoryService = new MemoryService({
      getContext,
      eventBus,
      getRequestHeaders,
      eventSource,
      event_types,
    });

    const ui = new MemoryUI({
      memoryService,
      toastr,
      eventBus,
      getContext,
      settings,
      saveSettingsDebounced,
      eventSource,
      event_types,
      refreshSwipeButtons,
    });

    await ui.init();

  } catch (error) {
    console.error('Summary Helper: Initialization failed:', error);
  }
});

/**
 * 初始化內容選擇 UI（聊天消息範圍選擇）
 */
function initContentSelectionUI() {
  const chatSettings = settings.selected_content.chat;

  // 聊天啟用開關
  $('#summarize_enhanced_chat_enabled').prop('checked', chatSettings.enabled);
  $('#summarize_enhanced_chat_enabled').on('change', function () {
    chatSettings.enabled = $(this).prop('checked');
    $('#summarize_enhanced_chat_settings').toggle(chatSettings.enabled);
    saveSettings();
  });
  $('#summarize_enhanced_chat_settings').toggle(chatSettings.enabled);

  // 範圍設定
  $('#summarize_enhanced_chat_start').val(chatSettings.range.start);
  $('#summarize_enhanced_chat_end').val(chatSettings.range.end);
  $('#summarize_enhanced_chat_start').on('change', function () {
    const parsed = Number.parseInt($(this).val(), 10);
    chatSettings.range.start = Number.isInteger(parsed) ? parsed : 0;
    saveSettings();
  });
  $('#summarize_enhanced_chat_end').on('change', function () {
    const parsed = Number.parseInt($(this).val(), 10);
    chatSettings.range.end = Number.isInteger(parsed) ? parsed : -1;
    saveSettings();
  });

  // 消息類型
  $('#summarize_enhanced_chat_user').prop('checked', chatSettings.types.user);
  $('#summarize_enhanced_chat_assistant').prop('checked', chatSettings.types.assistant);
  $('#summarize_enhanced_chat_user').on('change', function () {
    chatSettings.types.user = $(this).prop('checked');
    saveSettings();
  });
  $('#summarize_enhanced_chat_assistant').on('change', function () {
    chatSettings.types.assistant = $(this).prop('checked');
    saveSettings();
  });

  // 包含隱藏消息
  $('#summarize_enhanced_chat_include_hidden').prop('checked', chatSettings.include_hidden);
  $('#summarize_enhanced_chat_include_hidden').on('change', function () {
    chatSettings.include_hidden = $(this).prop('checked');
    updateHiddenMessageCounter();
    saveSettings();
  });

  $('#summarize_enhanced_manage_view_range').off('click').on('click', async () => {
    await showRangeMessagesPopup();
  });
  $('#summarize_enhanced_manage_hide_range').off('click').on('click', async () => {
    await toggleRangeHiddenState(false);
  });
  $('#summarize_enhanced_manage_show_range').off('click').on('click', async () => {
    await toggleRangeHiddenState(true);
  });

  initMessageExclusionUI();

  bindHiddenMessageCounterRefresh();
  updateHiddenMessageCounter();
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getHiddenMessagesFromCurrentChat() {
  return getMessagesFromCurrentChat().filter(entry => entry.isHidden);
}

function getMessagesFromCurrentChat() {
  const context = getContext();
  const chat = Array.isArray(context?.chat) ? context.chat : [];

  return chat.map((message, index) => ({
    floor: index,
    isHidden: message?.is_system === true,
    isUser: message?.is_user === true,
    text: String(message?.mes || ''),
  }));
}

function updateHiddenMessageCounter() {
  const hiddenMessages = getHiddenMessagesFromCurrentChat();
  const hiddenCount = hiddenMessages.length;
  const totalCount = getMessagesFromCurrentChat().length;

  $('#summarize_enhanced_hidden_message_count').text(`隱藏訊息: ${hiddenCount}`);
  $('#summarize_enhanced_manage_view_range').prop('disabled', totalCount === 0);
  $('#summarize_enhanced_manage_hide_range').prop('disabled', totalCount === 0);
  $('#summarize_enhanced_manage_show_range').prop('disabled', hiddenCount === 0);
}

function filterMessagesByFloorRange(messages, startFloor, endFloor) {
  const start = Number.isInteger(startFloor) ? startFloor : -Infinity;
  const end = Number.isInteger(endFloor) ? endFloor : Infinity;

  return messages.filter(message => message.floor >= start && message.floor <= end);
}

function resolveFloorRange(totalCount, rawStart, rawEnd, fallbackStart = 0, fallbackEnd = totalCount - 1) {
  if (!Number.isInteger(totalCount) || totalCount <= 0) {
    return {
      valid: false,
      reason: 'empty',
    };
  }

  const startFallback = Number.isInteger(fallbackStart) ? fallbackStart : 0;
  const endFallback = Number.isInteger(fallbackEnd) ? fallbackEnd : (totalCount - 1);

  let startFloor = Number.parseInt(rawStart, 10);
  let endFloor = Number.parseInt(rawEnd, 10);

  startFloor = Number.isInteger(startFloor) ? startFloor : startFallback;
  endFloor = Number.isInteger(endFloor) ? endFloor : endFallback;

  if (startFloor < 0) {
    startFloor = 0;
  }

  if (endFloor === -1) {
    endFloor = totalCount - 1;
  } else if (endFloor < 0) {
    endFloor = endFallback;
  }

  startFloor = Math.min(Math.max(startFloor, 0), totalCount - 1);
  endFloor = Math.min(Math.max(endFloor, 0), totalCount - 1);

  if (startFloor > endFloor) {
    return {
      valid: false,
      reason: 'invalid-range',
      startFloor,
      endFloor,
    };
  }

  return {
    valid: true,
    startFloor,
    endFloor,
    startIndex: startFloor,
    endIndex: endFloor,
  };
}

function stripWrappedPatternQuotes(pattern) {
  const input = String(pattern || '').trim();
  if (!input) {
    return '';
  }

  const quoteMatch = input.match(/^(["'])([\s\S]*)\1$/);
  if (quoteMatch) {
    return quoteMatch[2].trim();
  }

  if (input.startsWith('`') && input.endsWith('`') && !input.startsWith('```')) {
    return input.slice(1, -1).trim();
  }

  return input;
}

function normalizeMessageExclusionPattern(pattern) {
  let normalizedPattern = String(pattern || '')
    .replace(/\u00a0/g, ' ')
    .trim();

  if (!normalizedPattern) {
    return '';
  }

  normalizedPattern = normalizedPattern.replace(MESSAGE_EXCLUSION_LIST_PREFIX_REGEX, '').trim();
  normalizedPattern = stripWrappedPatternQuotes(normalizedPattern);
  return normalizedPattern.trim();
}

function splitMessageExclusionPatterns(input, options = {}) {
  const { allowListSplit = false } = options;
  const normalizedInput = String(input ?? '')
    .replace(/\r\n?/g, '\n')
    .trim();

  if (!normalizedInput) {
    return [];
  }

  if (!allowListSplit || !normalizedInput.includes('\n')) {
    const singlePattern = normalizeMessageExclusionPattern(normalizedInput);
    return singlePattern ? [singlePattern] : [];
  }

  const lines = normalizedInput.split('\n')
    .map(line => String(line || '').trim())
    .filter(Boolean);

  const hasListPrefix = lines.some(line => MESSAGE_EXCLUSION_LIST_PREFIX_REGEX.test(line));
  if (!hasListPrefix) {
    const singlePattern = normalizeMessageExclusionPattern(normalizedInput);
    return singlePattern ? [singlePattern] : [];
  }

  const uniquePatterns = [];
  for (const line of lines) {
    const normalizedLine = normalizeMessageExclusionPattern(line);
    if (!normalizedLine || uniquePatterns.includes(normalizedLine)) {
      continue;
    }
    uniquePatterns.push(normalizedLine);
  }

  return uniquePatterns;
}

function createMessageExclusionRule(pattern, enabled = true, preferredId = '') {
  const normalizedPattern = normalizeMessageExclusionPattern(pattern);
  if (!normalizedPattern) {
    return null;
  }

  return {
    id: String(preferredId || `message_exclusion_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`),
    pattern: normalizedPattern,
    enabled: enabled !== false,
  };
}

function normalizeMessageExclusionRule(rule) {
  if (!rule || typeof rule !== 'object') {
    return [];
  }

  const normalizedPatterns = splitMessageExclusionPatterns(rule.pattern, { allowListSplit: true });
  if (normalizedPatterns.length === 0) {
    return [];
  }

  const baseId = String(rule.id || `message_exclusion_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
  return normalizedPatterns
    .map((pattern, index) => createMessageExclusionRule(pattern, rule.enabled !== false, index === 0 ? baseId : `${baseId}_${index + 1}`))
    .filter(Boolean);
}

function getMessageExclusionRules() {
  if (!Array.isArray(settings.message_exclusion_rules)) {
    settings.message_exclusion_rules = [];
  }

  settings.message_exclusion_rules = settings.message_exclusion_rules
    .flatMap(rule => normalizeMessageExclusionRule(rule))
    .filter(Boolean);

  return settings.message_exclusion_rules;
}

function normalizeRegexFlags(flags = '') {
  const cleanedFlags = String(flags || '').replace(/[^gimsuy]/g, '');
  const uniqueFlags = [...new Set(cleanedFlags.split(''))].join('');
  return uniqueFlags.includes('g') ? uniqueFlags : `${uniqueFlags}g`;
}

function buildRegexFromPattern(pattern) {
  const normalizedPattern = normalizeMessageExclusionPattern(pattern);
  if (!normalizedPattern) {
    throw new Error('REGEX 不可為空');
  }

  const literalMatch = normalizedPattern.match(/^\/([\s\S]*)\/([a-z]*)$/i);
  if (literalMatch) {
    const source = literalMatch[1];
    const flags = normalizeRegexFlags(literalMatch[2]);
    return new RegExp(source, flags);
  }

  return new RegExp(normalizedPattern, 'g');
}

function upsertMessageExclusionRule(pattern, options = {}) {
  const normalizedPattern = normalizeMessageExclusionPattern(pattern);
  if (!normalizedPattern) {
    return 'empty';
  }

  const {
    successMessage = '已新增 REGEX 排除規則',
    duplicateMessage = '此規則已存在，已自動啟用',
    invalidMessage = 'REGEX 格式錯誤',
  } = options;

  try {
    buildRegexFromPattern(normalizedPattern);
  } catch (error) {
    if (invalidMessage) {
      toastr.error(`${invalidMessage}: ${error.message}`);
    }
    return 'invalid';
  }

  const rules = getMessageExclusionRules();
  const existingRule = rules.find(rule => rule.pattern === normalizedPattern);
  if (existingRule) {
    existingRule.enabled = true;
    saveSettings();
    renderMessageExclusionRules();
    if (duplicateMessage) {
      toastr.info(duplicateMessage);
    }
    return 'duplicate';
  }

  const newRule = createMessageExclusionRule(normalizedPattern, true);
  if (!newRule) {
    return 'empty';
  }

  rules.push(newRule);
  saveSettings();
  renderMessageExclusionRules();
  if (successMessage) {
    toastr.success(successMessage);
  }
  return 'added';
}

function renderMessageExclusionRules() {
  const $container = $('#summarize_enhanced_message_exclusion_rules');
  if ($container.length === 0) {
    return;
  }

  const rules = getMessageExclusionRules();
  $container.empty();

  if (rules.length === 0) {
    $container.html('<small class="summarize-enhanced-message-exclusion-empty">尚未新增 REGEX 規則</small>');
    return;
  }

  for (const rule of rules) {
    const $item = $('<div class="summarize-enhanced-message-exclusion-item"></div>');
    const $label = $('<label class="checkbox_label summarize-checkbox-secondary summarize-checkbox-like-specify"></label>');
    const $checkbox = $('<input type="checkbox" class="summarize-enhanced-message-exclusion-enabled" />')
      .attr('data-rule-id', rule.id)
      .prop('checked', rule.enabled !== false);
    const $pattern = $('<span class="summarize-enhanced-message-exclusion-pattern"></span>').text(rule.pattern);
    const $removeButton = $(`
      <button type="button"
              class="menu_button menu_button_icon summarize-button-compact-sm summarize-enhanced-message-exclusion-remove"
              title="移除此規則">
        <i class="fa-solid fa-xmark"></i>
      </button>
    `).attr('data-rule-id', rule.id);

    $label.append($checkbox, $pattern);
    $item.append($label, $removeButton);
    $container.append($item);
  }
}

function addMessageExclusionRule(pattern, options = {}) {
  const status = upsertMessageExclusionRule(pattern, options);
  return status === 'added' || status === 'duplicate';
}

function initMessageExclusionUI() {
  const $rulesContainer = $('#summarize_enhanced_message_exclusion_rules');
  if ($rulesContainer.length === 0) {
    return;
  }

  $('#summarize_enhanced_add_exclusion_rule').off('click').on('click', async () => {
    const { callGenericPopup, POPUP_TYPE } = await import('../../../popup.js');
    const input = await callGenericPopup(
      '<div style="margin-bottom: 8px;">請輸入要排除的 REGEX（可用 /pattern/flags 或純 pattern，支援貼上「每行一條」與 - 清單格式）</div>',
      POPUP_TYPE.INPUT,
      '',
      { okButton: '新增', cancelButton: '取消', rows: 6 },
    );

    if (input === null || input === undefined) {
      return;
    }

    const patterns = splitMessageExclusionPatterns(String(input), { allowListSplit: true });
    if (patterns.length === 0) {
      toastr.warning('請先輸入至少一條 REGEX 規則');
      return;
    }

    if (patterns.length === 1) {
      addMessageExclusionRule(patterns[0]);
      return;
    }

    let addedCount = 0;
    let duplicateCount = 0;
    let invalidCount = 0;

    for (const pattern of patterns) {
      const status = upsertMessageExclusionRule(pattern, {
        successMessage: null,
        duplicateMessage: null,
        invalidMessage: null,
      });

      if (status === 'added') {
        addedCount += 1;
      } else if (status === 'duplicate') {
        duplicateCount += 1;
      } else if (status === 'invalid') {
        invalidCount += 1;
      }
    }

    if (addedCount > 0) {
      toastr.success(`已新增 ${addedCount} 條 REGEX 排除規則`);
    }
    if (duplicateCount > 0) {
      toastr.info(`已有 ${duplicateCount} 條規則，已自動啟用`);
    }
    if (invalidCount > 0) {
      toastr.error(`${invalidCount} 條規則格式錯誤，請檢查語法`);
    }
  });

  $('#summarize_enhanced_add_codeblock_exclusion').off('click').on('click', () => {
    addMessageExclusionRule(DEFAULT_CODE_BLOCK_EXCLUSION_REGEX, {
      successMessage: '已新增 code block 排除規則',
      duplicateMessage: 'code block 排除規則已存在，已自動啟用',
    });
  });

  $rulesContainer
    .off('change', '.summarize-enhanced-message-exclusion-enabled')
    .on('change', '.summarize-enhanced-message-exclusion-enabled', function () {
      const ruleId = String($(this).attr('data-rule-id') || '');
      if (!ruleId) {
        return;
      }

      const rules = getMessageExclusionRules();
      const target = rules.find(rule => rule.id === ruleId);
      if (!target) {
        return;
      }

      target.enabled = $(this).prop('checked');
      saveSettings();
    });

  $rulesContainer
    .off('click', '.summarize-enhanced-message-exclusion-remove')
    .on('click', '.summarize-enhanced-message-exclusion-remove', function () {
      const ruleId = String($(this).attr('data-rule-id') || '');
      if (!ruleId) {
        return;
      }

      const rules = getMessageExclusionRules();
      const targetIndex = rules.findIndex(rule => rule.id === ruleId);
      if (targetIndex < 0) {
        return;
      }

      rules.splice(targetIndex, 1);
      saveSettings();
      renderMessageExclusionRules();
      toastr.info('已移除 REGEX 規則');
    });

  renderMessageExclusionRules();
}

async function toggleRangeHiddenState(unhide = false) {
  const allMessages = getMessagesFromCurrentChat();
  updateHiddenMessageCounter();

  if (allMessages.length === 0) {
    toastr.info(tSummary('noAdjustableMessages'));
    return;
  }

  const range = resolveFloorRange(
    allMessages.length,
    $('#summarize_enhanced_chat_start').val(),
    $('#summarize_enhanced_chat_end').val(),
    0,
    allMessages.length - 1,
  );

  if (!range.valid) {
    toastr.warning(tSummary('invalidRange'));
    return;
  }

  try {
    const { hideChatMessageRange } = await import('../../../chats.js');
    if (typeof hideChatMessageRange !== 'function') {
      throw new Error('目前版本不支援範圍隱藏 API');
    }

    await hideChatMessageRange(range.startIndex, range.endIndex, unhide);
    const actionLabel = unhide ? tSummary('rangeActionShow') : tSummary('rangeActionHide');
    toastr.success(tSummary('rangeActionSuccess', {
      action: actionLabel,
      start: range.startFloor,
      end: range.endFloor,
    }));
  } catch (error) {
    const actionLabel = unhide ? tSummary('rangeActionShow') : tSummary('rangeActionHide');
    toastr.error(`範圍${actionLabel}失敗: ${error.message}`);
  }

  updateHiddenMessageCounter();
}

async function showRangeMessagesPopup() {
  const allMessages = getMessagesFromCurrentChat();
  updateHiddenMessageCounter();

  if (allMessages.length === 0) {
    toastr.info(tSummary('noDisplayableMessages'));
    return;
  }

  const minFloor = allMessages[0]?.floor ?? 0;
  const maxFloor = allMessages[allMessages.length - 1]?.floor ?? (allMessages.length - 1);

  const configuredRange = resolveFloorRange(
    allMessages.length,
    $('#summarize_enhanced_chat_start').val(),
    $('#summarize_enhanced_chat_end').val(),
    minFloor,
    maxFloor,
  );

  const defaultStart = configuredRange.valid ? configuredRange.startFloor : minFloor;
  const defaultEnd = configuredRange.valid ? configuredRange.endFloor : maxFloor;

  const template = $(`
    <div class="summarize-enhanced-hidden-popup">
      <div class="summarize-enhanced-hidden-popup-summary summarize-popup-summary"></div>

      <div class="summarize-popup-toolbar">
        <label class="summarize-popup-range-label">
          <small>${escapeHtml(tSummary('popupFrom'))}</small>
          <input class="text_pole summarize-range-start summarize-popup-range-input" type="number" min="0" />
        </label>
        <label class="summarize-popup-range-label">
          <small>${escapeHtml(tSummary('popupTo'))}</small>
          <input class="text_pole summarize-range-end summarize-popup-range-input" type="number" min="-1" />
        </label>
        <button type="button" class="menu_button menu_button_icon summarize-range-apply summarize-popup-compact-button">
          <i class="fa-solid fa-filter"></i>
          <span>${escapeHtml(tSummary('popupApply'))}</span>
        </button>
        <button type="button" class="menu_button menu_button_icon summarize-range-reset summarize-popup-compact-button">
          <i class="fa-solid fa-rotate-left"></i>
          <span>${escapeHtml(tSummary('popupReset'))}</span>
        </button>
        <button type="button" class="menu_button menu_button_icon summarize-range-view-hidden summarize-popup-compact-button summarize-popup-toolbar-spacer">
          <i class="fa-solid fa-eye-slash"></i>
          <span>${escapeHtml(tSummary('popupViewHidden'))}</span>
        </button>
      </div>

      <div class="summarize-enhanced-hidden-popup-list summarize-popup-message-list"></div>
    </div>
  `);

  const $summary = template.find('.summarize-enhanced-hidden-popup-summary');
  const $list = template.find('.summarize-enhanced-hidden-popup-list');
  const $start = template.find('.summarize-range-start');
  const $end = template.find('.summarize-range-end');
  const $viewHiddenButton = template.find('.summarize-range-view-hidden');

  let currentStart = defaultStart;
  let currentEnd = defaultEnd;
  let hiddenOnly = false;

  const updateHiddenToggleButton = () => {
    $viewHiddenButton.toggleClass('toggleEnabled', hiddenOnly);
    $viewHiddenButton.find('span').text(hiddenOnly ? tSummary('popupViewAll') : tSummary('popupViewHidden'));
    $viewHiddenButton.find('i').toggleClass('fa-eye', hiddenOnly);
    $viewHiddenButton.find('i').toggleClass('fa-eye-slash', !hiddenOnly);
  };

  const renderList = () => {
    const rangeMessages = filterMessagesByFloorRange(allMessages, currentStart, currentEnd);
    const hiddenMessages = rangeMessages.filter(message => message.isHidden);
    const displayedMessages = hiddenOnly ? hiddenMessages : rangeMessages;

    if (hiddenOnly) {
      $summary.text(tSummary('popupSummaryHidden', {
        start: currentStart,
        end: currentEnd,
        total: rangeMessages.length,
        hidden: hiddenMessages.length,
      }));
    } else {
      $summary.text(tSummary('popupSummaryAll', {
        start: currentStart,
        end: currentEnd,
        count: displayedMessages.length,
      }));
    }

    if (displayedMessages.length === 0) {
      const emptyMessage = hiddenOnly
        ? tSummary('popupNoHidden')
        : tSummary('popupNoMessages');
      $list.html(`<small class="summarize-popup-empty-note">${emptyMessage}</small>`);
      return;
    }

    const listHtml = displayedMessages.map(message => {
      const role = message.isHidden
        ? tSummary('popupRoleHidden')
        : (message.isUser ? tSummary('popupRoleUser') : tSummary('popupRoleAi'));
      const text = String(message.text || '').trim();
      const preview = text.length > 700 ? `${text.slice(0, 700)}\n${tSummary('popupTruncatedSuffix')}` : text;
      const escapedPreview = escapeHtml(preview || tSummary('popupEmptyContent'));

      return `
        <div class="summarize-enhanced-hidden-popup-item">
          <div class="summarize-enhanced-hidden-popup-item-title">#${message.floor} [${role}]</div>
          <div class="summarize-enhanced-hidden-popup-item-body">${escapedPreview}</div>
        </div>
      `;
    }).join('');

    $list.html(listHtml);
  };

  const applyRange = () => {
    const nextRange = resolveFloorRange(allMessages.length, $start.val(), $end.val(), currentStart, currentEnd);
    if (!nextRange.valid) {
      toastr.warning(tSummary('invalidRange'));
      return;
    }

    currentStart = nextRange.startFloor;
    currentEnd = nextRange.endFloor;
    renderList();
  };

  $start.val(String(defaultStart));
  $end.val(String(defaultEnd));
  updateHiddenToggleButton();
  renderList();

  template.find('.summarize-range-apply').on('click', applyRange);
  template.find('.summarize-range-reset').on('click', () => {
    currentStart = defaultStart;
    currentEnd = defaultEnd;
    $start.val(String(defaultStart));
    $end.val(String(defaultEnd));
    renderList();
  });
  template.find('.summarize-range-view-hidden').on('click', () => {
    hiddenOnly = !hiddenOnly;
    updateHiddenToggleButton();
    renderList();
  });

  $start.on('keydown', (event) => {
    if (event.key === 'Enter') applyRange();
  });
  $end.on('keydown', (event) => {
    if (event.key === 'Enter') applyRange();
  });

  const { callGenericPopup, POPUP_TYPE } = await import('../../../popup.js');
  await callGenericPopup(template, POPUP_TYPE.TEXT, '', {
    wide: true,
    large: true,
    allowVerticalScrolling: false,
  });
}

function bindHiddenMessageCounterRefresh() {
  const refreshCounter = () => updateHiddenMessageCounter();

  if (typeof eventSource?.removeListener === 'function' && hiddenMessageEventListeners.length > 0) {
    for (const [eventName, handler] of hiddenMessageEventListeners) {
      eventSource.removeListener(eventName, handler);
    }
  }
  hiddenMessageEventListeners = [];

  const watchedEvents = [
    event_types.CHAT_CHANGED,
    event_types.CHAT_DELETED,
    event_types.MESSAGE_RECEIVED,
    event_types.MESSAGE_SENT,
    event_types.MESSAGE_SWIPED,
  ].filter(Boolean);

  for (const eventName of watchedEvents) {
    eventSource.on(eventName, refreshCounter);
    hiddenMessageEventListeners.push([eventName, refreshCounter]);
  }

  hiddenMessageMutationObserver?.disconnect();
  const chatContainer = document.getElementById('chat');
  if (chatContainer && typeof MutationObserver !== 'undefined') {
    hiddenMessageMutationObserver = new MutationObserver(() => refreshCounter());
    hiddenMessageMutationObserver.observe(chatContainer, {
      attributes: true,
      childList: true,
      subtree: true,
      attributeFilter: ['is_system'],
    });
  }
}

/**
 * 保存設定
 */
function saveSettings() {
  persistSettings();
}

