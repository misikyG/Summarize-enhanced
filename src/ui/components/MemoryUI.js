/**
 * Memory UI Component
 * 總結功能的 UI 管理
 * 僅支援 ST 共用 API 連線檔
 */

import { updateWorldInfoList as updateSillyTavernWorldInfoList, loadWorldInfo } from '../../../../../../world-info.js';
import { getContext, extension_settings } from '../../../../../../extensions.js';
import { chat_metadata, saveMetadata, substituteParamsExtended } from '../../../../../../../script.js';
import { getMessages } from '../../utils/chatUtils.js';
import { extractTagContent } from '../../utils/tagExtractor.js';
import { applyRegexExclusionRules } from '../../utils/contentFilter.js';
import { copyTextToClipboard } from '../../utils/clipboard.js';
import {
    createDefaultMemorySettings,
    mapLegacyDetailLevelToWordCount,
    normalizePastSummariesLimit,
    normalizeSummaryHistoryDisplayOrder,
    normalizeSummaryLanguage,
    normalizeSummaryWordCount,
    normalizeWorldBookInsertionDepth,
    normalizeWorldBookInsertionPosition,
    normalizeWorldBookInsertionRole,
    sanitizeSummaryFormat,
} from '../../core/memory/memoryDefaults.js';
import { getSummaryLanguageOptions, tSummary } from '../i18n/summaryI18n.js';

const defaultMemorySettings = createDefaultMemorySettings();
const MAX_SCOPED_CACHE_ITEMS = 120;
const SUMMARY_HISTORY_MAX_ITEMS = 100;
const SUMMARY_HISTORY_TEXT_MAX_LENGTH = 12000;
const DEFAULT_AUTO_SUMMARIZE_INTERVAL = 10;
const DEFAULT_AUTO_SUMMARIZE_COUNT = 10;

function toLengthHint(wordCount) {
    // 支援範圍格式，直接回傳字串
    const normalized = normalizeSummaryWordCount(wordCount);
    return String(normalized);
}

const CHAT_META_REFERENCE_WORLD_BOOK_KEY = 'referenceWorldBookSelection';
const CHAT_META_SPECIFIED_WORLD_BOOK_KEY = 'specifiedWorldBookSelection';
const CHAT_META_SUMMARY_HISTORY_KEY = 'summaryHistory';
const CHAT_META_LAST_SUMMARIZED_FLOOR_KEY = 'lastSummarizedFloor';
const SCOPED_WORLD_BOOK_SETTINGS_CACHE_KEY = 'scopedWorldBookSettingsByChat';
const SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY = 'scopedReferenceWorldBookSettingsByChat';
const SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY = 'scopedSpecifiedWorldBookByChat';
const SCOPED_SUMMARY_HISTORY_CACHE_KEY = 'scopedSummaryHistoryByChat';
const SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY = 'scopedLastSummarizedFloorByChat';

export class MemoryUI {
    constructor(dependencies = {}) {
        this.memoryService = dependencies.memoryService;
        this.toastr = dependencies.toastr;
        this.eventBus = dependencies.eventBus;
        this.getContext = dependencies.getContext;
        this.settings = dependencies.settings;
        this.saveSettingsDebounced = dependencies.saveSettingsDebounced;
        this.eventSource = dependencies.eventSource;
        this.event_types = dependencies.event_types;
        this.refreshSwipeButtons = dependencies.refreshSwipeButtons;
        this.initialized = false;

        // UI state
        this.isProcessing = false;
        this.isAutoSummarizing = false;
        this.isCreatingWorldBook = false;
        this.worldBookCreationQueue = Promise.resolve();
        this.referenceWorldBookData = null;
        this.runtimeListeners = [];
        this.summaryPauseLockDepth = 0;
        this.chatInputDisabledState = null;
        this.outputTokenRequestVersion = 0;
        this.lastOutputTokenCount = null;
        this.summaryHistoryTokenCountCache = new Map();
        this.metadataPersistPromise = Promise.resolve();
        this.metadataPersistGeneration = 0;
    }

    async init() {
        if (this.initialized) return;
        this.initialized = true;

        this.migrateLegacyMemorySettings();
        this.applyLocalizedStaticTexts();
        this.cleanupStaleScopedWorldBookSettingsCache();
        await this.loadApiConfig();
        await this.applyChatScopedWorldBookSettings();
        this.bindEventListeners();
        this.subscribeToEvents();
        this.initializeChatFloorMonitor();
        this.bindRuntimeEvents();
        this.updateSummaryHistoryCounter();
        this.updateApiRuntimeHint();
    }

    migrateLegacyMemorySettings() {
        if (!this.settings?.memory || typeof this.settings.memory !== 'object') {
            this.settings.memory = createDefaultMemorySettings();
            return;
        }

        const memory = this.settings.memory;

        memory.summaryWordCount = normalizeSummaryWordCount(
            memory.summaryWordCount,
            mapLegacyDetailLevelToWordCount(memory.detailLevel),
        );
        memory.summaryLanguage = normalizeSummaryLanguage(
            memory.summaryLanguage,
            defaultMemorySettings.summaryLanguage,
        );
        memory.includePastSummaries = memory.includePastSummaries !== false;
        memory.pastSummariesLimit = normalizePastSummariesLimit(
            memory.pastSummariesLimit,
            defaultMemorySettings.pastSummariesLimit,
        );
        memory.summaryHistoryDisplayOrder = normalizeSummaryHistoryDisplayOrder(
            memory.summaryHistoryDisplayOrder,
            defaultMemorySettings.summaryHistoryDisplayOrder,
        );
        memory.worldBookInsertionPosition = normalizeWorldBookInsertionPosition(
            memory.worldBookInsertionPosition,
            defaultMemorySettings.worldBookInsertionPosition,
        );
        memory.worldBookInsertionRole = normalizeWorldBookInsertionRole(
            memory.worldBookInsertionRole,
            defaultMemorySettings.worldBookInsertionRole,
        );
        memory.worldBookInsertionDepth = normalizeWorldBookInsertionDepth(
            memory.worldBookInsertionDepth,
            defaultMemorySettings.worldBookInsertionDepth,
        );
        memory.worldBookExcludeRecursion = !!memory.worldBookExcludeRecursion;
        memory.worldBookPreventRecursion = !!memory.worldBookPreventRecursion;
        memory.summaryFormat = sanitizeSummaryFormat(memory.summaryFormat, defaultMemorySettings.summaryFormat);

        if (!memory.autoSummarize || typeof memory.autoSummarize !== 'object' || Array.isArray(memory.autoSummarize)) {
            memory.autoSummarize = { ...defaultMemorySettings.autoSummarize };
        } else {
            memory.autoSummarize.enabled = !!memory.autoSummarize.enabled;
            memory.autoSummarize.interval = Math.max(1, Number.parseInt(memory.autoSummarize.interval, 10) || 10);
            memory.autoSummarize.messageCount = Math.max(1, Number.parseInt(memory.autoSummarize.messageCount, 10) || 10);
            memory.autoSummarize.retainFloors = Math.max(0, Number.parseInt(memory.autoSummarize.retainFloors, 10) || 0);
            memory.autoSummarize.lastSummarizedFloor = Number.isInteger(memory.autoSummarize.lastSummarizedFloor)
                ? memory.autoSummarize.lastSummarizedFloor
                : 0;
        }

        if (!memory.scopedWorldBookSettingsByChat || typeof memory.scopedWorldBookSettingsByChat !== 'object' || Array.isArray(memory.scopedWorldBookSettingsByChat)) {
            memory.scopedWorldBookSettingsByChat = {};
        }

        if (!memory.scopedReferenceWorldBookSettingsByChat || typeof memory.scopedReferenceWorldBookSettingsByChat !== 'object' || Array.isArray(memory.scopedReferenceWorldBookSettingsByChat)) {
            memory.scopedReferenceWorldBookSettingsByChat = {};
        }

        if (!memory.scopedSpecifiedWorldBookByChat || typeof memory.scopedSpecifiedWorldBookByChat !== 'object' || Array.isArray(memory.scopedSpecifiedWorldBookByChat)) {
            memory.scopedSpecifiedWorldBookByChat = {};
        }

        if (!memory.scopedSummaryHistoryByChat || typeof memory.scopedSummaryHistoryByChat !== 'object' || Array.isArray(memory.scopedSummaryHistoryByChat)) {
            memory.scopedSummaryHistoryByChat = {};
        }

        if (!memory.scopedLastSummarizedFloorByChat || typeof memory.scopedLastSummarizedFloorByChat !== 'object' || Array.isArray(memory.scopedLastSummarizedFloorByChat)) {
            memory.scopedLastSummarizedFloorByChat = {};
        }
    }

    applyLocalizedStaticTexts() {
        $('#memory_available_macros_title').text(tSummary('macrosTitle'));
        $('#memory_macro_chat_messages').text(tSummary('macroChatMessages'));
        $('#memory_macro_persona').text(tSummary('macroPersona'));
        $('#memory_macro_description').text(tSummary('macroDescription'));
        $('#memory_macro_worldbook').text(tSummary('macroWorldbook'));
        $('#memory_macro_summaries').text(tSummary('macroSummaries'));
        $('#memory_macro_length').text(tSummary('macroLength'));
        $('#memory_macro_language').text(tSummary('macroLanguage'));
        $('#memory_macro_if_hint').text(tSummary('macroIfHint'));
        $('#memory_summary_language_label').text(tSummary('summaryLanguageLabel'));
        $('#memory_summary_language_hint').text(tSummary('summaryLanguageHint'));
        this.renderSummaryLanguageOptions();
        this.setOutputTokenCountDisplay(this.lastOutputTokenCount);
        this.updateSummaryHistoryCounter();
    }

    renderSummaryLanguageOptions(preferredValue = null) {
        const $select = $('#memory_summary_language');
        if ($select.length === 0) {
            return;
        }

        const fallbackValue = normalizeSummaryLanguage(
            this.settings?.memory?.summaryLanguage,
            defaultMemorySettings.summaryLanguage,
        );
        const targetValue = normalizeSummaryLanguage(
            preferredValue ?? $select.val() ?? fallbackValue,
            fallbackValue,
        );

        const options = getSummaryLanguageOptions();
        $select.empty();
        for (const option of options) {
            const $option = $('<option></option>')
                .val(option.value)
                .text(option.label);
            $select.append($option);
        }

        $select.val(targetValue);
        if ($select.val() !== targetValue) {
            $select.val(defaultMemorySettings.summaryLanguage);
        }
    }

    bindRuntimeEvents() {
        if (!this.eventSource || !this.event_types || typeof this.eventSource.on !== 'function') {
            return;
        }

        const autoSummarizeHandler = () => this.checkAutoSummarize();
        const chatChangedHandler = () => {
            this.invalidatePendingChatMetadataPersist();
            this.updateChatFloorCount();
            this.updateAutoSummarizeStatus();
            this.updateSummaryHistoryCounter();
            this.applyChatScopedWorldBookSettings().catch(error => {
                console.error('[MemoryUI] 套用聊天作用域世界書設定失敗:', error);
            });
        };
        const chatDeletedHandler = (chatId) => {
            this.invalidatePendingChatMetadataPersist();
            this.handleChatDeleted(chatId);
        };

        const bindings = [
            [this.event_types.MESSAGE_RECEIVED, autoSummarizeHandler],
            [this.event_types.MESSAGE_SENT, autoSummarizeHandler],
            [this.event_types.MESSAGE_SWIPED, autoSummarizeHandler],
            [this.event_types.CHAT_CHANGED, chatChangedHandler],
            [this.event_types.CHAT_DELETED, chatDeletedHandler],
        ];

        for (const [eventName, handler] of bindings) {
            if (!eventName) {
                continue;
            }

            this.eventSource.on(eventName, handler);
            this.runtimeListeners.push([eventName, handler]);
        }
    }

    // ===== 聊天元數據操作 =====

    saveToChatMetadata(key, value) {
        if (!chat_metadata) return;
        if (!chat_metadata.extensions) chat_metadata.extensions = {};
        if (!chat_metadata.extensions.summarize_enhanced) chat_metadata.extensions.summarize_enhanced = {};
        chat_metadata.extensions.summarize_enhanced[key] = value;
    }

    removeFromChatMetadata(key) {
        if (!chat_metadata?.extensions?.summarize_enhanced) return;
        if (!Object.prototype.hasOwnProperty.call(chat_metadata.extensions.summarize_enhanced, key)) return;
        delete chat_metadata.extensions.summarize_enhanced[key];
    }

    removeFromChatMetadataMany(keys = []) {
        if (!chat_metadata?.extensions?.summarize_enhanced || !Array.isArray(keys) || keys.length === 0) {
            return false;
        }

        let changed = false;
        for (const key of keys) {
            if (!Object.prototype.hasOwnProperty.call(chat_metadata.extensions.summarize_enhanced, key)) {
                continue;
            }

            delete chat_metadata.extensions.summarize_enhanced[key];
            changed = true;
        }

        if (changed) {
            this.queueChatMetadataPersist();
        }

        return changed;
    }

    getFromChatMetadata(key) {
        if (!chat_metadata) return undefined;
        return chat_metadata?.extensions?.summarize_enhanced?.[key];
    }

    getActiveChatMetadataSnapshot() {
        const context = this.getContext ? this.getContext() : getContext();
        const descriptor = this.buildWorldBookScopeDescriptor(context);

        return {
            scopeKey: this.buildWorldBookScopeCacheKey(descriptor),
            chatId: this.normalizeChatId(context?.chatId || context?.getCurrentChatId?.()),
            chatLength: Array.isArray(context?.chat) ? context.chat.length : 0,
        };
    }

    invalidatePendingChatMetadataPersist() {
        this.metadataPersistGeneration += 1;
    }

    canPersistChatMetadata(snapshot = null) {
        const current = this.getActiveChatMetadataSnapshot();
        const target = snapshot || current;

        if (!target?.scopeKey || !target?.chatId) {
            return false;
        }

        if (!current.scopeKey || !current.chatId) {
            return false;
        }

        if (current.scopeKey !== target.scopeKey || current.chatId !== target.chatId) {
            return false;
        }

        return Number.isInteger(current.chatLength) && current.chatLength > 0;
    }

    queueChatMetadataPersist() {
        if (typeof saveMetadata !== 'function') {
            return;
        }

        const snapshot = this.getActiveChatMetadataSnapshot();
        const generation = this.metadataPersistGeneration;

        if (!snapshot.scopeKey || !snapshot.chatId) {
            return;
        }

        this.metadataPersistPromise = this.metadataPersistPromise
            .catch(() => {})
            .then(async () => {
                if (generation !== this.metadataPersistGeneration) {
                    return;
                }

                if (!this.canPersistChatMetadata(snapshot)) {
                    return;
                }

                try {
                    await saveMetadata();
                } catch (error) {
                    console.warn('[MemoryUI] 儲存聊天 metadata 失敗:', error);
                }
            });
    }

    getLastSummarizedFloor() {
        const scopedValue = this.getScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY);
        const metadataRawValue = this.getFromChatMetadata(CHAT_META_LAST_SUMMARIZED_FLOOR_KEY);

        if (metadataRawValue === null) {
            if (Number.isInteger(scopedValue)) {
                this.removeScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY);
            }
            return null;
        }

        const metadataExists = metadataRawValue !== undefined;
        const metadataCandidate = metadataRawValue === '' ? Number.NaN : Number(metadataRawValue);
        const metadataValue = Number.isInteger(metadataCandidate) ? metadataCandidate : null;

        if (metadataExists && Number.isInteger(metadataValue)) {
            if (!Number.isInteger(scopedValue) || scopedValue !== metadataValue) {
                this.setScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY, metadataValue);
            }
            return metadataValue;
        }

        if (metadataExists) {
            if (Number.isInteger(scopedValue)) {
                this.removeScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY);
            }
            return null;
        }

        return Number.isInteger(scopedValue) ? scopedValue : null;
    }

    setLastSummarizedFloor(value) {
        if (!Number.isInteger(value)) {
            this.clearLastSummarizedFloor();
            return;
        }

        this.setScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY, value);
        this.saveToChatMetadata(CHAT_META_LAST_SUMMARIZED_FLOOR_KEY, value);
        this.queueChatMetadataPersist();
    }

    clearLastSummarizedFloor() {
        this.removeScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY);
        this.saveToChatMetadata(CHAT_META_LAST_SUMMARIZED_FLOOR_KEY, null);
        this.queueChatMetadataPersist();
    }

    removeCurrentScopedSummaryHistory() {
        this.removeScopedChatStateValue(SCOPED_SUMMARY_HISTORY_CACHE_KEY);
        this.saveToChatMetadata(CHAT_META_SUMMARY_HISTORY_KEY, []);
        this.queueChatMetadataPersist();
    }

    getScopedChatStateCache(cacheKey) {
        if (!this.settings?.memory || typeof this.settings.memory !== 'object') {
            this.settings.memory = createDefaultMemorySettings();
        }

        const cache = this.settings.memory?.[cacheKey];
        if (!cache || typeof cache !== 'object' || Array.isArray(cache)) {
            this.settings.memory[cacheKey] = {};
        }

        return this.settings.memory[cacheKey];
    }

    getScopedChatStateValue(cacheKey) {
        const key = this.getCurrentWorldBookScopeCacheKey();
        if (!key) {
            return undefined;
        }

        const cache = this.getScopedChatStateCache(cacheKey);
        return cache[key];
    }

    setScopedChatStateValue(cacheKey, value) {
        const key = this.getCurrentWorldBookScopeCacheKey();
        if (!key) {
            return;
        }

        const cache = this.getScopedChatStateCache(cacheKey);
        cache[key] = value;
        this.saveSettingsDebounced?.();
    }

    removeScopedChatStateValue(cacheKey) {
        const key = this.getCurrentWorldBookScopeCacheKey();
        if (!key) {
            return;
        }

        const cache = this.getScopedChatStateCache(cacheKey);
        if (!Object.prototype.hasOwnProperty.call(cache, key)) {
            return;
        }

        delete cache[key];
        this.saveSettingsDebounced?.();
    }

    normalizeSummaryHistoryItem(item = {}, fallbackId = '') {
        const text = String(item?.text || '').trim();
        if (!text) {
            return null;
        }

        const normalizedText = text.length > SUMMARY_HISTORY_TEXT_MAX_LENGTH
            ? text.slice(0, SUMMARY_HISTORY_TEXT_MAX_LENGTH)
            : text;

        const range = item?.floorRange;
        const hasValidRange = Number.isInteger(range?.start) && Number.isInteger(range?.end);
        const now = Date.now();
        const createdAt = Number(item?.createdAt);
        const updatedAt = Number(item?.updatedAt);

        return {
            id: String(item?.id || fallbackId || `summary_${now}_${Math.random().toString(36).slice(2, 8)}`),
            text: normalizedText,
            floorRange: hasValidRange ? { start: range.start, end: range.end } : null,
            included: item?.included !== false,
            createdAt: Number.isFinite(createdAt) ? createdAt : now,
            updatedAt: Number.isFinite(updatedAt) ? updatedAt : (Number.isFinite(createdAt) ? createdAt : now),
        };
    }

    normalizeSummaryHistoryList(items = [], prefix = 'summary') {
        if (!Array.isArray(items)) {
            return [];
        }

        return items
            .map((item, index) => this.normalizeSummaryHistoryItem(item, `${prefix}_${index}`))
            .filter(Boolean);
    }

    getSummaryHistoryLatestTimestamp(items = []) {
        let latest = 0;

        for (const item of items) {
            const stamp = Number(item?.updatedAt ?? item?.createdAt ?? 0);
            if (Number.isFinite(stamp) && stamp > latest) {
                latest = stamp;
            }
        }

        return latest;
    }

    areSummaryHistoryListsEqual(left = [], right = []) {
        if (left.length !== right.length) {
            return false;
        }

        for (let index = 0; index < left.length; index += 1) {
            const leftItem = left[index] || {};
            const rightItem = right[index] || {};

            const leftRange = leftItem.floorRange;
            const rightRange = rightItem.floorRange;
            const leftStart = Number.isInteger(leftRange?.start) ? leftRange.start : null;
            const leftEnd = Number.isInteger(leftRange?.end) ? leftRange.end : null;
            const rightStart = Number.isInteger(rightRange?.start) ? rightRange.start : null;
            const rightEnd = Number.isInteger(rightRange?.end) ? rightRange.end : null;

            if (String(leftItem.id || '') !== String(rightItem.id || '')) {
                return false;
            }

            if (String(leftItem.text || '') !== String(rightItem.text || '')) {
                return false;
            }

            if ((leftItem.included !== false) !== (rightItem.included !== false)) {
                return false;
            }

            if (leftStart !== rightStart || leftEnd !== rightEnd) {
                return false;
            }

            if (Number(leftItem.createdAt || 0) !== Number(rightItem.createdAt || 0)) {
                return false;
            }

            if (Number(leftItem.updatedAt || 0) !== Number(rightItem.updatedAt || 0)) {
                return false;
            }
        }

        return true;
    }

    getSummaryHistory() {
        const scopedValue = this.getScopedChatStateValue(SCOPED_SUMMARY_HISTORY_CACHE_KEY);
        const scopedHistory = this.normalizeSummaryHistoryList(scopedValue, 'scoped');

        const metadataValue = this.getFromChatMetadata(CHAT_META_SUMMARY_HISTORY_KEY);
        const metadataExists = metadataValue !== undefined;

        if (!metadataExists) {
            return scopedHistory;
        }

        const metadataHistory = Array.isArray(metadataValue)
            ? this.normalizeSummaryHistoryList(metadataValue, 'metadata')
            : [];
        const scopedExists = Array.isArray(scopedValue);

        let resolvedHistory = metadataHistory;
        if (metadataHistory.length > 0 && scopedHistory.length > 0) {
            const scopedLatest = this.getSummaryHistoryLatestTimestamp(scopedHistory);
            const metadataLatest = this.getSummaryHistoryLatestTimestamp(metadataHistory);
            if (scopedLatest > metadataLatest) {
                resolvedHistory = scopedHistory;
            }
        }

        if (!scopedExists || !this.areSummaryHistoryListsEqual(scopedHistory, resolvedHistory)) {
            this.setScopedChatStateValue(SCOPED_SUMMARY_HISTORY_CACHE_KEY, resolvedHistory);
        }

        return resolvedHistory;
    }

    saveSummaryHistory(items = []) {
        const normalizedItems = this.normalizeSummaryHistoryList(items, 'normalized')
            .slice(-SUMMARY_HISTORY_MAX_ITEMS);

        this.setScopedChatStateValue(SCOPED_SUMMARY_HISTORY_CACHE_KEY, normalizedItems);
        this.saveToChatMetadata(CHAT_META_SUMMARY_HISTORY_KEY, normalizedItems);
        this.queueChatMetadataPersist();
        this.updateSummaryHistoryCounter(normalizedItems.length);
        return normalizedItems;
    }

    addSummaryHistoryItem(summaryText, floorRange = null) {
        const text = String(summaryText || '').trim();
        if (!text) {
            return;
        }

        const now = Date.now();
        const normalizedFloorRange = Number.isInteger(floorRange?.start) && Number.isInteger(floorRange?.end)
            ? { start: floorRange.start, end: floorRange.end }
            : null;

        const history = this.getSummaryHistory();
        history.push({
            id: `summary_${now}_${Math.random().toString(36).slice(2, 8)}`,
            text,
            floorRange: normalizedFloorRange,
            included: true,
            createdAt: now,
            updatedAt: now,
        });

        this.saveSummaryHistory(history);
    }

    getIncludedSummaryHistoryItems() {
        return this.getSummaryHistory().filter(item => item.included !== false);
    }

    getPastSummariesLimit() {
        return normalizePastSummariesLimit(
            $('#memory_past_summaries_limit').val()
            ?? this.settings?.memory?.pastSummariesLimit
            ?? defaultMemorySettings.pastSummariesLimit,
            defaultMemorySettings.pastSummariesLimit,
        );
    }

    getSummaryHistoryDisplayOrder() {
        return normalizeSummaryHistoryDisplayOrder(
            this.settings?.memory?.summaryHistoryDisplayOrder,
            defaultMemorySettings.summaryHistoryDisplayOrder,
        );
    }

    setSummaryHistoryDisplayOrder(value) {
        const normalized = normalizeSummaryHistoryDisplayOrder(
            value,
            defaultMemorySettings.summaryHistoryDisplayOrder,
        );

        if (!this.settings?.memory || typeof this.settings.memory !== 'object') {
            this.settings.memory = createDefaultMemorySettings();
        }

        if (this.settings.memory.summaryHistoryDisplayOrder === normalized) {
            return normalized;
        }

        this.settings.memory.summaryHistoryDisplayOrder = normalized;

        const context = this.getContext ? this.getContext() : getContext();
        if (context?.extensionSettings?.summarize_enhanced?.memory) {
            context.extensionSettings.summarize_enhanced.memory.summaryHistoryDisplayOrder = normalized;
        }

        this.saveSettingsDebounced?.();
        return normalized;
    }

    compareSummaryHistoryItemsForDisplay(
        a = {},
        b = {},
        displayOrder = this.getSummaryHistoryDisplayOrder(),
    ) {
        const normalizedOrder = normalizeSummaryHistoryDisplayOrder(
            displayOrder,
            defaultMemorySettings.summaryHistoryDisplayOrder,
        );
        const isAscending = normalizedOrder === 'floor_asc';

        const aStartFloor = Number.isInteger(a?.floorRange?.start) ? a.floorRange.start : null;
        const bStartFloor = Number.isInteger(b?.floorRange?.start) ? b.floorRange.start : null;

        if (Number.isInteger(aStartFloor) && Number.isInteger(bStartFloor) && aStartFloor !== bStartFloor) {
            return isAscending
                ? aStartFloor - bStartFloor
                : bStartFloor - aStartFloor;
        }

        if (Number.isInteger(aStartFloor) && !Number.isInteger(bStartFloor)) {
            return -1;
        }

        if (!Number.isInteger(aStartFloor) && Number.isInteger(bStartFloor)) {
            return 1;
        }

        const aTimestamp = Number(a?.updatedAt ?? a?.createdAt ?? 0);
        const bTimestamp = Number(b?.updatedAt ?? b?.createdAt ?? 0);
        const normalizedA = Number.isFinite(aTimestamp) ? aTimestamp : 0;
        const normalizedB = Number.isFinite(bTimestamp) ? bTimestamp : 0;

        return normalizedB - normalizedA;
    }

    comparePastSummaryItemsForMacro(a = {}, b = {}) {
        const aStartFloor = Number.isInteger(a?.floorRange?.start) ? a.floorRange.start : null;
        const bStartFloor = Number.isInteger(b?.floorRange?.start) ? b.floorRange.start : null;

        if (Number.isInteger(aStartFloor) && Number.isInteger(bStartFloor) && aStartFloor !== bStartFloor) {
            return aStartFloor - bStartFloor;
        }

        if (Number.isInteger(aStartFloor) && !Number.isInteger(bStartFloor)) {
            return -1;
        }

        if (!Number.isInteger(aStartFloor) && Number.isInteger(bStartFloor)) {
            return 1;
        }

        const aTimestamp = Number(a?.updatedAt ?? a?.createdAt ?? 0);
        const bTimestamp = Number(b?.updatedAt ?? b?.createdAt ?? 0);
        const normalizedA = Number.isFinite(aTimestamp) ? aTimestamp : 0;
        const normalizedB = Number.isFinite(bTimestamp) ? bTimestamp : 0;

        return normalizedB - normalizedA;
    }

    getSelectedPastSummariesForMacro(items = null, limitOverride = null) {
        const sourceItems = Array.isArray(items) ? items : this.getIncludedSummaryHistoryItems();
        const resolvedLimit = normalizePastSummariesLimit(
            limitOverride ?? this.getPastSummariesLimit(),
            defaultMemorySettings.pastSummariesLimit,
        );
        const orderedItems = sourceItems
            .slice()
            .sort((a, b) => this.comparePastSummaryItemsForMacro(a, b));

        if (resolvedLimit === -1) {
            return orderedItems;
        }

        return orderedItems.slice(0, resolvedLimit);
    }

    getSummaryHistoryFloorLabel(item = {}) {
        const range = item?.floorRange;
        if (!Number.isInteger(range?.start) || !Number.isInteger(range?.end)) {
            return tSummary('unmarkedMessageRange');
        }

        const from = range.start;
        const to = range.end;
        return from === to ? `#${from}` : `#${from}-#${to}`;
    }

    formatSummaryHistoryForMacro(items = null) {
        const sourceItems = Array.isArray(items) ? items : this.getIncludedSummaryHistoryItems();
        if (sourceItems.length === 0) {
            return '';
        }

        return sourceItems.map((item, index) => {
            return `${index + 1}\n${String(item.text || '').trim()}`;
        }).join('\n\n').trim();
    }

    updateSummaryHistoryCounter(count = null) {
        const historyItems = this.getSummaryHistory();
        const resolvedCount = Number.isInteger(count) ? count : historyItems.length;
        const checkedCount = historyItems.filter(item => item.included !== false).length;
        $('#memory_summary_history_count').text(`${tSummary('summaryHistoryCountLabel')}: ${resolvedCount} | ${tSummary('summaryHistoryCheckedLabel')}:${checkedCount}`);
        $('#memory_view_summary_history').prop('disabled', resolvedCount === 0);
    }

    formatTokenCountText(tokenCount) {
        const normalized = Number.isInteger(tokenCount) && tokenCount >= 0 ? tokenCount : '-';
        return `${tSummary('tokenCountLabel')}:${normalized}`;
    }

    setOutputTokenCountDisplay(tokenCount) {
        this.lastOutputTokenCount = Number.isInteger(tokenCount) && tokenCount >= 0
            ? tokenCount
            : null;
        $('#memory_output_token_count').text(this.formatTokenCountText(this.lastOutputTokenCount));
    }

    async countTokensWithCurrentTokenizer(text = '') {
        const source = String(text ?? '').replace(/\r/gm, '').trim();
        if (!source) {
            return 0;
        }

        const context = this.getContext ? this.getContext() : getContext();
        const asyncCounter = typeof context?.getTokenCountAsync === 'function'
            ? context.getTokenCountAsync.bind(context)
            : null;
        const syncCounter = typeof context?.getTokenCount === 'function'
            ? context.getTokenCount.bind(context)
            : null;

        if (!asyncCounter && !syncCounter) {
            return null;
        }

        try {
            const rawCount = asyncCounter
                ? await asyncCounter(source, 0)
                : syncCounter(source, 0);
            const parsed = Number.parseInt(rawCount, 10);
            return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
        } catch {
            return null;
        }
    }

    async refreshOutputTokenCount(text = '') {
        const requestVersion = ++this.outputTokenRequestVersion;
        const source = String(text ?? '').trim();

        if (!source) {
            this.setOutputTokenCountDisplay(null);
            return;
        }

        const tokenCount = await this.countTokensWithCurrentTokenizer(source);
        if (requestVersion !== this.outputTokenRequestVersion) {
            return;
        }

        this.setOutputTokenCountDisplay(tokenCount);
    }

    getSummaryHistoryTokenCacheKey(item = {}) {
        const id = String(item?.id || '').trim();
        if (!id) {
            return '';
        }

        const stamp = Number(item?.updatedAt ?? item?.createdAt ?? 0);
        return `${id}:${Number.isFinite(stamp) ? stamp : 0}:${String(item?.text || '').length}`;
    }

    async getSummaryHistoryTokenCount(item = {}) {
        const cacheKey = this.getSummaryHistoryTokenCacheKey(item);
        if (!cacheKey) {
            return null;
        }

        if (this.summaryHistoryTokenCountCache.has(cacheKey)) {
            return this.summaryHistoryTokenCountCache.get(cacheKey);
        }

        const tokenCount = await this.countTokensWithCurrentTokenizer(String(item?.text || ''));
        this.summaryHistoryTokenCountCache.set(cacheKey, tokenCount);
        return tokenCount;
    }

    formatTimestamp(timestamp) {
        const value = Number(timestamp);
        if (!Number.isFinite(value) || value <= 0) {
            return '';
        }

        try {
            return new Date(value).toLocaleString('zh-TW', { hour12: false });
        } catch {
            return new Date(value).toISOString();
        }
    }

    async showSummaryHistoryPopup() {
        let historyItems = this.getSummaryHistory();
        this.updateSummaryHistoryCounter(historyItems.length);

        if (historyItems.length === 0) {
            this.toastr?.info('本聊天尚無過往總結');
            return;
        }

        const template = $(`
            <div class="summarize-summary-history-popup">
                <div class="summarize-summary-history-toolbar">
                    <div class="summarize-summary-history-toolbar-main">
                        <button type="button" class="menu_button menu_button_icon summarize-summary-history-toggle-select summarize-popup-compact-button">
                            <i class="fa-solid fa-check-double"></i>
                        </button>
                        <button type="button" class="menu_button menu_button_icon summarize-summary-history-display-order summarize-popup-compact-button" title="">
                            <i class="fa-solid fa-arrow-down-1-9"></i>
                        </button>
                        <div class="summarize-summary-history-top-select">
                            <input type="number" min="1" step="1" inputmode="numeric" class="text_pole summarize-summary-history-top-count-input" />
                            <button type="button" class="menu_button summarize-popup-compact-button summarize-summary-history-apply-top-count">套用</button>
                        </div>
                        <div class="summarize-summary-history-toolbar-actions">
                            <button type="button" class="menu_button menu_button_icon summarize-summary-history-save-selected summarize-popup-compact-button">
                                <i class="fa-solid fa-floppy-disk"></i>
                                <span>儲存勾選</span>
                            </button>
                            <button type="button" class="menu_button menu_button_icon summarize-summary-history-delete-selected summarize-popup-compact-button">
                                <i class="fa-solid fa-trash"></i>
                                <span>刪除勾選</span>
                            </button>
                        </div>
                    </div>
                    <div class="summarize-summary-history-summary"></div>
                </div>
                <div class="summarize-summary-history-list"></div>
            </div>
        `);

        const $summary = template.find('.summarize-summary-history-summary');
        const $list = template.find('.summarize-summary-history-list');
        const $toggleSelectButton = template.find('.summarize-summary-history-toggle-select');
        const $toggleSelectButtonIcon = $toggleSelectButton.find('i');
        const $displayOrderButton = template.find('.summarize-summary-history-display-order');
        const $displayOrderButtonIcon = $displayOrderButton.find('i');
        const $topCountInput = template.find('.summarize-summary-history-top-count-input');
        const $applyTopCountButton = template.find('.summarize-summary-history-apply-top-count');
        const $saveSelectedButton = template.find('.summarize-summary-history-save-selected');
        const $deleteSelectedButton = template.find('.summarize-summary-history-delete-selected');
        const draftTexts = new Map();

        const captureDraftTextsFromDom = () => {
            $list.find('textarea.summarize-summary-history-text').each((_, element) => {
                const $textarea = $(element);
                const itemId = String($textarea.attr('data-summary-id') || '').trim();
                if (!itemId) {
                    return;
                }

                draftTexts.set(itemId, String($textarea.val() || ''));
            });
        };

        const getDraftText = (item = {}) => {
            const itemId = String(item?.id || '').trim();
            if (!itemId) {
                return String(item?.text || '');
            }

            return draftTexts.has(itemId)
                ? String(draftTexts.get(itemId) || '')
                : String(item?.text || '');
        };

        const persist = () => {
            historyItems = this.saveSummaryHistory(historyItems);
        };

        const getDisplayOrderedItems = () => {
            const order = this.getSummaryHistoryDisplayOrder();
            return historyItems
                .slice()
                .sort((a, b) => this.compareSummaryHistoryItemsForDisplay(a, b, order));
        };

        const buildIncludeHint = () => {
            const includedItems = historyItems.filter(item => item.included !== false);
            const selectedForMacro = this.getSelectedPastSummariesForMacro(includedItems);
            const limit = this.getPastSummariesLimit();
            const includePastSummaries = $('#memory_include_past_summaries').prop('checked') ?? true;

            if (!includePastSummaries) {
                return '目前未勾選「過往總結」，不會納入摘要';
            }

            if (limit === -1) {
                return `已勾選 ${includedItems.length} 則，將以新到舊納入全部 ${selectedForMacro.length} 則`;
            }

            return `已勾選 ${includedItems.length} 則，將以新到舊納入最近 ${selectedForMacro.length} 則`;
        };

        const updateBulkActionButtons = () => {
            const selectedCount = historyItems.filter(item => item.included !== false).length;
            const disabled = selectedCount === 0;
            $saveSelectedButton.prop('disabled', disabled);
            $deleteSelectedButton.prop('disabled', disabled);
        };

        const updateToggleSelectButton = () => {
            const totalCount = historyItems.length;
            const selectedCount = historyItems.filter(item => item.included !== false).length;
            const allSelected = totalCount > 0 && selectedCount === totalCount;

            if (allSelected) {
                $toggleSelectButtonIcon.attr('class', 'fa-regular fa-square');
                $toggleSelectButton.attr('title', '目前已全選，點擊可全部取消勾選');
                return;
            }

            $toggleSelectButtonIcon.attr('class', 'fa-solid fa-check-double');
            $toggleSelectButton.attr('title', '勾選全部總結');
        };

        const updateDisplayOrderButton = () => {
            const order = this.getSummaryHistoryDisplayOrder();
            const isAscending = order === 'floor_asc';

            $displayOrderButtonIcon
                .toggleClass('fa-arrow-down-1-9', isAscending)
                .toggleClass('fa-arrow-down-9-1', !isAscending);
            $displayOrderButton.attr(
                'title',
                isAscending
                    ? '目前以樓層由低至高顯示，點擊改為由高至低'
                    : '目前以樓層由高至低顯示，點擊改為由低至高',
            );
        };

        const updateSummaryText = () => {
            $summary.text(`共 ${historyItems.length} 則過往總結，${buildIncludeHint()}`);
        };

        const updateToolbarState = () => {
            updateBulkActionButtons();
            updateToggleSelectButton();
            updateDisplayOrderButton();
            updateSummaryText();
        };

        const removeItemsByIdSet = (ids) => {
            if (!(ids instanceof Set) || ids.size === 0) {
                return 0;
            }

            const beforeCount = historyItems.length;
            historyItems = historyItems.filter(item => !ids.has(String(item.id || '').trim()));

            for (const itemId of ids) {
                draftTexts.delete(itemId);
            }

            persist();
            return Math.max(0, beforeCount - historyItems.length);
        };

        const renderList = () => {
            captureDraftTextsFromDom();
            updateToolbarState();

            if (historyItems.length === 0) {
                $list.html('<small class="summarize-popup-empty-note">沒有可顯示的總結</small>');
                return;
            }

            $list.empty();

            const orderedHistoryItems = getDisplayOrderedItems();

            for (const item of orderedHistoryItems) {
                const $card = $('<div class="summarize-summary-history-item"></div>');
                const $header = $('<div class="summarize-summary-history-item-header"></div>');
                const $includeLabel = $('<label class="checkbox_label summarize-checkbox-secondary"></label>');
                const $includeCheckbox = $('<input type="checkbox" class="summarize-summary-history-include" />').prop('checked', item.included !== false);
                const $includeText = $('<span></span>').text(this.getSummaryHistoryFloorLabel(item));
                $includeLabel.append($includeCheckbox, $includeText);

                const metaText = this.formatTimestamp(item.updatedAt || item.createdAt);
                const $metaGroup = $('<div class="summarize-summary-history-item-meta"></div>');
                const $tokenMeta = $('<small class="summarize-summary-history-token-meta"></small>').text(this.formatTokenCountText(null));
                const $metaAndDelete = $('<div class="summarize-summary-history-item-update-block"></div>');
                const $meta = $('<small class="summarize-summary-history-updated-meta"></small>').text(metaText ? `更新: ${metaText}` : '');
                const $deleteSingleButton = $('<button type="button" class="menu_button menu_button_icon summarize-summary-history-action-button summarize-summary-history-delete-single" title="刪除此則總結" aria-label="刪除此則總結"></button>');
                $deleteSingleButton.append($('<i class="fa-solid fa-trash"></i>'));
                $metaAndDelete.append($meta, $deleteSingleButton);
                $metaGroup.append($tokenMeta, $metaAndDelete);

                $header.append($includeLabel, $metaGroup);

                this.getSummaryHistoryTokenCount(item)
                    .then(tokenCount => {
                        if (!$tokenMeta.closest('body').length) {
                            return;
                        }

                        $tokenMeta.text(this.formatTokenCountText(tokenCount));
                    })
                    .catch(() => {
                        if (!$tokenMeta.closest('body').length) {
                            return;
                        }

                        $tokenMeta.text(this.formatTokenCountText(null));
                    });

                const draftText = getDraftText(item);
                const $textarea = $('<textarea class="text_pole summarize-summary-history-text" rows="5"></textarea>')
                    .attr('data-summary-id', item.id)
                    .val(draftText);

                let tokenRefreshVersion = 0;
                const refreshTokenFromTextarea = async () => {
                    const requestVersion = ++tokenRefreshVersion;
                    const tokenCount = await this.countTokensWithCurrentTokenizer(String($textarea.val() || ''));

                    if (requestVersion !== tokenRefreshVersion) {
                        return;
                    }

                    if (!$tokenMeta.closest('body').length) {
                        return;
                    }

                    $tokenMeta.text(this.formatTokenCountText(tokenCount));
                };

                if (draftText !== String(item.text || '')) {
                    refreshTokenFromTextarea().catch(() => {
                        if (!$tokenMeta.closest('body').length) {
                            return;
                        }

                        $tokenMeta.text(this.formatTokenCountText(null));
                    });
                }

                $includeCheckbox.on('change', () => {
                    item.included = $includeCheckbox.prop('checked');
                    persist();
                    updateToolbarState();
                });

                $deleteSingleButton.on('click', () => {
                    captureDraftTextsFromDom();

                    const itemId = String(item.id || '').trim();
                    if (!itemId) {
                        return;
                    }

                    const confirmed = window.confirm(
                        `即將永久刪除 ${this.getSummaryHistoryFloorLabel(item)} 這則總結。\n此操作無法復原，請再次確認是否繼續。`,
                    );
                    if (!confirmed) {
                        return;
                    }

                    const removedCount = removeItemsByIdSet(new Set([itemId]));
                    if (removedCount > 0) {
                        renderList();
                        this.toastr?.success('已刪除此則總結');
                    }
                });

                $textarea.on('input', () => {
                    draftTexts.set(String(item.id || '').trim(), String($textarea.val() || ''));
                    refreshTokenFromTextarea().catch(() => {
                        if (!$tokenMeta.closest('body').length) {
                            return;
                        }

                        $tokenMeta.text(this.formatTokenCountText(null));
                    });
                });

                $card.append($header, $textarea);
                $list.append($card);
            }
        };

        $toggleSelectButton.on('click', () => {
            captureDraftTextsFromDom();

            if (historyItems.length === 0) {
                return;
            }

            const selectedCount = historyItems.filter(item => item.included !== false).length;
            const shouldSelectAll = selectedCount !== historyItems.length;

            for (const item of historyItems) {
                item.included = shouldSelectAll;
            }

            persist();
            renderList();
        });

        $displayOrderButton.on('click', () => {
            captureDraftTextsFromDom();

            const currentOrder = this.getSummaryHistoryDisplayOrder();
            const nextOrder = currentOrder === 'floor_asc' ? 'floor_desc' : 'floor_asc';
            this.setSummaryHistoryDisplayOrder(nextOrder);
            renderList();
        });

        const applyTopCountSelection = () => {
            captureDraftTextsFromDom();

            const parsed = Number.parseInt(String($topCountInput.val() || '').trim(), 10);
            if (!Number.isInteger(parsed) || parsed < 1) {
                this.toastr?.warning('請輸入大於等於 1 的整數');
                return;
            }

            const orderedHistoryItems = getDisplayOrderedItems();

            for (const item of historyItems) {
                item.included = false;
            }

            const selectedItems = orderedHistoryItems.slice(0, parsed);
            for (const item of selectedItems) {
                item.included = true;
            }

            persist();
            renderList();
            this.toastr?.success(`已勾選前 ${selectedItems.length} 則總結`);
        };

        $applyTopCountButton.on('click', applyTopCountSelection);
        $topCountInput.on('keydown', (event) => {
            if (event.key !== 'Enter') {
                return;
            }

            event.preventDefault();
            applyTopCountSelection();
        });

        $saveSelectedButton.on('click', () => {
            captureDraftTextsFromDom();

            const selectedItems = historyItems.filter(item => item.included !== false);
            if (selectedItems.length === 0) {
                this.toastr?.warning('請先勾選要儲存的總結');
                return;
            }

            const now = Date.now();
            let updatedCount = 0;
            let skippedCount = 0;

            historyItems = historyItems.map(item => {
                if (item.included === false) {
                    return item;
                }

                const itemId = String(item.id || '').trim();
                const draftText = String(draftTexts.get(itemId) ?? item.text ?? '').trim();
                if (!draftText) {
                    skippedCount += 1;
                    return item;
                }

                if (draftText === String(item.text || '')) {
                    return item;
                }

                updatedCount += 1;
                draftTexts.set(itemId, draftText);

                return {
                    ...item,
                    text: draftText,
                    updatedAt: now,
                };
            });

            persist();
            renderList();

            if (updatedCount > 0) {
                this.toastr?.success(`已儲存 ${updatedCount} 則勾選總結`);
            } else {
                this.toastr?.info('勾選項目沒有可儲存的變更');
            }

            if (skippedCount > 0) {
                this.toastr?.warning(`有 ${skippedCount} 則內容為空，已略過`);
            }
        });

        $deleteSelectedButton.on('click', () => {
            captureDraftTextsFromDom();

            const selectedItems = historyItems.filter(item => item.included !== false);
            const selectedCount = selectedItems.length;
            if (selectedCount === 0) {
                this.toastr?.warning('請先勾選要刪除的總結');
                return;
            }

            const confirmed = window.confirm(
                `即將永久刪除已勾選的 ${selectedCount} 則總結。\n此操作無法復原，請再次確認是否繼續。`,
            );
            if (!confirmed) {
                return;
            }

            const selectedIds = new Set(selectedItems.map(item => String(item.id || '').trim()).filter(Boolean));
            const removedCount = removeItemsByIdSet(selectedIds);

            renderList();
            this.toastr?.success(`已刪除 ${removedCount} 則勾選總結`);
        });

        renderList();

        const { callGenericPopup, POPUP_TYPE } = await import('../../../../../../popup.js');
        await callGenericPopup(template, POPUP_TYPE.TEXT, '', {
            wide: true,
            large: true,
            allowVerticalScrolling: false,
        });
    }

    encodeApiProfileSelection(profileName) {
        const trimmed = String(profileName || '').trim();
        return trimmed ? `st_profile::${encodeURIComponent(trimmed)}` : 'st_current';
    }

    decodeApiProfileSelection(selectionValue) {
        const raw = String(selectionValue || '');
        if (!raw.startsWith('st_profile::')) {
            return '';
        }

        try {
            return decodeURIComponent(raw.slice('st_profile::'.length)).trim();
        } catch {
            return '';
        }
    }

    resolveApiSourceSelection(selectionValue = null) {
        const raw = String(selectionValue ?? $('#memory_api_source').val() ?? 'st_current');
        const profileName = this.decodeApiProfileSelection(raw);

        if (profileName) {
            return {
                uiValue: raw,
                apiSource: 'st_api',
                stConnectionProfile: profileName,
            };
        }

        return {
            uiValue: 'st_current',
            apiSource: 'st_api',
            stConnectionProfile: '',
        };
    }

    getSavedApiSourceSelection(memoryConfig = this.settings?.memory) {
        return this.encodeApiProfileSelection(memoryConfig?.stConnectionProfile || '');
    }

    normalizeSpecifiedWorldBookSelection(value = '') {
        return String(value || '').trim();
    }

    getScopedSpecifiedWorldBookSelection() {
        const scopedRawValue = this.getScopedChatStateValue(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY);
        const scopedValue = typeof scopedRawValue === 'string'
            ? this.normalizeSpecifiedWorldBookSelection(scopedRawValue)
            : '';
        const metadataRawValue = this.getFromChatMetadata(CHAT_META_SPECIFIED_WORLD_BOOK_KEY);
        const metadataExists = metadataRawValue !== undefined;

        if (metadataExists) {
            const metadataValue = this.normalizeSpecifiedWorldBookSelection(metadataRawValue);
            if (metadataValue) {
                if (scopedValue !== metadataValue) {
                    this.setScopedChatStateValue(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY, metadataValue);
                }
            } else if (typeof scopedRawValue === 'string') {
                this.removeScopedChatStateValue(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY);
            }

            return metadataValue;
        }

        return scopedValue;
    }

    saveCurrentScopedSpecifiedWorldBookSelection(bookName = '') {
        const normalized = this.normalizeSpecifiedWorldBookSelection(bookName);
        const scopedRawValue = this.getScopedChatStateValue(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY);
        const scopedValue = typeof scopedRawValue === 'string'
            ? this.normalizeSpecifiedWorldBookSelection(scopedRawValue)
            : '';
        const metadataValue = this.normalizeSpecifiedWorldBookSelection(
            this.getFromChatMetadata(CHAT_META_SPECIFIED_WORLD_BOOK_KEY),
        );
        let shouldPersistMetadata = false;

        if (normalized) {
            if (scopedValue !== normalized) {
                this.setScopedChatStateValue(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY, normalized);
            }
        } else if (typeof scopedRawValue === 'string') {
            this.removeScopedChatStateValue(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY);
        }

        if (metadataValue !== normalized || this.getFromChatMetadata(CHAT_META_SPECIFIED_WORLD_BOOK_KEY) === undefined) {
            this.saveToChatMetadata(CHAT_META_SPECIFIED_WORLD_BOOK_KEY, normalized);
            shouldPersistMetadata = true;
        }

        if (shouldPersistMetadata) {
            this.queueChatMetadataPersist();
        }
    }

    removeCurrentScopedSpecifiedWorldBookSelection() {
        this.saveCurrentScopedSpecifiedWorldBookSelection('');
    }

    applySpecifiedWorldBookSelection(bookName = '') {
        const value = String(bookName || '').trim();
        const $select = $('#memory_worldbook_select');
        if ($select.length === 0) return;

        $select.empty();
        $select.append('<option value="">-- \u4e0d\u6307\u5b9a\uff08\u81ea\u52d5\u5275\u5efa\uff09 --</option>');

        if (value) {
            $select.append(
                $('<option></option>')
                    .val(value)
                    .text(value)
                    .prop('selected', true),
            );
        } else {
            $select.val('');
        }

        // 同步隱藏的 radio 按鈕和 link_to_chat
        $(`input[name="memory_worldbook_mode"][value="${value ? 'specify' : 'auto'}"]`).prop('checked', true);
        $('#memory_worldbook_link_to_chat').prop('checked', !value);
    }

    normalizeReferenceWorldBookSelection(value) {
        if (!value || typeof value !== 'object') {
            return {
                enabled: false,
                bookName: '',
                entryIds: [],
            };
        }

        return {
            enabled: !!value.enabled,
            bookName: String(value.bookName || '').trim(),
            entryIds: Array.isArray(value.entryIds)
                ? value.entryIds.map(item => String(item)).filter(Boolean)
                : [],
        };
    }

    isReferenceWorldBookSelectionEmpty(value) {
        const normalized = this.normalizeReferenceWorldBookSelection(value);
        return !normalized.enabled
            && !normalized.bookName
            && normalized.entryIds.length === 0;
    }

    areReferenceWorldBookSelectionsEqual(left, right) {
        const normalizedLeft = this.normalizeReferenceWorldBookSelection(left);
        const normalizedRight = this.normalizeReferenceWorldBookSelection(right);

        if (normalizedLeft.enabled !== normalizedRight.enabled) {
            return false;
        }

        if (normalizedLeft.bookName !== normalizedRight.bookName) {
            return false;
        }

        if (normalizedLeft.entryIds.length !== normalizedRight.entryIds.length) {
            return false;
        }

        return normalizedLeft.entryIds.every((entryId, index) => entryId === normalizedRight.entryIds[index]);
    }

    getScopedReferenceWorldBookSettingsCache() {
        if (!this.settings?.memory || typeof this.settings.memory !== 'object') {
            this.settings.memory = createDefaultMemorySettings();
        }

        const cache = this.settings.memory[SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY];
        if (!cache || typeof cache !== 'object' || Array.isArray(cache)) {
            this.settings.memory[SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY] = {};
        }

        return this.settings.memory[SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY];
    }

    getScopedReferenceWorldBookSelection() {
        const key = this.getCurrentWorldBookScopeCacheKey();
        const cache = this.getScopedReferenceWorldBookSettingsCache();
        const scopedExists = !!(key && Object.prototype.hasOwnProperty.call(cache, key));
        const scopedValue = scopedExists
            ? this.normalizeReferenceWorldBookSelection(cache[key])
            : null;
        const metadataValue = this.getFromChatMetadata(CHAT_META_REFERENCE_WORLD_BOOK_KEY);
        const metadataExists = metadataValue !== undefined;

        if (metadataExists) {
            const normalizedMetadataValue = this.normalizeReferenceWorldBookSelection(metadataValue);

            if (!scopedExists || !this.areReferenceWorldBookSelectionsEqual(scopedValue, normalizedMetadataValue)) {
                if (this.isReferenceWorldBookSelectionEmpty(normalizedMetadataValue)) {
                    this.removeScopedChatStateValue(SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY);
                } else {
                    this.setScopedChatStateValue(SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY, normalizedMetadataValue);
                }
            }

            return normalizedMetadataValue;
        }

        if (scopedExists) {
            return scopedValue;
        }

        return this.normalizeReferenceWorldBookSelection(this.settings?.selected_content?.worldInfo);
    }

    saveCurrentScopedReferenceWorldBookSelection(value) {
        const normalized = this.normalizeReferenceWorldBookSelection(value);
        const shouldRemove = this.isReferenceWorldBookSelectionEmpty(normalized);
        const scopedCache = this.getScopedReferenceWorldBookSettingsCache();
        const key = this.getCurrentWorldBookScopeCacheKey();
        const scopedExists = !!(key && Object.prototype.hasOwnProperty.call(scopedCache, key));
        const scopedValue = scopedExists
            ? this.normalizeReferenceWorldBookSelection(scopedCache[key])
            : null;
        const metadataValue = this.getFromChatMetadata(CHAT_META_REFERENCE_WORLD_BOOK_KEY);
        let shouldPersistMetadata = false;

        if (shouldRemove) {
            if (scopedExists) {
                this.removeScopedChatStateValue(SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY);
            }
        } else if (!scopedExists || !this.areReferenceWorldBookSelectionsEqual(scopedValue, normalized)) {
            this.setScopedChatStateValue(SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY, normalized);
        }

        if (!this.areReferenceWorldBookSelectionsEqual(metadataValue, normalized) || metadataValue === undefined) {
            this.saveToChatMetadata(CHAT_META_REFERENCE_WORLD_BOOK_KEY, normalized);
            shouldPersistMetadata = true;
        }

        if (shouldPersistMetadata) {
            this.queueChatMetadataPersist();
        }
    }

    removeCurrentScopedReferenceWorldBookSelection() {
        this.saveCurrentScopedReferenceWorldBookSelection({
            enabled: false,
            bookName: '',
            entryIds: [],
        });
    }

    async applyChatScopedWorldBookSettings() {
        this.applySpecifiedWorldBookSelection(this.getScopedSpecifiedWorldBookSelection());
        this.applyScopedWorldBookSettingsToUI();
        await this.loadReferenceWorldBookSelection();
    }

    getScopedWorldBookSettingsCache() {
        if (!this.settings?.memory || typeof this.settings.memory !== 'object') {
            this.settings.memory = createDefaultMemorySettings();
        }

        const cache = this.settings.memory[SCOPED_WORLD_BOOK_SETTINGS_CACHE_KEY];
        if (!cache || typeof cache !== 'object' || Array.isArray(cache)) {
            this.settings.memory[SCOPED_WORLD_BOOK_SETTINGS_CACHE_KEY] = {};
        }

        return this.settings.memory[SCOPED_WORLD_BOOK_SETTINGS_CACHE_KEY];
    }

    normalizeChatId(chatId) {
        return String(chatId || '').trim().replace(/\.jsonl$/i, '');
    }

    buildWorldBookScopeDescriptor(context = null) {
        const runtimeContext = context || (this.getContext ? this.getContext() : getContext());
        const normalizedChatId = this.normalizeChatId(runtimeContext?.chatId || runtimeContext?.getCurrentChatId?.());

        if (runtimeContext?.groupId) {
            return {
                kind: 'group',
                ownerId: String(runtimeContext.groupId),
                chatId: normalizedChatId,
            };
        }

        const characterId = Number(runtimeContext?.characterId);
        const characters = Array.isArray(runtimeContext?.characters) ? runtimeContext.characters : [];
        const avatar = String(characters?.[characterId]?.avatar || '').trim();
        const ownerId = avatar || `chid-${Number.isInteger(characterId) ? characterId : 'unknown'}`;

        return {
            kind: 'char',
            ownerId,
            chatId: normalizedChatId,
        };
    }

    buildWorldBookScopeCacheKey(descriptor) {
        const kind = String(descriptor?.kind || '').trim();
        const ownerId = String(descriptor?.ownerId || '').trim();
        const chatId = this.normalizeChatId(descriptor?.chatId || '');
        if (!kind || !ownerId || !chatId) {
            return '';
        }

        return `${kind}:${encodeURIComponent(ownerId)}:${encodeURIComponent(chatId)}`;
    }

    parseWorldBookScopeCacheKey(key) {
        const parts = String(key || '').split(':');
        if (parts.length !== 3) {
            return null;
        }

        const [kind, encodedOwnerId, encodedChatId] = parts;
        if (!kind || !encodedOwnerId || !encodedChatId) {
            return null;
        }

        try {
            return {
                kind,
                ownerId: decodeURIComponent(encodedOwnerId),
                chatId: this.normalizeChatId(decodeURIComponent(encodedChatId)),
            };
        } catch {
            return null;
        }
    }

    getCurrentWorldBookScopeCacheKey() {
        return this.buildWorldBookScopeCacheKey(this.buildWorldBookScopeDescriptor());
    }

    getCurrentScopedWorldBookSettings() {
        const cache = this.getScopedWorldBookSettingsCache();
        const key = this.getCurrentWorldBookScopeCacheKey();
        const scoped = key ? cache[key] : null;

        return {
            worldBookCreatePrimaryKeyword: scoped?.worldBookCreatePrimaryKeyword ?? !!this.settings?.memory?.worldBookCreatePrimaryKeyword,
            worldBookPrimaryKeyword: String(scoped?.worldBookPrimaryKeyword ?? this.settings?.memory?.worldBookPrimaryKeyword ?? '').trim(),
        };
    }

    applyScopedWorldBookSettingsToUI() {
        const scoped = this.getCurrentScopedWorldBookSettings();
        $('#memory_worldbook_create_primary_keyword').prop('checked', !!scoped.worldBookCreatePrimaryKeyword);
        $('#memory_worldbook_primary_keyword').val(scoped.worldBookPrimaryKeyword || '');
    }

    saveCurrentScopedWorldBookSettings() {
        const key = this.getCurrentWorldBookScopeCacheKey();
        if (!key) return;

        const cache = this.getScopedWorldBookSettingsCache();
        const currentValue = cache[key] && typeof cache[key] === 'object' && !Array.isArray(cache[key])
            ? cache[key]
            : {};

        cache[key] = {
            ...currentValue,
            worldBookCreatePrimaryKeyword: $('#memory_worldbook_create_primary_keyword').prop('checked'),
            worldBookPrimaryKeyword: String($('#memory_worldbook_primary_keyword').val() || '').trim(),
        };
    }

    removeCurrentScopedWorldBookSettings() {
        const key = this.getCurrentWorldBookScopeCacheKey();
        if (!key) return;

        const cache = this.getScopedWorldBookSettingsCache();
        if (Object.prototype.hasOwnProperty.call(cache, key)) {
            delete cache[key];
        }
    }

    cleanupScopedCacheEntries(cache, maxItems = MAX_SCOPED_CACHE_ITEMS) {
        if (!cache || typeof cache !== 'object') {
            return false;
        }

        let changed = false;
        const validKeys = [];

        for (const key of Object.keys(cache)) {
            const parsed = this.parseWorldBookScopeCacheKey(key);
            if (!parsed || !parsed.chatId) {
                delete cache[key];
                changed = true;
                continue;
            }

            validKeys.push(key);
        }

        if (validKeys.length <= maxItems) {
            return changed;
        }

        const currentKey = this.getCurrentWorldBookScopeCacheKey();
        const removableKeys = validKeys
            .filter(key => key !== currentKey)
            .sort((left, right) => left.localeCompare(right));

        let overflow = validKeys.length - maxItems;
        for (const key of removableKeys) {
            if (overflow <= 0) break;
            delete cache[key];
            changed = true;
            overflow -= 1;
        }

        if (overflow > 0 && currentKey && Object.prototype.hasOwnProperty.call(cache, currentKey)) {
            delete cache[currentKey];
            changed = true;
        }

        return changed;
    }

    removeScopedCacheEntriesByChatId(cache, chatId) {
        const normalizedChatId = this.normalizeChatId(chatId);
        if (!normalizedChatId || !cache || typeof cache !== 'object') {
            return false;
        }

        let changed = false;

        for (const key of Object.keys(cache)) {
            const parsed = this.parseWorldBookScopeCacheKey(key);
            if (!parsed || !parsed.chatId) {
                delete cache[key];
                changed = true;
                continue;
            }

            if (parsed.chatId === normalizedChatId) {
                delete cache[key];
                changed = true;
            }
        }

        return changed;
    }

    handleChatDeleted(chatId) {
        const deletedChatId = this.normalizeChatId(chatId);
        if (!deletedChatId) {
            return;
        }

        let changed = false;

        changed = this.removeScopedCacheEntriesByChatId(this.getScopedWorldBookSettingsCache(), deletedChatId) || changed;
        changed = this.removeScopedCacheEntriesByChatId(this.getScopedReferenceWorldBookSettingsCache(), deletedChatId) || changed;
        changed = this.removeScopedCacheEntriesByChatId(this.getScopedChatStateCache(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY), deletedChatId) || changed;
        changed = this.removeScopedCacheEntriesByChatId(this.getScopedChatStateCache(SCOPED_SUMMARY_HISTORY_CACHE_KEY), deletedChatId) || changed;
        changed = this.removeScopedCacheEntriesByChatId(this.getScopedChatStateCache(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY), deletedChatId) || changed;

        const context = this.getContext ? this.getContext() : getContext();
        const currentChatId = this.normalizeChatId(context?.chatId || context?.getCurrentChatId?.());

        if (currentChatId && currentChatId === deletedChatId) {
            this.removeFromChatMetadataMany([
                CHAT_META_SPECIFIED_WORLD_BOOK_KEY,
                CHAT_META_REFERENCE_WORLD_BOOK_KEY,
                CHAT_META_SUMMARY_HISTORY_KEY,
                CHAT_META_LAST_SUMMARIZED_FLOOR_KEY,
            ]);

            if (this.settings?.selected_content) {
                this.settings.selected_content.worldInfo = {
                    enabled: false,
                    bookName: '',
                    entryIds: [],
                };
            }

            this.updateSummaryHistoryCounter(0);
            this.updateAutoSummarizeStatus();
            changed = true;
        }

        if (changed && this.saveSettingsDebounced) {
            this.saveSettingsDebounced();
        }
    }

    cleanupStaleScopedWorldBookSettingsCache() {
        let changed = false;
        changed = this.cleanupScopedCacheEntries(this.getScopedWorldBookSettingsCache()) || changed;
        changed = this.cleanupScopedCacheEntries(this.getScopedReferenceWorldBookSettingsCache()) || changed;
        changed = this.cleanupScopedCacheEntries(this.getScopedChatStateCache(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY)) || changed;
        changed = this.cleanupScopedCacheEntries(this.getScopedChatStateCache(SCOPED_SUMMARY_HISTORY_CACHE_KEY)) || changed;
        changed = this.cleanupScopedCacheEntries(this.getScopedChatStateCache(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY)) || changed;

        if (changed && this.saveSettingsDebounced) {
            this.saveSettingsDebounced();
        }
    }

    // ===== 事件綁定 =====

    bindEventListeners() {
        // 總結按鈕
        $('#memory_summarize_btn').off('click').on('click', () => this.handleSummarizeClick());

        // API 來源切換
        $('#memory_api_source').off('change').on('change', (e) => {
            this.handleApiSourceChange(e.target.value);
        });

        // ST API 連線檔列表刷新
        $('#memory_st_connection_refresh_profiles').off('click').on('click', () => {
            this.refreshSTConnectionProfiles(true);
        });

        $('#memory_output_copy').off('click').on('click', () => this.copyOutputToClipboard());
        $('#memory_view_summary_history').off('click').on('click', () => this.showSummaryHistoryPopup());

        // 保存設定
        $('#memory_summary_format, #memory_summary_word_count, #memory_summary_language, #memory_include_past_summaries, #memory_past_summaries_limit, #memory_hide_floors_after_summary, #memory_pause_chat_before_summary_complete, #memory_worldbook_entry_state, #memory_worldbook_insertion_depth, #memory_worldbook_exclude_recursion, #memory_worldbook_prevent_recursion')
            .off('change input').on('change input', () => this.saveApiConfig());

        $('#memory_worldbook_insertion_position').off('change').on('change', () => {
            this.updateWorldBookInsertionDepthVisibility();
            this.saveApiConfig();
        });

        $('#memory_worldbook_link_to_chat, #memory_worldbook_create_primary_keyword, #memory_worldbook_primary_keyword')
            .off('change input').on('change input', () => {
                this.saveCurrentScopedWorldBookSettings();
                this.saveApiConfig();
            });

        // 重置總結格式
        $('#reset_memory_summary_format').off('click').on('click', () => this.resetSummaryFormat());

        // 設定維護
        $('#memory_reset_defaults').off('click').on('click', () => this.resetAllSettingsWithConfirm());
        $('#memory_clear_chat_cache').off('click').on('click', () => this.clearCurrentChatCacheWithConfirm());

        // 世界書模式切換（隱藏的 radio，保持相容性）
        $('input[name="memory_worldbook_mode"]').off('change').on('change', () => {
            this.saveApiConfig();
        });

        // 世界書選擇 & 刷新（選擇改變時同步更新隱藏的 radio 和 link_to_chat）
        $('#memory_worldbook_select').off('change').on('change', () => {
            const hasSpecified = !!String($('#memory_worldbook_select').val() || '').trim();
            // 同步隱藏的 radio 按鈕
            $(`input[name="memory_worldbook_mode"][value="${hasSpecified ? 'specify' : 'auto'}"]`).prop('checked', true);
            // 同步隱藏的 link_to_chat（自動創建時連結，指定時不連結）
            $('#memory_worldbook_link_to_chat').prop('checked', !hasSpecified);
            this.saveApiConfig();
        });
        $('#memory_worldbook_refresh_list').off('click').on('click', () => this.refreshWorldBookList());

        // 參考世界書
        $('#memory_reference_worldbook_enabled').off('change').on('change', (e) => {
            $('#memory_reference_worldbook_settings').toggle(e.target.checked);
            this.saveReferenceWorldBookSelection();
        });

        $('#memory_reference_worldbook_select').off('change').on('change', async (e) => {
            await this.loadReferenceWorldBookEntries(e.target.value);
            this.saveReferenceWorldBookSelection();
        });

        $('#memory_reference_worldbook_refresh').off('click').on('click', () => this.refreshReferenceWorldBookList());

        $('#memory_reference_worldbook_entries').off('change', 'input[type="checkbox"]').on('change', 'input[type="checkbox"]', () => {
            this.saveReferenceWorldBookSelection();
        });

        // 總結後納入世界書 - 控制子選項顯示
        $('#memory_auto_create_world_book').off('change').on('change', (e) => {
            const enabled = e.target.checked;
            $('#memory_worldbook_mode_settings').toggle(enabled);
            this.saveApiConfig();
        });

        // 自動總結設定
        $('#memory_auto_summarize_enabled').off('change').on('change', (e) => {
            const enabled = e.target.checked;
            $('#memory_auto_summarize_settings').toggle(enabled);
            $('#memory_auto_summarize_status').toggle(enabled);
            if (enabled) {
                const lastSummarized = this.getLastSummarizedFloor();
                if (!Number.isInteger(lastSummarized)) {
                    const context = this.getContext ? this.getContext() : getContext();
                    const currentFloor = context?.chat?.length - 1 || 0;
                    this.setScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY, currentFloor);
                }
                this.updateAutoSummarizeStatus();
            }
            this.saveApiConfig();
        });

        $('#memory_auto_summarize_interval, #memory_auto_summarize_count, #memory_auto_summarize_retain_floors')
            .off('change input').on('change input', (e) => {
                if (e.target.id === 'memory_auto_summarize_count') {
                    const value = Number.parseInt(e.target.value, 10) || 0;
                    if (value < 1) e.target.value = 1;
                }
                if (e.target.id === 'memory_auto_summarize_retain_floors') {
                    const value = Number.parseInt(e.target.value, 10);
                    if (isNaN(value) || value < 0) e.target.value = 0;
                }
                this.updateAutoSummarizeStatus();
                this.saveApiConfig();
            });

        $('#memory_edit_next_auto_summarize_floor').off('click').on('click', () => this.editNextAutoSummarizeFloor());
        $('#memory_reset_auto_summarize').off('click').on('click', () => this.resetAutoSummarize());
    }

    subscribeToEvents() {
        if (!this.eventBus) return;

        this.eventBus.on('memory:message-start', () => this.showLoading());
        this.eventBus.on('memory:message-complete', async (data) => {
            const response = data.response || '';

            if (!response || response.trim().length < 2) {
                setTimeout(() => {
                    this.toastr?.error('AI 返回了空內容，請檢查 API 設定和網路連線', '總結失敗');
                }, 100);
                this.displayResponse('');
                this.hideLoading();
                return;
            }

            this.displayResponse(response);
            this.hideLoading();
        });

        this.eventBus.on('memory:message-error', (data) => {
            this.displayError(data.error);
            this.hideLoading();
        });
    }

    async refreshSTConnectionProfiles(showToast = true, preferredSelectionValue = null) {
        const $select = $('#memory_api_source');
        if ($select.length === 0) return;

        try {
            const selectedBefore = preferredSelectionValue ?? $select.val() ?? this.getSavedApiSourceSelection();
            const profiles = await this.memoryService.getSTConnectionProfiles();

            $select.empty();
            $select.append('<option value="st_current">SillyTavern 當前連線（跟隨聊天）</option>');

            if (profiles.length > 0) {
                const $group = $('<optgroup label="已儲存 API 連線檔"></optgroup>');

                for (const profile of profiles) {
                    const name = String(profile?.name || '').trim();
                    if (!name) continue;
                    const $option = $('<option></option>')
                        .val(this.encodeApiProfileSelection(name))
                        .text(name)
                        .attr('title', name);
                    $group.append($option);
                }

                $select.append($group);
            }

            const resolvedBefore = this.resolveApiSourceSelection(selectedBefore);
            const hasSelection = $select.find(`option[value="${resolvedBefore.uiValue}"]`).length > 0;
            const nextSelection = hasSelection ? resolvedBefore.uiValue : 'st_current';

            $select.val(nextSelection);
            this.handleApiSourceChange(nextSelection, { skipSave: true });

            $('#memory_api_source_hint').text(`已載入 ${profiles.length} 個 API 連線檔`);

            if (showToast) {
                this.toastr?.success(`已載入 ${profiles.length} 個 API 連線檔`);
            }
        } catch (error) {
            this.toastr?.error('讀取 API 連線檔失敗: ' + error.message);
        }
    }

    formatRuntimeNumber(value) {
        const number = Number(value);
        if (!Number.isFinite(number)) {
            return '-';
        }

        if (Number.isInteger(number)) {
            return String(number);
        }

        return String(Number(number.toFixed(4)));
    }

    async updateApiRuntimeHint() {
        const $hint = $('#memory_api_runtime_hint');
        if ($hint.length === 0) {
            return;
        }

        const fallbackLines = [
            '目前模型/API: -',
            '目前上下文長度限制: -',
            '目前最大回應長度: -',
            '目前溫度/Top-K/Top-P/Top-A/Min-P/懲罰: -',
        ];

        try {
            if (!this.memoryService || typeof this.memoryService.getResolvedApiRuntimeConfig !== 'function') {
                throw new Error('Runtime API 設定解析器不可用');
            }

            const resolvedSelection = this.resolveApiSourceSelection();
            const apiConfig = this.getApiConfig(resolvedSelection);
            const runtime = await this.memoryService.getResolvedApiRuntimeConfig(apiConfig);
            const generation = runtime?.generation || {};

            const source = String(runtime?.source || '').trim() || '-';
            const model = String(runtime?.model || '').trim() || '-';
            const presetName = String(runtime?.presetName || '').trim();
            const contextLength = this.formatRuntimeNumber(generation.contextLength);
            const maxResponseLength = this.formatRuntimeNumber(generation.maxResponseLength);
            const temperature = this.formatRuntimeNumber(generation.temperature);
            const topK = this.formatRuntimeNumber(generation.topK);
            const topP = this.formatRuntimeNumber(generation.topP);
            const topA = this.formatRuntimeNumber(generation.topA);
            const minP = this.formatRuntimeNumber(generation.minP);
            const presencePenalty = this.formatRuntimeNumber(generation.presencePenalty);
            const frequencyPenalty = this.formatRuntimeNumber(generation.frequencyPenalty);
            const repetitionPenalty = this.formatRuntimeNumber(generation.repetitionPenalty);

            const runtimeLines = [
                `目前模型/API: ${model} / ${source}${presetName ? ` (Preset: ${presetName})` : ''}`,
                `目前上下文長度限制: ${contextLength}`,
                `目前最大回應長度: ${maxResponseLength}`,
                `目前溫度/Top-K/Top-P/Top-A/Min-P/懲罰: T ${temperature}, K ${topK}, P ${topP}, A ${topA}, MinP ${minP}, Presence ${presencePenalty}, Frequency ${frequencyPenalty}, Rep ${repetitionPenalty}`,
            ];

            $hint.empty();
            for (const line of runtimeLines) {
                $hint.append($('<small style="display: block; color: var(--SmartThemeEmColor);"></small>').text(line));
            }
        } catch {
            $hint.empty();
            for (const line of fallbackLines) {
                $hint.append($('<small style="display: block; color: var(--SmartThemeEmColor);"></small>').text(line));
            }
        }
    }

    // ===== 總結處理 =====

    async handleSummarizeClick() {
        if (this.isProcessing) return;

        try {
            const settings = extension_settings.summarize_enhanced;
            const context = getContext();

            if (!settings.master_enabled) {
                this.toastr?.warning('總結助手已停用，請先啟用主開關');
                return;
            }

            if (!settings.selected_content.chat.enabled) {
                this.toastr?.warning('請先在內容選擇中啟用聊天記錄');
                return;
            }

            if (!context.chat || context.chat.length === 0) {
                this.toastr?.warning('當前沒有聊天記錄');
                return;
            }

            const { messages, chatText: chatTexts, floorRange } = await this.collectSummaryChatMessages();

            if (messages.length === 0) {
                this.toastr?.warning('沒有找到符合條件的聊天內容');
                return;
            }
            const startIndex = floorRange.start;
            const endIndex = floorRange.end;

            const macroContext = await this.buildPromptMacroContext({
                messages,
                floorRange,
                chatText: chatTexts,
            });

            const resolvedApiSelection = this.resolveApiSourceSelection();
            const apiSource = resolvedApiSelection.apiSource;
            const apiConfig = this.getApiConfig(resolvedApiSelection);
            const summaryFormat = this.renderSummaryTemplate(macroContext);

            this.showLoading();
            this.toastr?.info(tSummary('summaryStart', { start: startIndex, end: endIndex }));
            this.isProcessing = true;

            try {
                const result = await this.sendSummaryRequest(summaryFormat, {
                    apiSource,
                    apiConfig,
                });

                if (result.success) {
                    const responseText = String(result.response || '').trim();
                    if (!responseText) {
                        this.toastr?.warning('總結返回的內容為空');
                        return;
                    }

                    this.addSummaryHistoryItem(responseText, floorRange);
                    this.updateSummaryHistoryCounter();

                    const isValidResponse = this.isValidSummaryResponse(responseText);
                    if (!isValidResponse) {
                        this.toastr?.warning('總結返回的內容過短或無效');
                        return;
                    }

                    const autoCreate = $('#memory_auto_create_world_book').prop('checked')
                        || this.settings?.memory?.autoCreateWorldBook
                        || false;
                    if (autoCreate) {
                        await this.createWorldBook(responseText, floorRange);
                    }

                    this.toastr?.success(tSummary('summaryDone', { start: startIndex, end: endIndex }));
                    await this.hideFloorsIfEnabled(startIndex, endIndex);
                }
            } catch (error) {
                console.error('[MemoryUI] 總結失敗:', error);
                this.toastr?.error('總結失敗: ' + error.message);
                this.hideLoading();
            } finally {
                this.isProcessing = false;
            }
        } catch (error) {
            console.error('[MemoryUI] 獲取聊天內容失敗:', error);
            this.toastr?.error('獲取聊天內容失敗: ' + error.message);
        }
    }

    // ===== API 配置 =====

    handleApiSourceChange(source, options = {}) {
        const { skipSave = false } = options;
        const resolvedSource = this.resolveApiSourceSelection(source);

        $('#memory_api_source').val(resolvedSource.uiValue);
        this.updateApiRuntimeHint();

        if (!skipSave) {
            this.saveApiConfig();
        }
    }

    getApiConfig(resolvedSelection = null) {
        const resolved = resolvedSelection || this.resolveApiSourceSelection();

        return {
            stConnectionProfile: resolved.stConnectionProfile || '',
        };
    }

    async saveApiConfig() {
        if (!this.settings) return;

        const resolvedSource = this.resolveApiSourceSelection();
        const specifiedWorldBook = $('#memory_worldbook_select').val() || '';
        const worldBookInsertionSelection = this.resolveWorldBookInsertionSelection();
        this.saveCurrentScopedWorldBookSettings();
        const persistedLastSummarized = this.getLastSummarizedFloor();

        const memoryConfig = {
            source: 'st_api',
            stConnectionProfile: resolvedSource.stConnectionProfile || '',
            summaryFormat: sanitizeSummaryFormat($('#memory_summary_format').val(), defaultMemorySettings.summaryFormat),
            summaryWordCount: normalizeSummaryWordCount($('#memory_summary_word_count').val(), defaultMemorySettings.summaryWordCount),
            summaryLanguage: normalizeSummaryLanguage(
                $('#memory_summary_language').val(),
                defaultMemorySettings.summaryLanguage,
            ),
            includePastSummaries: $('#memory_include_past_summaries').prop('checked'),
            pastSummariesLimit: normalizePastSummariesLimit($('#memory_past_summaries_limit').val(), defaultMemorySettings.pastSummariesLimit),
            summaryHistoryDisplayOrder: this.getSummaryHistoryDisplayOrder(),
            autoCreateWorldBook: $('#memory_auto_create_world_book').prop('checked'),
            // 根據是否有選擇指定世界書來決定模式
            worldBookMode: specifiedWorldBook ? 'specify' : 'auto',
            specifiedWorldBook: '',
            // 自動創建模式下預設連結至聊天；指定世界書時絕對不連結
            worldBookLinkToChat: !specifiedWorldBook,
            worldBookAutoLinkToChat: true,
            worldBookCreatePrimaryKeyword: !!this.settings?.memory?.worldBookCreatePrimaryKeyword,
            worldBookPrimaryKeyword: String(this.settings?.memory?.worldBookPrimaryKeyword || '').trim(),
            worldBookEntryState: $('#memory_worldbook_entry_state').val() || 'always',
            worldBookInsertionPosition: worldBookInsertionSelection.position,
            worldBookInsertionRole: worldBookInsertionSelection.role,
            worldBookInsertionDepth: normalizeWorldBookInsertionDepth(
                $('#memory_worldbook_insertion_depth').val(),
                defaultMemorySettings.worldBookInsertionDepth,
            ),
            worldBookExcludeRecursion: $('#memory_worldbook_exclude_recursion').prop('checked'),
            worldBookPreventRecursion: $('#memory_worldbook_prevent_recursion').prop('checked'),
            scopedWorldBookSettingsByChat: this.getScopedWorldBookSettingsCache(),
            scopedReferenceWorldBookSettingsByChat: this.getScopedReferenceWorldBookSettingsCache(),
            scopedSpecifiedWorldBookByChat: this.getScopedChatStateCache(SCOPED_SPECIFIED_WORLD_BOOK_CACHE_KEY),
            scopedSummaryHistoryByChat: this.getScopedChatStateCache(SCOPED_SUMMARY_HISTORY_CACHE_KEY),
            scopedLastSummarizedFloorByChat: this.getScopedChatStateCache(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY),
            autoSummarize: {
                enabled: $('#memory_auto_summarize_enabled').prop('checked'),
                interval: Number.parseInt($('#memory_auto_summarize_interval').val(), 10) || 10,
                messageCount: Math.max(1, Number.parseInt($('#memory_auto_summarize_count').val(), 10) || 10),
                retainFloors: Math.max(0, Number.parseInt($('#memory_auto_summarize_retain_floors').val(), 10) || 0),
                lastSummarizedFloor: Number.isInteger(persistedLastSummarized)
                    ? persistedLastSummarized
                    : (this.settings?.memory?.autoSummarize?.lastSummarizedFloor || 0),
            },
            hideFloorsAfterSummary: $('#memory_hide_floors_after_summary').prop('checked'),
            pauseChatBeforeSummaryComplete: $('#memory_pause_chat_before_summary_complete').prop('checked'),
        };

        this.settings.memory = memoryConfig;
        this.saveCurrentScopedSpecifiedWorldBookSelection(specifiedWorldBook);

        const context = this.getContext ? this.getContext() : getContext();
        if (context?.extensionSettings?.summarize_enhanced) {
            context.extensionSettings.summarize_enhanced.memory = JSON.parse(JSON.stringify(this.settings.memory));
        }

        if (this.saveSettingsDebounced) {
            this.saveSettingsDebounced();
        }
    }

    async loadApiConfig() {
        if (!this.settings) return;

        if (!this.settings.memory) {
            this.settings.memory = createDefaultMemorySettings();
            if (this.saveSettingsDebounced) this.saveSettingsDebounced();
        }

        const config = this.settings.memory;

        // 遷移舊設定
        const source = config.source || 'st_api';
        const legacyProfile = String(source).startsWith('preset::')
            ? String(source).slice('preset::'.length)
            : '';
        const preferredSelection = this.encodeApiProfileSelection(config.stConnectionProfile || legacyProfile || '');
        await this.refreshSTConnectionProfiles(false, preferredSelection);

        $('#memory_summary_format').val(sanitizeSummaryFormat(config.summaryFormat, defaultMemorySettings.summaryFormat));
        $('#memory_summary_word_count').val(normalizeSummaryWordCount(config.summaryWordCount, defaultMemorySettings.summaryWordCount));
        this.renderSummaryLanguageOptions(config.summaryLanguage);
        $('#memory_summary_language').val(normalizeSummaryLanguage(config.summaryLanguage, defaultMemorySettings.summaryLanguage));
        $('#memory_include_past_summaries').prop('checked', config.includePastSummaries !== false);
        $('#memory_past_summaries_limit').val(normalizePastSummariesLimit(config.pastSummariesLimit, defaultMemorySettings.pastSummariesLimit));
        $('#memory_auto_create_world_book').prop('checked', config.autoCreateWorldBook || false);

        // 世界書模式設定（新邏輯：根據是否有指定世界書來決定模式）
        const scopedSpecifiedBook = this.getScopedSpecifiedWorldBookSelection();
        const hasSpecifiedBook = !!scopedSpecifiedBook;
        // 同步隱藏的 radio 按鈕狀態
        $(`input[name="memory_worldbook_mode"][value="${hasSpecifiedBook ? 'specify' : 'auto'}"]`).prop('checked', true);
        $('#memory_worldbook_mode_settings').toggle(config.autoCreateWorldBook || false);
        this.applySpecifiedWorldBookSelection(scopedSpecifiedBook);
        // 同步隱藏的 link_to_chat checkbox（自動創建時預設連結，指定時不連結）
        $('#memory_worldbook_link_to_chat').prop('checked', !hasSpecifiedBook);
        $('#memory_worldbook_create_primary_keyword').prop('checked', !!config.worldBookCreatePrimaryKeyword);
        $('#memory_worldbook_primary_keyword').val(String(config.worldBookPrimaryKeyword || '').trim());
        $('#memory_worldbook_entry_state').val(config.worldBookEntryState || 'always');
        $('#memory_worldbook_exclude_recursion').prop('checked', !!config.worldBookExcludeRecursion);
        $('#memory_worldbook_prevent_recursion').prop('checked', !!config.worldBookPreventRecursion);
        $('#memory_worldbook_insertion_depth').val(normalizeWorldBookInsertionDepth(
            config.worldBookInsertionDepth,
            defaultMemorySettings.worldBookInsertionDepth,
        ));
        const insertionSelectionValue = this.buildWorldBookInsertionSelection(
            config.worldBookInsertionPosition,
            config.worldBookInsertionRole,
        );
        $('#memory_worldbook_insertion_position').val(insertionSelectionValue);
        if ($('#memory_worldbook_insertion_position').val() !== insertionSelectionValue) {
            $('#memory_worldbook_insertion_position').val(this.buildWorldBookInsertionSelection(
                defaultMemorySettings.worldBookInsertionPosition,
                defaultMemorySettings.worldBookInsertionRole,
            ));
        }
        this.updateWorldBookInsertionDepthVisibility();

        // 自動總結設定
        if (config.autoSummarize) {
            $('#memory_auto_summarize_enabled').prop('checked', config.autoSummarize.enabled || false);
            $('#memory_auto_summarize_interval').val(config.autoSummarize.interval || 10);
            $('#memory_auto_summarize_count').val(config.autoSummarize.messageCount || 10);
            $('#memory_auto_summarize_retain_floors').val(Math.max(0, Number.parseInt(config.autoSummarize.retainFloors, 10) || 0));
            $('#memory_auto_summarize_settings').toggle(config.autoSummarize.enabled || false);
            $('#memory_auto_summarize_status').toggle(config.autoSummarize.enabled || false);
            if (config.autoSummarize.enabled) this.updateAutoSummarizeStatus();
        }

        $('#memory_hide_floors_after_summary').prop('checked', config.hideFloorsAfterSummary || false);
        $('#memory_pause_chat_before_summary_complete').prop('checked', !!config.pauseChatBeforeSummaryComplete);

        this.handleApiSourceChange($('#memory_api_source').val() || preferredSelection, { skipSave: true });
        this.applyScopedWorldBookSettingsToUI();
        this.updateApiRuntimeHint();
    }

    getReferenceWorldBookSettings() {
        if (!this.settings.selected_content) {
            this.settings.selected_content = {};
        }

        if (!this.settings.selected_content.worldInfo) {
            this.settings.selected_content.worldInfo = {
                enabled: false,
                bookName: '',
                entryIds: [],
            };
        }

        return this.settings.selected_content.worldInfo;
    }

    async loadReferenceWorldBookSelection() {
        const config = this.getScopedReferenceWorldBookSelection();
        this.settings.selected_content.worldInfo = JSON.parse(JSON.stringify(config));
        $('#memory_reference_worldbook_enabled').prop('checked', !!config.enabled);
        $('#memory_reference_worldbook_settings').toggle(!!config.enabled);

        await this.refreshReferenceWorldBookList(false);

        if (config.bookName) {
            $('#memory_reference_worldbook_select').val(config.bookName);
            await this.loadReferenceWorldBookEntries(config.bookName, config.entryIds || [], false);
        } else {
            this.referenceWorldBookData = null;
            $('#memory_reference_worldbook_entries').html('<small style="color: var(--SmartThemeEmColor);">請先選擇世界書</small>');
        }
    }

    saveReferenceWorldBookSelection() {
        const config = this.getReferenceWorldBookSettings();
        config.enabled = $('#memory_reference_worldbook_enabled').prop('checked');
        config.bookName = $('#memory_reference_worldbook_select').val() || '';
        config.entryIds = $('#memory_reference_worldbook_entries input[type="checkbox"]:checked')
            .map((_, element) => String($(element).data('entryId')))
            .get();

        const snapshot = {
            enabled: !!config.enabled,
            bookName: String(config.bookName || '').trim(),
            entryIds: [...config.entryIds],
        };

        this.settings.selected_content.worldInfo = {
            enabled: snapshot.enabled,
            bookName: snapshot.bookName,
            entryIds: [...snapshot.entryIds],
        };
        this.saveCurrentScopedReferenceWorldBookSelection(snapshot);

        if (this.saveSettingsDebounced) {
            this.saveSettingsDebounced();
        }
    }

    async refreshReferenceWorldBookList(showToast = true) {
        try {
            const currentValue = $('#memory_reference_worldbook_select').val() || this.getReferenceWorldBookSettings().bookName || '';
            const response = await fetch('/api/settings/get', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(this.memoryService?.getRequestHeaders ? this.memoryService.getRequestHeaders() : {})
                },
                body: JSON.stringify({})
            });

            if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
            }

            const data = await response.json();
            const worldNames = (data.world_names || []).slice().sort((left, right) => left.localeCompare(right));
            const $select = $('#memory_reference_worldbook_select');
            $select.empty().append('<option value="">-- 請選擇世界書 --</option>');

            for (const name of worldNames) {
                $select.append(`<option value="${name}">${name}</option>`);
            }

            if (currentValue && worldNames.includes(currentValue)) {
                $select.val(currentValue);
            }

            if (showToast) {
                this.toastr?.success(`已載入 ${worldNames.length} 個可參考世界書`);
            }
        } catch (error) {
            this.toastr?.error('刷新參考世界書列表失敗: ' + error.message);
        }
    }

    async loadReferenceWorldBookEntries(bookName, selectedIds = null, showToast = false) {
        const $container = $('#memory_reference_worldbook_entries');
        if (!bookName) {
            this.referenceWorldBookData = null;
            $container.html('<small style="color: var(--SmartThemeEmColor);">請先選擇世界書</small>');
            return;
        }

        try {
            const worldInfo = await loadWorldInfo(bookName);
            this.referenceWorldBookData = worldInfo;
            this.renderReferenceWorldBookEntries(worldInfo, selectedIds);
            if (showToast) {
                const count = Object.keys(worldInfo?.entries || {}).length;
                this.toastr?.success(`已載入 ${count} 個世界書條目`);
            }
        } catch (error) {
            this.referenceWorldBookData = null;
            $container.html('<small style="color: var(--SmartThemeEmColor);">讀取世界書失敗</small>');
            this.toastr?.error('讀取參考世界書失敗: ' + error.message);
        }
    }

    renderReferenceWorldBookEntries(worldInfo, selectedIds = null) {
        const $container = $('#memory_reference_worldbook_entries');
        $container.empty();

        const entries = Object.values(worldInfo?.entries || {}).sort((left, right) => {
            const leftOrder = left?.order || 0;
            const rightOrder = right?.order || 0;
            return rightOrder - leftOrder;
        });

        if (entries.length === 0) {
            $container.html('<small style="color: var(--SmartThemeEmColor);">此世界書沒有可選條目</small>');
            return;
        }

        const selectedIdSet = new Set((selectedIds || this.getReferenceWorldBookSettings().entryIds || []).map(String));

        for (const entry of entries) {
            const entryId = String(entry.uid ?? '');
            const title = entry.comment || entry.key?.[0] || `UID ${entryId}`;

            const $wrapper = $('<label class="checkbox_label summarize-checkbox-secondary summarize-checkbox-like-specify memory-worldbook-entry-option"></label>');
            const $checkbox = $('<input type="checkbox" />')
                .attr('data-entry-id', entryId)
                .prop('checked', selectedIdSet.has(entryId));
            const $title = $('<span class="memory-worldbook-entry-title summarize-label-size-13"></span>').text(title);

            $wrapper.append($checkbox, $title);
            $container.append($wrapper);
        }
    }

    getSelectedReferenceWorldBookEntries() {
        const config = this.getReferenceWorldBookSettings();
        const selectedIdSet = new Set((config.entryIds || []).map(String));
        return Object.values(this.referenceWorldBookData?.entries || {})
            .filter(entry => selectedIdSet.has(String(entry.uid)));
    }

    resolveConfiguredMessageRange(totalCount, range) {
        if (!Number.isInteger(totalCount) || totalCount <= 0 || !range || typeof range !== 'object') {
            return null;
        }

        let start = Number.isInteger(range.start) ? range.start : 0;
        let end = Number.isInteger(range.end) ? range.end : -1;

        if (end === -1) {
            end = totalCount - 1;
        }

        start = Math.min(Math.max(start, 0), totalCount - 1);
        end = Math.min(Math.max(end, 0), totalCount - 1);

        if (start > end) {
            return null;
        }

        return { start, end };
    }

    async collectSummaryChatMessages(rangeOverride = null) {
        const context = this.getContext ? this.getContext() : getContext();
        if (!context?.chat || context.chat.length === 0) {
            return { messages: [], chatText: '', floorRange: null };
        }

        const chatSettings = this.settings?.selected_content?.chat || {};
        const rules = chatSettings.tag_rules || this.settings.tag_extraction_rules || [];
        const messageExclusionRules = this.settings?.message_exclusion_rules || [];
        const messageOptions = {
            includeHidden: chatSettings.include_hidden || false,
            types: chatSettings.types || { user: true, assistant: true },
            range: rangeOverride || chatSettings.range,
            newRanges: rangeOverride ? null : chatSettings.newRanges,
        };

        const configuredRange = this.resolveConfiguredMessageRange(context.chat.length, messageOptions.range);

        const messages = getMessages(context.chat, messageOptions);
        if (messages.length === 0) {
            return { messages: [], chatText: '', floorRange: null };
        }

        const indices = messages.map(message => message.index).sort((left, right) => left - right);
        const includedRange = {
            start: indices[0],
            end: indices[indices.length - 1],
        };
        const floorRange = {
            start: configuredRange?.start ?? includedRange.start,
            end: configuredRange?.end ?? includedRange.end,
            includedStart: includedRange.start,
            includedEnd: includedRange.end,
            count: messages.length,
        };

        const chatLines = messages.map(message => {
            const rawText = message.mes || message.text || '';
            const content = (message.index === 0 || message.is_user === true)
                ? rawText
                : extractTagContent(rawText, rules, this.settings.content_blacklist || []);

            const filteredContent = applyRegexExclusionRules(content, messageExclusionRules);
            if (!filteredContent) {
                return null;
            }

            const role = message.is_user ? 'USER' : 'AI';
            return `[${role}]: ${filteredContent}`;
        }).filter(Boolean);

        const chatText = chatLines.join('\n\n');
        if (!chatText) {
            return { messages: [], chatText: '', floorRange: null };
        }

        return { messages, chatText, floorRange };
    }

    async buildPromptMacroContext({ messages, floorRange, chatText }) {
        const context = this.getContext ? this.getContext() : getContext();
        const summaryWordCount = normalizeSummaryWordCount(
            $('#memory_summary_word_count').val()
            || this.settings.memory?.summaryWordCount
            || defaultMemorySettings.summaryWordCount,
        );
        const summaryLanguage = normalizeSummaryLanguage(
            $('#memory_summary_language').val()
            || this.settings.memory?.summaryLanguage
            || defaultMemorySettings.summaryLanguage,
            defaultMemorySettings.summaryLanguage,
        );
        const pastSummariesLimit = normalizePastSummariesLimit(
            $('#memory_past_summaries_limit').val()
            ?? this.settings.memory?.pastSummariesLimit
            ?? defaultMemorySettings.pastSummariesLimit,
            defaultMemorySettings.pastSummariesLimit,
        );
        const includePastSummaries = $('#memory_include_past_summaries').prop('checked')
            ?? (this.settings.memory?.includePastSummaries !== false);
        const characterFields = typeof context?.getCharacterCardFields === 'function'
            ? await context.getCharacterCardFields()
            : {};
        const selectedWorldBookConfig = this.getReferenceWorldBookSettings();
        const selectedWorldBookEntries = selectedWorldBookConfig.enabled ? this.getSelectedReferenceWorldBookEntries() : [];
        const selectedPastSummaries = includePastSummaries
            ? this.getSelectedPastSummariesForMacro(null, pastSummariesLimit)
            : [];

        const persona = [
            context?.name1 ? `${context.name1}` : '',
            characterFields?.persona ? `\n${characterFields.persona}` : '',
        ].filter(Boolean).join('\n\n').trim();

        const description = [
            context?.name2 ? `${context.name2}` : '',
            characterFields?.description ? `\n${characterFields.description}` : '',
            characterFields?.personality ? `\n${characterFields.personality}` : '',
            characterFields?.scenario ? `\n${characterFields.scenario}` : '',
            characterFields?.firstMessage ? `\n${characterFields.firstMessage}` : '',
            characterFields?.mesExamples ? `\n${characterFields.mesExamples}` : '',
            characterFields?.system ? `\n${characterFields.system}` : '',
            characterFields?.charDepthPrompt ? `\n${characterFields.charDepthPrompt}` : '',
            characterFields?.creatorNotes ? `\n${characterFields.creatorNotes}` : '',
        ].filter(Boolean).join('\n\n').trim();

        const worldbook = selectedWorldBookEntries.map(entry => {
            const title = entry.comment || entry.key?.[0] || `UID ${entry.uid}`;
            return `### ${title}\n${(entry.content || '').trim()}`.trim();
        }).join('\n\n').trim();

        const summaries = this.formatSummaryHistoryForMacro(selectedPastSummaries);
        const chatMessages = String(chatText || '').trim();
        const lengthHint = toLengthHint(summaryWordCount);

        return {
            persona,
            description,
            worldbook,
            summaries,
            chat_messages: chatMessages,
            length: lengthHint,
            language: summaryLanguage,
            // Legacy aliases for compatibility with existing custom templates.
            user_card: persona,
            character_card: description,
            selected_worldbook_entries: worldbook,
            past_summaries: summaries,
        };
    }

    isSummaryTemplateValueTruthy(value) {
        if (Array.isArray(value)) {
            return value.length > 0;
        }

        if (typeof value === 'boolean') {
            return value;
        }

        if (typeof value === 'number') {
            return Number.isFinite(value) && value !== 0;
        }

        return String(value ?? '').trim().length > 0;
    }

    renderSummaryTemplateIfBlocks(template, macroContext = {}) {
        const source = String(template ?? '');
        const tokenRegex = /{{\s*#if\s+([a-z_][a-z0-9_]*)\s*}}|{{\s*\/if\s*}}/gi;
        const frameStack = [{ key: null, openTag: '', chunks: [] }];
        let cursor = 0;

        for (let match = tokenRegex.exec(source); match; match = tokenRegex.exec(source)) {
            const currentFrame = frameStack[frameStack.length - 1];
            currentFrame.chunks.push(source.slice(cursor, match.index));
            cursor = tokenRegex.lastIndex;

            const openKey = match[1];
            if (openKey) {
                frameStack.push({
                    key: openKey.toLowerCase(),
                    openTag: match[0],
                    chunks: [],
                });
                continue;
            }

            if (frameStack.length === 1) {
                currentFrame.chunks.push(match[0]);
                continue;
            }

            const completedFrame = frameStack.pop();
            const blockContent = completedFrame.chunks.join('');
            const parentFrame = frameStack[frameStack.length - 1];
            const value = macroContext?.[completedFrame.key];

            if (this.isSummaryTemplateValueTruthy(value)) {
                parentFrame.chunks.push(blockContent);
            }
        }

        frameStack[frameStack.length - 1].chunks.push(source.slice(cursor));

        while (frameStack.length > 1) {
            const unfinishedFrame = frameStack.pop();
            const parentFrame = frameStack[frameStack.length - 1];
            parentFrame.chunks.push(`${unfinishedFrame.openTag}${unfinishedFrame.chunks.join('')}`);
        }

        return frameStack[0].chunks.join('');
    }

    renderSummaryTemplate(macroContext) {
        const template = $('#memory_summary_format').val() || this.settings.memory?.summaryFormat || defaultMemorySettings.summaryFormat;
        const withIfBlocks = this.renderSummaryTemplateIfBlocks(template, macroContext);
        const rendered = withIfBlocks
            .replace(/{{\s*([a-z_][a-z0-9_]*)\s*}}/gi, (_, key) => {
                const value = macroContext?.[key.toLowerCase()];
                return value === undefined || value === null ? '' : String(value);
            })
            .replace(/\n{3,}/g, '\n\n')
            .trim();

        try {
            return substituteParamsExtended(rendered);
        } catch {
            return rendered;
        }
    }

    shouldPauseChatBeforeSummaryComplete() {
        return $('#memory_pause_chat_before_summary_complete').prop('checked')
            || !!this.settings?.memory?.pauseChatBeforeSummaryComplete;
    }

    setChatInputPaused(paused) {
        const selectors = ['#send_textarea', '#send_but'];

        if (paused) {
            if (this.chatInputDisabledState) {
                return;
            }

            this.chatInputDisabledState = selectors.map(selector => ({
                selector,
                disabled: $(selector).prop('disabled'),
            }));

            for (const selector of selectors) {
                $(selector).prop('disabled', true);
            }

            return;
        }

        if (!this.chatInputDisabledState) {
            return;
        }

        for (const item of this.chatInputDisabledState) {
            $(item.selector).prop('disabled', item.disabled);
        }

        this.chatInputDisabledState = null;
    }

    lockChatUntilSummaryComplete() {
        this.summaryPauseLockDepth += 1;
        if (this.summaryPauseLockDepth === 1) {
            this.setChatInputPaused(true);
        }
    }

    unlockChatAfterSummaryComplete() {
        this.summaryPauseLockDepth = Math.max(0, this.summaryPauseLockDepth - 1);
        if (this.summaryPauseLockDepth === 0) {
            this.setChatInputPaused(false);
        }
    }

    async sendSummaryRequest(prompt, options) {
        const shouldPause = this.shouldPauseChatBeforeSummaryComplete();
        if (shouldPause) {
            this.lockChatUntilSummaryComplete();
        }

        try {
            return await this.memoryService.sendMessage(prompt, options);
        } finally {
            if (shouldPause) {
                this.unlockChatAfterSummaryComplete();
            }
        }
    }

    // ===== UI 輔助方法 =====

    showLoading() {
        $('#memory_loading').show();
        $('#memory_output').val('');
        this.outputTokenRequestVersion += 1;
        this.setOutputTokenCountDisplay(null);
    }

    hideLoading() {
        $('#memory_loading').hide();
    }

    displayResponse(response) {
        $('#memory_output').val(response);
        this.refreshOutputTokenCount(response);
    }

    async copyOutputToClipboard() {
        const output = String($('#memory_output').val() || '').trim();
        if (!output) {
            this.toastr?.warning('目前沒有可複製的 AI 回覆');
            return;
        }

        try {
            const copied = await copyTextToClipboard(output);
            if (!copied) {
                throw new Error('瀏覽器不支援複製功能');
            }

            this.toastr?.success('已複製 AI 回覆');
        } catch (error) {
            this.toastr?.error('複製失敗: ' + (error?.message || '未知錯誤'));
        }
    }

    displayError(error) {
        this.toastr?.error(`發送失敗: ${error.message}`);
        $('#memory_output').val(`錯誤: ${error.message}`);
        this.outputTokenRequestVersion += 1;
        this.setOutputTokenCountDisplay(null);
    }

    isValidSummaryResponse(response) {
        if (!response || typeof response !== 'string') return false;
        const trimmed = response.trim();
        if (trimmed.length < 50) return false;
        if (trimmed.length < 200) {
            const errorKeywords = ['error', 'Error', 'ERROR', '錯誤', '失敗', 'failed', 'unauthorized', 'invalid', 'forbidden', 'not found'];
            const lowerResponse = trimmed.toLowerCase();
            for (const keyword of errorKeywords) {
                if (lowerResponse.includes(keyword.toLowerCase())) return false;
            }
        }
        return true;
    }

    resetSummaryFormat() {
        $('#memory_summary_format').val(defaultMemorySettings.summaryFormat);
        this.saveApiConfig();
        this.toastr?.success('已重置為預設總結格式');
    }

    async clearCurrentChatCacheWithConfirm() {
        const confirmed = window.confirm('即將清理本次聊天快取（包含世界書選擇與自動總結基準）。\n此操作無法復原，是否繼續？');
        if (!confirmed) {
            return;
        }

        this.removeCurrentScopedWorldBookSettings();
        this.removeCurrentScopedReferenceWorldBookSelection();
        this.removeCurrentScopedSpecifiedWorldBookSelection();
        this.removeCurrentScopedSummaryHistory();
        this.clearLastSummarizedFloor();

        if (this.settings?.selected_content) {
            this.settings.selected_content.worldInfo = {
                enabled: false,
                bookName: '',
                entryIds: [],
            };
        }

        if (this.saveSettingsDebounced) {
            this.saveSettingsDebounced();
        }

        await this.applyChatScopedWorldBookSettings();
        this.updateAutoSummarizeStatus();
        this.updateSummaryHistoryCounter();
        this.toastr?.success('已清理本次聊天快取');
    }

    async resetAllSettingsWithConfirm() {
        const confirmed = window.confirm('即將恢復總結助手預設設定，並清除所有已儲存快取。\n此操作無法復原，是否繼續？');
        if (!confirmed) {
            return;
        }

        this.settings.memory = createDefaultMemorySettings();
        this.settings.memory[SCOPED_WORLD_BOOK_SETTINGS_CACHE_KEY] = {};
        this.settings.memory[SCOPED_REFERENCE_WORLD_BOOK_SETTINGS_CACHE_KEY] = {};

        if (this.settings?.selected_content) {
            this.settings.selected_content.worldInfo = {
                enabled: false,
                bookName: '',
                entryIds: [],
            };
        }

        this.removeCurrentScopedReferenceWorldBookSelection();
        this.removeCurrentScopedSpecifiedWorldBookSelection();
        this.removeCurrentScopedSummaryHistory();
        this.clearLastSummarizedFloor();

        await this.loadApiConfig();
        await this.applyChatScopedWorldBookSettings();
        this.updateAutoSummarizeStatus();
        this.updateSummaryHistoryCounter();

        const context = this.getContext ? this.getContext() : getContext();
        if (context?.extensionSettings?.summarize_enhanced) {
            context.extensionSettings.summarize_enhanced.memory = JSON.parse(JSON.stringify(this.settings.memory));
        }

        if (this.saveSettingsDebounced) {
            this.saveSettingsDebounced();
        }

        this.displayResponse('');
        this.toastr?.success('已恢復預設並清除快取');
    }

    buildWorldBookInsertionSelection(position, role) {
        const resolvedPosition = normalizeWorldBookInsertionPosition(
            position,
            defaultMemorySettings.worldBookInsertionPosition,
        );
        const resolvedRole = normalizeWorldBookInsertionRole(
            role,
            defaultMemorySettings.worldBookInsertionRole,
        );

        if (resolvedPosition === 4) {
            return `${resolvedPosition}:${resolvedRole}`;
        }

        return String(resolvedPosition);
    }

    resolveWorldBookInsertionSelection(selectionValue = null) {
        const fallbackPosition = normalizeWorldBookInsertionPosition(
            this.settings?.memory?.worldBookInsertionPosition,
            defaultMemorySettings.worldBookInsertionPosition,
        );
        const fallbackRole = normalizeWorldBookInsertionRole(
            this.settings?.memory?.worldBookInsertionRole,
            defaultMemorySettings.worldBookInsertionRole,
        );

        const rawSelection = String(
            selectionValue
            ?? $('#memory_worldbook_insertion_position').val()
            ?? this.buildWorldBookInsertionSelection(fallbackPosition, fallbackRole),
        ).trim();

        const [positionText, roleText] = rawSelection.split(':');
        const position = normalizeWorldBookInsertionPosition(positionText, fallbackPosition);
        const role = normalizeWorldBookInsertionRole(roleText, fallbackRole);

        if (position !== 4) {
            return {
                value: String(position),
                position,
                role: fallbackRole,
            };
        }

        return {
            value: `${position}:${role}`,
            position,
            role,
        };
    }

    updateWorldBookInsertionDepthVisibility() {
        const isAtDepth = this.resolveWorldBookInsertionSelection().position === 4;
        $('#memory_worldbook_insertion_depth_settings').css('display', isAtDepth ? 'flex' : 'none');
        $('#memory_worldbook_insertion_depth').prop('disabled', !isAtDepth);
    }

    getWorldBookEntryConfig() {
        const insertionSelection = this.resolveWorldBookInsertionSelection();
        // 自動創建模式（未指定世界書）時預設連結至聊天；指定世界書時絕對不連結
        const specifiedBook = String($('#memory_worldbook_select').val() || '').trim();
        const linkToChat = !specifiedBook;

        return {
            linkToChat,
            createPrimaryKeyword: $('#memory_worldbook_create_primary_keyword').prop('checked'),
            primaryKeyword: String($('#memory_worldbook_primary_keyword').val() || '').trim(),
            entryState: $('#memory_worldbook_entry_state').val() || 'always',
            insertionPosition: insertionSelection.position,
            insertionRole: insertionSelection.role,
            insertionDepth: normalizeWorldBookInsertionDepth(
                $('#memory_worldbook_insertion_depth').val(),
                defaultMemorySettings.worldBookInsertionDepth,
            ),
            excludeRecursion: $('#memory_worldbook_exclude_recursion').prop('checked'),
            preventRecursion: $('#memory_worldbook_prevent_recursion').prop('checked'),
        };
    }

    // ===== 世界書管理 =====

    async createWorldBook(summaryTextOverride = null, floorRangeOverride = null) {
        const runTask = async () => {
            try {
                this.isCreatingWorldBook = true;
                const outputContent = String(
                    summaryTextOverride == null ? ($('#memory_output').val() || '') : summaryTextOverride,
                ).trim();
                const floorRange = floorRangeOverride && Number.isInteger(floorRangeOverride.start) && Number.isInteger(floorRangeOverride.end)
                    ? { ...floorRangeOverride }
                    : null;

                // 判斷世界書模式：根據是否有選擇指定世界書
                const specifiedName = String($('#memory_worldbook_select').val() || '').trim() || null;
                const entryConfig = this.getWorldBookEntryConfig();

                const result = await this.memoryService.createWorldBook(outputContent, floorRange, specifiedName, entryConfig);

                if (result.success) {
                    let successMessage = '';
                    if (result.isNewWorldBook) {
                        successMessage = `成功創建世界書: ${result.name}`;
                        if (result.newEntry) successMessage += '，並添加了第一個總結條目';
                    } else {
                        successMessage = result.newEntry
                            ? `在世界書「${result.name}」中添加了新的總結條目`
                            : `世界書「${result.name}」已存在`;
                    }
                    if (result.boundToChatLore) successMessage += '，已綁定為當前聊天的知識庫';
                    this.toastr?.success(successMessage);

                    if (this.eventSource && this.event_types) {
                        this.eventSource.emit(this.event_types.WORLDINFO_UPDATED, result.name, result.data);
                    }
                    await updateSillyTavernWorldInfoList();
                }
            } catch (error) {
                this.toastr?.error('創建世界書失敗: ' + error.message);
            } finally {
                this.isCreatingWorldBook = false;
            }
        };

        const queuedTask = this.worldBookCreationQueue.then(runTask, runTask);
        this.worldBookCreationQueue = queuedTask.catch(() => {});
        return queuedTask;
    }

    async refreshWorldBookList() {
        try {
            const $select = $('#memory_worldbook_select');
            const currentValue = $select.val();
            $select.empty().append('<option value="">\u2014\u2014 \u4e0d\u6307\u5b9a\uff08\u81ea\u52d5\u5275\u5efa\uff09 \u2014\u2014</option>');

            const response = await fetch('/api/settings/get', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(this.memoryService?.getRequestHeaders ? this.memoryService.getRequestHeaders() : {})
                },
                body: JSON.stringify({})
            });

            if (response.ok) {
                const data = await response.json();
                const worldNames = data.world_names || [];
                worldNames.sort().forEach(name => {
                    $select.append(`<option value="${name}">${name}</option>`);
                });
                if (currentValue && worldNames.includes(currentValue)) {
                    $select.val(currentValue);
                }
                // 同步隱藏的 radio 和 link_to_chat
                const hasSpecified = !!String($select.val() || '').trim();
                $(`input[name="memory_worldbook_mode"][value="${hasSpecified ? 'specify' : 'auto'}"]`).prop('checked', true);
                $('#memory_worldbook_link_to_chat').prop('checked', !hasSpecified);
                this.toastr?.success(`已載入 ${worldNames.length} 個世界書`);
            }
        } catch (error) {
            this.toastr?.error('刷新世界書列表失敗: ' + error.message);
        }
    }

    // ===== 自動總結 =====

    initializeChatFloorMonitor() {
        this.updateChatFloorCount();
        this.migrateLastSummarizedFloor();
    }

    migrateLastSummarizedFloor() {
        try {
            const existingValue = this.getLastSummarizedFloor();
            if (Number.isInteger(existingValue)) return;
            const globalValue = this.settings?.memory?.autoSummarize?.lastSummarizedFloor;
            if (globalValue && globalValue > 0) {
                const context = this.getContext ? this.getContext() : window.getContext?.();
                const currentFloor = context?.chat?.length - 1 || 0;
                if (globalValue <= currentFloor) {
                    this.setScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY, globalValue);
                }
            }
        } catch (error) { /* silent */ }
    }

    updateChatFloorCount() {
        try {
            const context = this.getContext ? this.getContext() : getContext();
            const floorElement = $('#memory_chat_floor_count');
            if (!context?.chat) { floorElement.text('無聊天'); return; }
            const totalMessages = context.chat.length;
            const visibleMessages = context.chat.filter(msg => !msg.is_system).length;
            const latestFloor = totalMessages > 0 ? totalMessages - 1 : 0;
            floorElement.text(visibleMessages === totalMessages
                ? `樓層 #${latestFloor} (共${totalMessages}條)`
                : `樓層 #${latestFloor} (${visibleMessages}/${totalMessages}條)`);
        } catch (error) {
            $('#memory_chat_floor_count').text('錯誤');
        }
    }

    getAutoSummarizeConfig() {
        const interval = Math.max(1, Number.parseInt($('#memory_auto_summarize_interval').val(), 10) || DEFAULT_AUTO_SUMMARIZE_INTERVAL);
        const summarizeCount = Math.max(1, Number.parseInt($('#memory_auto_summarize_count').val(), 10) || DEFAULT_AUTO_SUMMARIZE_COUNT);
        const retainFloors = Math.max(0, Number.parseInt($('#memory_auto_summarize_retain_floors').val(), 10) || 0);

        return {
            interval,
            summarizeCount,
            retainFloors,
        };
    }

    calculateAutoSummaryRange(triggerFloor, summarizeCount, retainFloors) {
        if (!Number.isInteger(triggerFloor) || triggerFloor < 0) {
            return null;
        }

        const normalizedCount = Math.max(1, Number.parseInt(summarizeCount, 10) || DEFAULT_AUTO_SUMMARIZE_COUNT);
        const normalizedRetain = Math.max(0, Number.parseInt(retainFloors, 10) || 0);
        const retainBoundary = normalizedRetain > 0
            ? triggerFloor - normalizedRetain + 1
            : triggerFloor + 1;
        const end = retainBoundary - 1;

        if (end < 0) {
            return null;
        }

        const start = Math.max(0, end - normalizedCount + 1);
        return {
            start,
            end,
            retainBoundary,
            retainFloors: normalizedRetain,
            summarizeCount: normalizedCount,
        };
    }

    updateAutoSummarizeStatus() {
        const { interval, summarizeCount, retainFloors } = this.getAutoSummarizeConfig();
        const context = this.getContext ? this.getContext() : getContext();
        if (!context?.chat) {
            $('#memory_next_auto_summarize_floor').text('-');
            $('#memory_auto_summarize_retain_hint').text('');
            return;
        }
        const currentFloor = context.chat.length - 1;
        const lastSummarized = this.getLastSummarizedFloor();
        if (!Number.isInteger(lastSummarized) && this.settings?.memory?.autoSummarize?.enabled) {
            $('#memory_next_auto_summarize_floor').text(`#${currentFloor + interval}`);
            $('#memory_auto_summarize_retain_hint').text('');
            return;
        }
        const baseFloor = Number.isInteger(lastSummarized) ? lastSummarized : currentFloor;
        const nextTriggerFloor = baseFloor + interval;
        $('#memory_next_auto_summarize_floor').text(`#${nextTriggerFloor}`);

        const previewRange = this.calculateAutoSummaryRange(nextTriggerFloor, summarizeCount, retainFloors);
        if (!previewRange) {
            $('#memory_auto_summarize_retain_hint').text(
                `保留 ${retainFloors} 層（觸發時若可總結範圍不足則跳過）`,
            );
            return;
        }

        if (retainFloors > 0) {
            $('#memory_auto_summarize_retain_hint').text(
                `保留至 #${previewRange.retainBoundary}；預計總結 #${previewRange.start}–#${previewRange.end}`,
            );
            return;
        }

        $('#memory_auto_summarize_retain_hint').text(
            `預計總結 #${previewRange.start}–#${previewRange.end}`,
        );
    }

    async editNextAutoSummarizeFloor() {
        const context = this.getContext ? this.getContext() : getContext();
        if (!context?.chat) {
            this.toastr?.warning('無法設定：聊天上下文不可用');
            return;
        }

        const interval = Number.parseInt($('#memory_auto_summarize_interval').val(), 10) || 10;
        const currentFloor = Math.max(0, context.chat.length - 1);
        const currentDisplay = String($('#memory_next_auto_summarize_floor').text() || '').replace(/[^\d-]/g, '');
        const parsedDisplay = Number.parseInt(currentDisplay, 10);
        const defaultFloor = Number.isInteger(parsedDisplay) && parsedDisplay >= 0
            ? parsedDisplay
            : (currentFloor + interval);

        const { callGenericPopup, POPUP_TYPE } = await import('../../../../../../popup.js');
        const input = await callGenericPopup(
            '<div style="margin-bottom: 8px;">請輸入下次自動總結訊息編號（從 0 開始）</div>',
            POPUP_TYPE.INPUT,
            String(defaultFloor),
            { okButton: '套用', cancelButton: '取消', rows: 1 },
        );

        if (input === null || input === undefined) {
            return;
        }

        const targetFloor = Number.parseInt(String(input).trim(), 10);
        if (!Number.isInteger(targetFloor) || targetFloor < 0) {
            this.toastr?.warning('請輸入大於等於 0 的整數訊息編號');
            return;
        }

        const targetFloorIndex = targetFloor;
        const recalculatedLastSummarized = targetFloorIndex - interval;
        this.setLastSummarizedFloor(recalculatedLastSummarized);
        this.updateAutoSummarizeStatus();

        if (targetFloorIndex <= currentFloor) {
            this.toastr?.info(`已設定下次自動總結樓層為 #${targetFloor}，下一次 AI 回覆時會檢查觸發。`);
            return;
        }

        this.toastr?.success(`已設定下次自動總結樓層為 #${targetFloor}`);
    }

    resetAutoSummarize() {
        const context = this.getContext ? this.getContext() : getContext();
        if (!context?.chat) { this.toastr?.warning('無法重置：聊天上下文不可用'); return; }
        const currentFloor = context.chat.length - 1;
        this.setLastSummarizedFloor(currentFloor);
        this.updateAutoSummarizeStatus();
        const interval = this.getAutoSummarizeConfig().interval;
        this.toastr?.success(`已重置！下次將在樓層 #${currentFloor + interval} 觸發總結`);
    }

    async checkAutoSummarize() {
        try {
            if (!this.settings?.master_enabled) return;
            if (this.isAutoSummarizing) return;
            if (!this.settings?.memory?.autoSummarize?.enabled) return;

            const context = this.getContext ? this.getContext() : getContext();
            if (!context?.chat || context.chat.length < 2) return;

            const currentFloor = context.chat.length - 1;
            const { interval, summarizeCount } = this.getAutoSummarizeConfig();
            let lastSummarized = this.getLastSummarizedFloor();

            if (!Number.isInteger(lastSummarized)) {
                this.setScopedChatStateValue(SCOPED_LAST_SUMMARIZED_FLOOR_CACHE_KEY, currentFloor);
                return;
            }

            const nextTriggerFloor = lastSummarized + interval;
            if (currentFloor < nextTriggerFloor) return;

            const latestMessage = context.chat[currentFloor];
            if (!latestMessage || latestMessage.is_user) return;

            this.isAutoSummarizing = true;
            await this.performAutoSummarize(nextTriggerFloor, summarizeCount);
        } catch (error) {
            console.error('[MemoryUI] 自動總結檢查失敗:', error);
            this.isAutoSummarizing = false;
        }
    }

    async performAutoSummarize(triggerFloor, summarizeCount) {
        try {
            const settings = extension_settings.summarize_enhanced;
            const context = getContext();
            if (!settings.master_enabled) return;

            this.toastr?.info('開始自動總結...');

            const { retainFloors } = this.getAutoSummarizeConfig();
            const autoRange = this.calculateAutoSummaryRange(triggerFloor, summarizeCount, retainFloors);
            if (!autoRange) {
                this.toastr?.info(`保留 ${retainFloors} 層，目前可總結範圍不足，跳過本次自動總結`);
                return;
            }

            const startIndex = autoRange.start;
            const endIndex = autoRange.end;

            const { messages, chatText, floorRange } = await this.collectSummaryChatMessages({ start: startIndex, end: endIndex });

            if (messages.length === 0) {
                this.toastr?.warning('沒有找到足夠的聊天內容進行總結');
                return;
            }

            floorRange.isAutoSummarize = true;

            const resolvedApiSelection = this.resolveApiSourceSelection();
            const apiSource = resolvedApiSelection.apiSource;
            const apiConfig = this.getApiConfig(resolvedApiSelection);
            const macroContext = await this.buildPromptMacroContext({ messages, floorRange, chatText });
            const summaryFormat = this.renderSummaryTemplate(macroContext);

            const result = await this.sendSummaryRequest(summaryFormat, {
                apiSource,
                apiConfig,
            });

            if (result?.success) {
                const response = result.response || '';
                if (!response || response.trim().length < 2) {
                    this.toastr?.error('自動總結失敗：AI 返回了空內容');
                    this.hideLoading();
                    return;
                }

                this.addSummaryHistoryItem(response, floorRange);
                this.updateSummaryHistoryCounter();

                const isValidResponse = this.isValidSummaryResponse(response);
                if (!isValidResponse) {
                    this.toastr?.warning('自動總結返回的內容過短或無效，已跳過納入世界書');
                    return;
                }

                const autoCreate = $('#memory_auto_create_world_book').prop('checked')
                    || this.settings?.memory?.autoCreateWorldBook
                    || false;
                if (autoCreate) {
                    await this.createWorldBook(response, floorRange);
                }

                this.setLastSummarizedFloor(triggerFloor);
                this.toastr?.success(tSummary('autoSummaryDone', { start: startIndex, end: endIndex }));
                this.updateAutoSummarizeStatus();
                await this.hideFloorsIfEnabled(startIndex, endIndex);
            }
        } catch (error) {
            console.error('[MemoryUI] 自動總結失敗:', error);
            this.toastr?.error('自動總結失敗: ' + error.message);
            this.hideLoading();
        } finally {
            this.isAutoSummarizing = false;
        }
    }

    // ===== 隱藏樓層 =====

    async hideFloorsIfEnabled(startIndex, endIndex) {
        try {
            if (!$('#memory_hide_floors_after_summary').prop('checked')) return;
            const context = this.getContext();
            if (!context?.chat) return;

            let hideCount = 0;
            for (let i = 0; i < context.chat.length; i++) {
                const msg = context.chat[i];
                const inRange = (!msg.is_user && i >= startIndex && i <= endIndex) ||
                               (msg.is_user && i >= Math.max(0, startIndex - 1) && i <= endIndex);
                if (inRange) {
                    hideCount++;
                    $(`#chat .mes[mesid="${i}"]`).attr('is_system', 'true');
                }
            }

            if (hideCount > 0) {
                if (typeof this.refreshSwipeButtons === 'function') this.refreshSwipeButtons();
                this.toastr?.info(`已暫時隱藏 ${hideCount} 條消息（僅本次介面，不寫入聊天檔）`);
            }
        } catch (error) {
            this.toastr?.error('隱藏樓層失敗: ' + error.message);
        }
    }

    destroy() {
        this.invalidatePendingChatMetadataPersist();
        this.summaryPauseLockDepth = 0;
        this.setChatInputPaused(false);

        $('#memory_summarize_btn').off('click');
        $('#memory_api_source').off('change');
        $('#memory_st_connection_refresh_profiles').off('click');
        $('#memory_output_copy').off('click');
        $('#memory_view_summary_history').off('click');
        $('#memory_reset_defaults').off('click');
        $('#memory_clear_chat_cache').off('click');
        $('#reset_memory_summary_format').off('click');
        $('#memory_auto_create_world_book').off('change');
        $('#memory_auto_summarize_enabled').off('change');
        $('#memory_auto_summarize_interval').off('change input');
        $('#memory_auto_summarize_count').off('change input');
        $('#memory_auto_summarize_retain_floors').off('change input');
        $('#memory_edit_next_auto_summarize_floor').off('click');
        $('#memory_reset_auto_summarize').off('click');
        $('#memory_reference_worldbook_enabled').off('change');
        $('#memory_reference_worldbook_select').off('change');
        $('#memory_reference_worldbook_refresh').off('click');
        $('#memory_reference_worldbook_entries').off('change', 'input[type="checkbox"]');
        $('input[name="memory_worldbook_mode"]').off('change');
        $('#memory_worldbook_select').off('change');
        $('#memory_worldbook_refresh_list').off('click');
        $('#memory_worldbook_link_to_chat').off('change input');
        $('#memory_worldbook_create_primary_keyword').off('change input');
        $('#memory_worldbook_primary_keyword').off('change input');
        $('#memory_worldbook_entry_state').off('change');
        $('#memory_worldbook_insertion_position').off('change');
        $('#memory_worldbook_insertion_depth').off('change input');
        if (this.eventBus) {
            this.eventBus.off('memory:message-start');
            this.eventBus.off('memory:message-complete');
            this.eventBus.off('memory:message-error');
        }

        if (this.eventSource && typeof this.eventSource.removeListener === 'function') {
            for (const [eventName, handler] of this.runtimeListeners) {
                this.eventSource.removeListener(eventName, handler);
            }
        }

        this.runtimeListeners = [];
        this.initialized = false;
    }
}
